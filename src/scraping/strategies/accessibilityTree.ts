import type { ScrapingStrategy, ScrapeInput, ScrapeResult } from "../types.js";

/**
 * Serializes the browser accessibility tree. This is the most robust structural
 * view for agentic interaction — it mirrors how assistive tech (and many modern
 * web agents) perceive a page, and is resilient to CSS/markup churn.
 */
export class AccessibilityTreeStrategy implements ScrapingStrategy {
  readonly name = "a11y";
  readonly description = "Accessibility tree (roles + names). Robust structural view for reasoning about interactive UIs.";
  readonly needsModel = false;

  async extract({ session }: ScrapeInput): Promise<ScrapeResult> {
    const tree = await session.accessibilityTree();
    const content = renderTree(tree, 0).join("\n");
    return { strategy: this.name, content, data: tree };
  }
}

function renderTree(node: unknown, depth: number): string[] {
  if (!node || typeof node !== "object") return [];
  const n = node as { role?: string; name?: string; value?: string; children?: unknown[] };
  const lines: string[] = [];
  if (n.role) {
    const parts = [n.role];
    if (n.name) parts.push(`"${n.name}"`);
    if (n.value) parts.push(`= ${n.value}`);
    lines.push(`${"  ".repeat(depth)}${parts.join(" ")}`);
  }
  for (const child of n.children ?? []) lines.push(...renderTree(child, depth + (n.role ? 1 : 0)));
  return lines;
}
