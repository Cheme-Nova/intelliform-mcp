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
  if (text.length > MAX_CHARS) text = JSON.stringify({ truncated: true, preview: text.slice(0, MAX_CHARS) });
  return { content: [{ type: "text", text }] };
};
const fail = (msg: string): ToolResult => ({ content: [{ type: "text", text: msg }], isError: true });

function buildServer(env: Env, clientIp: string): McpServer {
  const api = (env.INTELLIFORM_API_URL || "https://intelliform-4x48.onrender.com").replace(/\/$/, "");
  const perIp = Number(env.MCP_PER_IP_HOURLY || "30");

  async function call(method: "GET" | "POST", path: string, payload?: unknown): Promise<ToolResult> {
    if (overLimit(clientIp, perIp)) {
      return fail(`IntelliForm public tier limit reached (${perIp} tool calls per hour per client). Try again later.`);
    }
    const headers: Record<string, string> = {
      "User-Agent": "intelliform-mcp/0.4",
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
      return ok(await r.json());
    } catch (e) {
      return fail(`IntelliForm API unreachable (it may be waking up — retry in a minute): ${String(e)}`);
    }
  }

  const server = new McpServer(
    { name: "intelliform", title: "IntelliForm by ChemeNova", version: "0.4.2", websiteUrl: "https://chemenova.com/intelliform/free" },
    {
      instructions:
        "IntelliForm is ChemeNova's platform for green specialty chemical formulation. Its tools find " +
        "cost / bio-based / performance trade-off formulations, design functional systems (emulsifiers, " +
        "surfactants, thickeners), " +
        (env.MCP_ENABLE_QSAR === "1" ? "predict molecular properties from SMILES, " : "") +
        (env.MCP_ENABLE_DIAGNOSE === "1" ? "diagnose failed batches, " : "") +
        "look up ingredient identifiers, simulate manufacturing scale-up, and generate ISO 14067 product " +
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
        "Find Pareto-optimal green formulations with ChemeNova's IntelliForm NSGA-III optimizer, trading off cost (USD/kg), " +
        "bio-based content (%) and performance score (0-100) over IntelliForm's curated ingredient database. " +
        "With target_function set (e.g. emulsifier, surfactant, thickener), every ingredient in each blend performs " +
        "that function, giving a functional system. With product_template set (e.g. rinse_off_conditioner), every " +
        "blend is a complete product inside that template's phases (water, actives, preservative, pH adjuster, ...). " +
        "Without either, blends are finished-product formulations within the vertical's function limits. Returns the Pareto frontier, a balanced 'recommended' solution, eco scores, and " +
        "'notes' listing the constraints applied.",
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
      }),
    },
    async (a) => {
      if (a.product_template && a.target_function) {
        return fail("Use product_template or target_function, not both: a template builds a complete product, target_function a functional system.");
      }
      return call("POST", "/api/v1/optimize/pareto", {
        vertical: a.vertical,
        target_function: a.target_function,
        product_template: a.product_template,
        max_single_ingredient_pct: a.max_single_ingredient_pct,
        exclude_ingredients: a.exclude_ingredients,
        constraints: { max_cost: a.max_cost_usd_per_kg, min_bio: a.min_bio_based_pct, min_perf: a.min_performance },
      });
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
