import type { InteractionStrategy, ResolveInput, ResolveResult } from "../types.js";
import type { ContentPart } from "../../models/types.js";
import { AgentError } from "../../util/errors.js";

/**
 * Model-grounded element resolution. Presents the compact element list (and a
 * screenshot when available, for vision models) to the `actor`/`vision` model
 * and asks it to pick the best ref for the intent. Flexible where DOM matching
 * fails (icon-only buttons, ambiguous labels, non-obvious controls).
 */
export class LlmGroundedInteractionStrategy implements InteractionStrategy {
  readonly name = "vision";
  readonly description = "Model picks the target element from the element list (+ screenshot if provided). Flexible, handles ambiguity.";
  readonly needsModel = true;

  async resolve({ state, target, router, screenshot }: ResolveInput): Promise<ResolveResult> {
    if (!router) throw new AgentError("model_error", "vision interaction strategy requires a model router");

    const elementList = state.elements
      .map((e) => `${e.ref}: <${e.tag}${e.editable ? " editable" : ""}> role=${e.role} name=${JSON.stringify(e.name)}`)
      .join("\n");

    const userContent: ContentPart[] = [
      { type: "text", text: `Intent: ${target}\n\nElements on the page:\n${elementList}\n\nRespond with ONLY JSON: {"ref": "eN"|null, "confidence": 0..1, "rationale": "..."}.` },
    ];
    if (screenshot) userContent.unshift({ type: "image", mimeType: "image/png", dataBase64: screenshot });

    const res = await router.complete(
      { role: screenshot ? "vision" : "actor", needsVision: !!screenshot, needsTools: false },
      {
        toolChoice: "none",
        temperature: 0,
        messages: [
          { role: "system", content: "You select the single best UI element to satisfy an intent. Only choose from the given refs. Output strict JSON." },
          { role: "user", content: userContent },
        ],
      },
    );

    const parsed = parse(res.text);
    if (!parsed || (parsed.ref !== null && !state.elements.some((e) => e.ref === parsed.ref))) {
      return { ref: null, confidence: 0, rationale: "model returned no valid ref" };
    }
    return parsed;
  }
}

function parse(text: string): ResolveResult | undefined {
  const t = text.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  const match = t.match(/\{[\s\S]*\}/);
  if (!match) return undefined;
  try {
    const o = JSON.parse(match[0]) as { ref?: string | null; confidence?: number; rationale?: string };
    return { ref: o.ref ?? null, confidence: typeof o.confidence === "number" ? o.confidence : 0.5, rationale: o.rationale };
  } catch {
    return undefined;
  }
}
