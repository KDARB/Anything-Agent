/**
 * Typed error taxonomy. Every operational failure should be one of these so
 * callers (and the MCP layer) can react to `code` instead of string-matching
 * messages. `retryable` tells the orchestration loop whether a retry is sane.
 */

export type ErrorCode =
  | "config_invalid"
  | "provider_not_found"
  | "provider_error"
  | "browser_error"
  | "navigation_blocked"
  | "policy_denied"
  | "rate_limited"
  | "captcha_required"
  | "captcha_failed"
  | "secret_not_found"
  | "model_error"
  | "agent_step_limit"
  | "budget_exhausted"
  | "timeout"
  | "not_implemented"
  | "bad_request";

export class AgentError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;

  constructor(code: ErrorCode, message: string, opts?: { retryable?: boolean; details?: Record<string, unknown>; cause?: unknown }) {
    super(message, opts?.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = "AgentError";
    this.code = code;
    this.retryable = opts?.retryable ?? false;
    this.details = opts?.details;
  }

  toJSON() {
    return { name: this.name, code: this.code, message: this.message, retryable: this.retryable, details: this.details };
  }
}

export function isAgentError(e: unknown): e is AgentError {
  return e instanceof AgentError;
}

/** Normalize any thrown value into an AgentError with a best-effort code. */
export function toAgentError(e: unknown, fallback: ErrorCode = "provider_error"): AgentError {
  if (isAgentError(e)) return e;
  if (e instanceof Error) return new AgentError(fallback, e.message, { cause: e });
  return new AgentError(fallback, String(e));
}
