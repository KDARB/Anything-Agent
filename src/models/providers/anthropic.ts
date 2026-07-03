import Anthropic from "@anthropic-ai/sdk";
import type { ModelProvider, CompletionRequest, CompletionResult, ChatMessage, ToolCall } from "../types.js";
import type { ModelSpec } from "../../config/schema.js";
import { AgentError } from "../../util/errors.js";

/**
 * Anthropic (Claude) provider. Adapts the neutral chat contract to the
 * Messages API, including tool-use round-trips and image content.
 */
export class AnthropicProvider implements ModelProvider {
  readonly kind = "anthropic";
  private clients = new Map<string, Anthropic>();

  private client(spec: ModelSpec): Anthropic {
    const keyEnv = spec.apiKeyEnv ?? "ANTHROPIC_API_KEY";
    const apiKey = process.env[keyEnv];
    if (!apiKey) throw new AgentError("model_error", `Missing Anthropic API key in $${keyEnv}`);
    const baseURL = spec.baseUrlEnv ? process.env[spec.baseUrlEnv] : undefined;
    const cacheKey = `${keyEnv}:${baseURL ?? ""}`;
    let c = this.clients.get(cacheKey);
    if (!c) {
      c = new Anthropic({ apiKey, ...(baseURL ? { baseURL } : {}) });
      this.clients.set(cacheKey, c);
    }
    return c;
  }

  async complete(spec: ModelSpec, req: CompletionRequest): Promise<CompletionResult> {
    const client = this.client(spec);
    const { system, messages } = toAnthropicMessages(req.messages);

    try {
      const useTools = !!(req.tools && req.tools.length) && req.toolChoice !== "none";
      const res = await client.messages.create({
        model: spec.model,
        max_tokens: req.maxOutputTokens ?? spec.maxOutputTokens,
        ...(system ? { system } : {}),
        messages,
        ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
        ...(useTools
          ? {
              tools: req.tools!.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters as Anthropic.Tool.InputSchema })),
              tool_choice: req.toolChoice === "required" ? ({ type: "any" } as const) : ({ type: "auto" } as const),
            }
          : {}),
      });

      let text = "";
      const toolCalls: ToolCall[] = [];
      for (const block of res.content) {
        if (block.type === "text") text += block.text;
        else if (block.type === "tool_use") toolCalls.push({ id: block.id, name: block.name, arguments: (block.input ?? {}) as Record<string, unknown> });
      }
      return {
        text,
        toolCalls,
        usage: { inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens },
        modelId: spec.id,
        finishReason: res.stop_reason === "tool_use" ? "tool_use" : res.stop_reason === "max_tokens" ? "length" : "stop",
      };
    } catch (e) {
      throw new AgentError("model_error", `Anthropic completion failed: ${(e as Error).message}`, { retryable: true, cause: e });
    }
  }
}

type ContentBlockParam = Exclude<Anthropic.MessageParam["content"], string>[number];

function toAnthropicMessages(messages: ChatMessage[]): { system?: string; messages: Anthropic.MessageParam[] } {
  let system: string | undefined;
  const out: Anthropic.MessageParam[] = [];

  for (const m of messages) {
    if (m.role === "system") {
      const t = typeof m.content === "string" ? m.content : "";
      system = system ? `${system}\n\n${t}` : t;
      continue;
    }
    if (m.role === "tool") {
      out.push({
        role: "user",
        content: [{ type: "tool_result", tool_use_id: m.toolCallId ?? "", content: typeof m.content === "string" ? m.content : "", is_error: m.isError }],
      });
      continue;
    }
    if (m.role === "assistant") {
      const blocks: ContentBlockParam[] = [];
      const text = typeof m.content === "string" ? m.content : partsText(m.content);
      if (text) blocks.push({ type: "text", text });
      for (const tc of m.toolCalls ?? []) blocks.push({ type: "tool_use", id: tc.id, name: tc.name, input: tc.arguments });
      out.push({ role: "assistant", content: blocks.length ? blocks : "" });
      continue;
    }
    // user
    out.push({ role: "user", content: toContentBlocks(m.content) });
  }
  return { system, messages: out };
}

function partsText(content: ChatMessage["content"]): string {
  if (typeof content === "string") return content;
  if (!content) return "";
  return content.map((p) => (p.type === "text" ? p.text : "")).join("");
}

function toContentBlocks(content: ChatMessage["content"]): string | ContentBlockParam[] {
  if (content === undefined) return "";
  if (typeof content === "string") return content;
  return content.map((p) =>
    p.type === "text"
      ? ({ type: "text", text: p.text } as Anthropic.TextBlockParam)
      : ({ type: "image", source: { type: "base64", media_type: p.mimeType as "image/png", data: p.dataBase64 } } as Anthropic.ImageBlockParam),
  );
}
