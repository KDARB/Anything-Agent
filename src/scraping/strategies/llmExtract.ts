import type { ScrapingStrategy, ScrapeInput, ScrapeResult } from "../types.js";
import { ReadabilityStrategy } from "./readability.js";
import { AgentError } from "../../util/errors.js";

/**
 * LLM-guided extraction. Reduces the page to clean text (Readability), then
 * asks the `extractor`-role model to return structured data matching the
 * caller's instruction and/or JSON Schema. This is the "understand anything"
 * strategy: it works on arbitrary layouts where selectors would be brittle.
 */
export class LlmExtractStrategy implements ScrapingStrategy {
  readonly name = "llm";
  readonly description = "Model-guided structured extraction against an instruction/schema. Handles arbitrary layouts.";
  readonly needsModel = true;
  private readability = new ReadabilityStrategy();

  async extract(input: ScrapeInput): Promise<ScrapeResult> {
    if (!input.router) throw new AgentError("model_error", "llm extraction strategy requires a model router");
    const base = await this.readability.extract(input);
    const clipped = base.content.slice(0, 24_000);

    const schemaLine = input.schema ? `Return JSON matching this JSON Schema:\n${JSON.stringify(input.schema)}` : "Return a JSON object with the requested fields.";
    const instruction = input.instruction ?? "Extract the key structured information from this page.";

    const res = await input.router.complete(
      { role: "extractor", needsTools: false },
      {
        toolChoice: "none",
        temperature: 0,
        messages: [
          { role: "system", content: "You extract structured data from web page text. Respond with ONLY a single JSON value, no prose, no code fences." },
          { role: "user", content: `${instruction}\n\n${schemaLine}\n\n--- PAGE CONTENT ---\n${clipped}` },
        ],
      },
    );

    const data = safeParseJson(res.text);
    return {
      strategy: this.name,
      content: res.text,
      data,
      meta: { modelId: res.modelId, parsedOk: data !== undefined, usage: res.usage },
    };
  }
}

function safeParseJson(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // Try to salvage the first {...} or [...] block.
    const match = trimmed.match(/[[{][\s\S]*[\]}]/);
    if (match) {
      try {
        return JSON.parse(match[0]);
      } catch {
        /* fall through */
      }
    }
    return undefined;
  }
}
