import { describe, it, expect } from "vitest";
import { ConfigSchema } from "../../src/config/schema.js";
import { ModelRouter } from "../../src/models/router.js";
import type { ModelProvider } from "../../src/models/types.js";

describe("ModelRouter", () => {
  const cfg = ConfigSchema.parse({
    models: {
      registry: [
        { id: "text-only", provider: "mock", model: "m", supportsVision: false },
        { id: "vision", provider: "mock", model: "m", supportsVision: true },
      ],
      routes: { actor: ["text-only", "vision"], vision: ["vision"] },
      fallback: ["text-only"],
    },
  });

  it("builds candidate lists from routes then fallback, de-duped", () => {
    const router = new ModelRouter(cfg);
    expect(router.candidates("actor")).toEqual(["text-only", "vision"]);
  });

  it("filters out non-vision models when vision is required", async () => {
    const router = new ModelRouter(cfg);
    const res = await router.complete({ role: "actor", needsVision: true }, { messages: [{ role: "user", content: "[[mock:text ok]]" }] });
    expect(res.modelId).toBe("vision");
  });

  it("falls back to the next provider on error", async () => {
    const router = new ModelRouter(cfg);
    let calls = 0;
    const flaky: ModelProvider = {
      kind: "mock",
      async complete(spec, req) {
        calls++;
        if (spec.id === "text-only") throw new Error("boom");
        // delegate to a trivial success
        return { text: "recovered", toolCalls: [], usage: { inputTokens: 1, outputTokens: 1 }, modelId: spec.id, finishReason: "stop" };
      },
    };
    router.register(flaky);
    const res = await router.complete({ role: "actor" }, { messages: [{ role: "user", content: "hi" }] });
    expect(res.text).toBe("recovered");
    expect(res.modelId).toBe("vision");
    expect(calls).toBe(2);
  });
});
