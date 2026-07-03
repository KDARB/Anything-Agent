# Responsible use

Anything-Agent is a powerful automation tool. It's built for uses where **you
have the right to automate the target**: your own sites and accounts, QA and
testing, accessibility, authorized penetration tests, research within a site's
terms, and personal task automation. Please keep it there.

## Primary intended use: first-party platform review

The main use case (see [`CLAUDE.md`](../CLAUDE.md)) is **automated review/QA of
the owner's own platforms** — logging into the owner's own accounts and clearing
challenges the owner's own sites present, to test flows end-to-end. In that
context, credential autofill and captcha handling are **supported, first-class
features**, kept authorized by scoping `policy.allowHosts` to the owner's
domains and asserting `authorized: true`. The guidance below is about keeping
the tool pointed at targets you're authorized to test — not about discouraging
these features on your own properties.

## What the project deliberately does and doesn't ship

The original ask included "solve any captcha," "full access to all websites,"
and "entirely undetectable as a bot." Those capabilities, shipped as turnkey
engines, are exactly what abuse (mass scraping, credential stuffing, fraud)
needs. So instead of shipping bypasses, this project ships **extension points**
and **safe defaults**:

- **Captcha** — ships a *human-in-the-loop* solver (a person solves it; the
  agent waits) and an *adapter* to an external service **you** configure and are
  authorized to use. No built-in automated solver.
- **Stealth** — ships `none` (default) and a modest `basic` profile (realistic
  UA/locale, hides the obvious `navigator.webdriver` tell) for testing sites
  that break under default headless. No turnkey large-scale evasion. The
  interface is pluggable so an authorized operator can supply their own.
- **Credentials** — never stored or hardcoded. Referenced by path (e.g.
  `op://Vault/Item/password`) and fetched just-in-time from your vault (1Password
  CLI, env). Autofill is **off by default** (`secrets.allowAutofill`).
- **Access** — every navigation passes through `PolicyGuard`.

## The guardrails (mechanically enforced)

Configured in `config.policy` and `config.secrets`:

- `respectRobotsTxt` (default **on**) — honors `robots.txt` for navigation.
- `perHostRpm` — per-host rate limiting so you stay polite.
- `allowHosts` / `denyHosts` — restrict where the agent may go.
- `requireAuthorizationFlag` (default **on**) — credential autofill, captcha
  solving, and stealth require the caller to pass `authorized: true`, an
  explicit assertion that you have permission for the target.
- `allowAutofill` (default **off**) — must be enabled to fill secrets at all.

## Your responsibilities

- Only target systems you own or are authorized to access.
- Respect each site's Terms of Service and applicable law (CFAA, computer-misuse
  statutes, GDPR/CCPA, etc.).
- Don't use this to defeat security controls, impersonate users, or evade
  detection for deception.
- Handle scraped data and credentials lawfully and securely.

Tightening the defaults for a shared/hosted deployment (allow-list only,
autofill off, robots on, low RPM) is the recommended posture.
