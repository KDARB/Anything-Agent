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
    let candidates = this.candidates(ctx.role)
      .map((id) => this.specs.get(id)!)
      .filter((s) => (ctx.needsVision ? s.supportsVision : true))
      .filter((s) => (ctx.needsTools ? s.supportsTools : true))
      .filter((s) => (ctx.qualityFloor !== undefined ? s.qualityHint >= ctx.qualityFloor! : true));

    if (candidates.length === 0) {
      throw new AgentError("model_error", `No model satisfies role=${ctx.role} vision=${!!ctx.needsVision} tools=${!!ctx.needsTools} qualityFloor=${ctx.qualityFloor ?? "-"}. Check config.models.`, {
        details: { role: ctx.role },
      });
    }

    // Order candidates by preference (cost/quality), using the config order as
    // a stable tie-breaker so explicit routing intent is preserved.
    candidates = this.orderByPreference(candidates, ctx);

    let lastErr: unknown;
    for (const spec of candidates) {
      const provider = this.providers.get(spec.provider);
      if (!provider) {
        lastErr = new AgentError("provider_not_found", `No model provider registered for "${spec.provider}"`);
        continue;
      }
      try {
        const res = await this.attemptWithRetry(provider, spec, req);
        logger.debug("model completion", { role: ctx.role, modelId: spec.id, usage: res.usage });
        return res;
      } catch (e) {
        lastErr = e;
        logger.warn("model failed, trying fallback", { role: ctx.role, modelId: spec.id, error: (e as Error).message });
      }
    }
    throw new AgentError("model_error", `All candidate models failed for role=${ctx.role}`, { cause: lastErr, retryable: true });
  }

  private orderByPreference(candidates: ModelSpec[], ctx: RouteContext): ModelSpec[] {
    const prefer = ctx.prefer ?? (ctx.role === "cheap" || ctx.role === "extractor" ? "cost" : "quality");
    const indexed = candidates.map((s, i) => ({ s, i }));
    indexed.sort((a, b) => {
      const primary = prefer === "cost" ? a.s.costPerMTokens - b.s.costPerMTokens : b.s.qualityHint - a.s.qualityHint;
      return primary !== 0 ? primary : a.i - b.i; // stable tie-break on config order
    });
    return indexed.map((x) => x.s);
  }

  /**
   * Retry a single model on transient (retryable) errors with exponential
   * backoff before the router falls back to a different model. A blip on the
   * preferred model shouldn't silently downgrade the whole run.
   */
  private async attemptWithRetry(provider: ModelProvider, spec: ModelSpec, req: CompletionRequest): Promise<CompletionResult> {
    const maxAttempts = 3;
    let lastErr: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await provider.complete(spec, req);
      } catch (e) {
        lastErr = e;
        const retryable = e instanceof AgentError && e.retryable;
        if (!retryable || attempt === maxAttempts) throw e;
        const backoffMs = 250 * 2 ** (attempt - 1);
        logger.debug("model retry", { modelId: spec.id, attempt, backoffMs });
        await new Promise((r) => setTimeout(r, backoffMs));
      }
    }
    throw lastErr;
  }

  /**
   * Get a validated structured object from the model, guaranteed to match
   * `schema`, by forcing a single tool call whose input schema *is* `schema`.
   * This replaces brittle "parse JSON out of prose" with provider-native
   * structured output (Anthropic tool-use / OpenAI function calling), which is
   * far more reliable and is the backbone of extraction and grounding.
   */
  async completeStructured<T = unknown>(
    ctx: RouteContext,
    opts: { messages: CompletionRequest["messages"]; schema: Record<string, unknown>; toolName?: string; temperature?: number; maxOutputTokens?: number },
  ): Promise<{ data: T; modelId: string; usage: CompletionResult["usage"] }> {
    const toolName = opts.toolName ?? "emit";
    const res = await this.complete(
      { ...ctx, needsTools: true },
      {
        messages: opts.messages,
        tools: [{ name: toolName, description: "Return the result as structured data conforming to the schema.", parameters: opts.schema }],
        toolChoice: "required",
        temperature: opts.temperature ?? 0,
        maxOutputTokens: opts.maxOutputTokens,
      },
    );
    const call = res.toolCalls.find((c) => c.name === toolName) ?? res.toolCalls[0];
    if (!call) {
      throw new AgentError("model_error", `Structured completion returned no tool call (model=${res.modelId})`, { retryable: true });
    }
    return { data: call.arguments as T, modelId: res.modelId, usage: res.usage };
  }

  listSpecs(): ModelSpec[] {
    return [...this.specs.values()];
  }
}
