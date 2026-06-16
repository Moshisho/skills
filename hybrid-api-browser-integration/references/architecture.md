# Architecture & Code Patterns

Detailed rationale and reusable code snippets for the six core principles of a
**hybrid API + browser integration**. The snippets are extracted from a
production Quip → Confluence migration, but each principle is platform-agnostic —
treat the migration specifics as one worked example.

---

## 1. Hybrid API + Browser

### Decide API vs browser per operation

Make the choice operation-by-operation. A useful default: **if a stable API
exists, use it; reserve the browser for the step that has no usable API.**

| Operation (example)               | Mechanism            | Why                                   |
| --------------------------------- | -------------------- | ------------------------------------- |
| Enumerate source data/tree        | Source REST API      | Fast, deterministic, paginated        |
| Create destination records/pages  | Destination REST API | Clean structured write                |
| The UI-only step (import/wizard)  | Browser UI (add-on)  | No reliable API exists                |
| Read destination metadata/URLs    | `page.request` REST  | Reuses the browser's auth             |

### Why `page.request` instead of a separate API token

When you authenticate the destination in a real (headed) browser, Playwright's
`page.request` reuses that browser context's cookies. Authenticated REST calls
"just work" without provisioning, storing or rotating a separate API token — one
less secret to manage, and it inherits the user's exact permissions.

```js
// REST call through the logged-in browser session (no API token needed):
const res = await page.request.get(`${BASE}/api/v2/spaces?keys=${SPACE_KEY}`);
const data = await res.json();
```

> This shared-session trick is what makes the hybrid clean: the browser owns
> authentication, and *both* the UI automation and the REST calls ride on it.

---

## 2. Human-in-the-loop

```js
function waitForEnter(message) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(message, (answer) => {
      rl.close();
      resolve((answer ?? '').trim()); // return the answer so "skip" works
    });
  });
}

if (STEP) {
  const answer = await waitForEnter(
    `\n[${i + 1}/${total}] Ready to process "${item.title}". ` +
    `Press Enter to continue, type "skip" to skip (Ctrl+C to stop)...`
  );
  if (answer.toLowerCase() === 'skip') {
    state.items[item.id] = { status: 'skipped', title: item.title };
    saveJson(STATE_FILE, state); // persist so it isn't retried later
    continue;
  }
}
```

### Automated login with manual fallback

```js
async function tryAutoLogin(page) {
  if (!EMAIL || !PASS) return false;
  try {
    // Two-step form (e.g. Atlassian): email → Continue → password → submit
    await page.locator('input[type="email"], #username').first().fill(EMAIL);
    await page.locator('button[type="submit"]').first().click();
    await page.locator('input[type="password"], #password').first().fill(PASS);
    await page.locator('button[type="submit"]').first().click();
    await page.waitForURL(new RegExp(HOST.replace(/\./g, '\\.')), { timeout: 45_000 });
    return true;
  } catch {
    return false; // MFA/SSO blocked us → caller drops to a manual prompt
  }
}
```

The caller attempts auto-login, then falls back:

```js
if (!(await tryAutoLogin(page))) {
  await waitForEnter('   Please log in in the browser, then press Enter...');
}
```

---

## 3. Secrets in env

### Manual `.env` parsing that survives a hostile shell

A globally-installed `dotenvx` (or similar) can inject *stale* values into the
shell environment before your script runs. Parse the file yourself and always
override, treating the file as the single source of truth. Strip wrapping quotes
so passwords with special chars (`>`, `!`, `^`) load intact.

```js
const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m) {
      let value = m[2].trim();
      if (value.length >= 2 &&
          ((value[0] === '"' && value.at(-1) === '"') ||
           (value[0] === "'" && value.at(-1) === "'"))) {
        value = value.slice(1, -1);
      }
      process.env[m[1]] = value; // ALWAYS override
    }
  }
}
```

- Add `.env` (and any `*-state.json` containing URLs you don't want committed) to
  `.gitignore`.
- Validate at startup: collect missing vars and `process.exit(1)` with a list.
- Log token **length**, never the token: `Verifying token (length: ${t.length})`.

---

## 4. Logging

```js
console.log(`\n[${index}/${total}] Processing "${item.title}"...`);
console.log(`         Target: ${targetUrl}`);   // indented sub-step
console.log(`         ✅  Done`);                 // status glyph
console.log(`         ⏭️  Skipped by user.`);
console.error(`         ❌  Error: ${err.message}`);
```

- Two-space top level, ~9-space sub-steps — the indentation conveys nesting.
- On a UI failure, capture a screenshot to a file named by id+timestamp for
  debugging rather than dumping the DOM to the console:

```js
await page.screenshot({ path: path.join(__dirname, `error-${item.id}-${Date.now()}.png`) });
```

---

## 5. Flags

```js
const DRY_RUN        = process.argv.includes('--dry-run');
const SKIP_DISCOVERY = process.argv.includes('--skip-discovery');
const STEP           = process.argv.includes('--step');
```

| Flag               | Effect                                                        |
| ------------------ | ------------------------------------------------------------ |
| `--dry-run`        | Discover + print plan, write nothing. Always safe.           |
| `--skip-discovery` | Load saved manifest instead of re-querying the source API.   |
| `--step`           | Pause before each item; allow `skip`.                        |

---

## 6. Resumable state

```js
// Skip anything already finished on a previous run:
if (state.items?.[item.id]?.status === 'done' ||
    state.items?.[item.id]?.status === 'skipped') {
  continue;
}

// ...after processing, persist immediately:
state.items[item.id] = { ...result, title: item.title };
saveJson(STATE_FILE, state);   // write after EVERY item
```

- **manifest.json** — what to process (immutable input from discovery).
- **state.json** — how far we got (mutable progress), written after each item.
- **results.csv** — human-readable final report.

This separation means re-running with `--skip-discovery` resumes instantly,
skipping completed work and only attempting failed/remaining items.

---

## UI automation gotchas (the browser-side operation)

These bite almost every UI-only step. Budget time to iterate selectors against
the **real DOM**.

- **Iframes**: add-on/embedded widgets often render in an iframe. Use a scoped
  frame locator:
  `page.getByTestId('modal').frameLocator('iframe[...]').locator(...)`.
  Watch for **two iframes** with the same `data-testid` (one in the page body,
  one in the modal) — scope to the right ancestor.
- **Duplicate-text elements**: the same label (e.g. "Apps") may exist in the top
  nav *and* an overlay menu. Scope by `role="menuitem"` + `data-testid` to hit
  the right one.
- **Canonical URLs**: navigate to the full `/spaces/<KEY>/pages/<id>` form, not a
  short `/pages/<id>` redirect, so the full page chrome (and its menus) loads.
- **Two inputs, same `name`**: widgets sometimes repeat a field name. Scope
  through the nearest labelled ancestor cell/row.
- **Capturing the result URL**: if the UI redirects to a newly-created page after
  the action, wait for the navigation away from the parent and read
  `page.url()`. If it doesn't redirect, look the record up via `page.request`.
- **Restart after code changes**: a long-running supervised process keeps the
  *old* code in memory. After editing selectors, kill and relaunch — the state
  file makes this cheap.

---

## Source-API gotchas

- **Rate limits**: add a fixed delay between calls and retry with backoff on
  `429`/`503`. (The Quip instance was 50 req/min → ~1.3s spacing + a 65s wait on
  503.)
- **Inconsistent batch endpoints**: a documented batch endpoint may 404 on a
  given instance — fall back to fetching items individually.
- **Response shape surprises**: child objects may identify their type by which ID
  field is present (e.g. `folder_id` vs `thread_id`) rather than an explicit
  `type` — inspect a real response before assuming a schema.
