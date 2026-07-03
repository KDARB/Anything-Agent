import type { AgentContext } from "../context.js";
import type { ChatMessage, ToolDef, ToolCall } from "../models/types.js";
import type { ModelRole } from "../config/schema.js";
import { RunBudget } from "./budget.js";
import { AgentError, toAgentError } from "../util/errors.js";
import { logger } from "../util/logger.js";

export interface AgentRunOptions {
  goal: string;
  url?: string;
  sessionId?: string;
  /** Asserts the operator is authorized for sensitive actions on the target. */
  authorized?: boolean;
  /** Extra guidance appended to the system prompt. */
  guidance?: string;
  /** Preferred model role for the driving loop. Default: "actor". */
  role?: ModelRole;
  /** Depth in the sub-agent tree (0 = root). */
  depth?: number;
  /** Shared budget; created for root runs. */
  budget?: RunBudget;
}

export interface AgentRunResult {
  success: boolean;
  summary: string;
  data?: unknown;
  sessionId?: string;
  steps: number;
  budget: ReturnType<RunBudget["snapshot"]>;
  transcript: { role: string; text: string }[];
}

/**
 * Runs one agentic task to completion: an LLM (the `actor`/`planner` model)
 * drives the browser through a tool-use loop until it calls `finish` or a
 * budget cap trips. Sub-agents are spawned via the `spawn_subagents` tool and
 * share this run's budget.
 */
export async function runAgentTask(ctx: AgentContext, opts: AgentRunOptions): Promise<AgentRunResult> {
  const depth = opts.depth ?? 0;
  const budget =
    opts.budget ??
    new RunBudget(ctx.config.orchestration.maxSteps, ctx.config.orchestration.maxSubAgents, ctx.config.orchestration.runBudgetMs, Date.now());

  const state: RunState = { sessionId: opts.sessionId, authorized: opts.authorized, finished: undefined };
  const { defs, execute } = buildAgentTools(ctx, state, budget, depth);

  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt(ctx, opts, depth) },
    { role: "user", content: opts.url ? `${opts.goal}\n\nStart at: ${opts.url}` : opts.goal },
  ];
  const transcript: { role: string; text: string }[] = [];

  try {
    while (!state.finished) {
      budget.tickStep();
      const res = await ctx.models.complete(
        { role: opts.role ?? "actor", needsTools: true },
        { messages, tools: defs, toolChoice: "auto", temperature: 0 },
      );
      if (res.text) transcript.push({ role: "assistant", text: res.text });

      if (res.toolCalls.length === 0) {
        // Model answered in prose without finishing — treat as completion.
        state.finished = { success: true, summary: res.text || "(no summary)", data: undefined };
        break;
      }

      messages.push({ role: "assistant", content: res.text || undefined, toolCalls: res.toolCalls });
      for (const call of res.toolCalls) {
        const out = await runTool(execute, call);
        transcript.push({ role: "tool", text: `${call.name} -> ${out.slice(0, 500)}` });
        messages.push({ role: "tool", toolCallId: call.id, content: out });
        if (state.finished) break;
      }
    }
  } catch (e) {
    // Budget/limit exhaustion ends the run gracefully as a failure rather than
    // throwing, so the caller always gets a structured result + transcript.
    const err = toAgentError(e);
    if (err.code === "agent_step_limit" || err.code === "timeout") {
      state.finished = { success: false, summary: `run halted: ${err.message}`, data: undefined };
    } else {
      throw err;
    }
  }

  const fin = state.finished ?? { success: false, summary: "run ended without finishing", data: undefined };
  return {
    success: fin.success,
    summary: fin.summary,
    data: fin.data,
    sessionId: state.sessionId,
    steps: budget.snapshot().steps,
    budget: budget.snapshot(),
    transcript,
  };
}

interface RunState {
  sessionId?: string;
  authorized?: boolean;
  finished?: { success: boolean; summary: string; data?: unknown };
}

async function runTool(execute: (name: string, args: Record<string, unknown>) => Promise<string>, call: ToolCall): Promise<string> {
  try {
    return await execute(call.name, call.arguments);
  } catch (e) {
    const err = toAgentError(e);
    logger.warn("tool error", { tool: call.name, code: err.code, message: err.message });
    return JSON.stringify({ error: err.code, message: err.message, retryable: err.retryable });
  }
}

function systemPrompt(ctx: AgentContext, opts: AgentRunOptions, depth: number): string {
  return [
    `You are Anything-Agent, an autonomous web agent. You accomplish the user's goal by driving a real browser through the provided tools.`,
    `Work in small steps: observe the page, decide the single best next action, act, then observe again.`,
    `Prefer 'extract' for reading content and 'act' for interacting. Use 'observe' to list actionable elements (each has a ref like "e5").`,
    `If a captcha/challenge is detected, call 'solve_captcha'.`,
    `To fill credentials, pass a secret reference (e.g. "op://Vault/Item/password") to 'act' — never type raw secrets.`,
    depth < 1 && ctx.config.orchestration.maxSubAgents > 0
      ? `For broad or parallelizable work, decompose it and call 'spawn_subagents' with independent sub-goals.`
      : `You are a sub-agent: focus only on your assigned sub-goal. Do not spawn further sub-agents.`,
    `When the goal is achieved (or provably impossible), call 'finish' with a concise summary and any structured data.`,
    opts.guidance ? `\nAdditional guidance:\n${opts.guidance}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Builds the tool surface the driving model sees, plus an executor that maps
 * tool calls onto the AgentContext (browser/scraping/interaction/secrets/
 * solvers/policy). This is the bridge between "LLM decides" and "system acts".
 */
function buildAgentTools(ctx: AgentContext, state: RunState, budget: RunBudget, depth: number) {
  const canSpawn = depth < 1 && ctx.config.orchestration.maxSubAgents > 0;

  const defs: ToolDef[] = [
    {
      name: "navigate",
      description: "Open a URL in the browser session (creates one if needed). Returns page state.",
      parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
    },
    {
      name: "observe",
      description: "Return the current page: url, title, actionable elements (ref/role/name), and whether a challenge is present.",
      parameters: { type: "object", properties: {} },
    },
    {
      name: "extract",
      description: "Extract content/structured data from the current page.",
      parameters: {
        type: "object",
        properties: {
          strategy: { type: "string", description: "Scraping strategy: raw|readability|a11y|llm. Defaults to config." },
          instruction: { type: "string", description: "What to extract (for llm strategy)." },
          schema: { type: "object", description: "Optional JSON Schema for structured output." },
        },
      },
    },
    {
      name: "act",
      description: "Interact with the page: click/type/select/scroll. Use 'target' with an element ref or natural-language description.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["click", "type", "select", "scroll"] },
          target: { type: "string" },
          text: { type: "string", description: "Text to type (for action=type)." },
          secretRef: { type: "string", description: "Secret reference to fill instead of raw text (e.g. op://Vault/Item/field)." },
          value: { type: "string", description: "Option value (for action=select)." },
          direction: { type: "string", enum: ["up", "down"] },
          submit: { type: "boolean", description: "Press Enter after typing." },
          strategy: { type: "string", description: "Interaction strategy: dom|vision. Defaults to config." },
        },
        required: ["action"],
      },
    },
    {
      name: "solve_captcha",
      description: "Attempt to clear a detected captcha/challenge via the configured solver chain (human-in-the-loop by default).",
      parameters: { type: "object", properties: {} },
    },
    {
      name: "finish",
      description: "End the task. Provide a concise summary and optional structured data result.",
      parameters: {
        type: "object",
        properties: { success: { type: "boolean" }, summary: { type: "string" }, data: {} },
        required: ["summary"],
      },
    },
  ];

  if (canSpawn) {
    defs.push({
      name: "spawn_subagents",
      description: "Delegate independent sub-goals to parallel sub-agents. Returns each sub-agent's summary/data.",
      parameters: {
        type: "object",
        properties: {
          tasks: {
            type: "array",
            items: { type: "object", properties: { goal: { type: "string" }, url: { type: "string" } }, required: ["goal"] },
          },
        },
        required: ["tasks"],
      },
    });
  }

  async function session() {
    const s = await ctx.browser.getOrCreate(state.sessionId);
    state.sessionId = s.id;
    return s;
  }

  async function execute(name: string, args: Record<string, unknown>): Promise<string> {
    switch (name) {
      case "navigate": {
        const url = String(args.url ?? "");
        await ctx.policy.checkNavigation(url);
        const s = await session();
        const st = await s.goto(url);
        return JSON.stringify({ url: st.url, title: st.title, elementCount: st.elements.length, challengeDetected: st.challengeDetected });
      }
      case "observe": {
        const s = await session();
        const st = await s.state();
        return JSON.stringify({
          url: st.url,
          title: st.title,
          challengeDetected: st.challengeDetected,
          elements: st.elements.map((e) => ({ ref: e.ref, role: e.role, name: e.name, editable: e.editable })),
        });
      }
      case "extract": {
        const s = await session();
        const strategyName = (args.strategy as string) ?? ctx.config.strategies.scraping;
        const strategy = ctx.scraping.get(strategyName);
        const result = await strategy.extract({ session: s, instruction: args.instruction as string, schema: args.schema as Record<string, unknown>, router: ctx.models });
        const content = result.content.length > 8000 ? result.content.slice(0, 8000) + "\n…(truncated)" : result.content;
        return JSON.stringify({ strategy: result.strategy, content, data: result.data });
      }
      case "act": {
        const s = await session();
        const strategyName = (args.strategy as string) ?? ctx.config.strategies.interaction;
        const action = args.action as "click" | "type" | "select" | "scroll";
        let text = args.text as string | undefined;
        let secret = false;
        if (args.secretRef) {
          ctx.policy.assertAuthorized("credential-autofill", state.authorized);
          if (!ctx.config.secrets.allowAutofill) throw new AgentError("policy_denied", "Secret autofill is disabled. Set secrets.allowAutofill=true to enable.");
          text = await ctx.secrets.resolve(String(args.secretRef));
          secret = true;
        }
        const result = await ctx.interaction.execute(strategyName, {
          session: s,
          action,
          target: args.target as string,
          text,
          value: args.value as string,
          direction: args.direction as "up" | "down",
          submit: Boolean(args.submit),
          secret,
          router: ctx.models,
        });
        return JSON.stringify({ ok: result.ok, detail: result.detail, ref: result.ref, url: result.url });
      }
      case "solve_captcha": {
        ctx.policy.assertAuthorized("captcha-solve", state.authorized);
        const s = await session();
        const result = await ctx.solvers.solve(s);
        return JSON.stringify(result);
      }
      case "spawn_subagents": {
        if (!canSpawn) throw new AgentError("bad_request", "Sub-agents are not permitted at this depth.");
        const tasks = (args.tasks as { goal: string; url?: string }[]) ?? [];
        if (tasks.length === 0) throw new AgentError("bad_request", "spawn_subagents requires at least one task");
        budget.reserveSubAgents(tasks.length);
        const results = await runSubAgents(ctx, tasks, { authorized: state.authorized, depth: depth + 1, budget });
        return JSON.stringify(results);
      }
      case "finish": {
        state.finished = { success: (args.success as boolean) ?? true, summary: String(args.summary ?? ""), data: args.data };
        return JSON.stringify({ acknowledged: true });
      }
      default:
        throw new AgentError("bad_request", `Unknown tool "${name}"`);
    }
  }

  return { defs, execute };
}

/**
 * Runs sub-agents with bounded concurrency. Each gets its own browser session
 * (isolated), and all share the parent budget so the whole tree stays capped.
 */
async function runSubAgents(
  ctx: AgentContext,
  tasks: { goal: string; url?: string }[],
  common: { authorized?: boolean; depth: number; budget: RunBudget },
): Promise<{ goal: string; success: boolean; summary: string; data?: unknown }[]> {
  const concurrency = ctx.config.orchestration.subAgentConcurrency;
  const results: { goal: string; success: boolean; summary: string; data?: unknown }[] = new Array(tasks.length);
  let cursor = 0;

  async function worker() {
    while (cursor < tasks.length) {
      const i = cursor++;
      const task = tasks[i]!;
      common.budget.checkTime();
      logger.info("sub-agent start", { depth: common.depth, goal: task.goal.slice(0, 80) });
      try {
        const r = await runAgentTask(ctx, { goal: task.goal, url: task.url, authorized: common.authorized, depth: common.depth, budget: common.budget });
        results[i] = { goal: task.goal, success: r.success, summary: r.summary, data: r.data };
      } catch (e) {
        const err = toAgentError(e);
        results[i] = { goal: task.goal, success: false, summary: `sub-agent failed: ${err.code} ${err.message}` };
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker()));
  return results;
}
