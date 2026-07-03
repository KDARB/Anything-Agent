import type { BrowserSession, ChallengeInfo } from "../browser/types.js";

export interface SolveInput {
  session: BrowserSession;
  /** Best-effort detected challenge kind, if known. */
  challengeType?: string;
  /** Full challenge details (type + sitekey + url) when available. */
  challenge?: ChallengeInfo;
  timeoutMs: number;
}

export interface SolveResult {
  solved: boolean;
  provider: string;
  detail: string;
  /** For human-in-the-loop: what the operator must do. */
  operatorInstruction?: string;
}

/**
 * A CaptchaSolver clears an interactive challenge. The project ships a
 * human-in-the-loop solver (you clear it; the agent waits) and an adapter to
 * call an external service that YOU are authorized to use. It intentionally
 * ships no built-in automated bypass.
 */
export interface CaptchaSolver {
  readonly kind: string;
  solve(input: SolveInput): Promise<SolveResult>;
}
