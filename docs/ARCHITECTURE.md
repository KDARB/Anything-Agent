# Architecture

Anything-Agent is organized around one idea: **every capability that might need
to change is a named provider behind a small interface, selected by config.**
Swapping a technique (a model, a scraping method, a browser backend, a captcha
solver) is a config edit, not a code change. That's what makes it fast to
iterate on — by a human or an LLM coding agent.

```
MCP client (Claude, etc.)
        │  tools: capabilities, agent_run, browser_*, session_*
        ▼
┌───────────────────────────────────────────────────────────────┐
│ MCP server (src/server)                                         │
│   thin tools → AgentContext                                     │
└───────────────────────────────────────────────────────────────┘
        │
        ▼
┌───────────────────────────────────────────────────────────────┐
│ AgentContext (src/context.ts) — dependency container            │
│                                                                 │
│  Orchestration (src/orchestration)                              │
│    runAgentTask: LLM tool-use loop + sub-agent fan-out          │
│                                                                 │
│  ModelRouter ──── ModelProvider: anthropic | openai | mock      │
│  BrowserManager ─ BrowserProvider: playwright | cloudflare      │
│  ScrapingRegistry ── Strategy: raw | readability | a11y | llm   │
│  InteractionRegistry ─ Strategy: dom | vision                   │
│  SecretsRegistry ── Provider: env | onepassword                 │
│  SolverRegistry ─── Solver: manual | external                   │
│  PolicyGuard ────── robots.txt · rate limit · allow/deny · auth │
└───────────────────────────────────────────────────────────────┘
```

## The registries (extension points)

| Concern | Interface | Ships with | Add one by… |
|---|---|---|---|
| LLMs | `ModelProvider` | anthropic, openai, mock | implement + `router.register()` |
| Browser | `BrowserProvider` / `BrowserSession` | playwright, cloudflare | implement + `manager.registerProvider()` |
| Scraping | `ScrapingStrategy` | raw, readability, a11y, llm | implement + `registry.register()` |
| Interaction | `InteractionStrategy` | dom, vision | implement + `registry.register()` |
| Secrets | `SecretProvider` | env, onepassword | implement + `registry.register()` |
| Captcha | `CaptchaSolver` | manual, external | implement + `registry.register()` |
| Stealth | `StealthProfile` | none, basic | `registerStealthProfile()` |

Each interface is tiny and lives next to its implementations. To add, say, a
Bitwarden vault or a Firecrawl scraping strategy, copy the nearest sibling file,
implement the interface, register it, and reference it by name in config.

## Model routing (intelligent switching)

`ModelRouter` maps a **role** (`planner`, `actor`, `extractor`, `vision`,
`cheap`) to an ordered list of model ids (`config.models.routes`), falls back to
`config.models.fallback`, and filters candidates by capability (vision/tools)
and an optional quality floor. Among the survivors it orders by **cost or
quality** (`costPerMTokens` / `qualityHint`) — cost-biased for `cheap`/`extractor`,
quality-biased otherwise — with the config order as a stable tie-break. Each
model gets **retry with exponential backoff** on transient errors before the
router falls back to the next candidate. `completeStructured()` forces a
single-tool call so extraction/grounding get validated JSON.

So "use the strong model to plan, the cheapest capable model to extract, a
vision model to ground clicks, retry a blip, and fall back to OpenAI if
Anthropic keeps erroring" is pure config.

## The agent loop

`runAgentTask` (src/orchestration/agent.ts) runs a deliberative tool-use loop:

0. **Plan** (root runs): a cheap planner pass produces an ordered strategy that
   seeds the context and the trace.
1. Send messages + tool defs to the `actor` model.
2. Execute each requested tool against `AgentContext` (navigate, observe,
   extract, act, solve_captcha, save_profile, spawn_subagents, finish). `act`
   returns a before/after page diff so the model gets explicit feedback.
3. **Stuck-detection**: page "signatures" flag no-progress loops and inject a
   re-plan nudge. **Memory compaction** summarizes old turns on long runs.
4. Feed results back; repeat until `finish` or a budget cap (steps, wall-clock,
   sub-agents, **tokens**) trips — budgets end the run gracefully with a result.

Every run has a **runId** (threaded through logs and sub-agents), returns a full
**transcript**, and emits per-step **progress notifications**.

`spawn_subagents` recursively runs child `runAgentTask`s with bounded
concurrency, all sharing one `RunBudget` so the whole tree stays capped, then a
**synthesis** pass merges their results. This is the "spin out and orchestrate
sub-agents" capability.

## Element model

`BrowserSession.state()` tags actionable elements with `data-aa-ref` and returns
a compact `{ref, role, name, editable}` list. Interaction strategies resolve a
target (an explicit `ref` or natural language) to a `ref`; the DOM strategy does
it deterministically, the vision strategy asks a model (optionally with a
screenshot). This keeps the model's view of the page small and stable.

## Why Node-first, Cloudflare-optional

The agent needs long-lived, stateful browser sessions and a full Playwright
runtime — which Workers don't provide. So the server runs on Node (fast,
anywhere), and Cloudflare Browser Rendering plugs in as a *remote browser* via
the `cloudflare` provider. See [DEPLOYMENT.md](./DEPLOYMENT.md).
