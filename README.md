# IntelliForm MCP Server

**ChemeNova's IntelliForm green-formulation platform, callable by any AI agent** (Claude, ChatGPT, Cursor and other MCP clients).

One request can design a functional system (an emulsifier, surfactant base or thickener), simulate its manufacturing scale-up, and produce an ISO 14067 product carbon footprint, all computed on IntelliForm.

**Endpoint:** `https://intelliform-mcp.chemenova.workers.dev/mcp` (Streamable HTTP · no sign-in · read-only tools)

**[➕ Add to Claude in one click](https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=IntelliForm&connectorUrl=https%3A%2F%2Fintelliform-mcp.chemenova.workers.dev%2Fmcp)**

## Tools
All tools are read-only (`readOnlyHint: true`). None of them create, change or delete data.

| Tool | What it does |
|---|---|
| `find_pareto_formulations` | NSGA-III Pareto frontier over cost, bio-based content and performance. With `target_function` set, every ingredient performs that function. Includes eco scores, a balanced recommendation, and notes on the constraints applied. |
| `simulate_manufacturing` | Digital twin: process steps, cycle time, yield, energy/CO₂ and scale-up risks, from lab to production scale. |
| `generate_carbon_passport` | ISO 14067-style cradle-to-gate footprint (kg CO₂e/kg) split into Scopes 1/2/3, with an EU CBAM applicability check by CN code. |
| `diagnose_and_reformulate` | Root cause and corrective reformulation for failed batches (viscosity, stability, pH, colour, odour, certification, eco score). |
| `lookup_ingredients` | CAS, SMILES and molecular weight via PubChem. |
| `list_verticals` | Supported industries: personal care, food, industrial, agricultural, pharmaceutical, fabric & laundry, paint & coatings. |

## Example
> Use IntelliForm to design a bio-based food emulsifier system under $4/kg, then simulate a 200 kg pilot batch and generate its carbon passport.

Result: mono/diglycerides 66% · lecithin 15% · SSL 8% at $3.96/kg and 82.7% bio-based. The 200 kg pilot batch runs 1.7 h at 97% yield. Footprint: 1.75 kg CO₂e/kg (grade A, 93% from raw materials); CBAM not applicable.

## Connect
- **Claude:** use the one-click link above, or go to Settings → Connectors → Add custom connector and paste the endpoint.
- **Claude Code:** `claude mcp add --transport http intelliform https://intelliform-mcp.chemenova.workers.dev/mcp`
- **Cursor:** add `{"mcpServers":{"intelliform":{"url":"https://intelliform-mcp.chemenova.workers.dev/mcp"}}}` to `.cursor/mcp.json`

## Limits and accuracy
- Public tier: 30 tool calls per hour per client. The first call after a quiet period can take up to about a minute.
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

<!-- mcp-name: io.github.Cheme-Nova/intelliform -->
