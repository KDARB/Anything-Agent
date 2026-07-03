import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { BrowserProvider, BrowserSession, PageState, PageElement, ActResult, CreateSessionOptions } from "../types.js";
import type { Config } from "../../config/schema.js";
import { AgentError } from "../../util/errors.js";
import { logger } from "../../util/logger.js";
import { getStealthProfile } from "../../stealth/profiles.js";

/**
 * Resolve a usable Chromium executable when Playwright's managed build is
 * missing or version-mismatched (common in pre-provisioned containers where a
 * specific browser build is baked in). Checks an explicit override first, then
 * scans $PLAYWRIGHT_BROWSERS_PATH for any installed chromium build. Returns
 * undefined to let Playwright use its own managed browser (the normal path).
 */
function resolveChromiumPath(): string | undefined {
  const override = process.env.ANYTHING_AGENT_CHROME_PATH;
  if (override && existsSync(override)) return override;
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (!root || !existsSync(root)) return undefined;
  try {
    const dirs = readdirSync(root).filter((d) => d.startsWith("chromium-"));
    for (const d of dirs.sort().reverse()) {
      const candidate = join(root, d, "chrome-linux", "chrome");
      if (existsSync(candidate)) return candidate;
    }
  } catch {
    /* ignore */
  }
  return undefined;
}

let sessionCounter = 0;

/**
 * Local/remote Chromium via Playwright. Connects over CDP when
 * `browser.cdpEndpointEnv` is set (e.g. a remote/pooled browser), otherwise
 * launches a local Chromium. Applies the configured stealth profile.
 */
export class PlaywrightProvider implements BrowserProvider {
  readonly kind = "playwright";
  private browser?: Browser;

  private async getBrowser(config: Config): Promise<Browser> {
    if (this.browser && this.browser.isConnected()) return this.browser;
    const cdpEnv = config.browser.cdpEndpointEnv;
    const cdpUrl = cdpEnv ? process.env[cdpEnv] : undefined;
    if (cdpUrl) {
      try {
        this.browser = await chromium.connectOverCDP(cdpUrl);
        logger.info("browser connected over CDP", {});
        return this.browser;
      } catch (e) {
        throw new AgentError("browser_error", `Failed to connect browser over CDP: ${(e as Error).message}`, { cause: e });
      }
    }
    const executablePath = resolveChromiumPath();
    try {
      this.browser = await chromium.launch({ headless: config.browser.headless, ...(executablePath ? { executablePath } : {}) });
      logger.info("browser launched", { mode: "local", headless: config.browser.headless, executablePath: executablePath ?? "(managed)" });
      return this.browser;
    } catch (e) {
      throw new AgentError("browser_error", `Failed to launch browser: ${(e as Error).message}. If this is a managed-browser mismatch, run "npx playwright install chromium" or set ANYTHING_AGENT_CHROME_PATH.`, { cause: e });
    }
  }

  async createSession(config: Config, opts?: CreateSessionOptions): Promise<BrowserSession> {
    const browser = await this.getBrowser(config);
    const profile = getStealthProfile(config.browser.stealthProfile);
    const restore = opts?.storageStatePath && existsSync(opts.storageStatePath) ? opts.storageStatePath : undefined;
    const context = await browser.newContext({
      viewport: config.browser.viewport,
      userAgent: profile.userAgent ?? config.policy.userAgent,
      ...(restore ? { storageState: restore } : {}),
      ...profile.contextOptions,
    });
    context.setDefaultTimeout(config.browser.defaultTimeoutMs);
    context.setDefaultNavigationTimeout(config.browser.navigationTimeoutMs);
    for (const script of profile.initScripts) await context.addInitScript(script);
    const page = await context.newPage();
    if (restore) logger.info("restored session profile", { profile: opts?.profile });
    return new PlaywrightSession(`pw-${++sessionCounter}`, context, page, opts?.profile);
  }

  async shutdown(): Promise<void> {
    await this.browser?.close().catch(() => {});
    this.browser = undefined;
  }
}

export class PlaywrightSession implements BrowserSession {
  private lastActive = Date.now();
  constructor(readonly id: string, private context: BrowserContext, private page: Page, readonly profile?: string) {}

  async saveState(path: string): Promise<void> {
    await this.context.storageState({ path });
  }

  private touch() {
    this.lastActive = Date.now();
  }
  lastActiveAt(): number {
    return this.lastActive;
  }

  async goto(url: string): Promise<PageState> {
    this.touch();
    try {
      await this.page.goto(url, { waitUntil: "domcontentloaded" });
    } catch (e) {
      throw new AgentError("browser_error", `Navigation to ${url} failed: ${(e as Error).message}`, { retryable: true, cause: e });
    }
    return this.state();
  }

  async waitForLoad(): Promise<void> {
    await this.page.waitForLoadState("networkidle").catch(() => {});
  }

  async state(): Promise<PageState> {
    this.touch();
    const raw = (await this.page.evaluate(COLLECT_ELEMENTS_SCRIPT)) as { title: string; elements: PageElement[] };
    const challengeDetected = await this.detectChallenge();
    return { url: this.page.url(), title: raw.title, elements: raw.elements, challengeDetected };
  }

  async html(): Promise<string> {
    this.touch();
    return this.page.content();
  }

  async screenshot(opts?: { fullPage?: boolean }): Promise<string> {
    this.touch();
    const buf = await this.page.screenshot({ fullPage: opts?.fullPage ?? false, type: "png" });
    return buf.toString("base64");
  }

  async accessibilityTree(): Promise<unknown> {
    this.touch();
    // `page.accessibility` is deprecated in the Playwright types but present at
    // runtime; fall back to a CDP AX tree if it's ever removed.
    const acc = (this.page as unknown as { accessibility?: { snapshot(o: unknown): Promise<unknown> } }).accessibility;
    if (acc?.snapshot) return acc.snapshot({ interestingOnly: true });
    try {
      const client = await this.page.context().newCDPSession(this.page);
      const { nodes } = (await client.send("Accessibility.getFullAXTree")) as { nodes: unknown[] };
      return { role: "root", children: nodes };
    } catch {
      return null;
    }
  }

  private selectorFor(ref: string): string {
    return `[data-aa-ref="${ref}"]`;
  }

  async click(ref: string): Promise<ActResult> {
    this.touch();
    try {
      const before = this.page.url();
      await this.page.click(this.selectorFor(ref), { timeout: 10_000 });
      await this.page.waitForLoadState("domcontentloaded").catch(() => {});
      const after = this.page.url();
      return { ok: true, detail: `clicked ${ref}`, ...(after !== before ? { url: after } : {}) };
    } catch (e) {
      return { ok: false, detail: `click ${ref} failed: ${(e as Error).message}` };
    }
  }

  async type(ref: string, text: string, opts?: { secret?: boolean; submit?: boolean }): Promise<ActResult> {
    this.touch();
    try {
      const sel = this.selectorFor(ref);
      await this.page.fill(sel, text, { timeout: 10_000 });
      if (opts?.submit) await this.page.press(sel, "Enter").catch(() => {});
      // Never echo secret values into results/logs.
      return { ok: true, detail: opts?.secret ? `typed secret into ${ref}` : `typed ${JSON.stringify(text)} into ${ref}` };
    } catch (e) {
      return { ok: false, detail: `type into ${ref} failed: ${(e as Error).message}` };
    }
  }

  async selectOption(ref: string, value: string): Promise<ActResult> {
    this.touch();
    try {
      await this.page.selectOption(this.selectorFor(ref), value, { timeout: 10_000 });
      return { ok: true, detail: `selected ${value} in ${ref}` };
    } catch (e) {
      return { ok: false, detail: `select in ${ref} failed: ${(e as Error).message}` };
    }
  }

  async scroll(direction: "up" | "down", amount = 600): Promise<ActResult> {
    this.touch();
    const dy = direction === "down" ? amount : -amount;
    await this.page.mouse.wheel(0, dy);
    return { ok: true, detail: `scrolled ${direction} ${Math.abs(dy)}px` };
  }

  async evaluate<T>(fn: string): Promise<T> {
    this.touch();
    return (await this.page.evaluate(fn)) as T;
  }

  private async detectChallenge(): Promise<boolean> {
    try {
      return (await this.page.evaluate(DETECT_CHALLENGE_SCRIPT)) as boolean;
    } catch {
      return false;
    }
  }

  async challengeInfo(): Promise<import("../types.js").ChallengeInfo> {
    const url = this.page.url();
    try {
      const info = (await this.page.evaluate(CHALLENGE_INFO_SCRIPT)) as { type: string; sitekey?: string };
      return { present: info.type !== "unknown" || (await this.detectChallenge()), type: info.type, sitekey: info.sitekey, url };
    } catch {
      return { present: false, type: "unknown", url };
    }
  }

  async close(): Promise<void> {
    await this.context.close().catch(() => {});
  }
}

/**
 * Runs in page context. Tags actionable elements with data-aa-ref and returns
 * a compact description. Kept as a string so it can be shipped to any backend
 * that evaluates JS (Playwright, CF Browser Rendering, raw CDP).
 */
const COLLECT_ELEMENTS_SCRIPT = `(() => {
  const SEL = 'a[href], button, input, textarea, select, [role="button"], [role="link"], [role="tab"], [role="checkbox"], [contenteditable="true"], [onclick]';
  const nodes = Array.from(document.querySelectorAll(SEL));
  const out = [];
  let i = 0;
  for (const el of nodes) {
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    if (rect.width === 0 || rect.height === 0 || style.visibility === 'hidden' || style.display === 'none') continue;
    const ref = 'e' + (++i);
    el.setAttribute('data-aa-ref', ref);
    const tag = el.tagName.toLowerCase();
    const editable = tag === 'input' || tag === 'textarea' || el.getAttribute('contenteditable') === 'true';
    const name = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('name') || el.textContent || el.getAttribute('value') || '').trim().slice(0, 120);
    out.push({
      ref,
      role: el.getAttribute('role') || tag,
      name,
      tag,
      editable,
      value: editable ? (el.value || '').slice(0, 80) : undefined,
      selector: '[data-aa-ref="' + ref + '"]',
    });
    if (i >= 200) break;
  }
  return { title: document.title, elements: out };
})()`;

/**
 * Identify the challenge type and extract its sitekey. Detection + parameter
 * discovery only (what a solver needs to know) — this does not itself defeat
 * any challenge.
 */
const CHALLENGE_INFO_SCRIPT = `(() => {
  const q = (sel) => document.querySelector(sel);
  const attr = (el, a) => (el && el.getAttribute(a)) || undefined;

  // Cloudflare Turnstile
  let el = q('.cf-turnstile') || q('[data-sitekey][class*="turnstile"]') || q('iframe[src*="challenges.cloudflare.com"]');
  if (el) return { type: 'turnstile', sitekey: attr(el, 'data-sitekey') };

  // hCaptcha
  el = q('.h-captcha') || q('[data-hcaptcha-sitekey]') || q('iframe[src*="hcaptcha.com"]');
  if (el) return { type: 'hcaptcha', sitekey: attr(el, 'data-sitekey') || attr(el, 'data-hcaptcha-sitekey') };

  // reCAPTCHA (v2 renders .g-recaptcha with data-sitekey; v3 loads api.js?render=KEY)
  el = q('.g-recaptcha') || q('[data-sitekey]');
  if (el && attr(el, 'data-sitekey')) return { type: 'recaptcha_v2', sitekey: attr(el, 'data-sitekey') };
  const v3 = Array.from(document.querySelectorAll('script[src*="recaptcha/api.js"]'))
    .map((s) => (s.src.match(/[?&]render=([^&]+)/) || [])[1])
    .find((k) => k && k !== 'explicit');
  if (v3) return { type: 'recaptcha_v3', sitekey: decodeURIComponent(v3) };
  if (q('iframe[src*="recaptcha"]')) return { type: 'recaptcha_v2', sitekey: undefined };

  return { type: 'unknown', sitekey: undefined };
})()`;

/** Heuristic captcha/challenge detection. Detection only — never a bypass. */
const DETECT_CHALLENGE_SCRIPT = `(() => {
  const html = document.documentElement.innerHTML.toLowerCase();
  const markers = ['recaptcha', 'hcaptcha', 'g-recaptcha', 'cf-challenge', 'turnstile', 'are you a human', 'verify you are human', 'unusual traffic'];
  if (markers.some(m => html.includes(m))) return true;
  const iframes = Array.from(document.querySelectorAll('iframe'));
  return iframes.some(f => /recaptcha|hcaptcha|turnstile|challenge/i.test(f.src || ''));
})()`;
