/**
 * Secret providers resolve a *reference* to a value at the moment of use. The
 * reference — not the value — is what flows through tools, logs, and model
 * context. Values are fetched just-in-time and never persisted or echoed.
 */
export interface SecretRef {
  /** e.g. "op://Private/GitHub/password" or "env:GITHUB_PASSWORD". */
  raw: string;
}

export interface SecretProvider {
  readonly kind: string;
  /** Whether this provider recognizes/handles the given reference. */
  handles(ref: string): boolean;
  /** Resolve to the secret value, or throw AgentError("secret_not_found"). */
  resolve(ref: string): Promise<string>;
}
