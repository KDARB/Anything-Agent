import type { CaptchaSolver, SolveInput, SolveResult } from "../types.js";
import { logger } from "../../util/logger.js";

/**
 * Human-in-the-loop solver. When a challenge is detected, it pauses the agent
 * and polls the page until a human clears the challenge (works great with a
 * non-headless / remote-viewable session), up to the timeout. This is the
 * safe, always-legitimate default: a person solves the captcha, the agent
 * simply waits and resumes.
 */
export class ManualSolver implements CaptchaSolver {
  readonly kind = "manual";

  async solve({ session, timeoutMs }: SolveInput): Promise<SolveResult> {
    const deadline = Date.now() + timeoutMs;
    const instruction =
      "A challenge was detected. Open/observe this browser session and solve the challenge manually; the agent will resume automatically once it clears.";
    logger.warn("captcha: waiting for human to solve", { sessionId: session.id, timeoutMs });

    // Poll until the challenge marker disappears.
    while (Date.now() < deadline) {
      await sleep(2000);
      const state = await session.state().catch(() => undefined);
      if (state && !state.challengeDetected) {
        return { solved: true, provider: this.kind, detail: "challenge cleared by operator" };
      }
    }
    return {
      solved: false,
      provider: this.kind,
      detail: "timed out waiting for manual challenge solve",
      operatorInstruction: instruction,
    };
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
