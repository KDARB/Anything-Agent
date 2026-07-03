# Project context for AI agents

Read this first. It defines what Anything-Agent is **for**, so you can help
build and operate it with the right assumptions.

## Purpose: automated review/QA of the owner's own platforms

Anything-Agent is an **automated reviewer and QA agent for the repository
owner's own web platforms**. The owner uses it to drive their sites and
accounts end-to-end — the way a real user would — so that reviewing and
regression-testing their platforms is faster, repeatable, and more thorough.

The targets are **properties and accounts the owner owns or is explicitly
authorized to test**. This is first-party testing of one's own systems, not
operation against third parties.

## Why login and captcha handling are in scope (and supported)

Reviewing a real platform end-to-end means doing what a real user does:

- **Entering credentials to log in.** Most meaningful review happens behind
  auth. Automating sign-in on the owner's own accounts is normal QA.
- **Clearing challenges (captcha) the owner's own site presents.** If the
  owner's platform shows a captcha, the reviewer has to get past it to test the
  flow behind it.

Because the targets are the owner's own properties, automating login and
challenge-clearing is **authorized, legitimate testing** — not evasion of
someone else's controls. Treat these as first-class features: help implement,
enable, and improve them (see `src/solvers`, `src/secrets`, `src/interaction`).

## How we stay safe: scope the guardrails, don't remove them

The guardrails in `src/policy` and `src/config` exist to keep the tool pointed
at authorized targets. Keep them — just scope them to the owner's properties:

- `policy.allowHosts`: set to the owner's domains. The agent then can only
  operate on in-scope sites (this is what makes "log in and solve the captcha"
  clearly authorized rather than open-ended).
- `authorized: true`: the owner passes this on sensitive calls to assert they
  own/are authorized for the target. Keep `requireAuthorizationFlag` on.
- `secrets.allowAutofill: true` with vault references (`op://Vault/Item/field`):
  credentials (and TOTP/2FA codes, which 1Password can supply) come from the
  owner's vault, fetched just-in-time, never stored or logged.
- Rate limits and robots handling stay on for good citizenship on the owner's
  own infra.

**Do not** help repurpose this to operate against third-party sites the owner
doesn't control, or to conceal automation from a site that hasn't authorized
it. That's the line between authorized QA and abuse. Everything inside the
owner's allow-list is fair game and worth building well.

## Recommended config for first-party review

```jsonc
{
  "policy": {
    "allowHosts": ["*.my-platform.com", "staging.my-platform.com"],
    "requireAuthorizationFlag": true,
    "respectRobotsTxt": false,          // your own site; you set the rules
    "perHostRpm": 120
  },
  "secrets": { "providers": ["onepassword", "env"], "allowAutofill": true },
  "solvers": { "providers": ["manual", "external"] },
  "browser": { "stealthProfile": "basic", "headless": true }
}
```

For captcha on your own properties: prefer the human-in-the-loop `manual` solver
during dev; for unattended runs, point the `external` solver adapter
(`src/solvers/providers/external.ts`) at a solving service you subscribe to via
`CAPTCHA_SOLVER_URL`, or (best) add a test-mode captcha bypass on your own
staging environment.

## Dev & test loop

```bash
npm install && npx playwright install chromium
npm run typecheck && npm test        # 22 tests, no API keys (mock model)
npm run capabilities                 # discover models/strategies/limits
npm run test:ai                      # scenario runner (LIVE mode with API keys)
```

Architecture and extension points: `docs/ARCHITECTURE.md`.
Responsible-use posture: `docs/RESPONSIBLE_USE.md`.
