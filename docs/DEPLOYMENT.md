# Deployment

## TL;DR on hosting

| Option | Good for | Notes |
|---|---|---|
| **Node container** (Fly.io, Railway, Render, Docker) | Primary recommendation | Full Playwright + stateful sessions; fastest, most capable |
| **Local (dev / Claude Desktop)** | Iteration, personal use | stdio transport, zero infra |
| **Cloudflare Worker + Browser Rendering** | Remote browser at the edge | Worker can't host the whole agent — use it as a remote browser via the `cloudflare` provider (see `examples/cloudflare-worker`) |
| **Remote browser services** (Browserless, Browserbase, Steel) | Managed browsers/pools | Point `browser.cdpEndpointEnv` at their CDP WS URL — no code changes |

The server is **Node-first** because the agent needs long-lived, stateful
browser sessions and a full Playwright runtime, which Cloudflare Workers don't
provide. Cloudflare still fits — as a remote browser and (optionally) as the
Streamable-HTTP MCP front door in front of a Node browser backend.

## Transports

- **stdio** (default): `npm start` — for Claude Desktop and most MCP clients.
- **Streamable HTTP**: `npm run start:http` (or `--transport http --port 8787`)
  — exposes `POST /mcp` for remote/hosted clients.

## Node container (recommended)

```dockerfile
FROM mcr.microsoft.com/playwright:v1.61.1-jammy
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npx playwright install chromium
ENV ANYTHING_AGENT_LOG_LEVEL=info
EXPOSE 8787
CMD ["npm", "run", "start:http"]
```

Set model keys and `ANYTHING_AGENT_CONFIG` as env/secrets on the platform.
For 1Password autofill, provide `OP_SERVICE_ACCOUNT_TOKEN` and install the `op`
CLI in the image.

## Using a remote/pooled browser (fast, no local Chromium)

```jsonc
{ "browser": { "provider": "playwright", "cdpEndpointEnv": "BROWSER_CDP_ENDPOINT" } }
```

```bash
export BROWSER_CDP_ENDPOINT="wss://chrome.browserless.io?token=..."
```

The Playwright provider connects over CDP instead of launching locally. Works
with Browserless, Browserbase, Steel, or any CDP-compatible endpoint.

## Cloudflare Browser Rendering

See [`examples/cloudflare-worker`](../examples/cloudflare-worker/). Deploy the
Worker, then set `browser.provider: "cloudflare"` and `CLOUDFLARE_BROWSER_WS`.

## Performance notes

- Reuse sessions across calls (pass `sessionId`) to avoid cold-start cost.
- Idle sessions are GC'd after `browser.sessionIdleMs`.
- Route bulk extraction to a `cheap`/`fast` model and reserve the strong model
  for planning — see `config.models.routes`.
- Co-locate the Node host and the browser (same region) to cut CDP latency.
