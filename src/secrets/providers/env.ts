import type { SecretProvider } from "../types.js";
import { AgentError } from "../../util/errors.js";

/**
 * Resolves references of the form `env:VAR_NAME` (or a bare uppercase var name)
 * from process environment. Useful for CI and simple setups.
 */
export class EnvSecretProvider implements SecretProvider {
  readonly kind = "env";

  handles(ref: string): boolean {
    return ref.startsWith("env:") || /^[A-Z][A-Z0-9_]*$/.test(ref);
  }

  async resolve(ref: string): Promise<string> {
    const name = ref.startsWith("env:") ? ref.slice(4) : ref;
    const val = process.env[name];
    if (val === undefined) throw new AgentError("secret_not_found", `Env secret "${name}" is not set`);
    return val;
  }
}
