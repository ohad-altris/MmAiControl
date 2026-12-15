#!/usr/bin/env node
// End-to-end proof of the interface in a real browser: starts the Core on 127.0.0.1:46100 with a
// temporary data folder, temporary account folders and the stand-in for Claude Code, then drives
// Chromium through login, the frame, connecting two accounts, a Workbench session, and "Continue on
// another account", and the estate pages (map, sites, seats, trading, access log, settings, pause).
// Offline: the estate is fixtures/live-sample.json, a made-up estate in the real answer shapes. Writes screenshots to
// var/e2e/. Exits 0 only when every step passed and the page logged no error.
//
//   node tools/e2e/run.mjs            (after: npm run build && npm run build:ui)
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 46100;
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'e2e test password 1';
const shots = join(ROOT, 'var', 'e2e');
mkdirSync(shots, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), 'mmctl-e2e-'));
const steps = [];
const step = async (name, fn) => {
  const t = Date.now();
  try { await fn(); steps.push({ name, ok: true, ms: Date.now() - t }); console.log(`ok    ${name}`); }
  catch (e) { steps.push({ name, ok: false, error: String(e?.message ?? e).split('\n')[0] }); console.log(`FAIL  ${name}\n      ${String(e?.message ?? e).split('\n').slice(0, 4).join('\n      ')}`); throw e; }
};

const { UserStore } = await import(join(ROOT, 'core', 'dist', 'src', 'local', 'auth.js'));
await new UserStore(join(tmp, 'data', 'users.json')).setPassword('dev', PASSWORD);

const core = spawn(process.execPath, [join(ROOT, 'core', 'dist', 'src', 'cli', 'serve.js'), '--port', String(PORT), '--data', join(tmp, 'data'), '--accounts-dir', join(tmp, 'accounts'),
  '--claude', join(ROOT, 'tools', 'e2e', 'fake-claude.mjs'), '--replay', join(ROOT, 'fixtures', 'live-sample.json')], { stdio: ['ignore', 'pipe', 'pipe'] });
let coreOut = '';
core.stdout.on('data', (d) => { coreOut += d; });
core.stderr.on('data', (d) => { coreOut += d; });
const coreExit = new Promise((r) => { core.on('exit', (code) => r(code)); });

function playwrightChromium() {
  const base = join(homedir(), '.cache', 'ms-playwright');
  const dir = existsSync(base) ? readdirSync(base).filter((d) => /^chromium-\d+$/.test(d)).sort().pop() : undefined;
  return dir ? ['chrome-linux64', 'chrome-linux'].map((d) => join(base, dir, d, 'chrome')).find((f) => existsSync(f)) : undefined;
}

let browser;
let failed = false;
const problems = [];
try {
  await step('the Core starts after its machine-wide port check', async () => {
    const t0 = Date.now();
    while (!coreOut.includes('is on http://')) {
      if (Date.now() - t0 > 60_000 || core.exitCode !== null) throw new Error(`the Core did not start: ${coreOut.trim()}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  });

  try { browser = await chromium.launch(); } catch { browser = await chromium.launch({ executablePath: playwrightChromium() }); }
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text().slice(0, 300)}`); });
  page.on('pageerror', (e) => { problems.push(`page error: ${e.message}`); });
  page.on('request', (r) => { if (!r.url().startsWith(BASE) && !r.url().startsWith(`ws://127.0.0.1:${PORT}`) && !r.url().startsWith('data:')) problems.push(`request left the PC: ${r.url()}`); });
  const typeLine = async (text) => { await page.locator('.xterm').click(); await page.keyboard.type(text); await page.keyboard.press('Enter'); };
  const seen = (text, timeout = 15000) => page.waitForFunction((t) => document.querySelector('.xterm-rows')?.textContent?.replace(/ /g, ' ').includes(t), text, { timeout });

  await step('the login page shows and a wrong password is refused', async () => {
    await page.goto(BASE);
    await page.getByLabel('User').fill('dev');
    await page.getByLabel('Password').fill('not the password');
    // A 401 here is the point of the step; it is not a page fault.
    const before = problems.length;
    await page.getByRole('button', { name: 'Log in' }).click();
    await page.getByRole('alert').filter({ hasText: 'wrong name or password' }).waitFor();
    problems.length = before;
    await page.screenshot({ path: join(shots, '01-login.png') });
  });

  await step('log in; the frame, the site chips and the Estate page show', async () => {
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Log in' }).click();
    await page.locator('.chip.aur', { hasText: 'AUR · up' }).waitFor();
    await page.locator('.chip.ny51', { hasText: 'NY51 · up' }).waitFor();
    await page.locator('.chip.ny5', { hasText: 'NY5 · no stack' }).waitFor();
    await page.getByText('012345678').first().waitFor();
    if ((await page.locator('nav.rail a').count()) !== 15) throw new Error('the rail does not list the 15 pages');
  });

  await step('the estate map draws, says what it shows in words, and a click selects', async () => {
    const canvas = page.locator('canvas[role="img"]');
    await canvas.waitFor();
    const label = await canvas.getAttribute('aria-label');
    if (!/Estate map\./.test(label ?? '') || !/aur/i.test(label ?? '')) throw new Error(`the map has no description: ${label}`);
    const inked = await canvas.evaluate((c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++; return n; });
    if (inked < 5000) throw new Error(`the map is blank (${inked} drawn pixels)`);
    await page.locator('[data-site="aur"]').first().waitFor();
    // The map is drawn only when something changed: a still page costs no frames.
    const frames = await page.evaluate(() => new Promise((res) => { let n = 0; const orig = CanvasRenderingContext2D.prototype.clearRect; CanvasRenderingContext2D.prototype.clearRect = function (...a) { n++; return orig.apply(this, a); }; setTimeout(() => { CanvasRenderingContext2D.prototype.clearRect = orig; res(n); }, 3000); }));
    if (frames > 90) throw new Error(`the map redrew ${frames} times in 3 s with nothing changing`);
    const box = await canvas.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height - 30); // the control PC
    await page.getByRole('heading', { name: 'Control center (this PC)' }).waitFor();
    await page.screenshot({ path: join(shots, '02-estate.png') });
  });

  await step('Sites: services, build against master, clock, link and every read with its rate', async () => {
    await page.locator('.chip.aur').click();
    await page.getByRole('heading', { name: 'Sites' }).waitFor();
    await page.getByRole('heading', { name: 'Services' }).waitFor();
    await page.getByText('sample-aur').first().waitFor();
    await page.getByText('What is read here, and how often').waitFor();
    await page.getByText('meridian /api/v1/orders/working-top').waitFor();
    await page.screenshot({ path: join(shots, '02b-sites.png') });
    await page.goto(`${BASE}/#/sites/ny5`);
    await page.getByText('no answer').first().waitFor();
  });

  await step('Seats: the four AUR seats and the two New York seats, each with windows, gateway and P&L', async () => {
    await page.locator('nav.rail a', { hasText: 'Seats' }).click();
    for (const s of ['aur:MM', 'aur:SP_SECTORS', 'aur:CREDIT_FUTURES', 'aur:ROLL', 'ny51:MM', 'ny51:CRYPTO_CFE']) await page.locator(`[data-seat="${s}"]`).waitFor();
    if ((await page.locator('[data-seat]').count()) !== 6) throw new Error('a seat that does not exist is shown');
    await page.screenshot({ path: join(shots, '02c-seats.png') });
  });

  await step('Trading: positions by book, P&L by seat, fills with filters; no market price and nothing non-display', async () => {
    await page.locator('nav.rail a', { hasText: 'Trading' }).click();
    await page.locator('[data-table="positions"] tbody tr').first().waitFor();
    const all = await page.locator('[data-table="positions"] tbody tr').count();
    await page.goto(`${BASE}/#/trading/positions/aur/ROLL`);
    await page.waitForFunction((n) => { const r = document.querySelectorAll('[data-table="positions"] tbody tr').length; return r > 0 && r < n; }, all);
    await page.goto(`${BASE}/#/trading/pnl`);
    await page.locator('[data-pnl="aur"]', { hasText: 'Credit Futures' }).waitFor();
    await page.locator('[data-pnl="ny51"]', { hasText: 'Crypto CFE' }).waitFor();
    await page.goto(`${BASE}/#/trading/fills`);
    await page.locator('[data-table="fills"] tbody tr').nth(10).waitFor();
    await page.screenshot({ path: join(shots, '02d-fills.png') });
    for (const pg of ['estate', 'sites/aur', 'seats', 'trading/positions', 'trading/pnl', 'trading/fills', 'access', 'settings']) {
      await page.goto(`${BASE}/#/${pg}`);
      await page.waitForTimeout(700);
      const text = await page.evaluate(() => document.body.innerText);
      if (text.includes('71.23') || text.includes('CLF7')) throw new Error(`a non-display value is on the ${pg} page`);
    }
  });

  await step('Access log: every read is listed, and none was refused', async () => {
    await page.locator('nav.rail a', { hasText: 'Access log' }).click();
    await page.locator('[data-table="access"] tbody tr').nth(20).waitFor();
    await page.getByRole('button', { name: 'Show totals by route' }).click();
    await page.locator('[data-table="routes"] tbody tr').nth(20).waitFor();
    const r = await page.evaluate(async () => (await (await fetch('/api/access?kind=refused', { headers: { authorization: `Bearer ${sessionStorage.getItem('mmctl.token')}` } })).json()).rows.length);
    if (r !== 0) throw new Error(`${r} reads were refused`);
    await page.screenshot({ path: join(shots, '02e-access.png') });
  });

  await step('Pause all collection stops every read within a second; Resume starts it again', async () => {
    const newest = () => page.evaluate(async () => (await (await fetch('/api/access?limit=1', { headers: { authorization: `Bearer ${sessionStorage.getItem('mmctl.token')}` } })).json()).rows[0]?.id ?? 0);
    await page.getByRole('button', { name: 'Pause all collection' }).click();
    await page.getByRole('status').filter({ hasText: 'PAUSED by dev' }).waitFor();
    await page.locator('.chip.aur', { hasText: 'AUR · paused' }).waitFor();
    await page.waitForTimeout(1000);
    const a = await newest();
    await page.waitForTimeout(4000);
    const b = await newest();
    if (a !== b) throw new Error(`reads went on after the pause (${b - a} more)`);
    await page.screenshot({ path: join(shots, '02f-paused.png') });
    await page.getByRole('button', { name: 'Resume' }).click();
    await page.locator('.chip.aur', { hasText: 'AUR · up' }).waitFor({ timeout: 20000 });
    await page.waitForFunction(async (was) => ((await (await fetch('/api/access?limit=1', { headers: { authorization: `Bearer ${sessionStorage.getItem('mmctl.token')}` } })).json()).rows[0]?.id ?? 0) > was, b, { timeout: 10000, polling: 500 }).catch(() => { throw new Error('reading did not start again'); });
  });

  await step('Settings: rates inside their bounds, the never-shown list, the size of the history', async () => {
    await page.locator('nav.rail a', { hasText: 'Settings' }).click();
    await page.getByRole('heading', { name: 'Collection rates' }).waitFor();
    await page.getByRole('heading', { name: 'Never shown' }).waitFor();
    await page.getByRole('meter', { name: 'Database size' }).waitFor();
    if ((await page.getByLabel('fast rate in seconds').inputValue()) !== '2') throw new Error('the fast rate is not shown as 2 s');
    await page.screenshot({ path: join(shots, '02g-settings.png') });
    await page.locator('nav.rail a', { hasText: 'Estate' }).click();
  });

  await step('the read-only login: Settings says each site is logged in, as which user, and nothing of the password or the token', async () => {
    await page.goto(`${BASE}/#/settings`);
    const card = page.locator('[data-card="logins"]');
    await card.getByText('control.center').waitFor();
    await card.locator('tr', { hasText: 'AUR' }).getByText('logged in').waitFor({ timeout: 20000 });
    await card.locator('tr', { hasText: 'NY51' }).getByText('logged in').waitFor({ timeout: 20000 });
    const text = await page.evaluate(() => document.body.innerText);
    if (/replay\.token|eyJ/.test(text)) throw new Error('a token is on the Settings page');
    const logins = await page.evaluate(async () => JSON.stringify(await (await fetch('/api/live/logins', { headers: { authorization: `Bearer ${sessionStorage.getItem('mmctl.token')}` } })).json()));
    if (/token|password"\s*:\s*"|hash/i.test(logins.replace(/"problem":"[^"]*"/g, '').replace(/"detail":"[^"]*"/g, ''))) throw new Error(`the logins answer carries a secret field: ${logins.slice(0, 200)}`);
    await page.screenshot({ path: join(shots, '02h-login.png') });
  });

  await step('Trading with the login: books by seat, hunters, rolls and VolBot; Seats say TRADER, blackout and the Guardian', async () => {
    await page.goto(`${BASE}/#/trading/books/aur`);
    await page.locator('[data-view="books"] [data-book]').first().waitFor({ timeout: 20000 });
    await page.screenshot({ path: join(shots, '04a-books.png') });
    await page.goto(`${BASE}/#/trading/hunters/aur`);
    await page.locator('[data-table="hunters"] tbody tr').first().waitFor();
    await page.locator('[data-table="hunts"] tbody tr').first().waitFor();
    await page.screenshot({ path: join(shots, '04b-hunters.png') });
    await page.goto(`${BASE}/#/trading/rolls/aur`);
    await page.locator('[data-table="pairs"] tbody tr').first().waitFor();
    await page.goto(`${BASE}/#/trading/volbot/aur`);
    await page.locator('[data-table="volbot"] tbody tr').first().waitFor();
    await page.screenshot({ path: join(shots, '04c-volbot.png') });
    await page.goto(`${BASE}/#/seats`);
    const mm = page.locator('[data-seat="aur:MM"]');
    for (const t of ['TRADER', 'Blackout', 'Guardian', 'Own book']) await mm.getByText(t, { exact: true }).waitFor();
    if ((await mm.getByText('not read').count()) > 0) throw new Error('a part of the AUR MM seat is not read although the site is logged in');
    await page.screenshot({ path: join(shots, '04d-seats.png') });
  });

  await step('Reference: quoter configurations, carry and its checks, TRADER and blackout, instruments', async () => {
    await page.locator('nav.rail a', { hasText: 'Reference' }).click();
    await page.locator('[data-table="quoters"] tbody tr b').first().waitFor({ timeout: 20000 });
    await page.screenshot({ path: join(shots, '04e-quoters.png') });
    await page.goto(`${BASE}/#/reference/carry/aur`);
    await page.locator('[data-table="carry"] tbody tr b').first().waitFor();
    await page.goto(`${BASE}/#/reference/blackout/aur`);
    await page.locator('[data-table="trader"] tbody tr b').first().waitFor();
    await page.screenshot({ path: join(shots, '04f-blackout.png') });
    await page.goto(`${BASE}/#/reference/instruments/aur`);
    await page.locator('[data-table="instruments"] tbody tr b').first().waitFor();
    const text = await page.evaluate(() => document.body.innerText);
    if (/\bCL[FGHJKMNQUVXZ]\d\b/.test(text)) throw new Error('a crude contract is in the instrument table');
  });

  await step('Timeline: messages, hunts and configuration versions in one stream; filters narrow it', async () => {
    await page.locator('nav.rail a', { hasText: 'Timeline' }).click();
    await page.locator('[data-table="timeline"] tbody tr td.mono').first().waitFor({ timeout: 20000 });
    await page.getByLabel('Span', { exact: true }).selectOption('720');
    await page.waitForFunction(() => { const t = document.querySelector('[data-table="timeline"]')?.textContent ?? ''; return t.includes('message') && t.includes('hunt') && t.includes('configuration'); }, null, { timeout: 20000 });
    await page.locator('svg.density rect').first().waitFor();
    const all = await page.locator('[data-table="timeline"] tbody tr').count();
    await page.getByLabel('Kind', { exact: true }).selectOption('hunt');
    await page.waitForFunction((n) => { const r = [...document.querySelectorAll('[data-table="timeline"] tbody tr')]; return r.length > 0 && r.length < n && r.every((x) => x.children[2]?.textContent === 'hunt'); }, all);
    await page.screenshot({ path: join(shots, '04g-timeline.png') });
    for (const pg of ['trading/books/aur', 'trading/hunters/aur', 'trading/rolls/aur', 'trading/volbot/aur', 'reference/quoters/aur', 'reference/carry/aur', 'reference/blackout/aur', 'reference/instruments/aur', 'timeline', 'seats']) {
      await page.goto(`${BASE}/#/${pg}`);
      await page.waitForTimeout(700);
      const text = await page.evaluate(() => document.body.innerText);
      for (const bad of ['71.23', 'CLF7', '987.65', 'ACC-SAMPLE', 'sample-ledger-host', 'replay.token']) if (text.includes(bad)) throw new Error(`"${bad}" is on the ${pg} page`);
    }
    await page.goto(`${BASE}/#/estate`);
  });

  await step('a page that is not built yet says in which iteration it arrives', async () => {
    await page.locator('nav.rail a', { hasText: 'Incidents' }).click();
    await page.getByText('This page arrives in iteration 6.').waitFor();
  });

  await step('connect two accounts through the login terminal', async () => {
    await page.locator('nav.rail a', { hasText: 'Accounts' }).click();
    await page.locator('.acct').nth(4).waitFor();
    for (const id of ['a1', 'a2']) {
      await page.locator(`.acct[data-account="${id}"]`).getByRole('button', { name: 'Connect' }).click();
      await seen('Type /login');
      await typeLine('/login');
      await seen('Login successful.');
      if (id === 'a1') await page.screenshot({ path: join(shots, '03-connect.png') });
      await typeLine('/exit');
      await page.getByText('The program ended').waitFor();
      await page.getByRole('button', { name: 'Close terminal' }).click();
      await page.locator(`.acct[data-account="${id}"] .pill`, { hasText: /recommended next|connected/ }).waitFor();
    }
    await page.locator('.acct[data-account="a3"] .pill', { hasText: 'not connected' }).waitFor();
  });

  let sessionUrl = '';
  await step('start a Workbench session and talk to it', async () => {
    await page.locator('nav.rail a', { hasText: 'Terminal' }).click();
    await page.getByLabel('Title').fill('E2E session');
    await page.getByRole('button', { name: 'New session' }).click();
    await seen('fake-claude account=a1');
    await seen('env-leak-check: clean');
    await seen('--remote-control MM E2E session'); // Remote Control is on unless the person turns it off
    await typeLine('remember the word HERON');
    await seen('you said: remember the word HERON');
    await seen('[status: Account 1]');
    sessionUrl = page.url();
    // The gauge in the session bar shows what the status line reported.
    await page.locator('.bar2 .gauge', { hasText: '34 %' }).waitFor({ timeout: 15000 });
    await page.screenshot({ path: join(shots, '04-workbench.png') });
  });

  await step('the Accounts page shows the usage and recommends the other account', async () => {
    await page.locator('nav.rail a', { hasText: 'Accounts' }).click();
    await page.locator('.acct[data-account="a1"]', { hasText: '34 %' }).waitFor({ timeout: 15000 });
    await page.locator('.acct[data-account="a1"] .pill', { hasText: 'in use: 1' }).waitFor();
    await page.locator('.acct[data-account="a2"] .pill', { hasText: 'recommended next' }).waitFor();
    await page.screenshot({ path: join(shots, '05-accounts.png') });
  });

  await step('continue on another account: one choice, one click, no login, memory intact', async () => {
    await page.goto(sessionUrl);
    await seen('you said: remember the word HERON'); // reattached: the screen so far is replayed
    await page.getByLabel('Continue on another account').selectOption('a2');
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await seen('fake-claude account=a2');
    await seen('--allow-account-switch');
    await seen('with 1 earlier messages: remember the word HERON');
    await page.locator('.bar2 .pill.acc', { hasText: 'Account 2' }).waitFor();
    await page.locator('.bar2', { hasText: 'Account 1 → Account 2' }).waitFor();
    await typeLine('and now on the second account');
    await seen('you said: and now on the second account');
    await page.screenshot({ path: join(shots, '06-continued.png') });
  });

  await step('stop and resume keep the session', async () => {
    await page.getByRole('button', { name: 'Stop' }).click();
    await page.getByText('Resume reopens the same session').waitFor();
    await page.getByRole('button', { name: 'Resume' }).click();
    await seen('with 2 earlier messages');
  });

  await step('Knowledge: the index is built from files on this PC; search, filter and open a document', async () => {
    await page.locator('nav.rail a', { hasText: 'Knowledge' }).click();
    await page.locator('[data-knowledge-status] .pill.ok', { hasText: 'index ready' }).waitFor({ timeout: 30000 });
    const search = page.getByLabel('Search the records');
    await search.fill('pause all collection');
    await page.locator('.hit', { hasText: 'MmAiControl/CLAUDE.md' }).first().waitFor();
    if (!(await page.locator('.hit mark').count())) throw new Error('the matched words are not marked');
    await page.getByRole('tab', { name: 'Code registries' }).click();
    await page.locator('.hit', { hasText: 'MmAiControl/CLAUDE.md' }).first().waitFor({ state: 'detached' });
    if (await page.locator('.hit .pill', { hasText: /^(record|runbook|document)$/ }).count()) throw new Error('the kind filter let another kind through');
    await search.fill('zzqqxxnothing');
    await page.getByText('Nothing matches').waitFor();
    await search.fill('pause all collection');
    await page.getByRole('tab', { name: 'Everything' }).click();
    const clone = !(await page.locator('[data-knowledge-status]').innerText()).includes('Not on this PC: MarketMaking');
    if (clone) {
      await search.fill('BATCHSTUCK-1213');
      await page.locator('.hit', { hasText: 'docs/program_records/2026-12/BATCHSTUCK-1213.md' }).first().click();
      await page.locator('[data-doc="docs/program_records/2026-12/BATCHSTUCK-1213.md"]').waitFor();
      await page.locator('[data-doc] .hd', { hasText: 'MD PIPELINE DOWN' }).waitFor(); // the record's title
      await page.locator('.doc div.on').first().waitFor(); // the passage that was found is marked
      await page.screenshot({ path: join(shots, '17-knowledge-doc.png') });
      await page.getByRole('link', { name: '← Search' }).click();
      await search.fill('guardian drill');
      await page.getByRole('tab', { name: 'Runbooks' }).click();
      await page.locator('.hit', { hasText: 'guardian_drill_procedure.md' }).first().waitFor();
    } else console.log('      (the MarketMaking clone is not on this PC: only this repository was searched)');
    await page.screenshot({ path: join(shots, '16-knowledge.png') });
    // Words of the query language, typed by a person, are words and nothing more.
    for (const odd of ['" OR 1=1 --', 'body:x* NEAR(', '<img src=x onerror=alert(1)>']) { await search.fill(odd); await page.waitForTimeout(350); }
    await search.fill('');
    const token = await page.evaluate(() => sessionStorage.getItem('mmctl.token'));
    // Nothing that looks like an address or a credential left the index for the page.
    let leaked = '';
    for (const q of ['password', 'ssh address', 'token secret', 'tunnel port']) {
      const r = await (await fetch(`${BASE}/api/knowledge?q=${encodeURIComponent(q)}&limit=50`, { headers: { authorization: `Bearer ${token}` } })).text();
      const m = /(?<![\d.])(?:10|172|192)\.\d{1,3}\.\d{1,3}\.\d{1,3}(?![\d.])/.exec(r);
      if (m) leaked += ` address in the results for "${q}"`;
    }
    if (leaked) throw new Error(leaked);
  });

  const say = async (text) => { await page.getByLabel('Message').fill(text); await page.keyboard.press('Enter'); };
  const turns = (n) => page.waitForFunction((k) => document.querySelectorAll('.chatpane .turnend').length >= k && document.querySelector('.chatpane')?.getAttribute('data-state') === 'ready', n, { timeout: 30000 });
  const lastStep = () => page.locator('.transcript .col > .step').last();

  await step('Ask: a desk chat is Claude Code, step by step; an estate reading is a tool, and its figures are the pages\' figures', async () => {
    await page.locator('nav.rail a', { hasText: 'Ask' }).click();
    await page.locator('.top2 form').getByRole('button', { name: 'New chat' }).click();
    await page.locator('.chatpane .hello', { hasText: 'This is Claude Code' }).waitFor();
    if ((await page.locator('.starters button').count()) < 4) throw new Error('the starter questions are missing');
    await say('FAKE-TOOL what is open at aur?');
    await turns(1);
    await page.locator('.msg.user .bubble', { hasText: 'FAKE-TOOL what is open at aur?' }).waitFor();
    const reading = page.locator('.step[data-tool="mcp__estate__positions"]');
    await reading.locator('.stephead', { hasText: 'Estate reading' }).waitFor();
    await reading.locator('.stephead .det', { hasText: 'positions · aur' }).waitFor();
    await reading.locator('.stephead').click();
    await reading.locator('.io.out', { hasText: 'collection: running' }).waitFor();
    // The reading is made from the same view as the Trading page.
    const token = await page.evaluate(() => sessionStorage.getItem('mmctl.token'));
    const out = await reading.locator('.io.out').innerText();
    const positions = await (await fetch(`${BASE}/api/live/positions?site=aur`, { headers: { authorization: `Bearer ${token}` } })).json();
    const symbol = positions.rows?.[0]?.symbol ?? positions.rows?.[0]?.instrument;
    if (symbol && !out.includes(String(symbol))) throw new Error(`the reading does not show ${symbol}, the first row of the Trading page`);
    if (!/fresh|OLD READING/.test(out)) throw new Error('the reading does not say whether it is fresh');
    await page.locator('.msg.ai', { hasText: 'The estate tools list 16 readings.' }).waitFor();
    await page.locator('.msg.ai', { hasText: 'A tool that is not on the menu answered: refused.' }).waitFor();
    await page.locator('.chatfoot .foot', { hasText: 'claude-fable-5' }).waitFor();
    await page.locator('.chatfoot .foot', { hasText: 'estate readings connected' }).waitFor();
    const text = await page.locator('main').innerText();
    for (const word of ['71.23', 'CLF7']) if (text.includes(word)) throw new Error(`${word} is on the Ask page`);
    await page.screenshot({ path: join(shots, '18-ask.png') });
  });

  await step('Ask: approval by buttons, the seat\'s rules, a question, an agent with its steps, stop, formatting, no crude price, old readings', async () => {
    await say('FAKE-BASH echo hello');
    await page.locator('.askbox', { hasText: 'Nothing happens until you answer' }).waitFor();
    await page.locator('.bar2 [data-testid="chat-state"]', { hasText: 'waiting for you' }).waitFor();
    await page.screenshot({ path: join(shots, '19-ask-approval.png') });
    await page.getByRole('button', { name: 'Allow once' }).click();
    await turns(2);
    await lastStep().locator('.stephead').click();
    await lastStep().locator('.io.out', { hasText: 'ran (not really): echo hello' }).waitFor();
    const deny = JSON.parse(readFileSync(join(ROOT, 'config', 'workbench-settings.json'), 'utf8')).permissions.deny[0].replace(/^Bash\(\*?/, '').replace(/\*?\)$/, '');
    await say(`FAKE-BASH bash op_scripts/${deny} aur`);
    await turns(3);
    await page.locator('.step.refused .io.out', { hasText: 'Refused by the Core' }).waitFor();
    if (await page.locator('.askbox').count()) throw new Error('a forbidden command was put to the person');
    await say('FAKE-QUESTION');
    await page.locator('.askbox legend', { hasText: 'Which site?' }).waitFor();
    await page.locator('.askbox .opt', { hasText: 'NY51' }).click();
    await page.getByRole('button', { name: 'Send answer' }).click();
    await turns(4);
    await page.locator('.msg.ai', { hasText: 'You chose NY51.' }).waitFor();
    await say('FAKE-THINK FAKE-AGENT');
    await turns(5);
    await page.locator('.think summary', { hasText: 'Thought' }).waitFor();
    const agent = page.locator('.step.agent');
    await agent.locator('.stephead', { hasText: 'Agent · Explore' }).waitFor();
    await agent.locator('.agentstat', { hasText: '1 steps' }).waitFor();
    await agent.locator('.stephead').first().click();
    await agent.locator('.inside .step[data-tool="Bash"]').waitFor();
    await agent.locator('.inside .msg.ai', { hasText: 'I found two files.' }).waitFor();
    await say('FAKE-SLOW');
    await page.locator('.md.live').waitFor();
    await page.locator('.working', { hasText: 'Claude Code' }).waitFor();
    await page.getByRole('button', { name: 'Stop' }).click();
    await page.locator('.cnote', { hasText: 'Stopped by a person.' }).waitFor();
    await turns(6);
    await say('plain hello');
    await turns(7);
    await page.locator('.msg.ai .md strong', { hasText: 'bold' }).last().waitFor();
    await page.locator('.msg.ai .md .mdcode code', { hasText: 'const x = 1;' }).last().waitFor();
    await page.locator('.msg.ai .md .mdlist li', { hasText: 'two' }).last().waitFor();
    await say('FAKE-CRUDE how is the estate?');
    await turns(8);
    await page.locator('.msg.ai', { hasText: 'line withheld: non-display instrument' }).waitFor();
    if ((await page.locator('main').innerText()).includes('71.25')) throw new Error('a crude price from the AI reached the page');
    await page.getByLabel('Model', { exact: true }).selectOption('sonnet');
    await page.locator('.cnote', { hasText: 'Set model to sonnet' }).waitFor();
    // The commands of Claude Code are offered as they are typed.
    await page.getByLabel('Message').fill('/comp');
    await page.locator('.cmds button', { hasText: '/compact' }).waitFor();
    await page.getByLabel('Message').fill('');
    // Paused: a reading is still answered, from the last readings, and it says it is old.
    await page.getByRole('button', { name: 'Pause all collection' }).click();
    await say('FAKE-TOOL and while paused?');
    await turns(9);
    await lastStep().locator('.stephead').click();
    await lastStep().locator('.io.out', { hasText: 'collection: PAUSED' }).waitFor();
    await lastStep().locator('.io.out', { hasText: 'OLD READING' }).waitFor();
    await page.screenshot({ path: join(shots, '20-ask-steps.png') });
    await page.getByRole('button', { name: 'Resume' }).click();
  });

  let chatUrl = '';
  await step('Workbench: a development chat in the repository; at a limit it moves to the account with the most room by itself and says so', async () => {
    chatUrl = page.url();
    await page.locator('nav.rail a', { hasText: 'Workbench' }).click();
    await page.locator('.top2 form').getByRole('button', { name: 'New chat' }).click();
    await page.locator('.chatpane .hello', { hasText: 'Claude Code in MmAiControl' }).waitFor();
    await say('remember the word OSPREY');
    await turns(1);
    const first = /\[account (a\d)\]/.exec(await page.locator('.msg.ai').last().innerText())?.[1];
    if (!first) throw new Error('the reply does not say which account it ran on');
    const other = first === 'a1' ? 'a2' : 'a1';
    writeFileSync(join(tmp, 'accounts', first, 'fake-limit-hit'), '');
    await say('what was the word?');
    await page.locator('.cnote.warn', { hasText: 'reached its limit during the turn' }).waitFor({ timeout: 20000 });
    await page.locator('.msg.ai', { hasText: `(earlier: remember the word OSPREY) [account ${other}]` }).waitFor({ timeout: 20000 });
    await page.locator('.msg.user .who', { hasText: 'the Core, after the account change' }).waitFor();
    rmSync(join(tmp, 'accounts', first, 'fake-limit-hit'));
    await page.screenshot({ path: join(shots, '21-workbench-chat.png') });
    await page.locator('nav.rail a', { hasText: 'Accounts' }).click();
    await page.locator(`.acct[data-account="${first}"] .pill`, { hasText: 'weekly limit reached' }).waitFor({ timeout: 15000 });
    await page.goto(sessionUrl);
    await seen('with 2 earlier messages');
  });

  await step('the phone layout shows the same pages', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(shots, '07-phone-session.png') });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    if (overflow) throw new Error('the page is wider than the phone screen');
    const termWidth = await page.evaluate(() => document.querySelector('.xterm-screen')?.clientWidth ?? 0);
    if (termWidth < 100 || termWidth > 390) throw new Error(`the terminal did not fit the phone screen (${termWidth} px wide)`);
    await page.getByRole('button', { name: '‹ Sessions' }).click();
    await page.locator('.sess').first().waitFor();
    await page.screenshot({ path: join(shots, '08-phone-list.png') });
    await page.locator('nav.rail a', { hasText: 'Accounts' }).click();
    await page.locator('.acct').nth(4).waitFor();
    await page.screenshot({ path: join(shots, '09-phone-accounts.png') });
    await page.locator('nav.rail a', { hasText: 'Estate' }).click();
    await page.getByText('012345678').first().waitFor();
    await page.locator('canvas[role="img"]').waitFor();
    await page.screenshot({ path: join(shots, '10-phone-estate.png'), fullPage: false });
    await page.goto(chatUrl);
    await page.locator('.chatpane .turnend').first().waitFor();
    await page.screenshot({ path: join(shots, '22-phone-ask.png'), fullPage: false });
    const chatWidth = await page.evaluate(() => document.querySelector('.transcript')?.scrollWidth ?? 0);
    if (chatWidth > 391) throw new Error(`the chat is wider than the phone screen (${chatWidth} px)`);
    await page.getByRole('button', { name: '‹ Chats' }).click();
    await page.locator('.sess').first().waitFor();
    if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) throw new Error('the Ask page is wider than the phone screen');
    await page.locator('nav.rail a', { hasText: 'Estate' }).click();
    if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) throw new Error('the Estate page is wider than the phone screen');
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  await step('Lock ends the login; the token is gone and the API refuses it', async () => {
    const token = await page.evaluate(() => sessionStorage.getItem('mmctl.token'));
    await page.getByRole('button', { name: 'Lock' }).click();
    await page.getByRole('button', { name: 'Log in' }).waitFor();
    if (await page.evaluate(() => sessionStorage.getItem('mmctl.token'))) throw new Error('the token is still in the tab');
    const r = await fetch(`${BASE}/api/me`, { headers: { authorization: `Bearer ${token}` } });
    if (r.status !== 401) throw new Error(`the old token still works (${r.status})`);
    if ((await context.cookies()).length) throw new Error('a cookie was set');
  });

  await step('the page logged no error and asked nothing outside this PC', async () => {
    if (problems.length) throw new Error(problems.join(' | '));
  });
} catch {
  failed = true;
  if (problems.length) console.log(`      the page said: ${problems.join(' | ')}`);
} finally {
  await browser?.close();
  core.kill('SIGTERM');
  const code = await Promise.race([coreExit, new Promise((r) => setTimeout(() => r('timeout'), 10_000))]);
  if (code === 'timeout') { core.kill('SIGKILL'); failed = true; console.log('FAIL  the Core did not stop on SIGTERM'); }
  else console.log(`ok    the Core stopped (exit ${code}) and its sessions with it`);
  rmSync(tmp, { recursive: true, force: true });
}
console.log(`\n${steps.filter((s) => s.ok).length} of ${steps.length} steps passed; screenshots in ${shots}`);
if (failed) { console.log(`Core output:\n${coreOut}`); process.exitCode = 1; }
