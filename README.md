# IntelliForm MCP Server

Lets any AI agent (Claude, ChatGPT, Cursor and others) call **ChemeNova's IntelliForm** green-formulation platform through the Model Context Protocol.

This is a thin client over the live IntelliForm public API, running on Cloudflare Workers. None of IntelliForm's optimization methods live in this repo.

**Endpoint:** `https://intelliform-mcp.YOUR-SUBDOMAIN.workers.dev/mcp` (Streamable HTTP)

## Tools
| Tool | What it does | IntelliForm route |
|---|---|---|
| `find_pareto_formulations` | Cost, bio-based and performance trade-offs | `/api/v1/optimize/pareto` |
| `predict_molecule_properties` | QSAR predictions from SMILES | `/api/v1/predict/qsar` |
| `diagnose_and_reformulate` | Fix a failed batch | `/api/v1/reformulate` |
| `simulate_manufacturing` | Digital twin, scale-up risk | `/api/v1/digital-twin/simulate` |
| `generate_carbon_passport` | ISO 14067-style footprint | `/api/v1/export/carbon-passport` |
| `lookup_ingredients` | CAS, SMILES and MW via PubChem | `/api/v1/pubchem/enrich` |
| `list_verticals` | Supported industries | `/api/v1/verticals` |

## Connect
- **Claude Code:** `claude mcp add --transport http intelliform https://intelliform-mcp.YOUR-SUBDOMAIN.workers.dev/mcp`
- **Claude.ai:** Settings → Connectors → Add custom connector → paste the URL
- **Cursor:** `{"mcpServers":{"intelliform":{"url":"https://intelliform-mcp.YOUR-SUBDOMAIN.workers.dev/mcp"}}}` in `.cursor/mcp.json`

Try asking: *"Use IntelliForm to find a bio-based food emulsifier blend under $4/kg, then simulate pilot-scale manufacturing."*

## Develop and deploy
```
npm install
npm run dev        # http://localhost:8787/mcp
npx wrangler login
npm run deploy
```
After the first deploy, set `MCP_ALLOWED_HOSTS` in `wrangler.jsonc` to your workers.dev hostname and deploy again.

This is a rate-limited public demo tier. For production access, contact ChemeNova at chemenova.com.

<!-- mcp-name: io.github.Cheme-Nova/intelliform -->
