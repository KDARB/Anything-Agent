import type { BrowserSession, PageState } from "../browser/types.js";
import type { ModelRouter } from "../models/router.js";

export type InteractionAction = "click" | "type" | "select" | "scroll";

export interface ResolveInput {
  state: PageState;
  /** Natural-language description ("the Sign in button") or an explicit ref. */
  target: string;
  router?: ModelRouter;
  /** Screenshot (base64 png) for vision-grounded strategies. */
  screenshot?: string;
}

export interface ResolveResult {
  ref: string | null;
  confidence: number;
  rationale?: string;
}

/**
 * An InteractionStrategy maps a human intent to a concrete element `ref`.
 * Swappable so you can trade determinism (DOM matching) for flexibility
 * (model grounding) per site.
 */
export interface InteractionStrategy {
  readonly name: string;
  readonly description: string;
  readonly needsModel: boolean;
  resolve(input: ResolveInput): Promise<ResolveResult>;
}

export interface InteractionRequest {
  session: BrowserSession;
  action: InteractionAction;
  /** For click/type/select: the target element (NL or ref). */
  target?: string;
  /** For type. */
  text?: string;
  /** For select. */
  value?: string;
  /** For scroll. */
  direction?: "up" | "down";
  secret?: boolean;
  submit?: boolean;
  router?: ModelRouter;
}
