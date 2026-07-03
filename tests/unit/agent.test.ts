import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeContext } from "../fixtures/context.js";
import { startFixtureSite, type FixtureSite } from "../fixtures/site.js";
import { runAgentTask } from "../../src/orchestration/agent.js";
import type { AgentContext } from "../../src/context.js";

describe("agent orchestration loop", () => {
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

  it("drives navigate -> extract -> finish via scripted mock", async () => {
    const goal = `[[mock:script navigate {"url":"${site.url("/article")}"} ;; extract {"strategy":"readability"} ;; finish {"summary":"read the article","success":true}]]`;
    const result = await runAgentTask(ctx, { goal });
    expect(result.success).toBe(true);
    expect(result.summary).toContain("read the article");
    // navigate, extract, finish = 3 steps
    expect(result.steps).toBe(3);
    expect(result.sessionId).toBeDefined();
  });

  it("performs a scripted login flow", async () => {
    const goal = [
      `[[mock:script navigate {"url":"${site.url("/login")}"}`,
      `act {"action":"type","target":"Username","text":"alice"}`,
      `act {"action":"type","target":"Password","text":"pw","submit":true}`,
      `observe`,
      `finish {"summary":"logged in","success":true}]]`,
    ].join(" ;; ");
    const result = await runAgentTask(ctx, { goal });
    expect(result.success).toBe(true);
  });

  it("stops at the step limit instead of looping forever", async () => {
    const ctx2 = makeContext({
      // tiny step budget; the plain [[mock:call observe]] directive repeats each step
      orchestration: { maxSteps: 3, maxSubAgents: 0, subAgentConcurrency: 1, runBudgetMs: 60_000 },
    } as any);
    try {
      await ctx2.browser.createSession();
      const result = await runAgentTask(ctx2, { goal: `[[mock:call observe]]`, url: site.url("/") });
      expect(result.success).toBe(false);
      expect(result.steps).toBeLessThanOrEqual(3);
    } finally {
      await ctx2.shutdown();
    }
  });
});
