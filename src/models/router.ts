import type { ModelProvider, CompletionRequest, CompletionResult, RouteContext } from "./types.js";
import type { Config, ModelSpec, ModelRole } from "../config/schema.js";
import { AgentError } from "../util/errors.js";
import { logger } from "../util/logger.js";
import { MockModelProvider } from "./providers/mock.js";
import { AnthropicProvider } from "./providers/anthropic.js";
import { OpenAIProvider } from "./providers/openai.js";

/**
 * The ModelRouter is the "intelligent model switching" layer. Given a role
 * (planner/actor/extractor/vision/cheap) and requirements (vision, tools) it:
 *   1. builds an ordered candidate list from config routes + fallback,
 *   2. filters by capability (drops non-vision models for vision work, etc.),
 *   3. tries them in order, transparently falling back on provider errors.
 *
 * Providers are pluggable: register a new ModelProvider and reference it from
 * any ModelSpec via `provider`.
 */
export class ModelRouter {
  private providers = new Map<string, ModelProvider>();
  private specs = new Map<string, ModelSpec>();

  constructor(private config: Config) {
    this.register(new MockModelProvider());
    this.register(new AnthropicProvider());
    this.register(new OpenAIProvider());
    for (const s of config.models.registry) this.specs.set(s.id, s);
  }

  register(p: ModelProvider) {
    this.providers.set(p.kind, p);
  }

  /** Ordered candidate model ids for a role, honoring routes then fallback. */
  candidates(role: ModelRole): string[] {
    const routed = this.config.models.routes[role] ?? [];
    const seen = new Set<string>();
    const list: string[] = [];
    for (const id of [...routed, ...this.config.models.fallback]) {
      if (!seen.has(id) && this.specs.has(id)) {
        seen.add(id);
        list.push(id);
      }
    }
    // Last resort: any registered spec, so the server is never dead-in-the-water.
    if (list.length === 0) list.push(...this.specs.keys());
    return list;
  }

  async complete(ctx: RouteContext, req: CompletionRequest): Promise<CompletionResult> {
    const candidates = this.candidates(ctx.role)
      .map((id) => this.specs.get(id)!)
      .filter((s) => (ctx.needsVision ? s.supportsVision : true))
      .filter((s) => (ctx.needsTools ? s.supportsTools : true));

    if (candidates.length === 0) {
      throw new AgentError("model_error", `No model satisfies role=${ctx.role} vision=${!!ctx.needsVision} tools=${!!ctx.needsTools}. Check config.models.`, {
        details: { role: ctx.role },
      });
    }

    let lastErr: unknown;
    for (const spec of candidates) {
      const provider = this.providers.get(spec.provider);
      if (!provider) {
        lastErr = new AgentError("provider_not_found", `No model provider registered for "${spec.provider}"`);
        continue;
      }
      try {
        const res = await provider.complete(spec, req);
        logger.debug("model completion", { role: ctx.role, modelId: spec.id, usage: res.usage });
        return res;
      } catch (e) {
        lastErr = e;
        logger.warn("model failed, trying fallback", { role: ctx.role, modelId: spec.id, error: (e as Error).message });
      }
    }
    throw new AgentError("model_error", `All candidate models failed for role=${ctx.role}`, { cause: lastErr, retryable: true });
  }

  listSpecs(): ModelSpec[] {
    return [...this.specs.values()];
  }
}
