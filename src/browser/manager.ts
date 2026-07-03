import type { BrowserProvider, BrowserSession } from "./types.js";
import type { Config } from "../config/schema.js";
import { PlaywrightProvider } from "./providers/playwright.js";
import { CloudflareBrowserProvider } from "./providers/cloudflare.js";
import { AgentError } from "../util/errors.js";
import { logger } from "../util/logger.js";

/**
 * Owns the active browser provider and the pool of live sessions. Enforces the
 * session cap, hands out sessions by id, and GCs idle ones.
 */
export class BrowserManager {
  private providers = new Map<string, BrowserProvider>();
  private provider: BrowserProvider;
  private sessions = new Map<string, BrowserSession>();
  private gcTimer?: ReturnType<typeof setInterval>;

  constructor(private config: Config) {
    for (const p of [new PlaywrightProvider(), new CloudflareBrowserProvider()]) this.providers.set(p.kind, p);
    const provider = this.providers.get(config.browser.provider);
    if (!provider) throw new AgentError("provider_not_found", `Unknown browser provider "${config.browser.provider}"`);
    this.provider = provider;
    this.startGc();
  }

  registerProvider(p: BrowserProvider) {
    this.providers.set(p.kind, p);
  }

  async createSession(): Promise<BrowserSession> {
    this.reapIdle();
    if (this.sessions.size >= this.config.browser.maxSessions) {
      throw new AgentError("browser_error", `Session cap reached (${this.config.browser.maxSessions}). Close a session first.`);
    }
    const session = await this.provider.createSession(this.config);
    this.sessions.set(session.id, session);
    logger.info("session created", { sessionId: session.id, live: this.sessions.size });
    return session;
  }

  get(id: string): BrowserSession {
    const s = this.sessions.get(id);
    if (!s) throw new AgentError("bad_request", `No such session "${id}". Open one with browser_navigate.`);
    return s;
  }

  /** Get an existing session or create one if id is omitted. */
  async getOrCreate(id?: string): Promise<BrowserSession> {
    if (id) return this.get(id);
    return this.createSession();
  }

  async close(id: string): Promise<void> {
    const s = this.sessions.get(id);
    if (!s) return;
    await s.close();
    this.sessions.delete(id);
    logger.info("session closed", { sessionId: id, live: this.sessions.size });
  }

  list(): { id: string; idleMs: number }[] {
    const now = Date.now();
    return [...this.sessions.values()].map((s) => ({ id: s.id, idleMs: now - s.lastActiveAt() }));
  }

  private reapIdle() {
    const now = Date.now();
    for (const [id, s] of this.sessions) {
      if (now - s.lastActiveAt() > this.config.browser.sessionIdleMs) {
        logger.info("reaping idle session", { sessionId: id });
        void this.close(id);
      }
    }
  }

  private startGc() {
    this.gcTimer = setInterval(() => this.reapIdle(), 60_000);
    this.gcTimer.unref?.();
  }

  async shutdown(): Promise<void> {
    if (this.gcTimer) clearInterval(this.gcTimer);
    for (const id of [...this.sessions.keys()]) await this.close(id);
    for (const p of this.providers.values()) await p.shutdown().catch(() => {});
  }
}
