import type { InteractionStrategy, ResolveInput, ResolveResult } from "../types.js";

/**
 * Deterministic DOM matching. Accepts an explicit ref ("e12") or fuzzy-matches
 * the target string against element names/roles. Fast, model-free, predictable.
 */
export class DomInteractionStrategy implements InteractionStrategy {
  readonly name = "dom";
  readonly description = "Deterministic element matching by ref or by name/role text. No model needed.";
  readonly needsModel = false;

  async resolve({ state, target }: ResolveInput): Promise<ResolveResult> {
    const t = target.trim();
    // Exact ref.
    const byRef = state.elements.find((e) => e.ref === t);
    if (byRef) return { ref: byRef.ref, confidence: 1, rationale: "exact ref" };

    const lower = t.toLowerCase();
    // Exact name match.
    const exact = state.elements.find((e) => e.name.toLowerCase() === lower);
    if (exact) return { ref: exact.ref, confidence: 0.9, rationale: "exact name" };

    // Substring / contains, prefer shorter names (more specific).
    const contains = state.elements
      .filter((e) => e.name.toLowerCase().includes(lower) || lower.includes(e.name.toLowerCase()))
      .sort((a, b) => a.name.length - b.name.length);
    if (contains[0]) return { ref: contains[0].ref, confidence: 0.6, rationale: "name contains" };

    return { ref: null, confidence: 0, rationale: "no DOM match" };
  }
}
