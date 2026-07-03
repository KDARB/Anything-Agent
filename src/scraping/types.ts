import type { BrowserSession } from "../browser/types.js";
import type { ModelRouter } from "../models/router.js";

export interface ScrapeInput {
  session: BrowserSession;
  /** Optional natural-language instruction ("get the price and title"). */
  instruction?: string;
  /** Optional JSON Schema the extractor should conform its output to. */
  schema?: Record<string, unknown>;
  /** Available for LLM-backed strategies. */
  router?: ModelRouter;
}

export interface ScrapeResult {
  strategy: string;
  /** Human/agent-readable content (markdown-ish or text). */
  content: string;
  /** Structured data when a schema/instruction produced one. */
  data?: unknown;
  meta?: Record<string, unknown>;
}

/**
 * A ScrapingStrategy turns a live page into content/structured data. Strategies
 * are swappable per call (`strategy` arg on the extract tool) so you can pick
 * the most effective technique for a given site without code changes.
 */
export interface ScrapingStrategy {
  readonly name: string;
  readonly description: string;
  /** True if this strategy needs a model router (won't run key-less). */
  readonly needsModel: boolean;
  extract(input: ScrapeInput): Promise<ScrapeResult>;
}
