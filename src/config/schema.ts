import { z } from "zod";

/**
 * The full configuration surface for Anything-Agent.
 *
 * Design goals:
 *  - Every capability is selected by *name* (a provider/strategy key), so
 *    swapping techniques is a one-line config change, never a code change.
 *  - Everything has a sane default so the server boots with zero config.
 *  - Secrets are never inlined here — only *references* (env var names, vault
 *    item paths). See src/secrets.
 */

export const ModelRoleSchema = z.enum([
  "planner", // decomposition, high-level reasoning
  "actor", // deciding the next browser action
  "extractor", // turning page content into structured data
  "vision", // grounding actions against a screenshot
  "cheap", // bulk/low-stakes calls
]);
export type ModelRole = z.infer<typeof ModelRoleSchema>;

export const ModelSpecSchema = z.object({
  /** Stable id used to reference this model from the router, e.g. "claude-strong". */
  id: z.string().min(1),
  /** Which provider implementation handles it: "anthropic" | "openai" | "mock". */
  provider: z.string().min(1),
  /** The provider-native model name, e.g. "claude-sonnet-5". */
  model: z.string().min(1),
  /** Env var holding the API key. Never put the key itself here. */
  apiKeyEnv: z.string().optional(),
  baseUrlEnv: z.string().optional(),
  /** Capability flags used by the router to filter candidates. */
  supportsVision: z.boolean().default(false),
  supportsTools: z.boolean().default(true),
  /** Relative cost/quality hints (arbitrary units) for routing heuristics. */
  costPerMTokens: z.number().nonnegative().default(1),
  qualityHint: z.number().min(0).max(10).default(5),
  maxOutputTokens: z.number().int().positive().default(4096),
});
export type ModelSpec = z.infer<typeof ModelSpecSchema>;

export const ModelsConfigSchema = z.object({
  registry: z.array(ModelSpecSchema).default([]),
  /**
   * Routing table: role -> ordered list of model ids to try. The router walks
   * the list, skipping models whose capabilities don't fit and falling back on
   * error. First entry is preferred.
   */
  routes: z.record(ModelRoleSchema, z.array(z.string())).default({}),
  /** Global fallback chain used when a role has no explicit route. */
  fallback: z.array(z.string()).default([]),
});
export type ModelsConfig = z.infer<typeof ModelsConfigSchema>;

export const BrowserConfigSchema = z.object({
  /** "playwright" (local/remote CDP) | "cloudflare" (Browser Rendering). */
  provider: z.string().default("playwright"),
  headless: z.boolean().default(true),
  /** Optional CDP endpoint for connecting to an external/remote browser. */
  cdpEndpointEnv: z.string().optional(),
  defaultTimeoutMs: z.number().int().positive().default(30_000),
  navigationTimeoutMs: z.number().int().positive().default(45_000),
  viewport: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }).default({ width: 1280, height: 800 }),
  /** Name of a stealth profile from src/stealth/profiles, or "none". */
  stealthProfile: z.string().default("none"),
  /** Max concurrent live browser sessions. */
  maxSessions: z.number().int().positive().default(4),
  /** Idle session GC after this many ms. */
  sessionIdleMs: z.number().int().positive().default(300_000),
  /**
   * Directory where named session profiles (cookies/localStorage via
   * Playwright storageState) are saved. Reusing a warmed, authenticated
   * profile is the single biggest lever for avoiding repeated login challenges
   * (captchas) on production sites.
   */
  profileDir: z.string().default(".aa-profiles"),
});
export type BrowserConfig = z.infer<typeof BrowserConfigSchema>;

export const StrategiesConfigSchema = z.object({
  /** Default extraction strategy key. */
  scraping: z.string().default("readability"),
  /** Default interaction strategy key. */
  interaction: z.string().default("dom"),
});
export type StrategiesConfig = z.infer<typeof StrategiesConfigSchema>;

export const SecretsConfigSchema = z.object({
  /** Ordered vault providers to consult, e.g. ["onepassword", "env"]. */
  providers: z.array(z.string()).default(["env"]),
  /**
   * If true, a browser tool may fill secret values into input fields when the
   * caller passes a secret *reference*. Off by default: filling credentials is
   * high-trust and should be explicitly enabled.
   */
  allowAutofill: z.boolean().default(false),
});
export type SecretsConfig = z.infer<typeof SecretsConfigSchema>;

export const SolverConfigSchema = z.object({
  /** Ordered captcha solver providers, e.g. ["manual"]. */
  providers: z.array(z.string()).default(["manual"]),
  /** Hard cap on time spent attempting to clear a challenge. */
  timeoutMs: z.number().int().positive().default(120_000),
});
export type SolverConfig = z.infer<typeof SolverConfigSchema>;

export const PolicyConfigSchema = z.object({
  /** Respect robots.txt for navigation/scraping. Strongly recommended on. */
  respectRobotsTxt: z.boolean().default(true),
  /** Per-host requests-per-minute ceiling. */
  perHostRpm: z.number().int().positive().default(30),
  /** If non-empty, ONLY these hosts (glob) may be visited. */
  allowHosts: z.array(z.string()).default([]),
  /** Hosts (glob) that may never be visited. */
  denyHosts: z.array(z.string()).default([]),
  /**
   * Require an explicit `authorized: true` flag on tool calls that touch
   * credential autofill, captcha solving, or stealth. A guardrail that forces
   * the caller to assert they have permission for the target.
   */
  requireAuthorizationFlag: z.boolean().default(true),
  userAgent: z.string().default("AnythingAgent/0.1 (+https://github.com/kdarb/anything-agent)"),
});
export type PolicyConfig = z.infer<typeof PolicyConfigSchema>;

export const OrchestrationConfigSchema = z.object({
  /** Max reasoning/tool steps for a single agent run before giving up. */
  maxSteps: z.number().int().positive().default(24),
  /** Max sub-agents a run may spawn (guards runaway fan-out). */
  maxSubAgents: z.number().int().nonnegative().default(6),
  /** Max concurrent sub-agents. */
  subAgentConcurrency: z.number().int().positive().default(3),
  /** Wall-clock budget for a whole run. */
  runBudgetMs: z.number().int().positive().default(300_000),
  /** Total model token budget (input+output) for a run. 0 = unlimited. */
  maxTokens: z.number().int().nonnegative().default(0),
});
export type OrchestrationConfig = z.infer<typeof OrchestrationConfigSchema>;

export const ConfigSchema = z.object({
  models: ModelsConfigSchema.default({}),
  browser: BrowserConfigSchema.default({}),
  strategies: StrategiesConfigSchema.default({}),
  secrets: SecretsConfigSchema.default({}),
  solvers: SolverConfigSchema.default({}),
  policy: PolicyConfigSchema.default({}),
  orchestration: OrchestrationConfigSchema.default({}),
});
export type Config = z.infer<typeof ConfigSchema>;
