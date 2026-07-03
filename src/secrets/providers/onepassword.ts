import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { SecretProvider } from "../types.js";
import { AgentError } from "../../util/errors.js";

const pexec = promisify(execFile);

/**
 * 1Password provider via the official `op` CLI (must be installed and
 * authenticated — e.g. `op signin`, or a service-account token in
 * $OP_SERVICE_ACCOUNT_TOKEN). Resolves `op://Vault/Item/field` references with
 * `op read`, so this process never sees your master password and the secret
 * is fetched only at the instant it's needed.
 *
 * This is the recommended way to let the agent fill credentials into login
 * forms: you keep them in 1Password, the agent references them by path.
 */
export class OnePasswordProvider implements SecretProvider {
  readonly kind = "onepassword";

  handles(ref: string): boolean {
    return ref.startsWith("op://");
  }

  async resolve(ref: string): Promise<string> {
    try {
      const { stdout } = await pexec("op", ["read", ref], {
        timeout: 15_000,
        env: process.env,
        maxBuffer: 1024 * 1024,
      });
      const value = stdout.replace(/\n$/, "");
      if (!value) throw new AgentError("secret_not_found", `1Password reference "${ref}" resolved empty`);
      return value;
    } catch (e) {
      const err = e as { code?: string; stderr?: string; message?: string };
      if (err.code === "ENOENT") {
        throw new AgentError("secret_not_found", `1Password CLI ("op") not found on PATH. Install it from https://developer.1password.com/docs/cli/`, { cause: e });
      }
      throw new AgentError("secret_not_found", `Failed to read 1Password reference "${ref}": ${err.stderr || err.message}`, { cause: e });
    }
  }
}
