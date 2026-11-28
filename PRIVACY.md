# IntelliForm MCP Server: Privacy Notice

Effective: 28 November 2026 · Operator: ChemeNova LLC, Newark, NJ, USA

This notice covers the IntelliForm MCP server at `https://intelliform-mcp.chemenova.workers.dev/mcp` and the IntelliForm public API it calls.

## What the server receives
- **Tool inputs** that your AI client sends: vertical, cost / bio-based / performance limits, target function, ingredient names and percentages (blends), batch size, and optional product name, CN code and production site.
- **Your client's IP address**, as seen by Cloudflare.

The server does not receive your conversation, chat history, memory, files or account details. It only gets the arguments of the tool being called.

## How it is used
- Tool inputs are forwarded to the IntelliForm API to compute the result and are returned to your client. **Blends and results are not stored** by the MCP tools.
- The IP address is used to enforce hourly rate limits. It is held in memory only, and it is forwarded to the IntelliForm API so that its own rate limits apply per user.
- `lookup_ingredients` sends the ingredient names you provide to **PubChem (U.S. National Library of Medicine)** to retrieve identifiers.
- Anonymous usage events, such as "digital twin simulated" with batch size, process and vertical, may be sent to **PostHog** to measure usage. These events contain no formulation compositions.

## Logs and retention
Cloudflare (Workers) and Render (API hosting) keep standard operational request logs under their own retention policies, typically a few days. ChemeNova does not sell or share tool inputs with anyone except the processors named above.

## Contact
Questions or deletion requests: shehan@chemenova.com
