import { ConfigSchema, type Config } from "../../src/config/schema.js";
import { AgentContext } from "../../src/context.js";

/**
 * Build a test AgentContext. Defaults to the deterministic mock model and a
 * permissive policy (robots off, no allow-list) so tests are hermetic and fast.
 * Override any slice via `overrides`.
 */
export function testConfig(overrides: Partial<Config> = {}): Config {
  const base = ConfigSchema.parse({
    models: { registry: [{ id: "mock", provider: "mock", model: "mock", supportsVision: true }], fallback: ["mock"] },
    browser: { headless: true, maxSessions: 4 },
    policy: { respectRobotsTxt: false, perHostRpm: 1000, requireAuthorizationFlag: true },
    secrets: { providers: ["env"], allowAutofill: false },
  });
  return { ...base, ...overrides };
}

export function makeContext(overrides: Partial<Config> = {}): AgentContext {
  return new AgentContext(testConfig(overrides));
}
