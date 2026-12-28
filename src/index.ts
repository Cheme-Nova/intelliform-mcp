/**
 * IntelliForm MCP Server — ChemeNova (Cloudflare Worker)
 *
 * Exposes ChemeNova's live IntelliForm public API to AI agents (Claude,
 * ChatGPT, Cursor, ...) over the Model Context Protocol (Streamable HTTP).
 * Thin client: every tool calls the deployed IntelliForm API. No optimizer,
 * agent or parser code lives here.
 */
import {
  McpServer,
  createMcpHandler,
  hostHeaderValidationResponse,
  type McpHttpHandler,
} from "@modelcontextprotocol/server";
import * as z from "zod";

export interface Env {
  INTELLIFORM_API_URL: string;
  INTELLIFORM_API_KEY?: string; // optional secret, sent as X-Api-Key
  MCP_ALLOWED_HOSTS?: string; // comma-separated, e.g. "intelliform-mcp.<you>.workers.dev"
  MCP_PER_IP_HOURLY?: string; // best-effort per-IP tool-call cap
  MCP_ENABLE_QSAR?: string; // "1" to expose predict_molecule_properties (needs ~1.2 GB on the API host)
  MCP_ENABLE_DIAGNOSE?: string; // "1" to expose diagnose_and_reformulate once its rules return concrete fixes
}

const MAX_CHARS = 20_000;
const VERTICALS = [
  "personal_care", "industrial", "agricultural", "pharmaceutical",
  "food", "fabric_laundry", "paint_coatings",
] as const;
const FAILURES = ["viscosity", "stability", "pH", "color", "odor", "certification", "eco_score"] as const;

const vertical = z.enum(VERTICALS).describe("IntelliForm industry vertical");
const blend = z
  .record(z.string(), z.number())
  .describe("Formulation as ingredient name -> amount (percent or parts by weight), e.g. {\"Lecithin\": 15, \"SSL\": 8}");

// ── best-effort per-IP limiter (per isolate; IntelliForm enforces its own limits too) ──
const calls = new Map<string, number[]>();
function overLimit(ip: string, limit: number): boolean {
  const now = Date.now();
  const recent = (calls.get(ip) ?? []).filter((t) => now - t < 3_600_000);
  if (recent.length >= limit) return true;
  recent.push(now);
  calls.set(ip, recent);
  if (calls.size > 5_000) calls.clear();
  return false;
}

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
const ok = (data: unknown): ToolResult => {
  let text = JSON.stringify(data, null, 1);
  if (text.length > MAX_CHARS) text = JSON.stringify(data);
  if (text.length > MAX_CHARS) {
    text = JSON.stringify({
      truncated: true,
      note: `Result exceeded ${MAX_CHARS} characters; the first part is shown as text. Narrow the request for a complete result.`,
      preview: text.slice(0, MAX_CHARS - 400),
    });
  }
  return { content: [{ type: "text", text }] };
};
const fail = (msg: string): ToolResult => ({ content: [{ type: "text", text: msg }], isError: true });

// ── response shaping: complete, valid JSON that fits an agent's context ──
type Sol = Record<string, any>;
function summarizeSafety(s: any) {
  if (!s || typeof s !== "object") return s;
  return { safe: s.safe, blocking: s.blocking, summary: s.summary, flags: s.flags };
}
function compactSolution(s: Sol, detail: "summary" | "full"): Sol {
  const out: Sol = {
    solution_id: s.solution_id,
    cost_per_kg: s.cost_per_kg,
    bio_pct: s.bio_pct,
    perf_score: s.perf_score,
    eco_score: s.eco_score,
    blend: s.blend,
    safety: summarizeSafety(s.safety),
  };
  if (s.synergy_bonus != null) out.synergy_bonus = s.synergy_bonus;
  if (Array.isArray(s.pfas) && s.pfas.length) out.possible_pfas = s.pfas;
  if (detail === "full") {
    if (s.function_coverage) out.function_coverage = s.function_coverage;
    if (s.phase_breakdown) out.phase_breakdown = s.phase_breakdown;
  } else if (s.function_coverage) {
    // one line per phase: "met" / "optional" / missing
    out.phases = Object.fromEntries(
      Object.entries(s.function_coverage as Record<string, any>).map(([k, v]) => [k, `${v.status} (${v.pct}%)`]),
    );
  }
  return out;
}
/** Pick n solutions spread across the frontier's cost range. */
function spread(front: Sol[], n: number): Sol[] {
  if (front.length <= n) return front;
  const byCost = [...front].sort((a, b) => a.cost_per_kg - b.cost_per_kg);
  const picked: Sol[] = [];
  for (let i = 0; i < n; i++) {
    const s = byCost[Math.round((i * (byCost.length - 1)) / Math.max(1, n - 1))];
    if (!picked.includes(s)) picked.push(s);
  }
  return picked;
}
export function shapePareto(d: any, maxSolutions: number, detail: "summary" | "full"): unknown {
  if (!d || !Array.isArray(d.frontier)) return d;
  const rec = d.recommended;
  const others = d.frontier.filter((s: Sol) => !rec || s.solution_id !== rec.solution_id);
  let n = maxSolutions;
  const build = (k: number, det: "summary" | "full") => ({
    success: d.success,
    error_msg: d.error_msg ?? undefined,
    backend: d.backend,
    product_template: d.product_template ?? undefined,
    n_solutions: d.n_solutions,
    returned: Math.min(k, others.length) + (rec ? 1 : 0),
    recommended: rec ? { ...compactSolution(rec, "full"), why: "Balanced trade-off across cost, bio-based content and performance (TOPSIS)" } : null,
    frontier: spread(others, k).map((s) => compactSolution(s, det)),
    notes: d.notes,
    pool_size: d.pool_size,
    provenance: d.provenance ?? undefined,
  });
  let out = build(n, detail);
  // stay well inside MAX_CHARS with complete JSON: drop detail first, then solutions
  while (JSON.stringify(out, null, 1).length > MAX_CHARS - 500 && (detail === "full" || n > 1)) {
    if (detail === "full") detail = "summary";
    else n -= 1;
    out = build(n, detail);
  }
  return out;
}
export function shapeTemplates(d: any): unknown {
  if (!Array.isArray(d)) return d;
  return d.map((t: any) => ({
    product_type: t.product_type,
    label: t.label,
    vertical: t.vertical,
    process: t.process,
    target_ph: t.target_ph ?? undefined,
    phases: (t.phases ?? []).map((ph: any) => ({
      name: ph.name,
      range_pct: `${ph.min_pct}-${ph.max_pct}`,
      required: ph.required,
      functions: ph.functions_allowed,
    })),
  }));
}

function buildServer(env: Env, clientIp: string): McpServer {
  const api = (env.INTELLIFORM_API_URL || "https://intelliform-4x48.onrender.com").replace(/\/$/, "");
  const perIp = Number(env.MCP_PER_IP_HOURLY || "30");

  async function call(
    method: "GET" | "POST",
    path: string,
    payload?: unknown,
    shape: (data: any) => unknown = (d) => d,
  ): Promise<ToolResult> {
    if (overLimit(clientIp, perIp)) {
      return fail(`IntelliForm public tier limit reached (${perIp} tool calls per hour per client). Try again later.`);
    }
    const headers: Record<string, string> = {
      "User-Agent": "intelliform-mcp/0.6.0",
      "Content-Type": "application/json",
      // Real end-user IP (from Cloudflare) so IntelliForm rate-limits per user, not per Worker
      "X-Forwarded-For": clientIp,
    };
    if (env.INTELLIFORM_API_KEY) headers["X-Api-Key"] = env.INTELLIFORM_API_KEY;
    try {
      const r = await fetch(`${api}${path}`, {
        method,
        headers,
        body: payload === undefined ? undefined : JSON.stringify(payload),
        signal: AbortSignal.timeout(150_000), // covers an upstream Render cold start
      });
      if (r.status === 429) return fail("IntelliForm free-tier limit reached. Try again later.");
      if (!r.ok) return fail(`IntelliForm API error ${r.status}: ${(await r.text()).slice(0, 300)}`);
      return ok(shape(await r.json()));
    } catch (e) {
      return fail(`IntelliForm API unreachable (it may be waking up — retry in a minute): ${String(e)}`);
    }
  }

  const server = new McpServer(
    { name: "intelliform", title: "IntelliForm by ChemeNova", version: "0.6.0", websiteUrl: "https://chemenova.com/intelliform/free" },
    {
      instructions:
        "IntelliForm is ChemeNova's platform for green specialty chemical formulation. Its tools find " +
        "cost / bio-based / performance trade-off formulations (exact HiGHS MILP frontier or NSGA-III), " +
        "build finished products from 22 product templates, design functional systems (emulsifiers, " +
        "surfactants, thickeners), " +
        (env.MCP_ENABLE_QSAR === "1" ? "predict molecular properties from SMILES, " : "") +
        (env.MCP_ENABLE_DIAGNOSE === "1" ? "diagnose failed batches, " : "") +
        "look up ingredient identifiers, price a formulation from ChemeNova's supplier network, simulate " +
        "manufacturing scale-up, and generate ISO 14067 product " +
        "carbon footprints. Results are computed by IntelliForm's public API tier.",
    },
  );

  server.registerTool(
    "list_verticals",
    { title: "List verticals", description: "List the industry verticals ChemeNova's IntelliForm formulates for.", annotations: { title: "List verticals", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: z.object({}) },
    async () => call("GET", "/api/v1/verticals"),
  );

  server.registerTool(
    "find_pareto_formulations",
    {
      title: "Find Pareto-optimal formulations",
      description:
        "Find Pareto-optimal green formulations with ChemeNova's IntelliForm, trading off cost (USD/kg), " +
        "bio-based content (%) and performance score (0-100) over IntelliForm's curated ingredient database. " +
        "solver='auto' computes the exact frontier with a HiGHS MILP (augmented epsilon-constraint; deterministic) " +
        "for functional systems and raw blends, and uses NSGA-III for product templates. " +
        "With target_function set (e.g. emulsifier, surfactant, thickener), every ingredient in each blend performs " +
        "that function, giving a functional system. With product_template set (e.g. rinse_off_conditioner), every " +
        "blend is a complete product inside that template's phases (water, actives, preservative, pH adjuster, ...). " +
        "Without either, blends are finished products built from the vertical's default template; set " +
        "require_complete_product=false for raw ingredient blends. Returns the balanced 'recommended' solution " +
        "(TOPSIS) in full, the frontier (detail='summary' by default: metrics, blend and safety per solution), " +
        "'notes' listing the constraints applied, and 'provenance' (solver, versions, seed, limits). " +
        "Possible PFAS are excluded by default; any allowed with exclude_pfas=false are listed per solution as possible_pfas. " +
        "Call list_product_templates to see every template and its phase ranges.",
      annotations: { title: "Find Pareto-optimal formulations", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: z.object({
        vertical,
        target_function: z
          .string()
          .optional()
          .describe('Function the blend must perform, e.g. "emulsifier", "surfactant", "thickener", "preservative", "emollient", "solvent", "dispersant"'),
        product_template: z
          .string()
          .optional()
          .describe(
            "Finished-product template to build inside, e.g. personal_care: ow_cream, ow_lotion, sulfate_free_shampoo, " +
            "rinse_off_conditioner; industrial: hd_degreaser, hard_surface_cleaner; fabric_laundry: laundry_liquid. " +
            "Each solution then includes function_coverage and phase_breakdown. Cannot be combined with target_function.",
          ),
        max_cost_usd_per_kg: z.number().positive().default(999).describe("Maximum blend cost in USD per kg"),
        min_bio_based_pct: z.number().min(0).max(100).default(0).describe("Minimum bio-based content of the blend, 0-100%"),
        min_performance: z.number().min(0).max(100).default(0).describe("Minimum performance score, 0-100"),
        max_single_ingredient_pct: z
          .number().min(10).max(100).optional()
          .describe("Cap any one ingredient (default 70% when target_function is set)"),
        exclude_ingredients: z.array(z.string()).max(30).optional().describe("Ingredient names (or name fragments) to exclude"),
        exclude_ethoxylates: z
          .boolean().default(false)
          .describe("Drop every ethoxylated ingredient (PEGs, -eth names, polysorbates) without listing names"),
        require_complete_product: z
          .boolean().default(true)
          .describe("Without target_function or product_template: true builds the vertical's default finished product; false returns raw ingredient blends (still safety-screened)"),
        solver: z
          .enum(["auto", "exact", "nsga3"]).default("auto")
          .describe("'auto': exact HiGHS MILP frontier where the problem is linear, NSGA-III for product templates. 'exact' or 'nsga3' forces one."),
        exclude_pfas: z
          .boolean().default(true)
          .describe("Drop ingredients that screen as possible PFAS (OECD definition: a fully fluorinated CF3/CF2 carbon), e.g. fluorosurfactants and PTFE. Default true; set false to allow them, labelled as possible_pfas."),
        exclude_ethanolamines: z
          .boolean().default(false)
          .describe("Drop the ethanolamine family (MEA, DEA, TEA, MDEA and derivatives such as cocamide DEA), which clean-beauty retail standards commonly prohibit"),
        surfactant_synergy: z
          .boolean().default(false)
          .describe("Credit synergistic surfactant pairs (regular-solution theory) in the performance score; exact solver only"),
        max_solutions: z
          .number().int().min(1).max(15).default(6)
          .describe("How many frontier solutions to return besides 'recommended' (spread across the cost range). The full count is in n_solutions."),
        detail: z
          .enum(["summary", "full"]).default("summary")
          .describe("'summary': metrics, blend and safety per solution. 'full': adds function_coverage and phase_breakdown to each."),
      }),
    },
    async (a) => {
      if (a.product_template && a.target_function) {
        return fail("Use product_template or target_function, not both: a template builds a complete product, target_function a functional system.");
      }
      if (a.surfactant_synergy && a.solver === "nsga3") {
        return fail("surfactant_synergy works with the exact solver only: use solver 'auto' or 'exact'.");
      }
      return call(
        "POST",
        "/api/v1/optimize/pareto",
        {
          vertical: a.vertical,
          target_function: a.target_function,
          product_template: a.product_template,
          max_single_ingredient_pct: a.max_single_ingredient_pct,
          exclude_ingredients: a.exclude_ingredients,
          exclude_ethoxylates: a.exclude_ethoxylates,
          exclude_pfas: a.exclude_pfas,
          exclude_ethanolamines: a.exclude_ethanolamines,
          require_complete_product: a.require_complete_product,
          solver: a.solver,
          surfactant_synergy: a.surfactant_synergy,
          constraints: { max_cost: a.max_cost_usd_per_kg, min_bio: a.min_bio_based_pct, min_perf: a.min_performance },
        },
        (d) => shapePareto(d, a.max_solutions, a.detail),
      );
    },
  );

  if (env.MCP_ENABLE_QSAR === "1") {
    server.registerTool(
      "predict_molecule_properties",
      {
        title: "Predict molecule properties (QSAR)",
        description:
          "Predict biodegradability, ecotoxicity and performance for 1-10 molecules (SMILES) using IntelliForm's QSAR models (ChemeNova). " +
          "Returns an error when QSAR is disabled on the public API tier.",
        annotations: { title: "Predict molecule properties (QSAR)", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        inputSchema: z.object({ smiles: z.array(z.string().min(1)).min(1).max(10) }),
      },
      async (a) => call("POST", "/api/v1/predict/qsar", { smiles: a.smiles }),
    );
  }

  if (env.MCP_ENABLE_DIAGNOSE === "1") {
    server.registerTool(
      "diagnose_and_reformulate",
      {
        title: "Diagnose & reformulate a failed batch",
        description:
          "Diagnose a failed formulation and get corrective reformulation suggestions from IntelliForm's Closed-Loop " +
          "Reformulation Intelligence (ChemeNova). Covers failures in viscosity, stability, pH, color, odor, certification and eco score.",
        annotations: { title: "Diagnose & reformulate a failed batch", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        inputSchema: z.object({ blend, failure_type: z.enum(FAILURES), vertical }),
      },
      async (a) => call("POST", "/api/v1/reformulate", a),
    );
  }

  server.registerTool(
    "list_product_templates",
    {
      title: "List product templates",
      description:
        "List IntelliForm's finished-product templates (ChemeNova), e.g. ow_cream, sulfate_free_shampoo, hd_degreaser, " +
        "latex_paint_interior, oral_syrup: each with its vertical, process, target pH and phase ranges. Pass a " +
        "product_type to find_pareto_formulations as product_template.",
      annotations: { title: "List product templates", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: z.object({ vertical: vertical.optional().describe("Only this vertical's templates") }),
    },
    async (a) =>
      call(
        "GET",
        `/api/v1/product-templates${a.vertical ? `?vertical=${encodeURIComponent(a.vertical)}` : ""}`,
        undefined,
        shapeTemplates,
      ),
  );

  server.registerTool(
    "simulate_manufacturing",
    {
      title: "Simulate manufacturing (Digital Twin)",
      description:
        "Simulate manufacturing a formulation with IntelliForm's Digital Twin (ChemeNova): process timeline, energy/CO2, " +
        "yield and scale-up risks. compare_scales=true compares lab, bench, pilot and production scales. " +
        "manufacturing_process selects the process template: 'blending' for emulsifier or surfactant concentrates, " +
        "'emulsification' for finished emulsions such as creams, lotions and dressings.",
      annotations: { title: "Simulate manufacturing (Digital Twin)", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: z.object({
        blend,
        batch_kg: z.number().positive().default(500).describe("Batch size in kg"),
        manufacturing_process: z
          .enum(["blending", "emulsification", "granulation", "direct_compression", "spray_drying", "extraction", "fermentation"])
          .optional()
          .describe("Process template; inferred from the vertical when omitted"),
        vertical: z.enum([...VERTICALS, "all"]).default("all").describe("Industry vertical, or 'all'"),
        compare_scales: z.boolean().default(false).describe("Also compare lab, bench, pilot and production scales"),
      }),
    },
    async (a) => call("POST", "/api/v1/digital-twin/simulate", a),
  );

  server.registerTool(
    "generate_carbon_passport",
    {
      title: "Generate carbon passport",
      description:
        "Generate an ISO 14067-style product carbon footprint (cradle-to-gate, kg CO2e per kg) for a formulation " +
        "with ChemeNova's IntelliForm. total_pcf is the reportable footprint; avoided emissions are listed separately " +
        "and the net figure is illustrative. The CBAM section states whether EU CBAM (Annex I) applies, based on " +
        "cn_code when provided.",
      annotations: { title: "Generate carbon passport", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: z.object({
        blend,
        product_name: z.string().default("IntelliForm Formulation").describe("Product name shown on the passport"),
        batch_kg: z.number().positive().default(500).describe("Batch size in kg"),
        cn_code: z.string().max(20).optional().describe("EU Combined Nomenclature code, e.g. '3102 30' — determines CBAM scope"),
        production_site: z.string().max(120).optional().describe("Manufacturing site name or city"),
        production_country: z.string().max(60).optional().describe("Country of production, e.g. 'India' or 'US'"),
      }),
    },
    async (a) => call("POST", "/api/v1/export/carbon-passport", a),
  );

  server.registerTool(
    "get_supplier_pricing",
    {
      title: "Get supplier pricing",
      description:
        "Price a formulation from ChemeNova's supplier network. For each ingredient, returns the lowest in-stock " +
        "price listed by an approved ChemeNova supplier, with that supplier's name, lead time, MOQ, the number of " +
        "suppliers listing it and the price spread. Ingredients nobody lists fall back to IntelliForm's reference " +
        "price (source 'db_static'); names IntelliForm doesn't recognise come back as 'unpriced'. Supplier prices are what suppliers have listed, not quotes; confirm with the supplier.",
      annotations: { title: "Get supplier pricing", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: z.object({ blend }),
    },
    async (a) =>
      call("POST", "/api/v1/supply-chain/pricing", { blend: a.blend }, (d: any) => {
        const rows = (Array.isArray(d?.pricing) ? d.pricing : []).map((r: any) => {
          // IntelliForm returns 0 when it has no price at all; report that as unpriced, never as $0/kg
          const unpriced = r.source !== "supplier_listing" && !(Number(r.best_price_per_kg) > 0);
          return { ...r, source: unpriced ? "unpriced" : r.source, best_price_per_kg: unpriced ? null : r.best_price_per_kg };
        });
        const listed = rows.filter((r: any) => r.source === "supplier_listing").length;
        const unpriced = rows.filter((r: any) => r.source === "unpriced").map((r: any) => r.ingredient);
        return {
          pricing: rows.map((r: any) => ({
            ingredient: r.ingredient,
            pct: r.pct,
            price_per_kg: r.best_price_per_kg,
            source: r.source,
            supplier: r.best_supplier ?? null,
            lead_time_days: r.lead_time_days ?? null,
            moq_kg: r.moq_kg ?? null,
            n_suppliers: r.n_suppliers,
            price_spread_pct: r.price_spread_pct ?? null,
          })),
          summary:
            `${listed} of ${rows.length} ingredients priced from supplier listings, ` +
            `${rows.length - listed - unpriced.length} from IntelliForm reference prices` +
            (unpriced.length ? `; no price found for ${unpriced.join(", ")} (try lookup_ingredients or the name IntelliForm uses).` : "."),
        };
      }),
  );

  server.registerTool(
    "lookup_ingredients",
    {
      title: "Look up ingredients (PubChem)",
      description: "Look up CAS number, SMILES and molecular weight for 1-30 ingredient names via IntelliForm's PubChem enrichment (ChemeNova).",
      annotations: { title: "Look up ingredients (PubChem)", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      inputSchema: z.object({ names: z.array(z.string().min(1)).min(1).max(30).describe("Ingredient names, e.g. [\"glycerol\", \"soy lecithin\"]") }),
    },
    async (a) => call("POST", "/api/v1/pubchem/enrich", { names: a.names }),
  );

  return server;
}

let handler: McpHttpHandler | undefined;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/" || url.pathname === "/health") {
      return Response.json({
        name: "IntelliForm MCP Server by ChemeNova",
        mcp_endpoint: `${url.origin}/mcp`,
        docs: "https://github.com/Cheme-Nova/intelliform-mcp",
      });
    }
    if (url.pathname !== "/mcp") return new Response("Not found", { status: 404 });

    const hosts = (env.MCP_ALLOWED_HOSTS || "").split(",").map((h) => h.trim()).filter(Boolean);
    if (hosts.length) {
      const rejected = hostHeaderValidationResponse(request, hosts);
      if (rejected) return rejected;
    }

    handler ??= createMcpHandler((ctx) => {
      const ip = ctx.requestInfo?.headers.get("cf-connecting-ip") ?? "unknown";
      return buildServer(env, ip);
    });
    return handler.fetch(request);
  },
};
