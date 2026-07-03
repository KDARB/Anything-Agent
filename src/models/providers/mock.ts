import type { ModelProvider, CompletionRequest, CompletionResult } from "../types.js";
import type { ModelSpec } from "../../config/schema.js";

/**
 * Deterministic model used for tests and zero-key local runs.
 *
 * It implements a tiny, predictable "agent brain":
 *  - If a tool named `finish`/`done`/`respond` is offered, it calls it with a
 *    summary so agent loops terminate.
 *  - Otherwise, if any tool is offered and toolChoice != "none", it calls the
 *    first tool with empty args (exercising the tool plumbing).
 *  - Otherwise it echoes a short deterministic text answer.
 *
 * Behavior can be steered in tests by embedding a directive in the latest user
 * message: `[[mock:call TOOL {"json":"args"}]]` or `[[mock:text ...]]`.
 */
export class MockModelProvider implements ModelProvider {
  readonly kind = "mock";

  async complete(spec: ModelSpec, req: CompletionRequest): Promise<CompletionResult> {
    const usage = { inputTokens: 10, outputTokens: 10 };
    const lastUser = [...req.messages].reverse().find((m) => m.role === "user");
    const promptText = typeof lastUser?.content === "string" ? lastUser.content : partsToText(lastUser?.content);

    // Scripted multi-step mode: step through the list using how many assistant
    // turns have already happened as the cursor. Powers agent-loop tests.
    const script = extractScript(promptText);
    if (script) {
      const idx = req.messages.filter((m) => m.role === "assistant").length;
      const step = script[idx];
      if (!step) {
        return { text: "", toolCalls: [{ id: `mock-fin-${idx}`, name: "finish", arguments: { summary: "script complete", success: true } }], usage, modelId: spec.id, finishReason: "tool_use" };
      }
      if (step.kind === "text") return { text: step.text, toolCalls: [], usage, modelId: spec.id, finishReason: "stop" };
      return { text: "", toolCalls: [{ id: `mock-step-${idx}`, name: step.tool, arguments: step.args }], usage, modelId: spec.id, finishReason: "tool_use" };
    }

    const directive = extractDirective(promptText);

    if (directive?.kind === "call") {
      return {
        text: "",
        toolCalls: [{ id: "mock-call-1", name: directive.tool, arguments: directive.args }],
        usage,
        modelId: spec.id,
        finishReason: "tool_use",
      };
    }
    if (directive?.kind === "text") {
      return { text: directive.text, toolCalls: [], usage, modelId: spec.id, finishReason: "stop" };
    }

    const tools = req.tools ?? [];
    const finisher = tools.find((t) => /^(finish|done|respond|final_answer)$/i.test(t.name));
    if (req.toolChoice !== "none" && finisher) {
      return {
        text: "",
        toolCalls: [{ id: "mock-finish", name: finisher.name, arguments: { summary: "mock completion" } }],
        usage,
        modelId: spec.id,
        finishReason: "tool_use",
      };
    }
    if (req.toolChoice === "required" && tools.length > 0) {
      return {
        text: "",
        toolCalls: [{ id: "mock-first", name: tools[0]!.name, arguments: {} }],
        usage,
        modelId: spec.id,
        finishReason: "tool_use",
      };
    }
    return { text: "mock response", toolCalls: [], usage, modelId: spec.id, finishReason: "stop" };
  }
}

function partsToText(content: ChatContent): string {
  if (!content) return "";
  if (typeof content === "string") return content;
  return content.map((p) => (p.type === "text" ? p.text : "")).join(" ");
}
type ChatContent = string | { type: string; text?: string }[] | undefined;

type Directive =
  | { kind: "call"; tool: string; args: Record<string, unknown> }
  | { kind: "text"; text: string };

function extractScript(text: string): Directive[] | undefined {
  const m = text.match(/\[\[mock:script\s+([\s\S]*?)\]\]/);
  if (!m) return undefined;
  return m[1]!
    .split(";;")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      if (s.startsWith("TEXT:")) return { kind: "text", text: s.slice(5).trim() } as Directive;
      const call = s.match(/^(\S+)\s*(\{[\s\S]*\})?$/);
      let args: Record<string, unknown> = {};
      if (call?.[2]) {
        try {
          args = JSON.parse(call[2]);
        } catch {
          /* ignore */
        }
      }
      return { kind: "call", tool: call?.[1] ?? "observe", args } as Directive;
    });
}

function extractDirective(text: string): Directive | undefined {
  const call = text.match(/\[\[mock:call\s+(\S+)\s*(\{[\s\S]*?\})?\]\]/);
  if (call) {
    let args: Record<string, unknown> = {};
    if (call[2]) {
      try {
        args = JSON.parse(call[2]);
      } catch {
        /* ignore malformed test directive */
      }
    }
    return { kind: "call", tool: call[1]!, args };
  }
  const txt = text.match(/\[\[mock:text\s+([\s\S]*?)\]\]/);
  if (txt) return { kind: "text", text: txt[1]!.trim() };
  return undefined;
}
