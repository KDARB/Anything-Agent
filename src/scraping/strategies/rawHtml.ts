import type { ScrapingStrategy, ScrapeInput, ScrapeResult } from "../types.js";

/** Returns the raw page HTML. The most literal, lossless strategy. */
export class RawHtmlStrategy implements ScrapingStrategy {
  readonly name = "raw";
  readonly description = "Full raw HTML of the page. Lossless but noisy; good when you need exact markup.";
  readonly needsModel = false;

  async extract({ session }: ScrapeInput): Promise<ScrapeResult> {
    const html = await session.html();
    return { strategy: this.name, content: html, meta: { bytes: html.length } };
  }
}
