import { describe, it, expect } from "vitest";
import { SecretsRegistry } from "../../src/secrets/registry.js";
import { ConfigSchema } from "../../src/config/schema.js";
import { isAgentError } from "../../src/util/errors.js";

describe("SecretsRegistry (env provider)", () => {
  const reg = new SecretsRegistry(ConfigSchema.parse({ secrets: { providers: ["env"] } }));

  it("resolves env: references", async () => {
    process.env.AA_TEST_SECRET = "s3cr3t";
    expect(await reg.resolve("env:AA_TEST_SECRET")).toBe("s3cr3t");
    expect(await reg.resolve("AA_TEST_SECRET")).toBe("s3cr3t");
  });

  it("throws secret_not_found for unknown refs", async () => {
    await expect(reg.resolve("env:NOPE_NOT_SET_XYZ")).rejects.toSatisfy((e) => isAgentError(e) && e.code === "secret_not_found");
  });

  it("does not handle op:// refs when 1Password provider is disabled", async () => {
    await expect(reg.resolve("op://Vault/Item/field")).rejects.toSatisfy((e) => isAgentError(e) && e.code === "secret_not_found");
  });
});
