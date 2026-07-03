import { chromium } from "playwright";
import { existsSync } from "node:fs";
import type { BrowserProvider, BrowserSession, CreateSessionOptions } from "../types.js";
import type { Config } from "../../config/schema.js";
import { AgentError } from "../../util/errors.js";
import { logger } from "../../util/logger.js";
import { getStealthProfile } from "../../stealth/profiles.js";
import { PlaywrightSession } from "./playwright.js";

let counter = 0;

/**
 * Cloudflare Browser Rendering adapter.
 *
 * Cloudflare's remote Chromium is normally driven from *inside* a Worker via
 * the `browser` binding. To drive it from this Node host we connect Playwright
 * over a CDP/WebSocket endpoint that the Worker (or a thin proxy) exposes.
 * Set the endpoint in the env var named by `browser.cdpEndpointEnv`
 * (default: CLOUDFLARE_BROWSER_WS).
 *
 * This keeps the fast, stateful click/type/extract session model identical to
 * local Playwright — only the transport differs — so scraping/interaction
 * strategies work unchanged whether the browser is local or on Cloudflare.
 *
 * See docs/DEPLOYMENT.md for the companion Worker that exposes the endpoint,
 * plus notes on the stateless REST API (screenshot/scrape) alternative.
 */
export class CloudflareBrowserProvider implements BrowserProvider {
  readonly kind = "cloudflare";
  private browser?: Awaited<ReturnType<typeof chromium.connectOverCDP>>;

  async createSession(config: Config, opts?: CreateSessionOptions): Promise<BrowserSession> {
    const wsEnv = config.browser.cdpEndpointEnv ?? "CLOUDFLARE_BROWSER_WS";
    const endpoint = process.env[wsEnv];
    if (!endpoint) {
      throw new AgentError(
        "browser_error",
        `Cloudflare browser provider requires a CDP endpoint in $${wsEnv}. ` +
          `Deploy the companion Worker (docs/DEPLOYMENT.md) and set the WebSocket URL it exposes, ` +
          `or switch browser.provider to "playwright" for a local browser.`,
      );
    }
    if (!this.browser?.isConnected()) {
      try {
        this.browser = await chromium.connectOverCDP(endpoint);
        logger.info("connected to Cloudflare remote browser", { endpointEnv: wsEnv });
      } catch (e) {
        throw new AgentError("browser_error", `Failed to connect to Cloudflare browser: ${(e as Error).message}`, { cause: e });
      }
    }
    const profile = getStealthProfile(config.browser.stealthProfile);
    const restore = opts?.storageStatePath && existsSync(opts.storageStatePath) ? opts.storageStatePath : undefined;
    const context = await this.browser.newContext({
      viewport: config.browser.viewport,
      userAgent: profile.userAgent ?? config.policy.userAgent,
      ...(restore ? { storageState: restore } : {}),
      ...profile.contextOptions,
    });
    context.setDefaultTimeout(config.browser.defaultTimeoutMs);
    context.setDefaultNavigationTimeout(config.browser.navigationTimeoutMs);
    for (const script of profile.initScripts) await context.addInitScript(script);
    const page = await context.newPage();
    return new PlaywrightSession(`cf-${++counter}`, context, page, opts?.profile);
  }

  async shutdown(): Promise<void> {
    await this.browser?.close().catch(() => {});
    this.browser = undefined;
  }
}
