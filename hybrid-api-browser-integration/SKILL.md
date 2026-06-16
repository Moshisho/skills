---
name: hybrid-api-browser-integration
description: '**WORKFLOW SKILL** — Blueprint for building an automation that integrates TWO web systems where one side is driven by a REST/HTTP **API** and the other by **headed browser automation** (Playwright), choosing the right mechanism per operation. USE FOR: bulk or repeatable operations that span an API-first system and a UI-only system; tasks where some steps have a clean API but at least one critical step is only reachable through a web UI (an add-on/wizard/SSO-gated screen); building a resumable, supervised script that a human validates first then runs unattended. Concrete recipes include content migration (e.g. Quip → Confluence), cross-tool data sync, and UI-driven bulk actions. KEY TECHNIQUES: hybrid API + browser with a shared authenticated session (`page.request`); human-in-the-loop step mode; env-based secrets; indented glyph logging; scope flags; resumable manifest + state files. DO NOT USE FOR: a one-off manual action; integrations where BOTH sides have first-class APIs (just call the APIs); pure web scraping with no API side (use a scraping skill). INVOKES: file system tools, terminal (node + Playwright), env files for secrets.'
---

# Hybrid API + Browser Integration

A reusable blueprint for connecting **two web systems** when neither pure API nor
pure browser automation is sufficient on its own. You decide, **per operation**,
whether to use a stable REST/HTTP **API** or **headed browser automation**, and
you bind them together with one authenticated session, supervised first by a
human and then run unattended and resumably.

It was distilled from a production Quip → Confluence migration, but the
architecture applies to any two-system integration with this shape.

## When to use this skill

Use it when **all** of the following hold:

- The work spans **two web systems** (a "source"/"system A" and a
  "destination"/"system B"), or one system across two surfaces (its API and its
  UI).
- **Some operations have a clean API**, but **at least one critical operation is
  only reliably reachable through a web UI** (an add-on, an SSO-gated screen, a
  wizard with no public endpoint) — or vice-versa.
- The job is **repeatable / bulk** enough that scripting beats clicking, but you
  want to **validate the flow by hand** before trusting it unattended.

If **both** systems expose first-class APIs for everything you need, skip the
browser entirely and just orchestrate the APIs. If there is no API side at all,
this is plain UI automation/scraping — use a different approach.

## Core architecture — six principles

These are the load-bearing decisions. Keep them when adapting to a new pair of
systems. See [references/architecture.md](./references/architecture.md) for the
detailed rationale and code patterns, and
[references/integration-template.js](./references/integration-template.js) for a
runnable starting point.

### 1. Hybrid API + Browser — pick the right tool per operation

Treat "API vs browser" as a **per-operation** choice, not a project-wide one.

- **Use the API** for anything with a stable, documented endpoint: enumerating
  data, reading metadata, creating/updating structured records. APIs are fast,
  deterministic, paginated and rate-limit-friendly.
- **Use headed browser automation** only for the operation(s) that genuinely
  lack a usable API: an SSO/MFA login, an "Import/Export" add-on, a wizard, a
  screen behind a feature flag.
- **Bind them with one session.** When you authenticate the browser (headed,
  once), Playwright's **`page.request` reuses the browser's session cookies** —
  so you can make the system's REST calls *through the logged-in browser* with
  **no separate API token** to provision, store or rotate. It inherits the
  user's exact permissions.

> Rule of thumb: API for everything that has an API; the browser only for the
> step that doesn't. Share one authenticated context between them.

### 2. Human-in-the-loop — step mode for first runs & debugging

- A `--step` flag pauses before each unit of work and waits for **Enter** in the
  terminal.
- This lets a human complete SSO/MFA login once, then visually verify the first
  few operations before letting it run unattended.
- Offer an inline **`skip`** answer at the prompt so the operator can pass over a
  problematic item without killing the whole run.
- Always keep a **manual login fallback**: attempt automated login, but if
  MFA/SSO blocks it, drop to a "log in, then press Enter" prompt.

### 3. Secrets in env, used securely

- All credentials (API tokens, email, password) live in a **`.env` file that is
  git-ignored** — never hard-coded, never logged.
- Validate required vars at startup and **fail fast** with a clear list of what's
  missing.
- **Never print secrets.** Log a token's *length*, not its value.
- Beware shell tooling that rewrites env vars (e.g. a globally-installed
  `dotenvx` hook). Parsing `.env` manually and always overriding `process.env`
  makes the file the single source of truth. Strip surrounding quotes so
  passwords with special characters load correctly.

### 4. Logging — informative, not noisy

- One line per meaningful step, **indented to show nesting** (item → sub-step).
- Use a small, consistent set of status glyphs (✅ done, ⏭️ skip, ❌ error).
- Show live progress for long phases (`[12/582] Processing "..."`).
- Print enough to debug a failure (the target URL, the item title) but never
  dump raw API bodies or secrets. On UI failures, capture a **screenshot to a
  file** named by id+timestamp rather than flooding the console.

### 5. Flags to control scope

- `--dry-run` — do the read-only/discovery work and print the plan; write
  nothing to the target. Safe to run anytime.
- `--skip-discovery` — reuse the saved manifest instead of re-hitting the source
  API (faster, avoids rate limits on repeated runs).
- `--step` — the human-in-the-loop pause described above.
- Compose them: `--skip-discovery --step` is the typical "resume and supervise"
  invocation.

### 6. Resumable state — save & update progress

- Persist a **state file** (JSON) keyed by stable item ID, recording each item's
  status (`done` / `skipped` / `failed`) and any resulting URL/output.
- **Write it after every item**, so a crash or Ctrl+C never loses progress.
- On startup, skip items already `done` or `skipped`. This makes the script
  idempotent and re-runnable — a multi-hour job becomes something you can stop
  and resume freely.
- Keep **two separate files**: a **manifest** (*what to process* — the immutable
  input from discovery) and **state** (*how far we got* — mutable progress).

## Reference pipeline

The principles compose into a four-phase pipeline. Most integrations fit this
shape even when the specific operations differ.

```mermaid
flowchart TD
  A[Phase 1: Discover via API] --> B[Save manifest.json]
  B --> C[Phase 2: Launch browser, authenticate once]
  C --> D[Phase 3: Create/prepare structure via API through browser session]
  D --> E[Phase 4: Per-item operation — API or UI, whichever fits]
  E --> F[Update state.json after each item]
  F --> E
  E --> G[Write results.csv]
```

## Adapting to a new system pair

1. **Inventory the operations** you need and, for each, decide API vs browser.
   Default to API; reserve the browser for the genuinely UI-only steps.
2. Implement **Phase 1 discovery** with the source's list/tree API → a manifest.
3. Implement **Phase 3 structure** with the destination's API (mind its
   constraints — uniqueness, naming, rate limits).
4. Implement **Phase 4 per-item** work. If it's a UI step, expect to iterate
   selectors against the **real DOM**: widgets are often inside an **iframe**
   (use a scoped frame locator) and menus may have **duplicate-text** elements
   (scope by `role` / `data-testid`).
5. Keep the flags, logging, state file and env handling **as-is** — they're the
   reusable scaffolding.

## Worked example: content migration (Quip → Confluence)

The reference implementation migrated a Quip folder tree into Confluence using
the **"Migrate to Quip"** Confluence add-on (Apps ▸ Import Quip Document). It maps
onto the blueprint as: discover Quip via API (Phase 1), create the Confluence
page hierarchy via API (Phase 3), and import each doc through the add-on UI
(Phase 4 — the one UI-only operation).

Platform-specific lessons worth carrying forward:

- **Duplicate names**: Quip allows many folders/docs with the same name (e.g.
  "Inputs", "Main", "Models"); **Confluence requires page titles to be unique per
  space**. Disambiguate on create by appending the parent name and a counter
  (`Inputs`, `Inputs (Models)`, `Inputs (Models 2)`…). *Generalize:* always check
  the destination's uniqueness/identity constraints before bulk-creating.
- The import widget renders inside a **Forge iframe**
  (`data-testid="hosted-resources-iframe"`) within a modal — target it with a
  scoped `frameLocator`, not the page root.
- Confluence v2 REST uses **kebab-case** params (`space-id`, not `spaceId`) and
  title search is **global**, so filter results by space in code.
- After a successful import, Confluence **redirects the main page to the new
  page** — read `page.url()` once it navigates away from the parent to capture
  the real destination URL.
- Quip's batch threads endpoint can 404 on some instances — fetch individually
  and respect the 50-req/min rate limit (delay + backoff on 503).

See [references/architecture.md](./references/architecture.md) for code patterns
behind every principle.
