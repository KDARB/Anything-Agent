import type { SecretProvider } from "./types.js";
import type { Config } from "../config/schema.js";
import { EnvSecretProvider } from "./providers/env.js";
import { OnePasswordProvider } from "./providers/onepassword.js";
import { AgentError } from "../util/errors.js";

/**
 * Vault registry. Consults providers in the configured order and returns the
 * first that handles a reference. Add providers (HashiCorp Vault, AWS Secrets
 * Manager, Bitwarden, ...) by implementing SecretProvider and registering here.
 */
export class SecretsRegistry {
  private available = new Map<string, SecretProvider>();
  private order: string[];

  constructor(config: Config) {
    for (const p of [new EnvSecretProvider(), new OnePasswordProvider()]) this.available.set(p.kind, p);
    this.order = config.secrets.providers;
  }

  register(p: SecretProvider) {
    this.available.set(p.kind, p);
  }

  /** Resolve a reference to a value using the first matching, enabled provider. */
  async resolve(ref: string): Promise<string> {
    const enabled = this.order.map((k) => this.available.get(k)).filter((p): p is SecretProvider => !!p);
    for (const p of enabled) {
      if (p.handles(ref)) return p.resolve(ref);
    }
    throw new AgentError("secret_not_found", `No enabled secret provider handles "${ref}". Enabled: ${this.order.join(", ")}`);
  }

  list(): string[] {
    return [...this.available.keys()];
  }
}
