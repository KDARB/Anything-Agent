import type { ScrapingStrategy } from "./types.js";
import { RawHtmlStrategy } from "./strategies/rawHtml.js";
import { ReadabilityStrategy } from "./strategies/readability.js";
import { AccessibilityTreeStrategy } from "./strategies/accessibilityTree.js";
import { LlmExtractStrategy } from "./strategies/llmExtract.js";
import { AgentError } from "../util/errors.js";

/**
 * Registry of scraping strategies. Add a strategy by implementing
 * ScrapingStrategy and registering it here (or via `register` at runtime).
 */
export class ScrapingRegistry {
  private strategies = new Map<string, ScrapingStrategy>();

  constructor() {
    for (const s of [new RawHtmlStrategy(), new ReadabilityStrategy(), new AccessibilityTreeStrategy(), new LlmExtractStrategy()]) {
      this.register(s);
    }
  }

  register(s: ScrapingStrategy) {
    this.strategies.set(s.name, s);
  }

  get(name: string): ScrapingStrategy {
    const s = this.strategies.get(name);
    if (!s) throw new AgentError("bad_request", `Unknown scraping strategy "${name}". Available: ${[...this.strategies.keys()].join(", ")}`);
    return s;
  }

  list(): { name: string; description: string; needsModel: boolean }[] {
    return [...this.strategies.values()].map((s) => ({ name: s.name, description: s.description, needsModel: s.needsModel }));
  }
}
