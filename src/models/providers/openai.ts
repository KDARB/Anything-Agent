import OpenAI from "openai";
import type { ModelProvider, CompletionRequest, CompletionResult, ChatMessage, ToolCall } from "../types.js";
import type { ModelSpec } from "../../config/schema.js";
import { AgentError } from "../../util/errors.js";

/**
 * OpenAI (and OpenAI-compatible) provider using the Chat Completions API.
 * Point `baseUrlEnv` at any compatible endpoint (Together, Groq, local, ...)
 * to reuse this adapter for other models.
 */
export class OpenAIProvider implements ModelProvider {
  readonly kind = "openai";
  private clients = new Map<string, OpenAI>();

  private client(spec: ModelSpec): OpenAI {
    const keyEnv = spec.apiKeyEnv ?? "OPENAI_API_KEY";
    const apiKey = process.env[keyEnv];
    if (!apiKey) throw new AgentError("model_error", `Missing OpenAI API key in $${keyEnv}`);
    const baseURL = spec.baseUrlEnv ? process.env[spec.baseUrlEnv] : undefined;
    const cacheKey = `${keyEnv}:${baseURL ?? ""}`;
    let c = this.clients.get(cacheKey);
    if (!c) {
      c = new OpenAI({ apiKey, ...(baseURL ? { baseURL } : {}) });
      this.clients.set(cacheKey, c);
    }
    return c;
  }

  async complete(spec: ModelSpec, req: CompletionRequest): Promise<CompletionResult> {
    const client = this.client(spec);
    try {
      const res = await client.chat.completions.create({
        model: spec.model,
        max_tokens: req.maxOutputTokens ?? spec.maxOutputTokens,
        ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
        messages: toOpenAIMessages(req.messages),
        ...(req.tools && req.tools.length
          ? {
              tools: req.tools.map((t) => ({ type: "function" as const, function: { name: t.name, description: t.description, parameters: t.parameters } })),
              tool_choice: req.toolChoice === "required" ? "required" : req.toolChoice === "none" ? "none" : "auto",
            }
          : {}),
      });
      const choice = res.choices[0];
      const msg = choice?.message;
      const toolCalls: ToolCall[] = (msg?.tool_calls ?? []).flatMap((tc) => {
        if (tc.type !== "function") return [];
        let args: Record<string, unknown> = {};
        try {
          args = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
        } catch {
          /* leave empty on malformed */
        }
        return [{ id: tc.id, name: tc.function.name, arguments: args }];
      });
      return {
        text: msg?.content ?? "",
        toolCalls,
        usage: { inputTokens: res.usage?.prompt_tokens ?? 0, outputTokens: res.usage?.completion_tokens ?? 0 },
        modelId: spec.id,
        finishReason: choice?.finish_reason === "tool_calls" ? "tool_use" : choice?.finish_reason === "length" ? "length" : "stop",
      };
    } catch (e) {
      throw new AgentError("model_error", `OpenAI completion failed: ${(e as Error).message}`, { retryable: true, cause: e });
    }
  }
}

function toOpenAIMessages(messages: ChatMessage[]): OpenAI.Chat.ChatCompletionMessageParam[] {
  const out: OpenAI.Chat.ChatCompletionMessageParam[] = [];
  for (const m of messages) {
    if (m.role === "system") {
      out.push({ role: "system", content: typeof m.content === "string" ? m.content : "" });
    } else if (m.role === "tool") {
      out.push({ role: "tool", tool_call_id: m.toolCallId ?? "", content: typeof m.content === "string" ? m.content : "" });
    } else if (m.role === "assistant") {
      const text = typeof m.content === "string" ? m.content : (m.content ?? []).map((p) => (p.type === "text" ? p.text : "")).join("");
      out.push({
        role: "assistant",
        content: text || null,
        ...(m.toolCalls && m.toolCalls.length
          ? { tool_calls: m.toolCalls.map((tc) => ({ id: tc.id, type: "function" as const, function: { name: tc.name, arguments: JSON.stringify(tc.arguments) } })) }
          : {}),
      });
    } else {
      // user
      if (typeof m.content === "string" || m.content === undefined) {
        out.push({ role: "user", content: m.content ?? "" });
      } else {
        out.push({
          role: "user",
          content: m.content.map((p) =>
            p.type === "text"
              ? ({ type: "text", text: p.text } as OpenAI.Chat.ChatCompletionContentPartText)
              : ({ type: "image_url", image_url: { url: `data:${p.mimeType};base64,${p.dataBase64}` } } as OpenAI.Chat.ChatCompletionContentPartImage),
          ),
        });
      }
    }
  }
  return out;
}
