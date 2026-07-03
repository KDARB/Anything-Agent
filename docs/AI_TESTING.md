# AI-driven testing & LLM-agent iteration

This project is designed so an LLM coding agent can develop and test it in a
tight loop, and so you can validate behavior *with AI agents* end-to-end.

## What makes it AI-ready

1. **Introspection tools.** `capabilities` (MCP tool) and `npm run capabilities`
   emit a machine-readable map of every model, route, strategy, provider, and
   limit. An agent discovers what it can do before writing code.
2. **Typed, total errors.** Every failure is an `AgentError` with a stable
   `code` and `retryable` flag (`src/util/errors.ts`) — agents branch on codes,
   not scraped strings.
3. **One dependency container.** `AgentContext` wires everything from config, so
   a test (or an agent) constructs the whole system in one line with a mock
   config.
4. **Deterministic mock model.** `MockModelProvider` runs the full agent loop
   with **zero API keys**, and accepts scripted directives
   (`[[mock:script navigate {...} ;; extract {...} ;; finish {...}]]`) to drive
   exact tool sequences in tests.
5. **Hermetic fixture site.** `tests/fixtures/site.ts` serves a small app
   in-process, so browser/scraping/interaction code is validated against the
   *real* Chromium with no network.
6. **Small, sibling-shaped modules.** Each capability is a short file next to
   its interface and siblings — the easiest shape for an agent to extend by
   analogy.

## The three test layers

```bash
npm run typecheck     # tsc: contracts hold
npm test              # vitest: unit + real-browser integration (mock model, no keys)
npm run test:ai       # scenario runner (see below)
```

## Scenario-based AI testing

`tests/ai/scenarios.ts` holds natural-language goals, each with:
- a **mockScript** (for hermetic CI runs), and
- a **rubric** (for live grading).

`tests/ai/runner.ts` runs them in one of two modes automatically:

- **MOCK** (default, no keys): drives each scenario with its script and asserts
  the run succeeds. Fast and deterministic — safe for CI.
- **LIVE** (`ANYTHING_AGENT_LIVE=1` + an API key): a real model drives the agent
  from the goal, then an **LLM judge** grades the result against the rubric.

```bash
npm run test:ai
ANYTHING_AGENT_LIVE=1 ANTHROPIC_API_KEY=sk-ant-... npm run test:ai
```

**Add a test = add a scenario.** Append to `SCENARIOS` and both modes pick it up.

## Suggested agent dev loop

1. `npm run capabilities` → understand the current surface.
2. Make a change (add a strategy/provider, tweak the loop).
3. `npm run typecheck && npm test` → contracts + behavior.
4. `npm run test:ai` → goal-level behavior (LIVE before merging if keys exist).
5. Iterate. The mock model keeps steps 3–4 free and fast.
