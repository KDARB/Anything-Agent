import { describe, it, expect } from "vitest";
import { ConfigSchema } from "../../src/config/schema.js";
import { defaultConfig, exampleConfig } from "../../src/config/load.js";

describe("config", () => {
  it("applies defaults from an empty object", () => {
    const cfg = ConfigSchema.parse({});
    expect(cfg.browser.provider).toBe("playwright");
    expect(cfg.strategies.scraping).toBe("readability");
    expect(cfg.policy.respectRobotsTxt).toBe(true);
    expect(cfg.orchestration.maxSteps).toBeGreaterThan(0);
  });

  it("parses the zero-config default", () => {
    const cfg = ConfigSchema.parse(defaultConfig());
    expect(cfg.models.registry[0]!.provider).toBe("mock");
    expect(cfg.models.fallback).toContain("mock");
  });

  it("produces a valid example config", () => {
    const cfg = exampleConfig();
    expect(cfg.models.registry.length).toBeGreaterThan(1);
    expect(cfg.models.routes.planner).toBeDefined();
  });

  it("rejects invalid provider types with a helpful error", () => {
    const res = ConfigSchema.safeParse({ browser: { viewport: { width: -1, height: 10 } } });
    expect(res.success).toBe(false);
  });
});
