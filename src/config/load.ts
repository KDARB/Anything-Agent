import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { Config, ConfigSchema } from "./schema.js";
import { AgentError } from "../util/errors.js";
import { logger } from "../util/logger.js";

/**
 * Load config from (in priority order):
 *   1. an explicit path argument,
 *   2. $ANYTHING_AGENT_CONFIG,
 *   3. ./anything-agent.config.json in cwd,
 *   4. built-in defaults (a fully working, zero-config setup with the mock model).
 *
 * Parsing is total: a malformed file throws a typed config_invalid error with
 * a readable Zod message, which is exactly what an LLM iterating on config
 * needs to self-correct.
 */
export function loadConfig(explicitPath?: string): Config {
  const path = explicitPath ?? process.env.ANYTHING_AGENT_CONFIG ?? "anything-agent.config.json";
  const abs = resolve(process.cwd(), path);

  let raw: unknown = {};
  if (existsSync(abs)) {
    try {
      raw = JSON.parse(readFileSync(abs, "utf8"));
      logger.info("config loaded", { path: abs });
    } catch (e) {
      throw new AgentError("config_invalid", `Failed to parse config at ${abs}: ${(e as Error).message}`, { cause: e });
    }
  } else if (explicitPath) {
    throw new AgentError("config_invalid", `Config file not found: ${abs}`);
  } else {
    logger.info("no config file found, using built-in defaults", { checked: abs });
    raw = defaultConfig();
  }

  const parsed = ConfigSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AgentError("config_invalid", `Invalid config: ${parsed.error.message}`, { details: { issues: parsed.error.issues } });
  }
  return parsed.data;
}

/**
 * A zero-config default that boots and passes tests without any API keys by
 * routing everything to the deterministic "mock" model. Swap `provider` and add
 * `apiKeyEnv` entries to go live.
 */
export function defaultConfig(): unknown {
  return {
    models: {
      registry: [
        { id: "mock", provider: "mock", model: "mock", supportsVision: true, qualityHint: 3, costPerMTokens: 0 },
      ],
      routes: {},
      fallback: ["mock"],
    },
  };
}

/**
 * A production-shaped example wiring Anthropic + OpenAI with role-based routing.
 * Emitted by `npm run capabilities -- --example-config` for users to copy.
 */
export function exampleConfig(): Config {
  return ConfigSchema.parse({
    models: {
      registry: [
        { id: "claude-strong", provider: "anthropic", model: "claude-sonnet-5", apiKeyEnv: "ANTHROPIC_API_KEY", supportsVision: true, qualityHint: 9, costPerMTokens: 3 },
        { id: "claude-fast", provider: "anthropic", model: "claude-haiku-4-5-20251001", apiKeyEnv: "ANTHROPIC_API_KEY", supportsVision: true, qualityHint: 6, costPerMTokens: 0.8 },
        { id: "gpt", provider: "openai", model: "gpt-4o", apiKeyEnv: "OPENAI_API_KEY", supportsVision: true, qualityHint: 8, costPerMTokens: 2.5 },
      ],
      routes: {
        planner: ["claude-strong", "gpt"],
        actor: ["claude-strong", "claude-fast"],
        extractor: ["claude-fast", "gpt"],
        vision: ["claude-strong", "gpt"],
        cheap: ["claude-fast"],
      },
      fallback: ["claude-fast", "gpt"],
    },
    browser: { headless: true, stealthProfile: "none" },
    strategies: { scraping: "readability", interaction: "dom" },
    secrets: { providers: ["onepassword", "env"], allowAutofill: false },
    solvers: { providers: ["manual"] },
    policy: { respectRobotsTxt: true, perHostRpm: 30 },
  });
}
