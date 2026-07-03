import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AgentContext } from "../context.js";
import { runAgentTask } from "../orchestration/agent.js";
import { toAgentError } from "../util/errors.js";
import { logger } from "../util/logger.js";

type ToolContent = { content: { type: "text"; text: string }[]; isError?: boolean };

function ok(data: unknown): ToolContent {
  return { content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }] };
}
function fail(e: unknown): ToolContent {
  const err = toAgentError(e);
  logger.warn("tool call failed", { code: err.code, message: err.message });
  return { content: [{ type: "text", text: JSON.stringify({ error: err.code, message: err.message, retryable: err.retryable, details: err.details }) }], isError: true };
}

/**
 * Registers the full MCP tool surface. Every tool is thin: validate inputs,
 * call into AgentContext, return JSON. The heavy logic lives in the registries
 * and the orchestration loop so tools stay trivial to read and extend.
 */
export function registerTools(server: McpServer, ctx: AgentContext): void {
  server.registerTool(
    "capabilities",
    {
      title: "Describe capabilities",
      description:
        "Introspect everything this agent can do right now: configured models & routes, browser provider, scraping/interaction strategies, secret providers, solvers, policy, and orchestration limits. Call this first to discover options.",
      inputSchema: {},
    },
    async () => ok(ctx.capabilities()),
  );

  server.registerTool(
    "agent_run",
    {
      title: "Run an autonomous web task",
      description:
        "The high-level 'do anything on the web' tool. Give a natural-language goal (optionally a starting URL); an LLM drives the browser end-to-end — navigating, extracting, interacting, solving challenges, and spawning sub-agents as needed — then returns a summary and structured data.",
      inputSchema: {
        goal: z.string().describe("What to accomplish, in natural language."),
        url: z.string().optional().describe("Optional starting URL."),
        sessionId: z.string().optional().describe("Reuse an existing browser session."),
        profile: z.string().optional().describe("Named session profile to open with (restores saved auth/cookies; reduces login challenges)."),
        guidance: z.string().optional().describe("Extra constraints/hints for the agent."),
        authorized: z.boolean().optional().describe("Assert you are authorized for sensitive actions (login autofill, captcha) on the target."),
      },
    },
    async (args, extra) => {
      try {
        // Stream per-step progress to clients that requested it (MCP progress token).
        const progressToken = (extra as { _meta?: { progressToken?: string | number } })?._meta?.progressToken;
        const send = (extra as { sendNotification?: (n: unknown) => Promise<void> })?.sendNotification;
        const onStep =
          progressToken !== undefined && send
            ? async (e: { step: number; kind: string; text: string }) => {
                await send({
                  method: "notifications/progress",
                  params: { progressToken, progress: e.step, total: ctx.config.orchestration.maxSteps, message: `${e.kind}: ${e.text.slice(0, 160)}` },
                }).catch(() => {});
              }
            : undefined;

        const result = await runAgentTask(ctx, { ...args, onStep });
        return ok({
          success: result.success,
          summary: result.summary,
          data: result.data,
          sessionId: result.sessionId,
          runId: result.runId,
          steps: result.steps,
          budget: result.budget,
          transcript: result.transcript,
        });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "browser_navigate",
    {
      title: "Navigate to a URL",
      description: "Open a URL in a browser session (creates one if sessionId is omitted). Enforces robots.txt, host allow/deny, and rate limits. Returns page state.",
      inputSchema: {
        url: z.string(),
        sessionId: z.string().optional(),
        profile: z.string().optional().describe("Named session profile: restores saved cookies/localStorage on open (fewer login challenges). Save with session_save_profile."),
      },
    },
    async ({ url, sessionId, profile }) => {
      try {
        await ctx.policy.checkNavigation(url);
        const session = await ctx.browser.getOrCreate(sessionId, profile);
        const state = await session.goto(url);
        return ok({ sessionId: session.id, profile: session.profile, ...state, elements: state.elements });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "session_save_profile",
    {
      title: "Save session profile",
      description:
        "Persist a session's cookies/localStorage to a named profile so future runs reuse the authenticated, warmed session — the most effective way to avoid repeated login captchas on production sites. Log in once, then save.",
      inputSchema: { sessionId: z.string(), profile: z.string().optional().describe("Profile name; defaults to the session's bound profile.") },
    },
    async ({ sessionId, profile }) => {
      try {
        const saved = await ctx.browser.saveProfile(sessionId, profile);
        return ok({ saved });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "browser_observe",
    {
      title: "Observe the current page",
      description: "Return the current page's url, title, actionable elements (with refs), and whether a challenge is detected.",
      inputSchema: { sessionId: z.string() },
    },
    async ({ sessionId }) => {
      try {
        const state = await ctx.browser.get(sessionId).state();
        return ok({ sessionId, ...state });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "browser_extract",
    {
      title: "Extract content/data",
      description: "Extract from the current page using a swappable strategy: raw | readability | a11y | llm. Provide instruction/schema for LLM extraction.",
      inputSchema: {
        sessionId: z.string(),
        strategy: z.string().optional().describe("raw|readability|a11y|llm (defaults to config)."),
        instruction: z.string().optional(),
        schema: z.record(z.unknown()).optional(),
      },
    },
    async ({ sessionId, strategy, instruction, schema }) => {
      try {
        const session = ctx.browser.get(sessionId);
        const strat = ctx.scraping.get(strategy ?? ctx.config.strategies.scraping);
        const result = await strat.extract({ session, instruction, schema, router: ctx.models });
        return ok(result);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "browser_act",
    {
      title: "Interact with the page",
      description:
        "Perform an action: click | type | select | scroll. 'target' is an element ref or natural-language description. For credentials, pass 'secretRef' (e.g. op://Vault/Item/password) instead of raw text — requires authorized:true and secrets.allowAutofill.",
      inputSchema: {
        sessionId: z.string(),
        action: z.enum(["click", "type", "select", "scroll"]),
        target: z.string().optional(),
        text: z.string().optional(),
        secretRef: z.string().optional(),
        value: z.string().optional(),
        direction: z.enum(["up", "down"]).optional(),
        submit: z.boolean().optional(),
        strategy: z.string().optional().describe("dom|vision (defaults to config)."),
        authorized: z.boolean().optional(),
      },
    },
    async ({ sessionId, action, target, text, secretRef, value, direction, submit, strategy, authorized }) => {
      try {
        const session = ctx.browser.get(sessionId);
        let finalText = text;
        let secret = false;
        if (secretRef) {
          ctx.policy.assertAuthorized("credential-autofill", authorized);
          if (!ctx.config.secrets.allowAutofill) throw toAgentError(new Error("Secret autofill disabled (set secrets.allowAutofill=true)"), "policy_denied");
          finalText = await ctx.secrets.resolve(secretRef);
          secret = true;
        }
        const result = await ctx.interaction.execute(strategy ?? ctx.config.strategies.interaction, {
          session,
          action,
          target,
          text: finalText,
          value,
          direction,
          submit,
          secret,
          router: ctx.models,
        });
        return ok(result);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "browser_screenshot",
    {
      title: "Screenshot the page",
      description: "Capture a PNG screenshot (base64) of the current page.",
      inputSchema: { sessionId: z.string(), fullPage: z.boolean().optional() },
    },
    async ({ sessionId, fullPage }) => {
      try {
        const b64 = await ctx.browser.get(sessionId).screenshot({ fullPage });
        return { content: [{ type: "text", text: `data:image/png;base64,${b64}` }] };
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "browser_solve_captcha",
    {
      title: "Solve a detected challenge",
      description: "Run the configured solver chain (human-in-the-loop by default) to clear a captcha/challenge on the current page. Requires authorized:true.",
      inputSchema: { sessionId: z.string(), authorized: z.boolean().optional() },
    },
    async ({ sessionId, authorized }) => {
      try {
        ctx.policy.assertAuthorized("captcha-solve", authorized);
        const result = await ctx.solvers.solve(ctx.browser.get(sessionId));
        return ok(result);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "session_list",
    { title: "List browser sessions", description: "List live browser sessions and their idle time.", inputSchema: {} },
    async () => ok(ctx.browser.list()),
  );

  server.registerTool(
    "session_close",
    { title: "Close a browser session", description: "Close a browser session and free its resources.", inputSchema: { sessionId: z.string() } },
    async ({ sessionId }) => {
      try {
        await ctx.browser.close(sessionId);
        return ok({ closed: sessionId });
      } catch (e) {
        return fail(e);
      }
    },
  );
}
