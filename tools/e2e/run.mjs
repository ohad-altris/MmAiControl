#!/usr/bin/env node
// End-to-end proof of the interface in a real browser: starts the Core on 127.0.0.1:46100 with a
// temporary data folder, temporary account folders and the stand-in for Claude Code, then drives
// Chromium through login, the frame, connecting two accounts, a Workbench session, and "Continue on
// another account", and the estate pages (map, sites, seats, trading, access log, settings, pause).
// Offline: the estate is fixtures/live-sample.json, a made-up estate in the real answer shapes. Writes screenshots to
// var/e2e/. Exits 0 only when every step passed and the page logged no error.
//
//   node tools/e2e/run.mjs            (after: npm run build && npm run build:ui)
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
// 46100 unless another port of the interface's range is named: the application itself may be running on 46100.
const PORT = Number(process.env.E2E_PORT ?? 46100);
if (!Number.isInteger(PORT) || PORT < 46100 || PORT > 46179) throw new Error('E2E_PORT must be 46100 to 46179');
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'e2e test password 1';
const shots = join(ROOT, 'var', 'e2e');
mkdirSync(shots, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), 'mmctl-e2e-'));
const steps = [];
/** What the page showed when a step failed: set once the page exists. */
let shotOnFail = null;
const step = async (name, fn) => {
  const t = Date.now();
  try { await fn(); steps.push({ name, ok: true, ms: Date.now() - t }); console.log(`ok    ${name}`); }
  catch (e) { await shotOnFail?.().catch(() => undefined); steps.push({ name, ok: false, error: String(e?.message ?? e).split('\n')[0] }); console.log(`FAIL  ${name}\n      ${String(e?.message ?? e).split('\n').slice(0, 4).join('\n      ')}`); throw e; }
};

const { UserStore } = await import(join(ROOT, 'core', 'dist', 'src', 'local', 'auth.js'));
await new UserStore(join(tmp, 'data', 'users.json')).setPassword('dev', PASSWORD);

// The invented sample, dated for this run: the Core reads the real clock, and what is news (a lot of the last day, an
// event the scrubber still keeps) is news by its date. The file in the repository keeps its fixed day for the tests.
const SAMPLE = join(tmp, 'sample.json');
{ const made = spawnSync(process.execPath, [join(ROOT, 'tools', 'fixtures', 'make-sample.mjs')], { env: { ...process.env, SAMPLE_NOW: String(Date.now()), SAMPLE_OUT: SAMPLE }, encoding: 'utf8' }); if (made.status !== 0) throw new Error(`the sample could not be written: ${made.stderr}`); }

const core = spawn(process.execPath, [join(ROOT, 'core', 'dist', 'src', 'cli', 'serve.js'), '--port', String(PORT), '--data', join(tmp, 'data'), '--accounts-dir', join(tmp, 'accounts'),
  '--claude', join(ROOT, 'tools', 'e2e', 'fake-claude.mjs'), '--replay', SAMPLE], { stdio: ['ignore', 'pipe', 'pipe'] });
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
  shotOnFail = async () => { await page.screenshot({ path: join(shots, 'failed-step.png') }); console.log(`      page problems so far: ${problems.slice(-5).join(' | ')}`); };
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
    // What is a state is drawn only when something changed; what moves is drawn at the set rate and no faster.
    const frames = await page.evaluate(() => new Promise((res) => {
      const n = { still: 0, moving: 0 }; const orig = CanvasRenderingContext2D.prototype.clearRect;
      CanvasRenderingContext2D.prototype.clearRect = function (...a) { if (this.canvas.classList.contains('motion')) n.moving++; else n.still++; return orig.apply(this, a); };
      setTimeout(() => { CanvasRenderingContext2D.prototype.clearRect = orig; res(n); }, 3000);
    }));
    if (frames.still > 8) throw new Error(`the states of the map were redrawn ${frames.still} times in 3 s with nothing changing`);
    if (frames.moving > 96) throw new Error(`the moving layer drew ${frames.moving} frames in 3 s: more than 30 a second`);
    if (frames.moving < 30) throw new Error(`the moving layer drew only ${frames.moving} frames in 3 s`);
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
    // The reads of a site show the problems first; every read is one press away.
    await page.getByRole('button', { name: /^All \d+ reads$/ }).click();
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
    // The site last looked at is carried from page to page: AUR is named here.
    await page.goto(`${BASE}/#/trading/positions/aur`);
    await page.locator('[data-table="positions"] tbody tr').nth(4).waitFor();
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
    // The sample's events carry fixed times: the span is widened first, or a day later the first 24 hours hold none of them.
    await page.getByLabel('Span', { exact: true }).selectOption('720');
    await page.locator('[data-table="timeline"] tbody tr td.mono').first().waitFor({ timeout: 20000 });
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

  const authed = (path) => page.evaluate(async (p) => { const r = await fetch(p, { headers: { authorization: `Bearer ${sessionStorage.getItem('mmctl.token')}` } }); return { status: r.status, json: await r.json() }; }, path);
  const scrubTo = async (t) => {
    await page.locator('input[aria-label="Moment shown"]').evaluate((el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(v)); el.dispatchEvent(new Event('input', { bubbles: true })); }, t);
  };

  await step('the map moves at the set rate and says in words what moves: link traffic, the relay and its lag, cards, fills; movement can be turned off', async () => {
    await page.goto(`${BASE}/#/estate`);
    const map = page.locator('.map');
    await map.waitFor();
    if ((await map.getAttribute('data-motion')) !== 'on') throw new Error('movement is not on by default');
    await page.waitForFunction(() => Number(document.querySelector('.map')?.getAttribute('data-fps')) > 0, null, { timeout: 8000 });
    const fps = Number(await map.getAttribute('data-fps'));
    if (fps < 24 || fps > 31) throw new Error(`the map moves at ${fps} frames a second, not about 30`);
    const moved = await page.locator('canvas.motion').evaluate((c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++; return n; });
    if (moved < 20) throw new Error(`nothing is drawn on the moving layer (${moved} pixels)`);
    const label = await page.locator('canvas[role="img"]').getAttribute('aria-label');
    if (!/relay 14 ms late \(p99\) · 5 books/.test(label ?? '')) throw new Error(`the relay is not described: ${label}`);
    if (!/AUR up, link up/.test(label ?? '')) throw new Error(`the links are not described: ${label}`);
    // The relay is an object like the others: a click says what was read of it.
    const o = (await authed('/api/estate')).json;
    const aur = o.sites.find((x) => x.site === 'aur');
    if (aur.relay?.srcP99Ms !== 14 || !Array.isArray(aur.seats[0].cards) || aur.seats.every((x) => x.cards.length === 0)) throw new Error('the estate view has no relay or no cards');
    // A fill on the map is who, which side, how much, where and when: no price, and nothing else.
    for (const x of o.pulses) for (const k of Object.keys(x)) if (!['id', 'site', 'seat', 'side', 'qty', 'venue', 'ts'].includes(k)) throw new Error(`a fill on the map carries ${k}`);
    await page.locator('.legend', { hasText: 'frames a second' }).waitFor();
    await page.screenshot({ path: join(shots, '02m-map-moving.png') });
    // Off: nothing moves, nothing is drawn on the moving layer, and the words stay.
    await page.locator('nav.rail a', { hasText: 'Settings' }).click();
    await page.locator('[data-card="display"]').getByLabel('Show movement on the map').uncheck();
    await page.locator('[data-card="display"]').getByText('Saved.').waitFor();
    await page.locator('nav.rail a', { hasText: 'Estate' }).click();
    await page.locator('.map[data-motion="off"]').waitFor();
    const still = await page.evaluate(() => new Promise((res) => { let n = 0; const orig = CanvasRenderingContext2D.prototype.clearRect; CanvasRenderingContext2D.prototype.clearRect = function (...a) { if (this.canvas.classList.contains('motion')) n++; return orig.apply(this, a); }; setTimeout(() => { CanvasRenderingContext2D.prototype.clearRect = orig; res(n); }, 1500); }));
    if (still > 1) throw new Error(`with movement off the moving layer still drew ${still} frames`);
    await page.locator('.legend', { hasText: 'motion off' }).waitFor();
    if (!/relay 14 ms late/.test(await page.locator('canvas[role="img"]').getAttribute('aria-label') ?? '')) throw new Error('with movement off the relay is no longer described');
    const bad = await authed('/api/estate');
    if (bad.json.display.motion !== false) throw new Error('the display setting was not kept by the Core');
    await page.locator('nav.rail a', { hasText: 'Settings' }).click();
    await page.locator('[data-card="display"]').getByLabel('Show movement on the map').check();
    await page.locator('[data-card="display"]').getByLabel('Traffic density').selectOption('high');
    await page.locator('nav.rail a', { hasText: 'Estate' }).click();
    await page.locator('.map[data-motion="on"]').waitFor();
  });

  await step('a broken link is found at a glance: within one look the chip, the map and the card all say which link is down', async () => {
    // The newcomer test of the plan, scripted: one link is broken on purpose (the answer of the Core is changed on its way to the page).
    const breakLink = async (route) => {
      const res = await route.fetch(); const j = await res.json();
      const s = j.sites.find((x) => x.site === 'ny51');
      s.verdict = 'link failed'; s.link = { phase: 'failed', detail: 'ssh: the forward to ny51 was refused', rttMs: null, retryInS: 5 };
      await route.fulfill({ response: res, json: j });
    };
    const redOf = () => page.locator('canvas[role="img"]').evaluate((c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 245 && d[i + 1] >= 70 && d[i + 1] <= 84 && d[i + 2] >= 83 && d[i + 2] <= 97 && d[i + 3] > 200) n++; return n; });
    // The colour of NY51 is itself a red: what is counted is the exact colour of a fault, and how much of it the broken link adds.
    await page.locator('nav.rail a', { hasText: 'Estate' }).click();
    await page.locator('canvas[role="img"]').waitFor();
    const redBefore = await redOf();
    await page.route('**/api/estate', breakLink);
    const t0 = Date.now();
    await page.locator('.chip.ny51', { hasText: 'NY51 · link failed' }).waitFor({ timeout: 10000 });
    await page.waitForFunction(() => /NY51 link failed, link down/.test(document.querySelector('canvas[role="img"]')?.getAttribute('aria-label') ?? ''), null, { timeout: 10000 });
    await page.locator('[data-site="ny51"]', { hasText: 'Not read: ssh: the forward to ny51 was refused' }).waitFor();
    const took = Date.now() - t0;
    if (took > 10000) throw new Error(`the broken link took ${took} ms to show`);
    // On the map the broken link is a red broken line with a cross and the words "link down": red pixels where the link runs.
    const red = await redOf();
    // The letters are drawn sub-pixel on the opaque layer, so few of their pixels are the pure colour: the line and its cross are what is counted.
    if (red - redBefore < 20) throw new Error(`the broken link is not drawn in the colour of a fault (${redBefore} red pixels before, ${red} with it)`);
    // Nothing travels on a link that is down.
    const label = await page.locator('canvas[role="img"]').getAttribute('aria-label');
    if (!/AUR up, link up/.test(label ?? '')) throw new Error(`the other link is no longer described as up: ${label}`);
    await page.screenshot({ path: join(shots, '02n-broken-link.png') });
    await page.unroute('**/api/estate');
    await page.locator('.chip.ny51', { hasText: 'NY51 · up' }).waitFor({ timeout: 10000 });
  });

  await step('the time scrubber: a moment in the past is shown from what was written down, named as replay on every page, and "Back to now" returns', async () => {
    const scrub = page.locator('.scrub');
    if ((await scrub.getAttribute('data-replay')) !== 'now') throw new Error('the scrubber does not start at now');
    // Something to see: collection is paused for long enough to be written down, then resumed.
    await page.getByRole('button', { name: 'Pause all collection' }).click();
    await page.locator('.chip.aur', { hasText: 'AUR · paused' }).waitFor();
    // The slider moves in looks of ten seconds, so the moment asked for lands within five seconds of this one: well inside the pause.
    await page.waitForTimeout(25000);
    const paused = Date.now() - 8000;
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'Resume' }).click();
    await page.locator('.chip.aur', { hasText: 'AUR · up' }).waitFor({ timeout: 20000 });
    await page.waitForTimeout(11000);
    const h = (await authed('/api/live/history')).json;
    if (h.every !== 10000 || h.runs.length !== 1 || h.runs[0].to < paused) throw new Error(`the history does not cover the run: ${JSON.stringify(h).slice(0, 200)}`);
    await scrubTo(paused);
    await page.waitForFunction(() => document.querySelector('.scrub')?.getAttribute('data-replay') !== 'now');
    const note = page.locator('.scrubnote');
    await note.getByText('not now').waitFor();
    if (!(await page.locator('.app').getAttribute('class')).includes('replaying')) throw new Error('the frame is not marked while a past moment is shown');
    // The page shows then: AUR was paused. The top bar shows now: AUR is up.
    await page.locator('[data-site="aur"]', { hasText: 'paused' }).first().waitFor({ timeout: 8000 });
    await page.locator('.chip.aur', { hasText: 'AUR · up' }).waitFor();
    await page.screenshot({ path: join(shots, '02o-replay.png') });
    // Every estate page follows, and each asks the Core for that moment.
    const asked = [];
    const onReq = (r) => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/') && u.searchParams.has('at')) asked.push(u.pathname); };
    page.on('request', onReq);
    for (const [link, wait] of [['Sites', 'table.tbl tbody tr'], ['Seats', '.card'], ['Trading', 'table[data-table="positions"] tbody tr'], ['Reference', 'table'], ['Timeline', 'table[data-table="timeline"]'], ['Access log', 'table tbody tr']]) {
      await page.locator('nav.rail a', { hasText: link }).first().click();
      await page.locator(`main ${wait}`).first().waitFor({ timeout: 8000 });
      await note.getByText('this page shows').waitFor();
    }
    await page.waitForTimeout(600);
    page.off('request', onReq);
    for (const path of ['/api/live/site', '/api/live/seats', '/api/live/positions', '/api/live/reference', '/api/live/timeline', '/api/access']) if (!asked.includes(path)) throw new Error(`${path} was not asked for the moment shown`);
    // The two pictures of Trading follow too, and the map says in words that it shows another time.
    asked.length = 0; page.on('request', onReq);
    await page.goto(`${BASE}/#/trading/skyline/aur`);
    await page.locator('svg.skyline rect.bar').first().waitFor({ timeout: 8000 });
    await page.locator('.tabs button', { hasText: 'Quote depth' }).click();
    await page.locator('[data-card="heat"]').waitFor();
    await page.waitForTimeout(800);
    page.off('request', onReq);
    if (!asked.includes('/api/live/heat') || !asked.includes('/api/live/positions')) throw new Error(`the skyline and the heat-map did not ask for the moment shown: ${asked.join(' ')}`);
    await page.locator('nav.rail a', { hasText: 'Estate' }).click();
    await page.waitForFunction(() => /as it was at .* UTC, not now/.test(document.querySelector('canvas[role="img"]')?.getAttribute('aria-label') ?? ''), null, { timeout: 8000 });
    if (await page.getByRole('button', { name: 'Ask about this' }).count()) throw new Error('a question about now is offered on a page that shows another time');
    // The answer for then is not the answer for now, and says which moment it is.
    const then = (await authed(`/api/estate?at=${Math.round(paused / 1000) * 1000}`)).json;
    if (then.paused !== true || then.replay?.covered !== true || then.now > paused + 1000) throw new Error(`the estate at the moment is not as it was: ${JSON.stringify({ paused: then.paused, replay: then.replay })}`);
    if ((await authed('/api/estate')).json.paused !== false) throw new Error('the estate now is not running');
    // A page that is about now says so.
    await page.locator('nav.rail a', { hasText: 'Accounts' }).click();
    await note.getByText('this page is always about now').waitFor();
    // Stepping and returning.
    const at0 = Number(await scrub.getAttribute('data-replay'));
    await page.getByRole('button', { name: 'Back ten seconds' }).click();
    await page.waitForFunction((a) => Number(document.querySelector('.scrub')?.getAttribute('data-replay')) === a - 10000, at0);
    await page.getByRole('button', { name: 'Forward ten seconds' }).click();
    await page.waitForFunction((a) => Number(document.querySelector('.scrub')?.getAttribute('data-replay')) === a, at0);
    // Play: the moment moves forward by itself, and stops when told.
    await scrub.getByRole('button', { name: 'Play' }).click();
    await page.waitForFunction((a) => { const v = document.querySelector('.scrub')?.getAttribute('data-replay'); return v === 'now' || Number(v) > a; }, at0, { timeout: 5000 });
    if (await scrub.getByRole('button', { name: 'Stop' }).count()) await scrub.getByRole('button', { name: 'Stop' }).click();
    if ((await scrub.getAttribute('data-replay')) !== 'now') await page.getByRole('button', { name: 'Back to now' }).click();
    await page.waitForFunction(() => document.querySelector('.scrub')?.getAttribute('data-replay') === 'now');
    if ((await page.locator('.app').getAttribute('class')).includes('replaying')) throw new Error('the frame is still marked after returning to now');
    // What cannot be shown is refused, not invented.
    const before = problems.length;
    for (const q of ['at=abc', `at=${Date.now() + 3600000}`, `at=${Date.now() - 8 * 86400000}`, 'at=1&at=2']) { const r = await authed(`/api/estate?${q}`); if (r.status !== 400) throw new Error(`/api/estate?${q} answered ${r.status}`); }
    if ((await authed(`/api/me?at=${paused}`)).status !== 400) throw new Error('a route that is not a view of the estate took a moment');
    problems.length = before;
  });

  await step('Trading: the P&L skyline by seat and the heat-map of our own resting size; no market price on either', async () => {
    await page.goto(`${BASE}/#/trading/skyline/aur`);
    const sky = page.locator('svg.skyline');
    await sky.waitFor();
    if ((await sky.locator('rect.bar').count()) < 4) throw new Error('the skyline has too few bars');
    if ((await sky.locator('g[data-seat]').count()) < 2) throw new Error('the skyline is not grouped by seat');
    if ((await sky.locator('rect.bar.neg').count()) < 1 || (await sky.locator('rect.bar.pos').count()) < 1) throw new Error('the sample should show a profit and a loss');
    if (!/grouped by owner seat/.test(await sky.getAttribute('aria-label') ?? '')) throw new Error('the skyline has no description');
    await page.screenshot({ path: join(shots, '02p-skyline.png') });
    await page.locator('.tabs button', { hasText: 'Quote depth' }).click();
    const heat = page.locator('table[data-table="heat"]');
    await heat.waitFor({ timeout: 15000 });
    if ((await heat.locator('tbody tr').count()) < 4) throw new Error('the heat-map has too few instruments');
    if ((await heat.locator('td.gap').count()) < 1) throw new Error('the columns before the application began reading are not marked as not read');
    if ((await heat.locator('td[style]').count()) < 4) throw new Error('no resting size is drawn');
    const text = await page.locator('main').innerText();
    for (const word of ['987.65', '71.23', 'CLF7']) if (text.includes(word)) throw new Error(`the page shows ${word}`);
    const j = JSON.stringify((await authed('/api/live/heat?site=aur&minutes=30')).json);
    for (const word of ['987.65', '71.23', 'CLF7', 'price']) if (j.includes(word)) throw new Error(`the heat-map answer holds ${word}`);
    await page.screenshot({ path: join(shots, '02q-heat.png') });
  });

  await step('Trading: the quote ribbon of one instrument shows our size on each side and our fills over time, in a picture and in words, with no price', async () => {
    await page.goto(`${BASE}/#/trading/depth/aur`);
    // From the heat-map, the name of an instrument leads to its ribbon.
    await page.locator('table[data-table="heat"] tbody tr th a').first().click();
    const rib = page.locator('svg.ribbon');
    await rib.waitFor({ timeout: 15000 });
    const label = await rib.getAttribute('aria-label') ?? '';
    if (!/both sides quoted for \d+ (s|min), one side for \d+ (s|min), nothing resting for \d+ (s|min), not read for \d+ (s|min); \d+ fills?$/.test(label)) throw new Error(`the ribbon does not say in words what it shows: ${label}`);
    if ((await rib.locator('g rect').count()) < 2) throw new Error('no resting size is drawn on the ribbon');
    if ((await rib.locator('rect[fill="url(#ribgap)"]').count()) < 1) throw new Error('the time before the application began reading is not marked as not read');
    if (!/bid \d+ · ask \d+/.test(await page.locator('[data-ribbon-summary]').innerText())) throw new Error('the ribbon does not say the sizes of now in words');
    // The sample's fills are of 14 December, outside any window of now: the page says that no fill is in the window, and
    // the answer for an instrument that has fills carries none of their prices. (A fill inside the window is drawn as a
    // triangle and listed under the ribbon: the answer for that case is proven in history.test.ts.)
    const all = (await authed('/api/live/fills?site=aur&limit=5')).json.rows;
    const id = all[0]?.instrumentId;
    if (typeof id !== 'number') throw new Error('the sample has no fill at AUR');
    await page.goto(`${BASE}/#/trading/ribbon/aur/${id}`);
    await page.locator(`svg.ribbon[data-ribbon="${id}"]`).waitFor({ timeout: 15000 });
    await page.locator('[data-card="ribbon"]').getByText('No fill of the desk on this instrument in the window').waitFor();
    // The window can be widened, and the instrument chosen from the list.
    await page.locator('.tabs button', { hasText: '1 hour' }).last().click();
    await page.waitForFunction(() => /of 360 looks read/.test(document.querySelector('[data-card="ribbon"] .hd')?.textContent ?? ''), null, { timeout: 15000 });
    if ((await page.getByLabel('Instrument').locator('option').count()) < 4) throw new Error('the instruments the desk rests orders on are not offered');
    const text = await page.locator('main').innerText();
    for (const word of ['987.65', '71.23', 'CLF7']) if (text.includes(word)) throw new Error(`the page shows ${word}`);
    const j = JSON.stringify((await authed(`/api/live/ribbon?site=aur&instrument=${id}&minutes=15`)).json);
    for (const word of ['987.65', '71.23', 'CLF7', 'price', String(all[0]?.price)]) if (j.includes(word)) throw new Error(`the ribbon answer holds ${word}`);
    await page.screenshot({ path: join(shots, '02u-ribbon.png') });
  });

  await step('Timeline: the time of an event takes every page to that moment; a moment nothing was kept for says so and shows nothing as if it were', async () => {
    await page.goto(`${BASE}/#/timeline`);
    await page.locator('table[data-table="timeline"] tbody tr').first().waitFor();
    const before = problems.length;
    // The sample's events carry fixed times (14 December 2026): a day later they are outside the page's first span of 24 hours.
    await page.getByLabel('Span', { exact: true }).selectOption('168');
    await page.locator('table[data-table="timeline"] tbody tr button.linkbtn').first().click();
    await page.waitForFunction(() => document.querySelector('.scrub')?.getAttribute('data-replay') !== 'now');
    // The sample's events are from before this run of the Core: nothing was written down then.
    await page.locator('.scrubnote', { hasText: 'the application was not looking at this moment' }).waitFor();
    await page.locator('nav.rail a', { hasText: 'Estate' }).click();
    await page.locator('main .err, main .sub', { hasText: 'nothing is kept for that moment' }).first().waitFor({ timeout: 8000 });
    if (await page.locator('main [data-site]').count()) throw new Error('the estate of another moment is shown under a moment nothing was kept for');
    await page.getByRole('button', { name: 'Back to now' }).click();
    await page.locator('main [data-site="aur"]').first().waitFor({ timeout: 8000 });
    problems.length = before;
  });

  await step('a name that is no page says so', async () => {
    await page.goto(`${BASE}/#/nowhere`);
    await page.getByText('There is no page with this name.').waitFor();
    await page.goto(`${BASE}/#/estate`);
  });

  /** A call of the page's own API, with the page's own login: for what a step needs to set up, never to check. */
  const post = (path, body) => page.evaluate(async ([p, b]) => { const r = await fetch(p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-MMCTL': '1', Authorization: `Bearer ${sessionStorage.getItem('mmctl.token')}` }, body: JSON.stringify(b) }); return r.status; }, [path, body]);

  await step('the Watcher: the incidents the sample was made to show are open, and the top bar, the rail, the map and the strip under it all say so', async () => {
    // A Guardian that fired on the Roll seat, and a lot without its hedge at two sites: rules with no hold, open since the first round.
    await page.locator('a.chip[data-incidents]').filter({ hasText: /\d+ incidents/ }).waitFor({ timeout: 60000 });
    const n = Number(await page.locator('a.chip[data-incidents]').getAttribute('data-incidents'));
    if (!(n >= 3)) throw new Error(`the top bar counts ${n} open incidents, not the three the sample holds`);
    if (((await page.locator('nav.rail a .it.open').textContent()) ?? '').replace(/\D/g, '') !== String(n)) throw new Error('the rail does not show the same count');
    const strip = page.locator('[data-strip="incidents"]');
    await strip.locator('li', { hasText: 'Roll at AUR: its Guardian watchdog fired and was not re-armed' }).waitFor();
    await strip.locator('li', { hasText: 'AUR: 1 lot open without its hedge' }).waitFor();
    // On the map each is a mark in a corner of its object, in the colour of its severity: here "high", an orange triangle.
    const orange = await page.locator('canvas[role="img"]').evaluate((c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let k = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 250 && Math.abs(d[i + 1] - 143) < 6 && Math.abs(d[i + 2] - 63) < 6 && d[i + 3] > 200) k++; return k; });
    if (orange < 60) throw new Error(`the incidents are not marked on the map (${orange} pixels in the colour of a high incident)`);
    // A line of the strip selects its object: the side panel shows the seat.
    await strip.locator('li', { hasText: 'Roll at AUR' }).getByRole('button').click();
    await page.locator('aside.side h2', { hasText: 'Seat Roll' }).waitFor();
    await page.screenshot({ path: join(shots, '02q-estate-incidents.png') });
    // Follow: a new incident selects its object by itself. The lot rule is switched off and on, so its incidents open anew.
    await page.getByLabel('Follow new incidents').check();
    await page.locator('aside.side').getByLabel('Select on the map').selectOption('relay');
    await page.locator('aside.side h2', { hasText: 'Relay' }).waitFor();
    if ((await post('/api/watch/rule', { id: 'naked-lot', setting: { on: false } })) !== 200) throw new Error('the rule could not be switched off');
    await page.waitForFunction(() => !/lot open without its hedge/.test(document.querySelector('[data-strip="incidents"]')?.textContent ?? ''), null, { timeout: 20000 });
    if ((await post('/api/watch/rule', { id: 'naked-lot', setting: { on: true } })) !== 200) throw new Error('the rule could not be switched on');
    await strip.locator('li', { hasText: '1 lot open without its hedge' }).first().waitFor({ timeout: 20000 });
    await page.waitForFunction(() => /^(AUR|NY51)/.test(document.querySelector('aside.side .hd')?.textContent ?? ''), null, { timeout: 10000 });
    await page.getByLabel('Follow new incidents').uncheck();
  });

  let rollUrl = '';
  await step('Incidents: one incident with what was read, acknowledged, noted and closed by a person; a diagnosis cannot be asked while no account is connected', async () => {
    await page.locator('nav.rail a', { hasText: 'Incidents' }).click();
    const table = page.locator('[data-table="incidents"]');
    await table.locator('tr[data-rule="guardian-fired"]').waitFor();
    // Closed by the rule being switched off a moment ago: listed under Closed, with the reason.
    await page.getByRole('button', { name: 'Closed', exact: true }).click();
    await table.locator('tr[data-rule="naked-lot"]').first().waitFor();
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    await page.getByLabel('Severity').selectOption('critical');
    await table.getByText(/No incident matches/).waitFor();
    await page.getByLabel('Severity').selectOption('');
    await table.locator('tr[data-rule="guardian-fired"] a').click();
    const card = page.locator('[data-incident]');
    await card.getByText('watchdog state: killed').waitFor();
    await card.getByText('a quote-stop was sent', { exact: true }).waitFor();
    await card.getByText("A seat's Guardian watchdog fired and was not re-armed, or a quote-stop was sent for the seat").waitFor();
    rollUrl = page.url();
    await card.getByRole('button', { name: 'Acknowledge', exact: true }).click();
    await card.getByText(/ago by dev/).waitFor();
    await card.getByLabel('A note on this incident').fill('the desk knows: the Roll seat is away until tomorrow');
    await card.getByRole('button', { name: 'Add note' }).click();
    await card.locator('ul.notes li', { hasText: 'the desk knows: the Roll seat is away until tomorrow' }).waitFor();
    // No account is connected yet: the AI cannot be asked, the page says why, and nothing was started.
    const before = problems.length;
    await card.getByRole('button', { name: 'Ask for a first diagnosis' }).click();
    await card.getByRole('alert').filter({ hasText: /cannot be asked now/ }).waitFor();
    problems.length = before;
    await page.screenshot({ path: join(shots, '02r-incident.png') });
    // "Ask about this" and "Open a development chat" prepare a message; neither sends anything.
    await card.getByRole('button', { name: 'Open a development chat' }).click();
    await page.waitForFunction(() => location.hash.startsWith('#/code'));
    if (!/Guardian watchdog fired/.test(await page.evaluate(() => sessionStorage.getItem('mmctl.devDraft') ?? ''))) throw new Error('the message for the development chat was not prepared');
    await page.evaluate(() => { sessionStorage.removeItem('mmctl.devDraft'); });
    await page.goto(rollUrl);
    // Closed by hand: it leaves the open list and is not opened again while the Guardian is still fired.
    page.once('dialog', (d) => { d.accept().catch(() => undefined); }); // an earlier step may have left its own handler: either accepts
    await page.locator('[data-incident]').getByRole('button', { name: 'Close', exact: true }).click();
    await page.locator('[data-incident]').getByText(/by dev, by hand/).waitFor();
    await new Promise((r) => setTimeout(r, 6000)); // one round of the Watcher
    if (await table.locator('tr[data-rule="guardian-fired"]').count()) throw new Error('an incident closed by hand was opened again while its condition still held');
  });

  await step('Incidents and the scrubber: a mark on the track leads to the moment an incident opened, and the list is shown as it stood then', async () => {
    const marks = page.locator('.scrubmarks button');
    if ((await marks.count()) < 3) throw new Error(`the scrubber shows ${await marks.count()} incident marks`);
    await page.goto(`${BASE}/#/incidents`);
    // The mark of the Roll incident, opened in the first round of the Watcher. (A mark of the last seconds leads to now: the last look is now.)
    // Marks of the same seconds lie on top of each other: the button of this one is pressed itself, as a keyboard would.
    await page.locator('.scrubmarks button[aria-label*="Roll at AUR"]').evaluate((b) => { b.click(); });
    await page.waitForFunction(() => document.querySelector('.scrub')?.getAttribute('data-replay') !== 'now');
    await page.getByText('The incidents as they stood at the moment shown').waitFor();
    await page.locator('.scrubnote', { hasText: 'this page shows' }).waitFor();
    // At the moment it opened, the Roll incident (closed by hand just now) was open and not yet acknowledged.
    const row = page.locator('[data-table="incidents"] tr[data-rule="guardian-fired"]');
    await row.waitFor();
    if (!/open/.test(await row.locator('td').nth(4).textContent()) || (await row.locator('td').nth(5).textContent()) !== '—') throw new Error('the incident is not shown as it stood at that moment');
    await row.locator('a').click();
    await page.locator('[data-incident]').getByText('A moment shown again: what a person can do to an incident is done now.').waitFor();
    if (await page.locator('[data-incident]').getByRole('button', { name: 'Acknowledge' }).count()) throw new Error('an incident can be acted on in a replay');
    await page.locator('.scrubnote').getByRole('button', { name: 'Back to now' }).click();
    await page.waitForFunction(() => document.querySelector('.scrub')?.getAttribute('data-replay') === 'now');
  });

  await step('Settings: the rules of the Watcher with their limits; one is switched off and on, a limit is set inside its bounds; automatic diagnosis is off', async () => {
    await page.locator('nav.rail a', { hasText: 'Settings' }).click();
    const card = page.locator('[data-card="watcher"]');
    await card.locator('[data-table="rules"] tr[data-rule]').first().waitFor();
    if ((await card.locator('[data-table="rules"] tr[data-rule]').count()) !== 19) throw new Error('the 19 rules are not listed');
    if (await card.getByLabel('Build is not master: on').isChecked()) throw new Error('the rule that would be open most days is on by default');
    await card.locator('tr[data-rule="guardian-fired"]', { hasText: /holds for 1/ }).waitFor({ timeout: 15000 });
    // The box shows what the Core holds: it changes when the Core has saved the choice, not at the click.
    await card.getByLabel('Order-rate hold: on').click();
    await card.locator('tr[data-rule="tps-hold"] .pill.off', { hasText: 'off' }).waitFor();
    if (await card.getByLabel('Order-rate hold: on').isChecked()) throw new Error('the rule is still shown as on');
    await card.getByLabel('Order-rate hold: on').click();
    // Judged again: clear where it is read, and "not judged" for the site that answers nothing (NY5 in the sample).
    await card.locator('tr[data-rule="tps-hold"]', { hasText: /not judged for 1|clear/ }).waitFor({ timeout: 15000 });
    const limit = card.getByLabel('Feed stale: No tick for (s)');
    if ((await limit.inputValue()) !== '60') throw new Error('the limit of the feed rule is not 60 s');
    await limit.fill('5');
    if (!(await card.locator('tr[data-rule="feed-stale"]').getByRole('button', { name: 'Set' }).isDisabled())) throw new Error('a limit under the bounds can be set');
    await limit.fill('120');
    await card.locator('tr[data-rule="feed-stale"]').getByRole('button', { name: 'Set' }).click();
    await card.getByText(/Saved\./).waitFor();
    await limit.fill('60');
    await card.locator('tr[data-rule="feed-stale"]').getByRole('button', { name: 'Set' }).click();
    if (await card.getByLabel('Ask by itself when an incident opens').isChecked()) throw new Error('the automatic diagnosis is on by default');
    await card.getByText('CME registration').waitFor();
    await card.getByText('Nothing an answer says is carried out.').waitFor();
    await page.screenshot({ path: join(shots, '02s-watcher-settings.png') });
  });

  await step('Development: the clones from their own files, the build of every box beside master, migrations, and what is not read with the reason', async () => {
    await page.locator('nav.rail a', { hasText: 'Development' }).click();
    const own = page.locator('[data-clone="MmAiControl"]');
    await own.getByText('Checked out').waitFor();
    if (!/main\s+[0-9a-f]{9}/.test(await own.textContent())) throw new Error(`this repository is not shown on main with its commit: ${await own.textContent()}`);
    await page.locator('[data-clone-note]', { hasText: 'Git is not run and nothing is fetched' }).waitFor();
    const builds = page.locator('[data-table="builds"]');
    if ((await builds.locator('tbody tr').count()) !== 3) throw new Error('the build matrix does not list the three sites');
    await builds.locator('tbody tr').nth(0).getByText('012345678').first().waitFor();
    await builds.locator('tbody tr').nth(2).locator('.pill.off', { hasText: 'not read' }).first().waitFor();
    // The page has tabs: one is drawn at a time.
    await page.getByRole('tab', { name: /Not read/ }).click();
    const not = page.locator('[data-card="not-read"]');
    for (const what of ['Pull requests and their checks', 'Pending migrations per site', 'Last gate report']) await not.getByText(what).waitFor();
    await page.getByRole('tab', { name: 'Branches and migrations' }).click();
    await page.locator('[data-card="migrations"]').waitFor(); await page.locator('[data-card="branches"]').waitFor();
    await page.getByRole('tab', { name: /Records/ }).click();
    await page.locator('[data-card="records"]').waitFor();
    await page.getByRole('tab', { name: 'Clones and builds' }).click();
    await page.screenshot({ path: join(shots, '02t-development.png'), fullPage: true });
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
      await page.locator(`.acct[data-account="${id}"] .pill`, { hasText: /^connected/ }).waitFor();
    }
    await page.locator('.acct[data-account="a3"] .pill', { hasText: 'not connected' }).waitFor();
  });

  let sessionUrl = '';
  await step('first diagnosis: a person asks for one, the one-shot answer arrives with its evidence and is kept with the incident; nothing is carried out', async () => {
    await page.goto(`${BASE}/#/incidents`);
    await page.locator('[data-table="incidents"] tr[data-rule="naked-lot"] a').first().click();
    const card = page.locator('[data-incident]');
    await card.getByRole('button', { name: 'Ask for a first diagnosis' }).click();
    await card.locator('[data-diagnosis="done"]').waitFor({ timeout: 30000 });
    if ((await card.locator('.diag').textContent()).trim().length < 20) throw new Error('the diagnosis has no text');
    await card.getByText("This is the AI's reading of the evidence, not a reading of the estate").waitFor();
    await card.getByText(/Evidence it was given: \[E1\]/).waitFor();
    await page.screenshot({ path: join(shots, '04d-diagnosis.png'), fullPage: true });
    // The answer is text. The incident is as it was: still open, not acknowledged, not closed.
    if (!/open/.test(await card.locator('.hd').textContent())) throw new Error('the incident changed state with its diagnosis');
  });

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
    // The login of each connected account is what Claude Code itself says: verified, with the day it ends and the plan tier.
    await page.getByRole('button', { name: 'Check now' }).click();
    for (const id of ['a1', 'a2']) {
      const row = page.locator(`.acct[data-account="${id}"]`);
      await row.locator('.acctline', { hasText: /Login verified \d+ s ago · ends \d{1,2} \w{3} \d{4} \(in (19|20) days\)/ }).waitFor({ timeout: 15000 });
      await row.locator('.pill', { hasText: 'max 20x' }).waitFor();
    }
    await page.locator('.acct[data-account="a1"] .pill', { hasText: 'connected · verified' }).waitFor();
    // An account nothing ran on: the report was read, its week is at 0 % and the report gives no 5-hour figure. That is said as "not reported", not "no reading".
    await page.locator('.acct[data-account="a2"] .gauge', { hasText: '5-hour' }).locator('b', { hasText: 'not reported' }).waitFor();
    await page.locator('.acct[data-account="a2"] .gauge', { hasText: '7-day, all models' }).locator('b', { hasText: '0 %' }).waitFor();
    await page.locator('.acct[data-account="a3"] .pill', { hasText: 'not connected' }).waitFor();
    const accountsText = await page.locator('main').innerText();
    for (const w of ['fake-mail', 'FAKE-SECRET', 'Fake Org']) if (accountsText.includes(w)) throw new Error(`${w}, which Claude Code printed with the login status, is on the Accounts page`);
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
    // What the index holds, by where it comes from; the references have a filter of their own.
    await page.getByRole('button', { name: /What the index holds/ }).click();
    await page.locator('[data-knowledge-sources]', { hasText: /From: .*MmAiControl \d+/ }).waitFor();
    await page.getByRole('tab', { name: 'References' }).waitFor();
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
    // A finished turn folds its steps into one line; a click opens them as they were.
    await page.locator('.turnfold', { hasText: /1 step · 1 reading/ }).first().click();
    await reading.locator('.stephead', { hasText: 'Estate reading' }).waitFor();
    await reading.locator('.stephead .det', { hasText: 'positions · aur' }).waitFor();
    await reading.locator('.stephead').click();
    // A reading is shown as a card: its title, when it was read, whether it was fresh, and a way to the page it comes from.
    await reading.locator('.readings .rnote', { hasText: 'collection: running' }).waitFor();
    const card = reading.locator('.rcard').first();
    await card.locator('header strong').waitFor();
    await card.locator('header .pill', { hasText: /^(fresh|old reading)$/ }).waitFor();
    await card.locator('header .note', { hasText: /read \d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC/ }).waitFor();
    if ((await card.locator('header a.rlink').getAttribute('href')) !== '#/trading') throw new Error('the positions reading does not lead to the Trading page');
    // The reading is made from the same view as the Trading page.
    const token = await page.evaluate(() => sessionStorage.getItem('mmctl.token'));
    const out = await reading.locator('.readings').innerText();
    const positions = await (await fetch(`${BASE}/api/live/positions?site=aur`, { headers: { authorization: `Bearer ${token}` } })).json();
    const symbol = positions.rows?.[0]?.symbol ?? positions.rows?.[0]?.instrument;
    if (symbol && !out.includes(String(symbol))) throw new Error(`the reading does not show ${symbol}, the first row of the Trading page`);
    // Under the finished turn: what the answer rests on, each with its time and state.
    const rests = page.locator('.sources[aria-label="What this answer rests on"]');
    await rests.locator('.stitle', { hasText: 'Rests on' }).waitFor();
    if ((await rests.locator('.src').count()) < 1) throw new Error('the turn does not say what it rests on');
    await rests.locator('.src .swhen', { hasText: /\d\d:\d\d:\d\d UTC/ }).first().waitFor();
    // The effort is the chat's own setting; the desk commands are the skills the Core installed for the accounts.
    // The chat names itself from its first question, and its list is a drawer that is closed while the chat is open.
    await page.locator('.chatpane .ctitle', { hasText: 'FAKE-TOOL what is open at aur?' }).waitFor();
    if (await page.locator('aside.list').isVisible()) throw new Error('the list of chats stands open beside an open chat');
    // The settings of the chat are one line that opens.
    await page.locator('[data-testid="chat-settings"]').click();
    const effort = page.getByRole('combobox', { name: 'Effort' });
    if ((await effort.inputValue()) !== 'medium') throw new Error('a desk chat does not start on the standard effort');
    if ((await effort.locator('option').count()) !== 3) throw new Error('the effort offers something else than its three levels');
    const cmds = page.locator('.deskrow[aria-label="Desk commands"] button');
    if ((await cmds.count()) !== 6) throw new Error(`six desk commands are expected, ${await cmds.count()} are shown`);
    await page.keyboard.press('Escape');
    await page.locator('[data-testid="chat-more"]').click();
    await page.getByRole('button', { name: 'Export', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    // How full the chat's context is, as Claude Code counts it.
    await page.locator('[data-testid="chat-context"]', { hasText: /context 21k tokens of 200k \(11 %\)/ }).waitFor();
    await page.locator('.msg.ai', { hasText: 'The estate tools list 25 readings.' }).waitFor();
    await page.locator('.msg.ai', { hasText: 'A tool that is not on the menu answered: refused.' }).waitFor();
    await page.locator('.chatfoot .foot', { hasText: 'goes to Anthropic' }).waitFor();
    await page.locator('.chatfoot').getByRole('button', { name: 'Details' }).click();
    await page.locator('#chatdetails', { hasText: 'claude-fable-5' }).waitFor();
    await page.locator('#chatdetails', { hasText: 'estate readings connected' }).waitFor();
    await page.keyboard.press('Escape');
    const text = await page.locator('main').innerText();
    for (const word of ['71.23', 'CLF7']) if (text.includes(word)) throw new Error(`${word} is on the Ask page`);
    await page.screenshot({ path: join(shots, '18-ask.png') });
    // The chats are searched by their words; what the desk chats remember has its own page, and nothing is remembered yet.
    await page.locator('[data-drawer-btn]').click();
    const find = page.getByRole('textbox', { name: 'Search the chats' });
    await find.fill('open at aur');
    await page.locator('.sess.hit .snip', { hasText: 'what is open at aur?' }).waitFor();
    await find.fill('zebra crossing');
    await page.locator('.empty', { hasText: 'No chat holds these words.' }).waitFor();
    await find.fill('');
    await page.locator('a', { hasText: 'What the desk chats remember' }).click();
    await page.locator('.memorypane .ctitle', { hasText: 'What the desk chats remember' }).waitFor();
    await page.locator('.memorypane .cnote', { hasText: 'Nothing is remembered yet.' }).waitFor();
    await page.screenshot({ path: join(shots, '18b-ask-memory.png') });
    // The page's plain address opens the chat a person was in last, not the list; the list has its own address.
    await page.locator('nav.rail a', { hasText: 'Ask' }).click();
    await page.waitForFunction(() => /^#\/ask\/[0-9a-f-]{36}$/.test(location.hash));
    await page.locator('.chatpane').waitFor();
    await page.goto(`${BASE}/#/ask/list`);
    await page.locator('.sess .t').first().click();
    await page.locator('.msg.user .bubble', { hasText: 'FAKE-TOOL what is open at aur?' }).waitFor();
  });

  await step('Ask: approval by buttons, the seat\'s rules, a question, an agent with its steps, stop, formatting, no crude price, old readings', async () => {
    await say('FAKE-BASH echo hello');
    await page.locator('.askbox', { hasText: 'Nothing happens until you answer' }).waitFor();
    // What waits comes to the person: it is in the bar above the message box, once.
    if ((await page.locator('.waitbar .askbox').count()) !== 1 || (await page.locator('.askbox').count()) !== 1) throw new Error('the approval is not in the bar above the box, once');
    await page.locator('.waitbar').getByRole('button', { name: 'Show the step' }).waitFor();
    await page.locator('.bar2 [data-testid="chat-state"]', { hasText: 'waiting for you' }).waitFor();
    await page.screenshot({ path: join(shots, '19-ask-approval.png') });
    await page.getByRole('button', { name: 'Allow once' }).click();
    await turns(2);
    await page.locator('.turnfold').last().click();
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
    await page.locator('.turnfold').last().click();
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
    await page.locator('[data-testid="chat-settings"]').click();
    await page.getByLabel('Model', { exact: true }).selectOption('sonnet');
    await page.keyboard.press('Escape');
    await page.locator('.cnote', { hasText: 'Set model to sonnet' }).waitFor();
    // The commands of Claude Code are offered as they are typed.
    await page.getByLabel('Message').fill('/comp');
    await page.locator('.cmds button', { hasText: '/compact' }).waitFor();
    await page.getByLabel('Message').fill('');
    // Paused: a reading is still answered, from the last readings, and it says it is old.
    await page.getByRole('button', { name: 'Pause all collection' }).click();
    await say('FAKE-TOOL and while paused?');
    await turns(9);
    await page.locator('.turnfold').last().click();
    await lastStep().locator('.stephead').click();
    await lastStep().locator('.readings .rnote', { hasText: 'collection: PAUSED' }).waitFor();
    await lastStep().locator('.rcard.old header .pill', { hasText: 'old reading' }).first().waitFor();
    // And the strip under the answer says that what it rests on was old.
    await page.locator('.sources').last().locator('.swarn', { hasText: /old reading/ }).waitFor();
    await page.screenshot({ path: join(shots, '20-ask-steps.png') });
    await page.getByRole('button', { name: 'Resume' }).click();
  });

  await step('"Ask about this": an object of the map becomes a question in the desk chat, for a person to send or change', async () => {
    const chat = page.url();
    await page.goto(`${BASE}/#/estate`);
    const canvas = page.locator('canvas[role="img"]');
    await canvas.waitFor();
    const box = await canvas.boundingBox();
    await page.mouse.click(box.x + box.width * 0.255, box.y + box.height * 0.36); // the box at AUR
    await page.getByRole('button', { name: 'Ask about this' }).click();
    await page.waitForFunction(() => location.hash.startsWith('#/ask'));
    await page.goto(chat);
    const composer = page.getByLabel('Message');
    await composer.waitFor();
    if (!/the box at AUR/.test(await composer.inputValue())) throw new Error(`the question did not arrive in the chat: ${await composer.inputValue()}`);
    // It was not sent: the transcript has no such message.
    if (await page.locator('.msg.user .bubble', { hasText: 'the box at AUR' }).count()) throw new Error('the question was sent without a person');
    await composer.fill('');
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
    if (chatWidth > 391) { const wide = await page.evaluate(() => [...document.querySelectorAll('.transcript *')].filter((el) => el.getBoundingClientRect().right > 391).slice(0, 4).map((el) => `<${el.tagName.toLowerCase()} class="${el.className}"> to ${Math.round(el.getBoundingClientRect().right)} px`).join(', ')); throw new Error(`the chat is wider than the phone screen (${chatWidth} px): ${wide}`); }
    await page.getByRole('button', { name: '‹ Chats' }).click();
    await page.locator('.sess').first().waitFor();
    if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) throw new Error('the Ask page is wider than the phone screen');
    await page.locator('nav.rail a', { hasText: 'Estate' }).click();
    if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) throw new Error('the Estate page is wider than the phone screen');
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  await step('the frame: the rail rolls up and is remembered, focus view by key keeps the sites, the incidents and the pause, the scrubber is one line where a page is always about now', async () => {
    await page.goto(`${BASE}/#/estate`);
    await page.locator('nav.rail').waitFor();
    const railW = async () => Math.round((await page.locator('nav.rail').boundingBox()).width);
    if ((await railW()) < 150) throw new Error('the rail does not start open');
    // The bar is one row on the owner's screen, also with the longest thing the incidents chip says on the live estate.
    const was = page.viewportSize();
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.locator('header.top [data-incidents]').waitFor();
    const barH = await page.evaluate(() => {
      const chip = document.querySelector('header.top [data-incidents]');
      chip.textContent = 'no open incident · 88 not judged';
      return Math.round(document.querySelector('header.top').getBoundingClientRect().height);
    });
    if (barH > 60) throw new Error(`the top bar takes two rows at 1920 px (${barH} px high)`);
    if (was) await page.setViewportSize(was);
    await page.reload();
    await page.locator('nav.rail').waitFor();
    await page.getByRole('button', { name: /Roll the navigation up/ }).click();
    if ((await railW()) > 60) throw new Error('the rail did not roll up');
    if ((await page.locator('nav.rail a').count()) !== 15) throw new Error('a page left the rail when it rolled up');
    await page.reload();
    await page.locator('nav.rail').waitFor();
    if ((await railW()) > 60) throw new Error('the rolled-up rail was not remembered');
    await page.locator('nav.rail a[title="Accounts"]').click();
    await page.waitForFunction(() => location.hash === '#/accounts');
    // A page that is always about now: the scrubber is one line that says so, and opens when asked.
    const thin = page.locator('.scrub.thin');
    await thin.getByText('This page is always about now.').waitFor();
    if ((await thin.boundingBox()).height > 34) throw new Error('the thin scrubber is not thin');
    await thin.getByRole('button', { name: 'Time scrubber' }).click();
    await page.locator('.scrub input[type=range]').waitFor();
    await page.getByRole('button', { name: /Open the navigation/ }).click();
    if ((await railW()) < 150) throw new Error('the rail did not open again');
    // Focus view, by its key and by the menu.
    await page.goto(`${BASE}/#/estate`);
    await page.locator('main').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Alt+z');
    await page.locator('.app.focus').waitFor();
    for (const name of [/Pause all collection|Resume/, 'Lock']) if (!(await page.getByRole('button', { name }).isVisible())) throw new Error(`focus view hides ${name}`);
    if ((await page.locator('.top a.chip').count()) < 3) throw new Error('focus view hides the sites or the incidents');
    if ((await railW()) > 60) throw new Error('focus view does not roll the rail up');
    if ((await page.locator('.scrub input[type=range]').count()) !== 1) throw new Error('a page that follows the scrubber lost it in focus view');
    await page.locator('[data-view-menu]').click();
    await page.locator('#viewmenu').getByText('Alt+Z').waitFor();
    await page.locator('#viewmenu').getByLabel(/Focus view/).uncheck();
    await page.waitForFunction(() => !document.querySelector('.app.focus'));
    await page.keyboard.press('Escape');
    if (await page.locator('#viewmenu').count()) throw new Error('Escape did not close the view menu');
    // The other clocks open from the one on the bar.
    await page.getByRole('button', { name: /^Israel/ }).click();
    await page.locator('#clocks').getByText('NY curfew in').waitFor();
    await page.keyboard.press('Escape');
    await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('mmctl.ui.')) localStorage.removeItem(k); });
    await page.reload();
  });

  await step('every page at four widths, and in focus view: nothing is wider than the window, every control has a name, every picture a description, no id is used twice', async () => {
    const tour = join(shots, 'tour');
    mkdirSync(tour, { recursive: true });
    const PAGES = ['estate', 'sites', 'sites/aur', 'seats', 'trading/positions/aur', 'trading/pnl', 'trading/fills', 'trading/books/aur', 'trading/hunters/aur', 'trading/rolls/aur', 'trading/volbot/aur', 'trading/skyline/aur', 'trading/depth/aur', 'trading/ribbon/aur',
      'reference', 'timeline', 'incidents', 'ask/list', 'ask/memory', 'code/list', 'workbench', 'development', 'accounts', 'knowledge', 'access', 'settings'];
    const NAMES = { 'ask/list': 'ask', 'code/list': 'workbench', workbench: 'terminal', 'ask/memory': 'ask-memory' };
    // An open desk chat too: the reading cards, the tables, the strip of what an answer rests on.
    const tourToken = await page.evaluate(() => sessionStorage.getItem('mmctl.token'));
    const deskChat = ((await (await fetch(`${BASE}/api/chats`, { headers: { authorization: `Bearer ${tourToken}` } })).json()).chats ?? []).find((c) => c.mode === 'trading');
    if (deskChat) { PAGES.push(`ask/${deskChat.id}`); NAMES[`ask/${deskChat.id}`] = 'ask-chat'; }
    const found = [];
    // The last pass is the focus view at the owner's screen: everything that can roll is rolled, and the same rules hold.
    for (const [w, h, focus] of [[1920, 1080, false], [1440, 900, false], [1024, 768, false], [390, 844, false], [1920, 1080, true]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.evaluate((f) => { if (f) localStorage.setItem('mmctl.ui.focus', 'true'); else localStorage.removeItem('mmctl.ui.focus'); }, focus);
      await page.reload();
      const tag = focus ? `${w}focus` : String(w);
      for (const p of PAGES) {
        await page.goto(`${BASE}/#/${p}`);
        await page.locator('main').waitFor();
        await page.waitForTimeout(1300);
        const r = await page.evaluate(() => {
          const out = [];
          const vw = document.documentElement.clientWidth;
          if (document.documentElement.scrollWidth > vw + 1) out.push(`the page is ${document.documentElement.scrollWidth - vw} px wider than the window`);
          const shown = (el) => { const b = el.getBoundingClientRect(); const st = getComputedStyle(el); return b.width > 0 && b.height > 0 && st.visibility !== 'hidden' && st.display !== 'none'; };
          // What sticks out of the window without a scrolling box around it.
          const scrolls = (el) => { for (let x = el.parentElement; x; x = x.parentElement) { const o = getComputedStyle(x).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden') return true; } return false; };
          for (const el of document.querySelectorAll('main *')) { if (!shown(el)) continue; const b = el.getBoundingClientRect(); if (b.right > vw + 2 && !scrolls(el)) { out.push(`<${el.tagName.toLowerCase()} class="${el.className?.baseVal ?? el.className}"> sticks ${Math.round(b.right - vw)} px out of the window`); break; } }
          // What is cut: a box that hides what does not fit (not one that scrolls), and what runs over the edge of its card.
          for (const el of document.querySelectorAll('.top, .tabs, .hd, .row, .scrubrow, .card, .bd, td, th, dd')) {
            if (!shown(el)) continue; const o = getComputedStyle(el).overflowX;
            if (o !== 'auto' && o !== 'scroll' && el.scrollWidth > el.clientWidth + 2) { out.push(`<${el.tagName.toLowerCase()} class="${el.className}"> holds ${el.scrollWidth - el.clientWidth} px more than it shows and does not scroll`); }
          }
          for (const card of document.querySelectorAll('main .card')) {
            if (!shown(card)) continue; const cb = card.getBoundingClientRect();
            for (const el of card.querySelectorAll('table, svg, canvas, .pill, .tabs, input, select, button')) {
              if (!shown(el)) continue; const b = el.getBoundingClientRect();
              let inside = false; for (let x = el.parentElement; x && x !== card.parentElement; x = x.parentElement) { const o = getComputedStyle(x).overflowX; if (o === 'auto' || o === 'scroll') { inside = true; break; } }
              if (!inside && b.right > cb.right + 1) { out.push(`<${el.tagName.toLowerCase()} class="${el.className?.baseVal ?? el.className}"> runs ${Math.round(b.right - cb.right)} px over the edge of its card`); break; }
            }
          }
          // The type standard: no text under 12 px, and no size between two pixels (both are soft on this screen).
          const small = new Set();
          for (const el of document.querySelectorAll('.top *, .rail *, main *, .scrub *')) {
            if (el.closest('.xterm') || !shown(el)) continue;
            if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
            const px = parseFloat(getComputedStyle(el).fontSize);
            if (px < 12 || Math.abs(px - Math.round(px)) > 0.01) small.add(`text at ${px} px: <${el.tagName.toLowerCase()} class="${el.className?.baseVal ?? el.className}"> "${el.textContent.trim().slice(0, 24)}"`);
          }
          for (const x of [...small].slice(0, 6)) out.push(x);
          // Pills and chips that touch or lie over each other.
          // What can be seen of a mark: its box inside every box that scrolls or hides around it. A row scrolled out of its list is not on the page.
          const seen = (el) => { let { left, top, right, bottom } = el.getBoundingClientRect(); for (let x = el.parentElement; x && x !== document.body; x = x.parentElement) { const st = getComputedStyle(x); if (st.overflowX === 'visible' && st.overflowY === 'visible') continue; const c = x.getBoundingClientRect(); left = Math.max(left, c.left); top = Math.max(top, c.top); right = Math.min(right, c.right); bottom = Math.min(bottom, c.bottom); } return { left, top, right, bottom }; };
          const marks = [...document.querySelectorAll('.pill, .chip, .tbtn')].filter(shown).map((el) => ({ el, b: seen(el) })).filter((m) => m.b.right - m.b.left > 1 && m.b.bottom - m.b.top > 1);
          for (let i = 0; i < marks.length; i++) for (let j = i + 1; j < marks.length; j++) {
            const p = marks[i].b; const q = marks[j].b;
            if (marks[i].el.contains(marks[j].el) || marks[j].el.contains(marks[i].el)) continue;
            if (marks[i].el.closest('main, .top, .scrub, .rail') !== marks[j].el.closest('main, .top, .scrub, .rail')) continue;   // one is under the bar, scrolled away
            if (p.left < q.right - 1 && q.left < p.right - 1 && p.top < q.bottom - 1 && q.top < p.bottom - 1) { out.push(`"${marks[i].el.textContent.trim().slice(0, 30)}" lies over "${marks[j].el.textContent.trim().slice(0, 30)}"`); }
          }
          const name = (el) => (el.getAttribute('aria-label') ?? '').trim() || (el.getAttribute('aria-labelledby') ? 'x' : '') || (el.textContent ?? '').trim() || (el.getAttribute('title') ?? '').trim() || (el.closest('label')?.textContent ?? '').trim() || (el.id && document.querySelector(`label[for="${el.id}"]`) ? 'x' : '') || (el.getAttribute('placeholder') ?? '').trim();
          for (const el of document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [role=button], [tabindex]')) {
            if (!shown(el) || el.closest('.xterm')) continue;
            if (!name(el)) out.push(`a ${el.tagName.toLowerCase()} has no name: ${el.outerHTML.slice(0, 110)}`);
          }
          for (const el of document.querySelectorAll('svg, canvas, img')) {
            if (!shown(el) || el.closest('.xterm')) continue;
            if (el.getAttribute('aria-hidden') === 'true' || el.closest('[aria-hidden="true"]')) continue;
            if (!(el.getAttribute('aria-label') ?? el.getAttribute('alt') ?? '').trim() && !el.querySelector(':scope > title')) out.push(`a ${el.tagName.toLowerCase()} has no description: ${el.outerHTML.slice(0, 90)}`);
          }
          const ids = new Map(); for (const el of document.querySelectorAll('[id]')) ids.set(el.id, (ids.get(el.id) ?? 0) + 1);
          for (const [id, n] of ids) if (n > 1 && !document.getElementById(id)?.closest('svg')) out.push(`id "${id}" is used ${n} times`);
          if (document.querySelectorAll('h1').length !== 1 && !document.querySelector('main.flush')) out.push(`${document.querySelectorAll('h1').length} main headings`);
          return [...new Set(out)];
        });
        for (const x of r) found.push(`${tag} px, ${p}: ${x}`);
        if (focus && !(await page.getByRole('button', { name: /Pause all collection|Resume/ }).isVisible())) found.push(`${tag}, ${p}: the pause button is not on the bar in focus view`);
        // The page scrolls inside its frame, so a picture of the window would stop at the fold: for the picture the frame is let go.
        const tall = await page.addStyleTag({ content: '.app{height:auto !important;min-height:100dvh} main:not(.flush){overflow:visible !important}' });
        await page.screenshot({ path: join(tour, `${tag}-${NAMES[p] ?? p.replace(/\//g, '_')}.png`), fullPage: true });
        await tall.evaluate((el) => el.remove());
      }
    }
    writeFileSync(join(tour, 'problems.txt'), found.join('\n'));
    // How much of the owner's screen an answer gets: the column of the transcript, in the ordinary view and in focus view.
    if (deskChat) {
      const share = {};
      for (const focus of [false, true]) {
        await page.evaluate((f) => { if (f) localStorage.setItem('mmctl.ui.focus', 'true'); else localStorage.removeItem('mmctl.ui.focus'); }, focus);
        await page.reload();
        await page.goto(`${BASE}/#/ask/${deskChat.id}`);
        await page.locator('.transcript .col').waitFor();
        await page.waitForTimeout(600);
        share[focus ? 'focus' : 'ordinary'] = await page.evaluate(() => { const t = document.querySelector('.transcript').getBoundingClientRect(); const c = document.querySelector('.transcript .col').getBoundingClientRect(); const w = Math.min(c.width, t.width); return { width: Math.round(w), height: Math.round(t.height), percent: Math.round((w * t.height * 100) / (innerWidth * innerHeight)) }; });
      }
      writeFileSync(join(tour, 'chat-share.json'), JSON.stringify({ window: '1920x1080', before: { width: 825, height: 615, percent: 24, note: "measured on the owner's screenshot of 2026-12-18, with the browser's own bars" }, ...share }, null, 2));
      console.log(`      the answer's column at 1920 x 1080: ${share.ordinary.width} x ${share.ordinary.height} px (${share.ordinary.percent} %), in focus view ${share.focus.width} x ${share.focus.height} px (${share.focus.percent} %)`);
      if (share.ordinary.percent < 45 || share.focus.percent < 60) throw new Error('the chat does not use the window');
    }
    await page.evaluate(() => { localStorage.removeItem('mmctl.ui.focus'); });
    await page.reload();
    await page.setViewportSize({ width: 1440, height: 900 });
    if (found.length) throw new Error(`${found.length} layout or accessibility problems:\n      ${found.slice(0, 40).join('\n      ')}`);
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
