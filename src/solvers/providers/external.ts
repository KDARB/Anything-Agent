import type { CaptchaSolver, SolveInput, SolveResult } from "../types.js";
import { AgentError } from "../../util/errors.js";
import { logger } from "../../util/logger.js";

/**
 * Adapter for an EXTERNAL, user-operated captcha-solving service.
 *
 * This ships no bypass of its own. It gives you one clean integration point:
 * set $CAPTCHA_SOLVER_URL to an HTTP endpoint YOU operate or are authorized to
 * use. The adapter POSTs the challenge context (url, type, page HTML) and
 * expects `{ "token": "..." }` back, then injects the token into the standard
 * response fields. Use only where you have authorization to automate solving.
 */
export class ExternalSolver implements CaptchaSolver {
  readonly kind = "external";

  async solve({ session, challengeType, timeoutMs }: SolveInput): Promise<SolveResult> {
    const url = process.env.CAPTCHA_SOLVER_URL;
    if (!url) {
      throw new AgentError(
        "captcha_failed",
        `External solver requires $CAPTCHA_SOLVER_URL pointing at a service you are authorized to use. ` +
          `Not configured — falling back is up to the solver chain.`,
      );
    }
    const state = await session.state();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...(process.env.CAPTCHA_SOLVER_KEY ? { authorization: `Bearer ${process.env.CAPTCHA_SOLVER_KEY}` } : {}) },
        body: JSON.stringify({ url: state.url, challengeType: challengeType ?? "unknown" }),
        signal: controller.signal,
      });
      if (!res.ok) throw new AgentError("captcha_failed", `Solver responded ${res.status}`);
      const body = (await res.json()) as { token?: string };
      if (!body.token) return { solved: false, provider: this.kind, detail: "solver returned no token" };

      // Inject the token into common challenge response fields.
      await session.evaluate(injectTokenScript(body.token));
      logger.info("external solver applied token", { sessionId: session.id });
      return { solved: true, provider: this.kind, detail: "token injected from external solver" };
    } catch (e) {
      if ((e as Error).name === "AbortError") return { solved: false, provider: this.kind, detail: "external solver timed out" };
      throw e instanceof AgentError ? e : new AgentError("captcha_failed", `External solver error: ${(e as Error).message}`, { cause: e });
    } finally {
      clearTimeout(timer);
    }
  }
}

function injectTokenScript(token: string): string {
  const safe = JSON.stringify(token);
  return `(() => {
    const t = ${safe};
    for (const name of ['g-recaptcha-response', 'h-captcha-response', 'cf-turnstile-response']) {
      let el = document.querySelector('textarea[name="' + name + '"]') || document.getElementById(name);
      if (!el) { el = document.createElement('textarea'); el.name = name; el.style.display='none'; document.body.appendChild(el); }
      el.value = t;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return true;
  })()`;
}
