# Cloudflare Browser Rendering bridge

This Worker exposes Cloudflare's edge Chromium so the Node-hosted MCP server can
drive it remotely.

## Why a bridge?

Cloudflare Workers can't host the full Anything-Agent process (long-lived
stateful browser sessions, Playwright, the model loop). But Cloudflare Browser
Rendering is a great **remote browser**: fast, globally distributed, no browser
infra to manage. So we split responsibilities:

- **Node host** (Fly/Railway/Render/your box): runs the MCP server, model
  routing, orchestration, scraping/interaction strategies.
- **Cloudflare Worker** (this): runs Chromium via Browser Rendering and hands
  the Node host a CDP endpoint to connect Playwright to.

## Deploy

```bash
npm i -D wrangler @cloudflare/puppeteer
npx wrangler deploy
# optional auth secret:
npx wrangler secret put GATEWAY_TOKEN
```

## Point the agent at it

```jsonc
// anything-agent.config.json
{
  "browser": { "provider": "cloudflare", "cdpEndpointEnv": "CLOUDFLARE_BROWSER_WS" }
}
```

```bash
export CLOUDFLARE_BROWSER_WS="wss://anything-agent-browser.<subdomain>.workers.dev/cdp"
```

> The exact way to obtain a connectable WS endpoint depends on your Browser
> Rendering plan/API version — this Worker illustrates the pattern. For the
> lowest-latency, fully-featured setup, run Playwright against a local or
> co-located Chromium and use Cloudflare for stateless scrapes.
