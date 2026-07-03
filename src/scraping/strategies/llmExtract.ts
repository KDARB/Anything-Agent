import type { ScrapingStrategy, ScrapeInput, ScrapeResult } from "../types.js";
import { ReadabilityStrategy } from "./readability.js";
import { AgentError } from "../../util/errors.js";

/**
 * LLM-guided extraction. Reduces the page to clean text (Readability), then
 * asks the `extractor`-role model to return structured data matching the
 * caller's instruction and/or JSON Schema — using provider-native structured
 * output (a forced tool call), so the result is validated JSON rather than
 * prose we hope to parse. This is the "understand anything" strategy: it works
 * on arbitrary layouts where selectors would be brittle.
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

    const instruction = input.instruction ?? "Extract the key structured information from this page.";
    // When the caller gives no schema, use an open object so the model can
    // choose fields; a forced tool call still guarantees valid JSON.
    const schema = input.schema ?? { type: "object", description: "Extracted fields relevant to the instruction.", additionalProperties: true };

    const { data, modelId, usage } = await input.router.completeStructured(
      { role: "extractor" },
      {
        toolName: "extracted_data",
        temperature: 0,
        schema,
        messages: [
          { role: "system", content: "You extract structured data from web page text. Populate the tool arguments from the page content; use null for anything not present." },
          { role: "user", content: `${instruction}\n\n--- PAGE CONTENT ---\n${clipped}` },
        ],
      },
    );

    return {
      strategy: this.name,
      content: JSON.stringify(data),
      data,
      meta: { modelId, usage },
    };
  }
}
