import type { CaptchaSolver, SolveInput, SolveResult } from "../types.js";
import { AgentError } from "../../util/errors.js";
import { logger } from "../../util/logger.js";

/**
 * Adapter for an EXTERNAL, user-operated captcha-solving service.
 *
 * This ships no bypass of its own. It gives you one clean integration point:
 * set $CAPTCHA_SOLVER_URL to an HTTP endpoint YOU operate or are authorized to
 * use. The adapter sends the challenge context — including the widget type and
 * sitekey, which real solving APIs require — and expects `{ "token": "..." }`
 * back, then injects the token into the correct response field for the detected
 * challenge type. Use only where you have authorization to automate solving
 * (e.g. your own production platforms).
 *
 * Request body: { url, type, sitekey }. Response: { token }.
 */
export class ExternalSolver implements CaptchaSolver {
  readonly kind = "external";

  async solve({ session, challenge, timeoutMs }: SolveInput): Promise<SolveResult> {
    const url = process.env.CAPTCHA_SOLVER_URL;
    if (!url) {
      throw new AgentError(
        "captcha_failed",
        `External solver requires $CAPTCHA_SOLVER_URL pointing at a service you are authorized to use.`,
      );
    }
    const info = challenge ?? (await session.challengeInfo());
    if (!info.present && info.type === "unknown") {
      return { solved: false, provider: this.kind, detail: "no challenge detected to solve" };
    }
    if (!info.sitekey) {
      return {
        solved: false,
        provider: this.kind,
        detail: `detected ${info.type} but could not extract a sitekey; most solving APIs need one`,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...(process.env.CAPTCHA_SOLVER_KEY ? { authorization: `Bearer ${process.env.CAPTCHA_SOLVER_KEY}` } : {}) },
        body: JSON.stringify({ url: info.url, type: info.type, sitekey: info.sitekey }),
        signal: controller.signal,
      });
      if (!res.ok) throw new AgentError("captcha_failed", `Solver responded ${res.status}`);
      const body = (await res.json()) as { token?: string };
      if (!body.token) return { solved: false, provider: this.kind, detail: "solver returned no token" };

      await session.evaluate(injectTokenScript(info.type, body.token));
      logger.info("external solver applied token", { sessionId: session.id, type: info.type });
      return { solved: true, provider: this.kind, detail: `token injected for ${info.type}` };
    } catch (e) {
      if ((e as Error).name === "AbortError") return { solved: false, provider: this.kind, detail: "external solver timed out" };
      throw e instanceof AgentError ? e : new AgentError("captcha_failed", `External solver error: ${(e as Error).message}`, { cause: e });
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Inject the solved token into the response field the challenge type expects. */
function injectTokenScript(type: string, token: string): string {
  const safe = JSON.stringify(token);
  const fields: Record<string, string[]> = {
    recaptcha_v2: ["g-recaptcha-response"],
    recaptcha_v3: ["g-recaptcha-response"],
    hcaptcha: ["h-captcha-response"],
    turnstile: ["cf-turnstile-response"],
    unknown: ["g-recaptcha-response", "h-captcha-response", "cf-turnstile-response"],
  };
  const names = fields[type] ?? fields.unknown!;
  return `(() => {
    const t = ${safe};
    const names = ${JSON.stringify(names)};
    for (const name of names) {
      let el = document.querySelector('textarea[name="' + name + '"]') || document.getElementById(name);
      if (!el) { el = document.createElement('textarea'); el.name = name; el.id = name; el.style.display='none'; document.body.appendChild(el); }
      el.value = t;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return true;
  })()`;
}
