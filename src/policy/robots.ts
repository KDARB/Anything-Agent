import { logger } from "../util/logger.js";

/**
 * Minimal robots.txt fetch + evaluate with a short-lived cache. Not a full
 * spec implementation, but honors the common Disallow/Allow directives for the
 * configured user agent (and `*`). Fails open on fetch errors (treats as
 * allowed) but logs, so a transient robots fetch failure doesn't hard-block.
 */
interface RobotsRules {
  disallow: string[];
  allow: string[];
}

export class RobotsChecker {
  private cache = new Map<string, { rules: RobotsRules; fetchedAt: number }>();
  private ttlMs = 3_600_000;

  constructor(private userAgent: string) {}

  async isAllowed(url: string): Promise<{ allowed: boolean; reason?: string }> {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return { allowed: false, reason: "invalid url" };
    }
    const origin = u.origin;
    let entry = this.cache.get(origin);
    if (!entry || Date.now() - entry.fetchedAt > this.ttlMs) {
      const rules = await this.fetchRules(origin);
      entry = { rules, fetchedAt: Date.now() };
      this.cache.set(origin, entry);
    }
    const path = u.pathname + u.search;
    return this.evaluate(entry.rules, path);
  }

  private evaluate(rules: RobotsRules, path: string): { allowed: boolean; reason?: string } {
    const longestMatch = (patterns: string[]): number => {
      let best = -1;
      for (const p of patterns) {
        if (p === "") continue;
        if (matchRule(p, path)) best = Math.max(best, p.length);
      }
      return best;
    };
    const dis = longestMatch(rules.disallow);
    const alw = longestMatch(rules.allow);
    if (dis === -1) return { allowed: true };
    if (alw >= dis) return { allowed: true };
    return { allowed: false, reason: "disallowed by robots.txt" };
  }

  private async fetchRules(origin: string): Promise<RobotsRules> {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(`${origin}/robots.txt`, { signal: controller.signal, headers: { "user-agent": this.userAgent } });
      clearTimeout(timer);
      if (!res.ok) return { disallow: [], allow: [] };
      return parseRobots(await res.text(), this.userAgent);
    } catch (e) {
      logger.debug("robots fetch failed, allowing", { origin, error: (e as Error).message });
      return { disallow: [], allow: [] };
    }
  }
}

function parseRobots(text: string, userAgent: string): RobotsRules {
  const uaToken = userAgent.split("/")[0]?.toLowerCase() ?? "";
  const lines = text.split(/\r?\n/).map((l) => l.replace(/#.*$/, "").trim());
  const groups: { agents: string[]; rules: RobotsRules }[] = [];
  let current: { agents: string[]; rules: RobotsRules } | undefined;
  let expectingAgent = false;

  for (const line of lines) {
    if (!line) continue;
    const [rawKey, ...rest] = line.split(":");
    const key = rawKey?.trim().toLowerCase();
    const value = rest.join(":").trim();
    if (key === "user-agent") {
      if (!expectingAgent || !current) {
        current = { agents: [], rules: { disallow: [], allow: [] } };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      expectingAgent = true;
    } else if (key === "disallow" && current) {
      current.rules.disallow.push(value);
      expectingAgent = false;
    } else if (key === "allow" && current) {
      current.rules.allow.push(value);
      expectingAgent = false;
    } else {
      expectingAgent = false;
    }
  }

  const specific = groups.find((g) => g.agents.some((a) => a !== "*" && (uaToken.includes(a) || a.includes(uaToken))));
  const wildcard = groups.find((g) => g.agents.includes("*"));
  return (specific ?? wildcard)?.rules ?? { disallow: [], allow: [] };
}

function matchRule(pattern: string, path: string): boolean {
  // Support the common `*` wildcard and `$` end-anchor.
  const anchored = pattern.endsWith("$");
  const core = anchored ? pattern.slice(0, -1) : pattern;
  const regex = new RegExp("^" + core.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + (anchored ? "$" : ""));
  return regex.test(path);
}
