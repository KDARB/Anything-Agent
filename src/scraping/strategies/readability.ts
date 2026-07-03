import { Readability } from "@mozilla/readability";
import { JSDOM } from "jsdom";
import type { ScrapingStrategy, ScrapeInput, ScrapeResult } from "../types.js";

/**
 * Mozilla Readability — strips nav/ads/boilerplate and returns the main article
 * content as clean text. Excellent default for content-heavy pages.
 */
export class ReadabilityStrategy implements ScrapingStrategy {
  readonly name = "readability";
  readonly description = "Main-content extraction (Readability). Drops boilerplate; ideal for articles/docs/text pages.";
  readonly needsModel = false;

  async extract({ session }: ScrapeInput): Promise<ScrapeResult> {
    const html = await session.html();
    const url = (await session.state()).url;
    const dom = new JSDOM(html, { url });
    const article = new Readability(dom.window.document).parse();
    if (!article) {
      const text = dom.window.document.body?.textContent?.trim() ?? "";
      return { strategy: this.name, content: text, meta: { fallback: "body-text" } };
    }
    const content = `# ${article.title ?? ""}\n\n${article.textContent?.trim() ?? ""}`;
    return {
      strategy: this.name,
      content,
      data: { title: article.title, byline: article.byline, excerpt: article.excerpt, length: article.length },
      meta: { siteName: article.siteName },
    };
  }
}
