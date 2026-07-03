import { describe, it, expect } from "vitest";
import { ConfigSchema } from "../../src/config/schema.js";
import { PolicyGuard } from "../../src/policy/guard.js";
import { RateLimiter } from "../../src/policy/rateLimiter.js";
import { isAgentError } from "../../src/util/errors.js";
import { startFixtureSite, type FixtureSite } from "../fixtures/site.js";

describe("RateLimiter", () => {
  it("allows up to the limit then reports a wait", () => {
    const rl = new RateLimiter(2);
    expect(rl.msUntilAllowed("h")).toBe(0);
    rl.record("h");
    rl.record("h");
    expect(rl.msUntilAllowed("h")).toBeGreaterThan(0);
  });
});

describe("PolicyGuard", () => {
  it("enforces the authorization flag", () => {
    const guard = new PolicyGuard(ConfigSchema.parse({ policy: { requireAuthorizationFlag: true } }));
    expect(() => guard.assertAuthorized("captcha", undefined)).toThrow();
    expect(() => guard.assertAuthorized("captcha", true)).not.toThrow();
  });

  it("denies hosts on the deny list", async () => {
    const guard = new PolicyGuard(ConfigSchema.parse({ policy: { respectRobotsTxt: false, denyHosts: ["*.evil.com"] } }));
    await expect(guard.checkNavigation("http://x.evil.com/")).rejects.toSatisfy((e) => isAgentError(e) && e.code === "policy_denied");
  });

  it("blocks paths disallowed by robots.txt", async () => {
    let site: FixtureSite | undefined;
    site = await startFixtureSite();
    try {
      const guard = new PolicyGuard(ConfigSchema.parse({ policy: { respectRobotsTxt: true, perHostRpm: 1000 } }));
      await expect(guard.checkNavigation(site.url("/private"))).rejects.toSatisfy((e) => isAgentError(e) && e.code === "navigation_blocked");
      await guard.checkNavigation(site.url("/article")); // allowed
    } finally {
      await site?.close();
    }
  });
});
