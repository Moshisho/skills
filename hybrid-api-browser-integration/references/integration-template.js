#!/usr/bin/env node
/**
 * integration-template.js — generic hybrid API + browser integration skeleton.
 *
 * A platform-agnostic skeleton implementing the six core principles from the
 * hybrid-api-browser-integration skill:
 *   1. Hybrid API (discovery + structure) + Browser (auth + UI-only operation)
 *      bound by one authenticated session (page.request reuses browser cookies)
 *   2. Human-in-the-loop --step mode with inline "skip"
 *   3. Secrets in .env, never logged
 *   4. Indented, glyph-based logging
 *   5. --dry-run / --skip-discovery / --step flags
 *   6. Resumable manifest + state files
 *
 * Fill in the four TODO blocks for your specific systems. The naming is generic:
 *   SYSTEM A = the source you read/discover from via API.
 *   SYSTEM B = the destination you write to (API where possible, UI where not).
 *
 * Usage:
 *   node integration-template.js [--dry-run] [--skip-discovery] [--step]
 */

'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { chromium } = require('playwright');

// ─── Load .env manually (override a hostile shell; strip quotes) ───────────────
const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m) {
      let v = m[2].trim();
      if (v.length >= 2 &&
          ((v[0] === '"' && v.at(-1) === '"') || (v[0] === "'" && v.at(-1) === "'"))) {
        v = v.slice(1, -1);
      }
      process.env[m[1]] = v;
    }
  }
}

// ─── Config ────────────────────────────────────────────────────────────────────
const SOURCE_TOKEN = (process.env.SOURCE_TOKEN ?? '').trim();   // System A API key
const SOURCE_ROOT_ID = (process.env.SOURCE_ROOT_ID ?? '').trim();
const DEST_HOST = (process.env.DEST_HOST ?? '').trim();         // System B host
const DEST_EMAIL = (process.env.DEST_EMAIL ?? '').trim();
const DEST_PASS = process.env.DEST_PASS ?? '';

const DEST_BASE = `https://${DEST_HOST}`;
const MANIFEST_FILE = path.join(__dirname, 'integration-manifest.json');
const STATE_FILE = path.join(__dirname, 'integration-state.json');
const RESULTS_FILE = path.join(__dirname, 'integration-results.csv');

const DRY_RUN = process.argv.includes('--dry-run');
const SKIP_DISCOVERY = process.argv.includes('--skip-discovery');
const STEP = process.argv.includes('--step');

const ITEM_DELAY_MS = 2000;

// ─── Utilities ─────────────────────────────────────────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const loadJson = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null);
const saveJson = (f, d) => fs.writeFileSync(f, JSON.stringify(d, null, 2), 'utf8');

function waitForEnter(message) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(message, (answer) => {
      rl.close();
      resolve((answer ?? '').trim());
    });
  });
}

function assertConfig() {
  const missing = [];
  if (!SOURCE_TOKEN) missing.push('SOURCE_TOKEN');
  if (!SOURCE_ROOT_ID) missing.push('SOURCE_ROOT_ID');
  if (!DEST_HOST) missing.push('DEST_HOST');
  if (missing.length) {
    console.error(`❌ Missing required env vars: ${missing.join(', ')}`);
    process.exit(1);
  }
}

// ─── Phase 1: Source discovery (System A — API) ────────────────────────────────
// TODO: implement using SYSTEM A's REST API. Build a manifest:
//   { rootId, groups: [{id, parentId, title, path[]}], items: [{id, parentId, title}] }
// Respect rate limits: add a delay between calls + retry/backoff on 429/503.
async function discoverSource() {
  console.log('\n🔍  Phase 1: Discovering source via API...');
  // const res = await fetch(`${SOURCE_API}/...`, {
  //   headers: { Authorization: `Bearer ${SOURCE_TOKEN}` },
  // });
  throw new Error('discoverSource() not implemented — fill in System A API.');
}

// ─── Phase 3: Prepare destination structure (System B — API via browser) ───────
// TODO: implement using SYSTEM B's API (called through page.request so it reuses
// the browser session). Mind constraints like unique titles → disambiguate.
async function createStructure(page, manifest, state) {
  console.log('\n🗂️   Phase 3: Preparing destination structure...');
  // Returns a map: sourceGroupId -> destinationParentId
  throw new Error('createStructure() not implemented — fill in System B API.');
}

// ─── Phase 4: Per-item operation (System B — API or UI, whichever fits) ─────────
// TODO: perform the per-item work. If it's a UI-only step, drive it with the
// browser; mind iframes + duplicate-text menus. If an API exists, use page.request.
async function processItem(page, { item, parentDestId, total, index }) {
  console.log(`\n[${index}/${total}] Processing "${item.title}"...`);
  // UI path example:
  //   1. Navigate to the canonical parent URL.
  //   2. Open the add-on/wizard (scope menus by role/data-testid).
  //   3. Drive the form (mind iframes: page.getByTestId(..).frameLocator(..)).
  //   4. Wait for completion; capture the resulting URL.
  throw new Error('processItem() not implemented — fill in System B operation.');
}

// ─── Automated login with manual fallback (System B) ───────────────────────────
async function tryAutoLogin(page) {
  if (!DEST_EMAIL || !DEST_PASS) return false;
  console.log('   🔐  Attempting automated login...');
  try {
    await page.locator('input[type="email"], input[name="username"], #username').first().fill(DEST_EMAIL);
    await page.locator('button[type="submit"]').first().click();
    const pw = page.locator('input[type="password"], #password').first();
    await pw.waitFor({ state: 'visible', timeout: 25_000 });
    await pw.fill(DEST_PASS);
    await page.locator('button[type="submit"], input[type="submit"]').first().click();
    await page.waitForURL(new RegExp(DEST_HOST.replace(/\./g, '\\.')), { timeout: 45_000 });
    console.log('   ✅  Automated login succeeded.');
    return true;
  } catch {
    console.log('   ⚠️  Automated login could not complete (MFA/SSO?). Falling back to manual.');
    return false;
  }
}

// ─── Main ───────────────────────────────────────────────────────────────────────
async function main() {
  assertConfig();

  // Phase 1 (or load saved manifest)
  let manifest;
  if (SKIP_DISCOVERY && fs.existsSync(MANIFEST_FILE)) {
    manifest = loadJson(MANIFEST_FILE);
    console.log(`⏭️  Skipping discovery — loaded ${manifest.groups.length} groups, ${manifest.items.length} items.`);
  } else {
    manifest = await discoverSource();
    saveJson(MANIFEST_FILE, manifest);
  }

  if (DRY_RUN) {
    console.log('\n🧪  Dry run — printing plan and exiting.');
    console.log(JSON.stringify(manifest, null, 2));
    return;
  }

  const state = loadJson(STATE_FILE) ?? { groups: {}, items: {} };

  // Phase 2: browser + auth (the shared authenticated session)
  console.log('\n🌐  Phase 2: Launching browser for login...');
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(DEST_BASE, { waitUntil: 'domcontentloaded' });

  if (!(await tryAutoLogin(page))) {
    console.log('\n⚠️  Please log in to the destination in the browser window.');
    await waitForEnter('   Press Enter once you are logged in...');
  }

  // Phase 3: structure
  const sourceToDest = await createStructure(page, manifest, state);

  // Phase 4: per-item operations
  console.log('\n📄  Phase 4: Processing items...');
  const csv = ['sourceId,title,status,destUrl,error'];
  const total = manifest.items.length;

  for (let i = 0; i < manifest.items.length; i++) {
    const item = manifest.items[i];
    const prev = state.items?.[item.id]?.status;
    if (prev === 'done' || prev === 'skipped') {
      console.log(`\n[${i + 1}/${total}] ⏭️  Skip (${prev}) "${item.title}"`);
      csv.push(`${item.id},"${item.title.replace(/"/g, '""')}",${prev},${state.items[item.id].destUrl ?? ''},`);
      continue;
    }

    const parentDestId = sourceToDest[item.parentId] ?? null;

    if (STEP) {
      const answer = await waitForEnter(
        `\n[${i + 1}/${total}] Ready to process "${item.title}". ` +
        `Press Enter to continue, type "skip" to skip (Ctrl+C to stop)...`
      );
      if (answer.toLowerCase() === 'skip') {
        console.log('         ⏭️  Skipped by user.');
        state.items[item.id] = { status: 'skipped', title: item.title };
        saveJson(STATE_FILE, state);
        csv.push(`${item.id},"${item.title.replace(/"/g, '""')}",skipped,,user skip`);
        continue;
      }
    }

    let result;
    try {
      result = await processItem(page, { item, parentDestId, total, index: i + 1 });
    } catch (err) {
      result = { status: 'failed', error: err.message };
      console.error(`         ❌  Error: ${err.message}`);
    }

    state.items[item.id] = { ...result, title: item.title };
    saveJson(STATE_FILE, state); // persist after every item
    csv.push(`${item.id},"${item.title.replace(/"/g, '""')}",${result.status},${result.destUrl ?? ''},${result.error ?? ''}`);

    if (i < manifest.items.length - 1) await sleep(ITEM_DELAY_MS);
  }

  fs.writeFileSync(RESULTS_FILE, csv.join('\n'), 'utf8');
  console.log(`\n📊  Results written to ${RESULTS_FILE}`);
  await browser.close();
}

main().catch((err) => {
  console.error(`\n❌ Fatal: ${err.stack ?? err.message}`);
  process.exit(1);
});
