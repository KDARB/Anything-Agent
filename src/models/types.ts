import type { ModelSpec, ModelRole } from "../config/schema.js";

/**
 * Provider-neutral chat contract. Every model provider adapts these shapes to
 * and from its native API, so the orchestration loop is written once against a
 * single interface and any provider can be dropped in.
 */

export interface TextPart { type: "text"; text: string }
export interface ImagePart { type: "image"; mimeType: string; dataBase64: string }
export type ContentPart = TextPart | ImagePart;

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ToolResultMessage {
  role: "tool";
  toolCallId: string;
  content: string;
  isError?: boolean;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  /** For user/assistant: text or multimodal parts. For system: plain string. */
  content?: string | ContentPart[];
  /** Present on assistant messages that requested tool calls. */
  toolCalls?: ToolCall[];
  /** Present on tool-result messages. */
  toolCallId?: string;
  isError?: boolean;
}

export interface ToolDef {
  name: string;
  description: string;
  /** JSON Schema for the tool's arguments. */
  parameters: Record<string, unknown>;
}

export interface CompletionRequest {
  messages: ChatMessage[];
  tools?: ToolDef[];
  /** Force the model to call a tool if the provider supports it. */
  toolChoice?: "auto" | "required" | "none";
  temperature?: number;
  maxOutputTokens?: number;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export interface CompletionResult {
  /** Assistant text, if any. */
  text: string;
  toolCalls: ToolCall[];
  usage: Usage;
  /** Which model id actually served this (post-routing/fallback). */
  modelId: string;
  finishReason: "stop" | "tool_use" | "length" | "error";
}

export interface ModelProvider {
  /** Provider key, e.g. "anthropic". Matches ModelSpec.provider. */
  readonly kind: string;
  complete(spec: ModelSpec, req: CompletionRequest): Promise<CompletionResult>;
}

export interface RouteContext {
  role: ModelRole;
  /** Set when the request includes images so the router requires vision. */
  needsVision?: boolean;
  needsTools?: boolean;
  /**
   * Selection preference among capable candidates. Defaults by role
   * (cheap/extractor → "cost", planner/actor/vision → "quality").
   */
  prefer?: "cost" | "quality";
  /** Drop candidates whose qualityHint is below this floor. */
  qualityFloor?: number;
}
