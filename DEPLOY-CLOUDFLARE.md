# Deploying LSP-MCP Server on Cloudflare (Worker + Container)

A Cloudflare **Worker** (V8 isolate) cannot spawn language servers, so this
deployment splits into two parts:

- **Container** (`Dockerfile`) — runs this bridge on Node 20 with the language
  servers installed. It serves MCP over Streamable HTTP at `/mcp` via
  `src/http.ts`.
- **Worker** (`worker/src/index.ts`) — the front door. It checks an optional
  bearer token, then proxies `/mcp` to a sticky Container instance (keyed by
  `Mcp-Session-Id`) so language-server processes and indexes are reused.

## Prerequisites

- Workers Paid plan (Containers require it).
- `wrangler` authenticated: `npx wrangler login`.
- Docker with BuildKit for local image builds.

## Configure

1. Set the shared secret that gates the container:

   ```bash
   npx wrangler secret put MCP_AUTH_TOKEN
   ```

   The Worker forwards it to the container, and the container rejects requests
   without it. Leave both `MCP_AUTH_TOKEN` values empty to run unauthenticated
   (not recommended for a public URL).

2. Put the code the language servers analyze under `/workspace` in the image (a
   `COPY` in the `Dockerfile`) or replace that layer with your own. Language
   servers resolve toolchains from the workspace, so target repos should vendor
   `typescript` (the image ships a `/workspace` fallback for TypeScript).

## Deploy

```bash
npm run build          # compile src/ -> dist/
npx wrangler deploy    # builds the image, uploads the Worker + Container
```

Local dry run (no upload):

```bash
npx wrangler deploy --dry-run
```

## Use from Codex

Point Codex at the deployed endpoint in `~/.codex/config.toml` (HTTP MCP):

```toml
[mcp_servers.lsp]
url = "https://lsp-mcp-server.<your-subdomain>.workers.dev/mcp"
http_headers = { Authorization = "Bearer <MCP_AUTH_TOKEN>" }
```

## Endpoints

- `GET /health` — liveness.
- `POST /mcp` — MCP Streamable HTTP (initialize, tools/list, tools/call).
- `GET /mcp` — SSE stream for server-initiated messages.

## Notes and limits

- Container disk is ephemeral; the workspace and any indexes live only for the
  instance's lifetime. Re-`COPY`/re-mount the code on deploy.
- Instances sleep after `sleepAfter` (see `worker/src/index.ts`); the first
  request after a sleep cold-starts the container.
- Which language servers exist is decided by the `Dockerfile` `RUN npm install
  -g …` line. Add `gopls`, `rust-analyzer`, `clangd`, `pyright`, etc. as needed.
