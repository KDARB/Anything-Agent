import type { InteractionStrategy, InteractionRequest } from "./types.js";
import type { ActResult } from "../browser/types.js";
import { DomInteractionStrategy } from "./strategies/dom.js";
import { LlmGroundedInteractionStrategy } from "./strategies/llmGrounded.js";
import { AgentError } from "../util/errors.js";

export class InteractionRegistry {
  private strategies = new Map<string, InteractionStrategy>();

  constructor() {
    for (const s of [new DomInteractionStrategy(), new LlmGroundedInteractionStrategy()]) this.register(s);
  }

  register(s: InteractionStrategy) {
    this.strategies.set(s.name, s);
  }

  get(name: string): InteractionStrategy {
    const s = this.strategies.get(name);
    if (!s) throw new AgentError("bad_request", `Unknown interaction strategy "${name}". Available: ${[...this.strategies.keys()].join(", ")}`);
    return s;
  }

  list(): { name: string; description: string; needsModel: boolean }[] {
    return [...this.strategies.values()].map((s) => ({ name: s.name, description: s.description, needsModel: s.needsModel }));
  }

  /** Resolve the target (if any) with the chosen strategy, then perform the action. */
  async execute(strategyName: string, req: InteractionRequest): Promise<ActResult & { ref?: string }> {
    if (req.action === "scroll") {
      return req.session.scroll(req.direction ?? "down");
    }
    if (!req.target) throw new AgentError("bad_request", `action "${req.action}" requires a target`);

    const strategy = this.get(strategyName);
    const state = await req.session.state();
    const firstScreenshot = strategy.needsModel && strategyName === "vision" ? await req.session.screenshot().catch(() => undefined) : undefined;
    let resolved = await strategy.resolve({ state, target: req.target, router: req.router, screenshot: firstScreenshot });
    const tried = [strategyName];

    // Confidence escalation: if a model-free strategy is unsure (no ref, or low
    // confidence), fall through to the model-grounded "vision" strategy — which
    // can use a screenshot. Cheap-first, accurate-when-needed.
    const CONFIDENCE_FLOOR = 0.5;
    const shouldEscalate = (!resolved.ref || resolved.confidence < CONFIDENCE_FLOOR) && !!req.router && strategyName !== "vision" && this.strategies.has("vision");
    if (shouldEscalate) {
      tried.push("vision");
      const vision = this.get("vision");
      const screenshot = await req.session.screenshot().catch(() => undefined);
      const viaVision = await vision.resolve({ state, target: req.target, router: req.router, screenshot });
      if (viaVision.ref && viaVision.confidence >= resolved.confidence) {
        resolved = viaVision;
      }
    }

    if (!resolved.ref) {
      return { ok: false, detail: `could not resolve target "${req.target}" (${resolved.rationale ?? "no match"}; tried ${tried.join("→")})` };
    }

    let result: ActResult;
    switch (req.action) {
      case "click":
        result = await req.session.click(resolved.ref);
        break;
      case "type":
        if (req.text === undefined) throw new AgentError("bad_request", `action "type" requires text`);
        result = await req.session.type(resolved.ref, req.text, { secret: req.secret, submit: req.submit });
        break;
      case "select":
        if (req.value === undefined) throw new AgentError("bad_request", `action "select" requires value`);
        result = await req.session.selectOption(resolved.ref, req.value);
        break;
      default:
        throw new AgentError("bad_request", `unsupported action ${req.action}`);
    }
    return { ...result, ref: resolved.ref };
  }
}
