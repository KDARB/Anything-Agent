/**
 * AI-driven test runner.
 *
 * Two modes, auto-selected:
 *   • MOCK (default, no keys): drives each scenario with its scripted tool
 *     sequence and checks the run completes successfully. Fast, hermetic, CI-safe.
 *   • LIVE (when ANTHROPIC_API_KEY / OPENAI_API_KEY is set): lets a real model
 *     drive the agent from the natural-language goal, then uses an LLM judge to
 *     grade the result against the scenario rubric. This is the loop that lets
 *     AI agents test the whole system end-to-end during development.
 *
 * Run: `npm run test:ai`  (add ANYTHING_AGENT_LIVE=1 + an API key for LIVE mode)
 */
import { ConfigSchema } from "../../src/config/schema.js";
import { AgentContext } from "../../src/context.js";
import { runAgentTask } from "../../src/orchestration/agent.js";
import { startFixtureSite } from "../fixtures/site.js";
import { SCENARIOS, type Scenario } from "./scenarios.js";
import { exampleConfig } from "../../src/config/load.js";

const LIVE = process.env.ANYTHING_AGENT_LIVE === "1" && (!!process.env.ANTHROPIC_API_KEY || !!process.env.OPENAI_API_KEY);

function mockContext() {
  return new AgentContext(
    ConfigSchema.parse({
      models: { registry: [{ id: "mock", provider: "mock", model: "mock", supportsVision: true }], fallback: ["mock"] },
      policy: { respectRobotsTxt: false, perHostRpm: 1000, requireAuthorizationFlag: false },
      orchestration: { maxSteps: 12, maxSubAgents: 0, subAgentConcurrency: 1, runBudgetMs: 60_000 },
    }),
  );
}

function liveContext() {
  // Reuse the shipped example config (Anthropic + OpenAI with role routing).
  return new AgentContext({ ...exampleConfig(), policy: { ...exampleConfig().policy, respectRobotsTxt: false, requireAuthorizationFlag: false } });
}

async function judge(ctx: AgentContext, rubric: string, summary: string): Promise<{ pass: boolean; reason: string }> {
  const res = await ctx.models.complete(
    { role: "cheap", needsTools: false },
    {
      toolChoice: "none",
      temperature: 0,
      messages: [
        { role: "system", content: "You grade an agent's result against a rubric. Respond ONLY with JSON: {\"pass\": boolean, \"reason\": string}." },
        { role: "user", content: `Rubric:\n${rubric}\n\nAgent result:\n${summary}` },
      ],
    },
  );
  try {
    const m = res.text.match(/\{[\s\S]*\}/);
    return m ? JSON.parse(m[0]) : { pass: false, reason: "unparseable judge output" };
  } catch {
    return { pass: false, reason: "judge parse error" };
  }
}

async function runScenario(ctx: AgentContext, scenario: Scenario, base: string): Promise<{ id: string; pass: boolean; reason: string }> {
  if (LIVE) {
    const result = await runAgentTask(ctx, { goal: scenario.goal.replace(/\{\{BASE\}\}/g, base), url: base + (scenario.startPath ?? "/"), authorized: true });
    const graded = await judge(ctx, scenario.rubric, result.summary);
    return { id: scenario.id, pass: graded.pass, reason: graded.reason };
  }
  const goal = `[[mock:script ${scenario.mockScript.replace(/\{\{BASE\}\}/g, base)}]]`;
  const result = await runAgentTask(ctx, { goal, authorized: true });
  return { id: scenario.id, pass: result.success, reason: result.summary };
}

async function main() {
  const site = await startFixtureSite();
  const base = site.url("").replace(/\/$/, "");
  const ctx = LIVE ? liveContext() : mockContext();
  process.stderr.write(`AI test runner: mode=${LIVE ? "LIVE" : "MOCK"}, scenarios=${SCENARIOS.length}\n`);

  const results = [];
  for (const s of SCENARIOS) {
    try {
      results.push(await runScenario(ctx, s, base));
    } catch (e) {
      results.push({ id: s.id, pass: false, reason: `error: ${(e as Error).message}` });
    }
  }

  await ctx.shutdown();
  await site.close();

  let failed = 0;
  for (const r of results) {
    if (!r.pass) failed++;
    process.stdout.write(`${r.pass ? "PASS" : "FAIL"}  ${r.id}  — ${r.reason.slice(0, 140)}\n`);
  }
  process.stdout.write(`\n${results.length - failed}/${results.length} scenarios passed\n`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => {
  process.stderr.write(String(e?.stack ?? e) + "\n");
  process.exit(1);
});
