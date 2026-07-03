/**
 * Cloudflare Worker that exposes Cloudflare Browser Rendering as a CDP
 * WebSocket endpoint the Node host can connect Playwright to.
 *
 * The Node process sets CLOUDFLARE_BROWSER_WS to this Worker's /cdp URL, and
 * the `cloudflare` browser provider (src/browser/providers/cloudflare.ts)
 * connects over it — so the fast, stateful session model is identical to a
 * local browser, only the browser itself runs on Cloudflare's edge.
 *
 * Deploy: `npx wrangler deploy` in this directory.
 *
 * Note: Browser Rendering is a paid Cloudflare product; @cloudflare/puppeteer
 * exposes the underlying endpoint. This is a thin, illustrative bridge — add
 * auth (GATEWAY_TOKEN check), rate limiting, and session pinning for production.
 */
import puppeteer from "@cloudflare/puppeteer";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json" } });
    }

    // Optional shared-secret gate.
    if (env.GATEWAY_TOKEN) {
      const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
      if (token !== env.GATEWAY_TOKEN) return new Response("unauthorized", { status: 401 });
    }

    if (url.pathname === "/cdp") {
      // Hand back a remote browser session the client can drive over CDP.
      const browser = await puppeteer.launch(env.BROWSER);
      const endpoint = browser.wsEndpoint();
      return new Response(JSON.stringify({ wsEndpoint: endpoint }), { headers: { "content-type": "application/json" } });
    }

    // Stateless convenience endpoints (screenshot / content) for simple scrapes.
    if (url.pathname === "/screenshot") {
      const target = url.searchParams.get("url");
      if (!target) return new Response("missing ?url", { status: 400 });
      const browser = await puppeteer.launch(env.BROWSER);
      const page = await browser.newPage();
      await page.goto(target, { waitUntil: "networkidle0" });
      const png = await page.screenshot();
      await browser.close();
      return new Response(png, { headers: { "content-type": "image/png" } });
    }

    return new Response("anything-agent browser worker: try /cdp, /screenshot?url=, /health", { status: 200 });
  },
};
