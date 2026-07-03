# Anything-Agent

A pluggable, **MCP-native** agent for doing things on the web — scraping,
extraction, and full agentic interaction — with intelligent multi-model
orchestration and sub-agents. Plug it into Claude (or any MCP client) and give
it goals in natural language.

> Every hard part is a **swappable provider behind a small interface**, selected
> by config. Change a model, a scraping method, a browser backend, or a captcha
> solver without touching code. That's what makes it fast to iterate on — for
> you and for an LLM coding agent.

## What it does

- **Agentic web tasks** (`agent_run`): give a goal + optional URL; an LLM drives
  a real browser end-to-end — navigate, read, click, type, log in, solve
  challenges, and spawn sub-agents — then returns a summary + structured data
  through MCP.
- **Step-by-step control** (`browser_*`): navigate, observe, extract, act,
  screenshot, solve — for when you want to orchestrate the steps yourself.
- **Swappable techniques**: scraping (`raw` / `readability` / `a11y` / `llm`)
  and interaction (`dom` / `vision`) strategies chosen per call.
- **Plug-and-play + intelligent model switching**: role-based routing
  (`planner`/`actor`/`extractor`/`vision`/`cheap`) across Anthropic, OpenAI, or
  any OpenAI-compatible endpoint, with capability filtering and automatic
  fallback.
- **Sub-agent orchestration**: the agent decomposes work and runs bounded,
  concurrent sub-agents that share one budget.
- **Credentials from your vault**: reference secrets by path (1Password CLI,
  env); values are fetched just-in-time, never stored or logged.
- **Responsible by default**: robots.txt, rate limits, host allow/deny, and an
  explicit authorization gate for sensitive actions. See
  [docs/RESPONSIBLE_USE.md](docs/RESPONSIBLE_USE.md).

## Quick start

```bash
npm install
npx playwright install chromium        # or set ANYTHING_AGENT_CHROME_PATH
npm test                               # 22 tests, no API keys needed (mock model)
npm run capabilities                   # see what the agent can do
```

Run it as an MCP server:

```bash
npm start                              # stdio (Claude Desktop & most clients)
npm run start:http -- --port 8787      # Streamable HTTP for remote clients
```

Wire it into Claude Desktop with [`examples/claude-desktop-config.json`](examples/claude-desktop-config.json).

### Go live

Copy the example config and add your keys:

```bash
npm run capabilities -- --example-config > anything-agent.config.json
cp .env.example .env    # fill in ANTHROPIC_API_KEY / OPENAI_API_KEY
```

With no config file, the server boots zero-config on the deterministic **mock**
model — great for wiring, tests, and demos without keys.

## MCP tools

| Tool | Purpose |
|---|---|
| `capabilities` | Introspect models, routes, strategies, providers, policy, limits |
| `agent_run` | High-level: accomplish a natural-language goal autonomously |
| `browser_navigate` | Open a URL (policy-checked); returns page state. Accepts a `profile` to restore a saved authenticated session |
| `browser_observe` | Current url/title/elements + challenge detection |
| `browser_extract` | Extract content/data via a chosen scraping strategy (LLM strategy uses guaranteed structured output) |
| `browser_act` | click / type / select / scroll (ref or NL target); DOM→vision confidence escalation; secret autofill |
| `browser_screenshot` | PNG screenshot (base64) |
| `browser_solve_captcha` | Run the solver chain (human-in-the-loop by default; external adapter uses detected type + sitekey) |
| `session_save_profile` | Persist cookies/localStorage to a named profile (log in once, reuse — avoids repeat captchas) |
| `session_list` / `session_close` | Manage live browser sessions |

`agent_run` returns a full step **transcript** and a **runId**, and streams
per-step **progress notifications** to clients that request them.

## Intelligence & reliability

The agent is deliberative, not just reactive:

- **Structured outputs** — extraction and element-grounding use provider-native
  forced tool calls, so results are validated JSON, not regex-parsed prose.
- **Confidence escalation** — cheap deterministic DOM matching first; auto-falls
  back to model/vision grounding when unsure.
- **Stuck-detection & re-planning** — page "signatures" detect no-progress loops
  and inject a re-plan nudge instead of burning steps.
- **Up-front planning** — a cheap planner pass produces an ordered strategy the
  actor executes against (and that shows up in the trace).
- **Cost/quality-aware routing** — candidates ordered by cost or quality per
  role, with retry+backoff before falling back to another model.
- **Budgets** — steps, wall-clock, sub-agent count, **and tokens** are all
  capped per run (shared across the sub-agent tree).
- **Sub-agent synthesis** & **memory compaction** keep long runs coherent.

### Login & captcha on production sites

For authorized review of your own platforms (see [`CLAUDE.md`](CLAUDE.md)):
persist an authenticated session once with `session_save_profile`, then reuse it
via `profile` — warmed sessions rarely re-trigger captchas. When a challenge does
appear, the solver chain runs (human-in-the-loop by default; wire the `external`
adapter to a service you're authorized to use — it extracts the widget sitekey
and injects the token for the detected challenge type).

## Configuration (sketch)

```jsonc
{
  "models": {
    "registry": [
      { "id": "claude-strong", "provider": "anthropic", "model": "claude-sonnet-5", "apiKeyEnv": "ANTHROPIC_API_KEY", "supportsVision": true },
      { "id": "claude-fast",   "provider": "anthropic", "model": "claude-haiku-4-5-20251001", "apiKeyEnv": "ANTHROPIC_API_KEY" }
    ],
    "routes": { "planner": ["claude-strong"], "extractor": ["claude-fast"], "vision": ["claude-strong"] },
    "fallback": ["claude-fast"]
  },
  "browser":  { "provider": "playwright", "headless": true, "stealthProfile": "none" },
  "strategies": { "scraping": "readability", "interaction": "dom" },
  "secrets":  { "providers": ["onepassword", "env"], "allowAutofill": false },
  "solvers":  { "providers": ["manual"] },
  "policy":   { "respectRobotsTxt": true, "perHostRpm": 30, "requireAuthorizationFlag": true }
}
```

Full schema with defaults: [`src/config/schema.ts`](src/config/schema.ts).

## Extending (the whole point)

Add a capability by implementing a small interface and registering it — see the
table and examples in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). New model
provider? New scraping strategy? New vault? Copy the nearest sibling file,
implement, register, reference by name in config.

## Deploying

Node-first (Fly/Railway/Render/Docker) for full Playwright + fast, stateful
sessions; Cloudflare Browser Rendering or any CDP endpoint as a remote browser.
See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) and
[`examples/cloudflare-worker`](examples/cloudflare-worker/).

## Testing & AI-readiness

Typecheck, a real-browser unit suite (mock model, no keys), and an AI scenario
runner with an LLM judge. See [docs/AI_TESTING.md](docs/AI_TESTING.md).

```bash
npm run typecheck && npm test && npm run test:ai
```

## Project layout

```
src/
  server/        MCP server + tools
  orchestration/ agent loop, sub-agents, run budget
  models/        provider-neutral chat + router + providers
  browser/       session interface + playwright/cloudflare providers + manager
  scraping/      raw | readability | a11y | llm strategies
  interaction/   dom | vision element-grounding strategies
  secrets/       env | onepassword vault providers
  solvers/       manual | external captcha solvers
  stealth/       stealth profiles (none | basic)
  policy/        robots.txt · rate limit · guard
  config/        Zod schema + loader
  context.ts     dependency container
tests/           unit + fixtures + AI scenario runner
docs/            architecture, responsible use, deployment, AI testing
examples/        Claude Desktop config, Cloudflare Worker bridge
```

## License

MIT
