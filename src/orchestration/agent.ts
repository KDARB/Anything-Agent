import { randomUUID } from "node:crypto";
import type { AgentContext } from "../context.js";
import type { ChatMessage, ToolDef, ToolCall } from "../models/types.js";
import type { ModelRole } from "../config/schema.js";
import { RunBudget } from "./budget.js";
import { AgentError, toAgentError } from "../util/errors.js";
import { logger } from "../util/logger.js";

/** A single observable step, emitted live for progress/tracing. */
export interface AgentStepEvent {
  runId: string;
  depth: number;
  step: number;
  kind: "assistant" | "tool" | "finish";
  text: string;
}

export interface AgentRunOptions {
  goal: string;
  url?: string;
  sessionId?: string;
  /** Named session profile to open with (restores saved auth/cookies). */
  profile?: string;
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
  /** Correlation id for tracing; generated for root runs, inherited by sub-agents. */
  runId?: string;
  /** Live step callback (progress notifications / streaming). Root run only. */
  onStep?: (event: AgentStepEvent) => void | Promise<void>;
}

export interface AgentRunResult {
  success: boolean;
  summary: string;
  data?: unknown;
  sessionId?: string;
  runId: string;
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
  const runId = opts.runId ?? randomUUID();
  const log = logger.child({ runId, depth });
  const budget =
    opts.budget ??
    new RunBudget(
      ctx.config.orchestration.maxSteps,
      ctx.config.orchestration.maxSubAgents,
      ctx.config.orchestration.runBudgetMs,
      Date.now(),
      ctx.config.orchestration.maxTokens,
    );

  const state: RunState = { sessionId: opts.sessionId, profile: opts.profile, authorized: opts.authorized, signatures: [], finished: undefined };
  const { defs, execute } = buildAgentTools(ctx, state, budget, depth, runId, log);

  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt(ctx, opts, depth) },
    { role: "user", content: opts.url ? `${opts.goal}\n\nStart at: ${opts.url}` : opts.goal },
  ];
  const transcript: { role: string; text: string }[] = [];
  const emit = async (kind: AgentStepEvent["kind"], text: string) => {
    if (!opts.onStep) return;
    try {
      await opts.onStep({ runId, depth, step: budget.snapshot().steps, kind, text });
    } catch (e) {
      log.warn("onStep callback threw", { error: (e as Error).message });
    }
  };

  log.info("agent run start", { goal: opts.goal.slice(0, 120), profile: opts.profile });

  // Explicit up-front plan (root runs only): a cheap planning pass that gives
  // the actor an ordered strategy to execute against, improving multi-step
  // reliability and giving a readable trace of intent.
  if (depth === 0 && ctx.config.orchestration.maxSteps > 2) {
    const plan = await makePlan(ctx, opts, budget, log);
    if (plan) {
      messages.push({ role: "assistant", content: `Plan:\n${plan}` });
      transcript.push({ role: "plan", text: plan });
      await emit("assistant", `Plan:\n${plan}`);
    }
  }

  try {
    while (!state.finished) {
      budget.tickStep();
      const res = await ctx.models.complete(
        { role: opts.role ?? "actor", needsTools: true },
        { messages, tools: defs, toolChoice: "auto", temperature: 0 },
      );
      budget.addTokens(res.usage.inputTokens + res.usage.outputTokens);
      if (res.text) {
        transcript.push({ role: "assistant", text: res.text });
        await emit("assistant", res.text);
      }

      if (res.toolCalls.length === 0) {
        // Model answered in prose without finishing — treat as completion.
        state.finished = { success: true, summary: res.text || "(no summary)", data: undefined };
        break;
      }

      messages.push({ role: "assistant", content: res.text || undefined, toolCalls: res.toolCalls });
      for (const call of res.toolCalls) {
        const out = await runTool(execute, call, log);
        transcript.push({ role: "tool", text: `${call.name} -> ${out.slice(0, 500)}` });
        await emit("tool", `${call.name} -> ${out.slice(0, 200)}`);
        messages.push({ role: "tool", toolCallId: call.id, content: out });
        if (state.finished) break;
      }

      // Stuck-detection: several actions with no page change ⇒ nudge a re-plan.
      if (!state.finished && isStuck(state)) {
        const sig = state.signatures[state.signatures.length - 1]!;
        state.lastNudgeSig = sig;
        log.info("stuck detected — injecting re-plan nudge", { sig });
        messages.push({
          role: "user",
          content:
            "You appear stuck: the page has not changed after several actions. Do not repeat the same action. Call `observe` to re-read the page, then try a different element, a different interaction strategy (e.g. strategy:\"vision\"), or a different approach. If the goal is genuinely unreachable, call `finish` with success=false and explain why.",
        });
        await emit("assistant", "[stuck-detection: re-plan nudge injected]");
      }

      // Memory compaction: keep context small on long runs.
      await maybeCompact(ctx, messages, log);
    }
  } catch (e) {
    // Budget/limit exhaustion ends the run gracefully as a failure rather than
    // throwing, so the caller always gets a structured result + transcript.
    const err = toAgentError(e);
    if (err.code === "agent_step_limit" || err.code === "timeout" || err.code === "budget_exhausted") {
      state.finished = { success: false, summary: `run halted: ${err.message}`, data: undefined };
    } else {
      throw err;
    }
  }

  const fin = state.finished ?? { success: false, summary: "run ended without finishing", data: undefined };
  await emit("finish", fin.summary);
  log.info("agent run end", { success: fin.success, steps: budget.snapshot().steps });
  return {
    success: fin.success,
    summary: fin.summary,
    data: fin.data,
    sessionId: state.sessionId,
    runId,
    steps: budget.snapshot().steps,
    budget: budget.snapshot(),
    transcript,
  };
}

interface RunState {
  sessionId?: string;
  profile?: string;
  authorized?: boolean;
  /** Rolling page "signatures" (url|title|elementCount) for stuck-detection. */
  signatures: string[];
  /** Last signature we already nudged on, to avoid repeat nudges. */
  lastNudgeSig?: string;
  finished?: { success: boolean; summary: string; data?: unknown };
}

/** Compact fingerprint of a page state; identical across steps ⇒ no progress. */
function pageSignature(s: { url: string; title: string; elements: unknown[] }): string {
  return `${s.url}|${s.title}|${s.elements.length}`;
}

function recordSignature(state: RunState, sig: string) {
  state.signatures.push(sig);
  if (state.signatures.length > 8) state.signatures.shift();
}

/**
 * True when the last `window` page signatures are identical — i.e. several
 * actions in a row changed nothing. That's the signal to stop repeating and
 * re-plan.
 */
function isStuck(state: RunState, window = 3): boolean {
  const sigs = state.signatures;
  if (sigs.length < window) return false;
  const last = sigs[sigs.length - 1]!;
  return sigs.slice(-window).every((s) => s === last) && state.lastNudgeSig !== last;
}

async function runTool(execute: (name: string, args: Record<string, unknown>) => Promise<string>, call: ToolCall, log: typeof logger): Promise<string> {
  try {
    return await execute(call.name, call.arguments);
  } catch (e) {
    const err = toAgentError(e);
    log.warn("tool error", { tool: call.name, code: err.code, message: err.message });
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
function buildAgentTools(ctx: AgentContext, state: RunState, budget: RunBudget, depth: number, runId: string, log: typeof logger) {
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
      name: "save_profile",
      description: "Persist the current session's cookies/localStorage to a named profile so future runs reuse this authenticated session (avoids repeated login challenges). Call after a successful login.",
      parameters: { type: "object", properties: { profile: { type: "string" } }, required: ["profile"] },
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
    const s = await ctx.browser.getOrCreate(state.sessionId, state.profile);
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
        recordSignature(state, pageSignature(st));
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
        const before = state.signatures[state.signatures.length - 1];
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
        // Give the model explicit before/after feedback so it can tell whether
        // the action actually did anything (drives stuck-detection + retries).
        const after = await s.state().catch(() => undefined);
        const afterSig = after ? pageSignature(after) : undefined;
        if (afterSig) recordSignature(state, afterSig);
        const changed = afterSig !== undefined && afterSig !== before;
        return JSON.stringify({
          ok: result.ok,
          detail: result.detail,
          ref: result.ref,
          pageChanged: changed,
          url: after?.url ?? result.url,
          challengeDetected: after?.challengeDetected,
        });
      }
      case "solve_captcha": {
        ctx.policy.assertAuthorized("captcha-solve", state.authorized);
        const s = await session();
        const result = await ctx.solvers.solve(s);
        return JSON.stringify(result);
      }
      case "save_profile": {
        const s = await session();
        state.profile = String(args.profile);
        const saved = await ctx.browser.saveProfile(s.id, state.profile);
        return JSON.stringify({ saved });
      }
      case "spawn_subagents": {
        if (!canSpawn) throw new AgentError("bad_request", "Sub-agents are not permitted at this depth.");
        const tasks = (args.tasks as { goal: string; url?: string }[]) ?? [];
        if (tasks.length === 0) throw new AgentError("bad_request", "spawn_subagents requires at least one task");
        budget.reserveSubAgents(tasks.length);
        const results = await runSubAgents(ctx, tasks, { authorized: state.authorized, depth: depth + 1, budget, runId, log });
        const synthesis = await synthesizeSubAgents(ctx, results, budget, log);
        return JSON.stringify({ results, synthesis });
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
  common: { authorized?: boolean; depth: number; budget: RunBudget; runId: string; log: typeof logger },
): Promise<{ goal: string; success: boolean; summary: string; data?: unknown }[]> {
  const concurrency = ctx.config.orchestration.subAgentConcurrency;
  const results: { goal: string; success: boolean; summary: string; data?: unknown }[] = new Array(tasks.length);
  let cursor = 0;

  async function worker() {
    while (cursor < tasks.length) {
      const i = cursor++;
      const task = tasks[i]!;
      common.budget.checkTime();
      common.log.info("sub-agent start", { depth: common.depth, goal: task.goal.slice(0, 80) });
      try {
        const r = await runAgentTask(ctx, { goal: task.goal, url: task.url, authorized: common.authorized, depth: common.depth, budget: common.budget, runId: common.runId });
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

/** Cheap planning pass: produce a short ordered plan for the actor to follow. */
async function makePlan(ctx: AgentContext, opts: AgentRunOptions, budget: RunBudget, log: typeof logger): Promise<string | undefined> {
  try {
    const res = await ctx.models.complete(
      { role: "planner", needsTools: false },
      {
        toolChoice: "none",
        temperature: 0,
        messages: [
          { role: "system", content: "You are a planning assistant for a web-browsing agent. Given a goal, output a short numbered plan (3-6 concise steps) of the browser actions needed. No prose before or after." },
          { role: "user", content: opts.url ? `Goal: ${opts.goal}\nStarting URL: ${opts.url}` : `Goal: ${opts.goal}` },
        ],
      },
    );
    budget.addTokens(res.usage.inputTokens + res.usage.outputTokens);
    const text = res.text.trim();
    return text.length > 0 ? text : undefined;
  } catch (e) {
    log.warn("planning pass failed (continuing without plan)", { error: (e as Error).message });
    return undefined;
  }
}

/** Merge sub-agent results into one concise synthesis for the parent. */
async function synthesizeSubAgents(
  ctx: AgentContext,
  results: { goal: string; success: boolean; summary: string; data?: unknown }[],
  budget: RunBudget,
  log: typeof logger,
): Promise<string | undefined> {
  if (results.length <= 1) return undefined;
  try {
    const digest = results.map((r, i) => `Sub-task ${i + 1} [${r.success ? "ok" : "failed"}]: ${r.goal}\nResult: ${r.summary}`).join("\n\n");
    const res = await ctx.models.complete(
      { role: "extractor", needsTools: false },
      {
        toolChoice: "none",
        temperature: 0,
        messages: [
          { role: "system", content: "Combine these sub-agent results into a single concise synthesis. Note conflicts or gaps. Be terse." },
          { role: "user", content: digest },
        ],
      },
    );
    budget.addTokens(res.usage.inputTokens + res.usage.outputTokens);
    return res.text.trim() || undefined;
  } catch (e) {
    log.warn("sub-agent synthesis failed", { error: (e as Error).message });
    return undefined;
  }
}

/**
 * Memory compaction: on long runs, summarize the older middle of the message
 * history into a single note so context stays small and the model stays sharp.
 * Preserves the system prompt and the most recent turns, and never leaves an
 * orphaned tool result at the retained boundary.
 */
async function maybeCompact(ctx: AgentContext, messages: ChatMessage[], log: typeof logger): Promise<void> {
  const THRESHOLD = 30;
  const KEEP_TAIL = 10;
  if (messages.length <= THRESHOLD) return;

  let start = messages.length - KEEP_TAIL;
  while (start < messages.length && messages[start]!.role === "tool") start++; // don't retain an orphan tool result
  if (start <= 2) return;

  const head = messages.slice(1, start);
  const digest = head
    .map((m) => {
      const text = typeof m.content === "string" ? m.content : Array.isArray(m.content) ? "[multimodal]" : "";
      const calls = m.toolCalls?.length ? ` calls=[${m.toolCalls.map((c) => c.name).join(",")}]` : "";
      return `${m.role}: ${text.slice(0, 240)}${calls}`;
    })
    .join("\n")
    .slice(0, 8000);

  try {
    const res = await ctx.models.complete(
      { role: "cheap", needsTools: false },
      {
        toolChoice: "none",
        temperature: 0,
        messages: [
          { role: "system", content: "Summarize this web agent's progress into a compact state note: key facts learned, actions completed, current page, and what remains. Terse bullet points." },
          { role: "user", content: digest },
        ],
      },
    );
    const note = res.text.trim() || "(summary unavailable)";
    messages.splice(1, start - 1, { role: "user", content: `[Earlier steps summarized]\n${note}` });
    log.info("compacted context", { removedMessages: start - 1, remaining: messages.length });
  } catch (e) {
    log.warn("compaction failed (continuing)", { error: (e as Error).message });
  }
}
