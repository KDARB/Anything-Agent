import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A tiny in-process web app used by browser tests. No network required — tests
 * exercise the *real* browser against localhost, so scraping/interaction code
 * is validated end-to-end deterministically.
 */
const PAGES: Record<string, string> = {
  "/": `<!doctype html><html><head><title>Home</title></head><body>
    <h1>Welcome</h1>
    <p>This is the home page.</p>
    <a href="/article">Read the article</a>
    <a href="/login">Log in</a>
    <button id="cta" aria-label="Get started">Get started</button>
  </body></html>`,

  "/article": `<!doctype html><html><head><title>The Article</title></head><body>
    <nav>lots of nav junk here that should be stripped</nav>
    <article>
      <h1>A Meaningful Title</h1>
      <p>${"The quick brown fox jumps over the lazy dog. ".repeat(20)}</p>
      <p>Price: $42.00. In stock: yes.</p>
    </article>
    <footer>footer boilerplate</footer>
  </body></html>`,

  "/login": `<!doctype html><html><head><title>Login</title></head><body>
    <h1>Sign in</h1>
    <form id="f" action="/welcome" method="get">
      <input name="username" placeholder="Username" />
      <input name="password" type="password" placeholder="Password" />
      <button type="submit">Sign in</button>
    </form>
  </body></html>`,

  "/welcome": `<!doctype html><html><head><title>Welcome back</title></head><body>
    <h1 id="ok">You are signed in</h1>
  </body></html>`,

  "/robots.txt": `User-agent: *\nDisallow: /private\n`,

  "/private": `<!doctype html><html><head><title>Private</title></head><body>secret</body></html>`,

  // Page whose text embeds a mock directive so the deterministic mock model
  // returns known structured data from the llm extraction strategy.
  "/data": `<!doctype html><html><head><title>Data</title></head><body>
    <article><h1>Product</h1>
    <p>Widget details below.</p>
    <p>[[mock:call extracted_data {"title":"Widget","price":42}]]</p>
    </article></body></html>`,

  // reCAPTCHA v2 widget for challenge-detection tests (no live challenge).
  "/captcha": `<!doctype html><html><head><title>Verify</title></head><body>
    <h1>Please verify you are human</h1>
    <div class="g-recaptcha" data-sitekey="6LtestSITEKEY_abc123"></div>
    </body></html>`,
};

export interface FixtureSite {
  url(path?: string): string;
  close(): Promise<void>;
}

export async function startFixtureSite(): Promise<FixtureSite> {
  const server: Server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0]!;
    const body = PAGES[path];
    if (body === undefined) {
      res.writeHead(404, { "content-type": "text/html" }).end("<h1>Not found</h1>");
      return;
    }
    const type = path.endsWith(".txt") ? "text/plain" : "text/html";
    res.writeHead(200, { "content-type": type }).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: (path = "/") => `http://127.0.0.1:${port}${path}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
