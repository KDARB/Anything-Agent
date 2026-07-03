import type { InteractionStrategy, ResolveInput, ResolveResult } from "../types.js";
import type { ContentPart } from "../../models/types.js";
import { AgentError } from "../../util/errors.js";

const RESOLVE_SCHEMA = {
  type: "object",
  properties: {
    ref: { type: ["string", "null"], description: 'The chosen element ref (e.g. "e5"), or null if none fits.' },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    rationale: { type: "string" },
  },
  required: ["ref", "confidence"],
  additionalProperties: false,
} as const;

/**
 * Model-grounded element resolution. Presents the compact element list (and a
 * screenshot when available, for vision models) to the `actor`/`vision` model
 * and asks it — via a forced structured tool call — to pick the best ref for
 * the intent. Flexible where DOM matching fails (icon-only buttons, ambiguous
 * labels, non-obvious controls).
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
      { type: "text", text: `Intent: ${target}\n\nElements on the page:\n${elementList}\n\nChoose the single best element ref for the intent (or null).` },
    ];
    if (screenshot) userContent.unshift({ type: "image", mimeType: "image/png", dataBase64: screenshot });

    const { data } = await router.completeStructured<{ ref: string | null; confidence: number; rationale?: string }>(
      { role: screenshot ? "vision" : "actor", needsVision: !!screenshot },
      {
        toolName: "choose_element",
        temperature: 0,
        schema: RESOLVE_SCHEMA as unknown as Record<string, unknown>,
        messages: [
          { role: "system", content: "You select the single best UI element to satisfy an intent. Only choose from the given refs." },
          { role: "user", content: userContent },
        ],
      },
    );

    if (data.ref !== null && !state.elements.some((e) => e.ref === data.ref)) {
      return { ref: null, confidence: 0, rationale: "model returned an unknown ref" };
    }
    return { ref: data.ref, confidence: typeof data.confidence === "number" ? data.confidence : 0.5, rationale: data.rationale };
  }
}
