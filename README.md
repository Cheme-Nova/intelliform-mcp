# IntelliForm MCP Server

[![mcptry](https://mcptry.com/badge/com.chemenova/intelliform)](https://mcptry.com/servers/com.chemenova/intelliform)

**ChemeNova's IntelliForm green-formulation platform, callable by any AI agent** (Claude, ChatGPT, Cursor and other MCP clients).

One request can design a functional system (an emulsifier, surfactant base or thickener), simulate its manufacturing scale-up, and produce an ISO 14067 product carbon footprint, all computed on IntelliForm.

**Endpoint:** `https://intelliform-mcp.chemenova.workers.dev/mcp` (Streamable HTTP · no sign-in · read-only tools)

## Tools
All tools are read-only (`readOnlyHint: true`). None of them create, change or delete data.

| Tool | What it does |
|---|---|
| `find_pareto_formulations` | Pareto frontier over cost, bio-based content and performance. `solver: "auto"` computes the exact frontier with a HiGHS MILP (augmented epsilon-constraint, deterministic) for functional systems and raw blends, and uses NSGA-III for product templates. With `target_function` set, every ingredient performs that function; with `product_template` set, every blend is a complete product inside that template's phases. Options: `exclude_ingredients`, `exclude_ethoxylates`, `exclude_pfas` (default on; OECD PFAS definition), `exclude_ethanolamines` (MEA/DEA/TEA family, for clean-retail personal care), `surfactant_synergy` (exact solver), `require_complete_product`, `max_single_ingredient_pct`, `max_solutions`, `detail`. Returns the balanced (TOPSIS) recommendation in full, a spread of frontier solutions, the constraints applied and provenance (solver, versions, seed, limits). |
| `list_product_templates` | The 22 finished-product templates (creams, shampoo, degreasers, laundry, ag adjuvants, paints, oral syrup, beverages, ...) with their phase ranges. |
| `simulate_manufacturing` | Digital twin: process steps, cycle time, yield, energy/CO₂ and scale-up risks, from lab to production scale. |
| `generate_carbon_passport` | ISO 14067-style cradle-to-gate footprint (kg CO₂e/kg) split into Scopes 1/2/3, with an EU CBAM applicability check by CN code. |
| `get_supplier_pricing` | Prices a formulation from ChemeNova's supplier network: lowest in-stock listed price per ingredient, with supplier, lead time, MOQ, supplier count and price spread. Unlisted ingredients fall back to IntelliForm reference prices. |
| `lookup_ingredients` | CAS, SMILES and molecular weight via PubChem. |
| `list_verticals` | Supported industries: personal care, food, industrial, agricultural, pharmaceutical, fabric & laundry, paint & coatings. |

## Example
> Use IntelliForm to find a PFAS-free wetting agent system for paints and coatings, then simulate a 200 kg pilot batch and generate its carbon passport.

Result (live, v0.6.0): fluorocarbon surfactant and PTFE wax screened out as PFAS; soy lecithin 70% · alkyl polyglucoside 30% at $5.01/kg, 98.5% bio-based (the conventional TMDD route scores higher on performance but costs $10.40/kg at 28.5% bio-based). The 200 kg pilot batch runs 1.5 h at 97% yield. Footprint: 1.35 kg CO₂e/kg (grade A, 96% from raw materials, self-declared); CBAM not applicable.

## Connect
Works with any MCP client. Point it at the endpoint above.
- **ChatGPT:** turn on Developer mode, then create an app for a remote MCP server with the endpoint and no authentication ([guide](https://developers.openai.com/api/docs/guides/developer-mode)).
- **Claude:** [add the connector in one click](https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=IntelliForm&connectorUrl=https%3A%2F%2Fintelliform-mcp.chemenova.workers.dev%2Fmcp), or Settings → Connectors → Add custom connector.
- **Cursor / Windsurf / Gemini CLI:** `{"mcpServers":{"intelliform":{"url":"https://intelliform-mcp.chemenova.workers.dev/mcp"}}}` (Windsurf: `serverUrl`, Gemini CLI: `httpUrl`)
- **VS Code (Copilot):** `{"servers":{"intelliform":{"type":"http","url":"https://intelliform-mcp.chemenova.workers.dev/mcp"}}}` in `.vscode/mcp.json`
- **CLI:** `claude mcp add --transport http intelliform https://intelliform-mcp.chemenova.workers.dev/mcp` · `codex mcp add intelliform --url https://intelliform-mcp.chemenova.workers.dev/mcp`
- **OpenAI Responses API:** tool `{"type":"mcp","server_label":"intelliform","server_url":"https://intelliform-mcp.chemenova.workers.dev/mcp"}`; the Anthropic Messages API takes the same URL via its MCP connector.

## Limits and accuracy
- Public tier: rate-limited per client (at most 30 tool calls per hour here; the IntelliForm API applies its own free-tier limit to optimizer calls). The first call after a quiet period can take up to about a minute.
- Results are model outputs for screening and R&D planning. Verify formulations in the lab, and have carbon footprints third-party verified before you make any claims.

## Privacy
Tool inputs are used only to compute results and are not stored. See [PRIVACY.md](PRIVACY.md).

## Develop
```
npm install
npm run dev        # http://localhost:8787/mcp
npm run deploy     # Cloudflare Workers
```
Publishing to the MCP Registry: Actions → "Publish to MCP Registry" → Run workflow.

<!-- mcp-name: com.chemenova/intelliform -->
