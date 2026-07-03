import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeContext } from "../fixtures/context.js";
import { startFixtureSite, type FixtureSite } from "../fixtures/site.js";
import { runAgentTask } from "../../src/orchestration/agent.js";
import type { AgentContext } from "../../src/context.js";

describe("intelligence & ability upgrades", () => {
  let site: FixtureSite;
  let ctx: AgentContext;

  beforeAll(async () => {
    site = await startFixtureSite();
    ctx = makeContext();
  });
  afterAll(async () => {
    await ctx.shutdown();
    await site.close();
  });

  it("structured extraction returns validated object via forced tool call", async () => {
    const session = await ctx.browser.createSession();
    await session.goto(site.url("/data"));
    const result = await ctx.scraping.get("llm").extract({ session, instruction: "Get the product", router: ctx.models });
    expect(result.data).toEqual({ title: "Widget", price: 42 });
    expect((result.meta as { modelId?: string }).modelId).toBeDefined();
    await ctx.browser.close(session.id);
  });

  it("detects a reCAPTCHA challenge with type and sitekey", async () => {
    const session = await ctx.browser.createSession();
    await session.goto(site.url("/captcha"));
    const info = await session.challengeInfo();
    expect(info.present).toBe(true);
    expect(info.type).toBe("recaptcha_v2");
    expect(info.sitekey).toBe("6LtestSITEKEY_abc123");
    await ctx.browser.close(session.id);
  });

  it("escalates DOM->vision when the target cannot be matched deterministically", async () => {
    const session = await ctx.browser.createSession();
    await session.goto(site.url("/"));
    // No element matches this; DOM fails, escalation runs the vision strategy
    // (mock returns no ref), so the failure detail records that vision was tried.
    const res = await ctx.interaction.execute("dom", { session, action: "click", target: "the nonexistent quantum widget", router: ctx.models });
    expect(res.ok).toBe(false);
    expect(res.detail).toContain("vision");
    await ctx.browser.close(session.id);
  });

  it("persists and restores a session profile (storageState)", async () => {
    const s1 = await ctx.browser.createSession("test-profile");
    await s1.goto(site.url("/"));
    const saved = await ctx.browser.saveProfile(s1.id, "test-profile");
    expect(saved).toBe("test-profile");
    await ctx.browser.close(s1.id);
    // Reopening the profile should succeed (state file exists and is loaded).
    const s2 = await ctx.browser.createSession("test-profile");
    expect(s2.profile).toBe("test-profile");
    await ctx.browser.close(s2.id);
  });

  it("halts a run when the token budget is exceeded", async () => {
    const ctx2 = makeContext({
      orchestration: { maxSteps: 50, maxSubAgents: 0, subAgentConcurrency: 1, runBudgetMs: 60_000, maxTokens: 10 },
    } as never);
    try {
      const result = await runAgentTask(ctx2, { goal: `[[mock:call observe]]`, url: site.url("/") });
      expect(result.success).toBe(false);
      expect(result.summary.toLowerCase()).toContain("token budget");
    } finally {
      await ctx2.shutdown();
    }
  });
});
