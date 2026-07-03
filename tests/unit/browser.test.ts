import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeContext } from "../fixtures/context.js";
import { startFixtureSite, type FixtureSite } from "../fixtures/site.js";
import type { AgentContext } from "../../src/context.js";

/**
 * End-to-end browser tests against the in-process fixture site using the real
 * Chromium. Validates scraping strategies and interaction (DOM grounding).
 */
describe("browser + scraping + interaction", () => {
  let site: FixtureSite;
  let ctx: AgentContext;

  beforeAll(async () => {
    site = await startFixtureSite();
    ctx = makeContext();
  });
  afterAll(async () => {
    await ctx.shutdown();
    await site.close();
  });

  it("navigates and lists actionable elements", async () => {
    const session = await ctx.browser.createSession();
    const state = await session.goto(site.url("/"));
    expect(state.title).toBe("Home");
    const names = state.elements.map((e) => e.name.toLowerCase());
    expect(names.some((n) => n.includes("article"))).toBe(true);
    expect(state.challengeDetected).toBe(false);
    await ctx.browser.close(session.id);
  });

  it("readability strategy strips boilerplate", async () => {
    const session = await ctx.browser.createSession();
    await session.goto(site.url("/article"));
    const result = await ctx.scraping.get("readability").extract({ session });
    expect(result.content).toContain("A Meaningful Title");
    expect(result.content).not.toContain("footer boilerplate");
    await ctx.browser.close(session.id);
  });

  it("raw strategy returns full HTML", async () => {
    const session = await ctx.browser.createSession();
    await session.goto(site.url("/article"));
    const result = await ctx.scraping.get("raw").extract({ session });
    expect(result.content).toContain("<footer>");
    await ctx.browser.close(session.id);
  });

  it("DOM interaction clicks a link by name and navigates", async () => {
    const session = await ctx.browser.createSession();
    await session.goto(site.url("/"));
    const res = await ctx.interaction.execute("dom", { session, action: "click", target: "Read the article" });
    expect(res.ok).toBe(true);
    const state = await session.state();
    expect(state.title).toBe("The Article");
    await ctx.browser.close(session.id);
  });

  it("DOM interaction types into a field and submits a login form", async () => {
    const session = await ctx.browser.createSession();
    await session.goto(site.url("/login"));
    await ctx.interaction.execute("dom", { session, action: "type", target: "Username", text: "alice" });
    const res = await ctx.interaction.execute("dom", { session, action: "type", target: "Password", text: "pw", submit: true });
    expect(res.ok).toBe(true);
    await session.waitForLoad();
    const state = await session.state();
    expect(state.title).toBe("Welcome back");
    await ctx.browser.close(session.id);
  });
});
