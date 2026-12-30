# Remote MCP Bridge-Only Public HTTPS

Expose **only** this OS's scoped Remote MCP endpoint and OAuth 2.1 handshake on a public `https://` name (such as `https://mcp.example.com`) so **ChatGPT**, **Grok**, and **Claude.ai** can connect directly to your OS without exposing the OS sign-in page, Crew, Files, Finance UI, or full agent keys.

```
ChatGPT / Grok / Claude.ai ──https──▶ mcp.example.com (Caddy, this template) ──▶ OS (LAN / tailnet)
                                        only /mcp, /os/mcp, /.well-known/oauth-*, /os/oauth/*
                                        everything else: 404 from Caddy AND 404 from the OS
```

## Security model

1. **Leave the MCP hostname OUT of `allowedHosts`.** Put it in config as:
   ```json
   "mcp": {
     "publicUrl": "https://mcp.example.com"
   }
   ```
   When a hostname is in `mcp.publicUrl` and NOT in `allowedHosts`, the OS itself refuses every non-MCP/OAuth route with `404` (including `/os/login`, `/os/api/*`, assets, and WebSockets), AND refuses full `BWOS_AGENT_KEYS` on that host — only scoped AI Access keys (`bwm_…`) and OAuth 2.1 tokens (`bwo_…`) are accepted.
2. **Sign-in required:** An OS with no sign-in password (`BWOS_TOKEN` / `BWOS_USERS`) refuses to start when `mcp.publicUrl` is set.
3. **Owner-scoped consent:** In **Settings → AI access**, each AI connection gets only the exact areas you check (for example Finance-only read-only, or Projects + Memory) and never sees Family unless you explicitly turn it on.

## Connecting each AI

- **Grok (`grok.com/connectors` or Connect apps → Add a custom connector):**
  - Type: **Remote HTTPS**
  - Server URL: `https://mcp.example.com/mcp`
  - Auth: Bearer token (`Authorization: Bearer bwm_…` from **Settings → AI access**) or OAuth.
- **ChatGPT (Custom Connector / Apps SDK):**
  - Connector URL: `https://mcp.example.com/mcp`
  - Auth: OAuth (auto-discovered from `/.well-known/oauth-protected-resource` with PKCE S256 and Dynamic Client Registration). Sign in with your owner password on the consent page and choose the exact areas to allow.
- **Claude.ai (Settings → Connectors → Add custom connector):**
  - Server URL: `https://mcp.example.com/mcp`
  - Uses the same OAuth 2.1 flow.
