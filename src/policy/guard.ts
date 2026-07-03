import type { Config } from "../config/schema.js";
import { AgentError } from "../util/errors.js";
import { RateLimiter } from "./rateLimiter.js";
import { RobotsChecker } from "./robots.js";
import { logger } from "../util/logger.js";

/** Simple glob matcher for host allow/deny lists (supports `*`). */
function hostMatches(pattern: string, host: string): boolean {
  const re = new RegExp("^" + pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$", "i");
  return re.test(host);
}

/**
 * PolicyGuard is the single chokepoint every navigation passes through. It
 * enforces host allow/deny lists, robots.txt, and per-host rate limits, and
 * gates sensitive capabilities behind an explicit authorization assertion.
 *
 * This is where "responsible use" is mechanically enforced rather than merely
 * documented.
 */
export class PolicyGuard {
  private limiter: RateLimiter;
  private robots: RobotsChecker;

  constructor(private config: Config) {
    this.limiter = new RateLimiter(config.policy.perHostRpm);
    this.robots = new RobotsChecker(config.policy.userAgent);
  }

  /** Assert a sensitive capability (autofill/captcha/stealth) is authorized. */
  assertAuthorized(capability: string, authorized: boolean | undefined) {
    if (this.config.policy.requireAuthorizationFlag && !authorized) {
      throw new AgentError(
        "policy_denied",
        `Capability "${capability}" requires an explicit authorized:true assertion (you confirm you have permission for the target). ` +
          `Set policy.requireAuthorizationFlag=false to disable this gate.`,
      );
    }
  }

  async checkNavigation(url: string): Promise<void> {
    let host: string;
    try {
      host = new URL(url).host;
    } catch {
      throw new AgentError("bad_request", `Invalid URL: ${url}`);
    }

    const { allowHosts, denyHosts } = this.config.policy;
    if (denyHosts.some((p) => hostMatches(p, host))) {
      throw new AgentError("policy_denied", `Host ${host} is on the deny list`);
    }
    if (allowHosts.length > 0 && !allowHosts.some((p) => hostMatches(p, host))) {
      throw new AgentError("policy_denied", `Host ${host} is not on the allow list`);
    }

    if (this.config.policy.respectRobotsTxt) {
      const { allowed, reason } = await this.robots.isAllowed(url);
      if (!allowed) throw new AgentError("navigation_blocked", `Blocked by robots.txt: ${url} (${reason})`);
    }

    const waitMs = this.limiter.msUntilAllowed(host);
    if (waitMs > 0) {
      if (waitMs > 10_000) {
        throw new AgentError("rate_limited", `Rate limit for ${host}: retry in ${Math.ceil(waitMs / 1000)}s`, { retryable: true, details: { waitMs } });
      }
      logger.debug("rate limiting: waiting", { host, waitMs });
      await new Promise((r) => setTimeout(r, waitMs));
    }
    this.limiter.record(host);
  }
}
