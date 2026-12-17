/**
 * The interface server as a whole: a real listener on a port of the application's own range, a real
 * pseudo-terminal, and a stand-in for Claude Code (tools/e2e/fake-claude.mjs). Offline.
 *
 * The first half tries to get in without a login. The second half walks the whole flow: log in,
 * connect accounts, start a session, type, read usage, and continue on another account.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test, type TestContext } from 'node:test';
import { AskEngine, cautionsFrom, scrubChat } from '../src/ask/engine.js';
import { ChatHost } from '../src/local/chat.js';
import { spawnPipe } from '../src/local/proc.js';
import { AccountManager } from '../src/local/accounts.js';
import { askAccount } from '../src/local/ask.js';
import { Knowledge } from '../src/store/knowledge.js';
import { LoginThrottle, SessionStore, UserStore } from '../src/local/auth.js';
import { LiveEstate } from '../src/collect/live.js';
import { spawnPty } from '../src/local/pty.js';
import { App } from '../src/local/server.js';
import { SessionHost } from '../src/local/sessions.js';
import { Watcher } from '../src/watch/watcher.js';

const PORT = 46151;
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'a long test password';
const dir = mkdtempSync(join(tmpdir(), 'mmctl-server-'));
const ui = join(dir, 'ui'); mkdirSync(join(ui, 'assets'), { recursive: true });
writeFileSync(join(ui, 'index.html'), '<!DOCTYPE html><title>test page</title>');
writeFileSync(join(ui, 'assets', 'app-1.js'), 'console.log(1)');
writeFileSync(join(dir, 'secret.txt'), 'outside the interface folder');
const repo = join(dir, 'repo'); mkdirSync(repo);
const accounts = new AccountManager(join(dir, 'accounts'), join(dir, 'usage.jsonl'));
accounts.ensure();
let clock = Date.now();
const sessions = new SessionStore(() => clock);
const throttle = new LoginThrottle(() => clock);
const users = new UserStore(join(dir, 'users.json'));
const host = new SessionHost({
  spawn: spawnPty, claude: join(process.cwd(), 'tools', 'e2e', 'fake-claude.mjs'), repos: { MmAiControl: repo, MarketMaking: repo }, accounts,
  dataDir: join(dir, 'data'), denySettings: join(process.cwd(), 'config', 'workbench-settings.json'), cap: 2,
});
const live = new LiveEstate({ source: { kind: 'replay', file: join(process.cwd(), 'fixtures', 'live-sample.json') }, now: () => clock });
const clone = join(dir, 'MarketMaking'); mkdirSync(join(clone, 'docs', 'program_records', '2026-12'), { recursive: true }); mkdirSync(join(clone, 'docs', 'operations'), { recursive: true });
writeFileSync(join(clone, 'docs', 'program_records', '2026-12', 'DEADMAN-1201.md'), '# DEADMAN-1201 — grace period\n\nThe dead-man grace is 60 seconds.\nThe box password: hunter2\n');
writeFileSync(join(clone, 'docs', 'operations', 'guardian_drill_procedure.md'), '# Guardian drill\n\nRun the quarterly drill with the desk on the phone.\n');
const knowledge = new Knowledge({ file: ':memory:', roots: { MarketMaking: clone } });
const ask = new AskEngine({
  live, knowledge, promptDir: accounts.askPromptDir(), historyFile: join(dir, 'ask-history.json'), cautions: cautionsFrom(readFileSync(join(process.cwd(), 'config', 'workbench-settings.json'), 'utf8')),
  run: (job) => host.ask(job), account: () => askAccount(accounts, host), now: () => clock,
});
const chat = new ChatHost({ spawn: spawnPipe, claude: join(process.cwd(), 'tools', 'e2e', 'fake-claude.mjs'), repos: { MmAiControl: repo, MarketMaking: repo }, accounts, dataDir: join(dir, 'data'), denySettings: join(process.cwd(), 'config', 'workbench-settings.json'), forbidden: [], port: PORT, cap: 2, others: () => host.running(), scrub: scrubChat });
host.countAlso(() => chat.running());
const watcher = new Watcher({ live, store: live.watchStore(), diagnoser: ask, now: () => clock });
const app = new App({ port: PORT, watcher, clones: { MarketMaking: clone, MmAiControl: repo }, users, sessions, throttle, accounts, host, chat, toolsLog: null, live, ask, knowledge, uiDir: ui, version: 'test' });
let up = false;
let token = '';

before(async () => {
  await users.setPassword('dev', PASSWORD);
  try { await app.start(); up = true; } catch { up = false; }
});
after(async () => { ask.stop(); await chat.stopAll(); await host.stopAll(); live.stop(); knowledge.close(); if (up) await app.close(); });

const need = (ctx: TestContext): boolean => { if (!up) ctx.skip(`port ${PORT} is in use on this PC: free it and run again`); return up; };

interface Reply { status: number; json: Record<string, unknown>; text: string; headers: Headers }
async function call(path: string, o: { method?: string; body?: unknown; headers?: Record<string, string>; token?: string | null } = {}): Promise<Reply> {
  const headers: Record<string, string> = { ...(o.headers ?? {}) };
  const t = o.token === undefined ? token : o.token;
  if (t) headers['authorization'] = `Bearer ${t}`;
  let body: string | undefined;
  if (o.body !== undefined) { body = typeof o.body === 'string' ? o.body : JSON.stringify(o.body); headers['content-type'] ??= 'application/json'; headers['x-mmctl'] ??= '1'; }
  const res = await fetch(BASE + path, { method: o.method ?? (body === undefined ? 'GET' : 'POST'), headers, ...(body === undefined ? {} : { body }), redirect: 'manual' });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try { json = JSON.parse(text) as Record<string, unknown>; } catch { /* not JSON */ }
  return { status: res.status, json, text, headers: res.headers };
}

/** A raw request, for the things fetch will not send (a wrong Host). */
function raw(lines: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const s = connect(PORT, '127.0.0.1');
    let got = '';
    s.on('data', (d) => { got += d.toString('latin1'); });
    s.on('close', () => { resolve(got); });
    s.on('error', reject);
    s.write(`${lines.join('\r\n')}\r\n\r\n`);
    setTimeout(() => { s.destroy(); }, 1500);
  });
}

/** Asks for the terminal channel from a foreign origin and keeps the socket: true if the server closed it. */
function heldAfterRefusal(): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect(PORT, '127.0.0.1');
    const give = setTimeout(() => { resolve(false); s.destroy(); }, 4000);
    s.on('data', () => { /* the refusal */ });
    s.on('error', () => { /* a reset is a close too */ });
    s.on('close', () => { clearTimeout(give); resolve(true); });
    s.write(`GET /ws/term HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nOrigin: http://evil.example\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\n\r\n`);
  });
}

/** A small client for the terminal channel. */
class Channel {
  readonly texts: string[] = [];
  output = '';
  closed: number | null = null;
  status = 0;
  private buf: Buffer = Buffer.alloc(0);
  private shaken = false;
  private constructor(private readonly s: Socket) {}

  static open(headers: Record<string, string> = {}): Promise<Channel> {
    return new Promise((resolve, reject) => {
      const s = connect(PORT, '127.0.0.1');
      const c = new Channel(s);
      const h: Record<string, string> = { Host: `127.0.0.1:${PORT}`, Origin: BASE, Upgrade: 'websocket', Connection: 'Upgrade', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': randomBytes(16).toString('base64'), ...headers };
      s.on('error', reject);
      s.on('close', () => { if (c.closed === null) c.closed = -1; resolve(c); });
      s.on('data', (d: Buffer) => {
        c.buf = Buffer.concat([c.buf, d]);
        if (!c.shaken) {
          const end = c.buf.indexOf('\r\n\r\n');
          if (end < 0) return;
          c.status = Number(/^HTTP\/1\.1 (\d+)/.exec(c.buf.subarray(0, end).toString())?.[1] ?? 0);
          c.buf = c.buf.subarray(end + 4);
          c.shaken = true;
          resolve(c);
        }
        c.read();
      });
      s.write(`GET ${headers['__path'] ?? '/ws/term'} HTTP/1.1\r\n${Object.entries(h).filter(([k, v]) => k !== '__path' && v !== '').map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`);
    });
  }

  private read(): void {
    for (;;) {
      if (this.buf.length < 2) return;
      const op = (this.buf[0] as number) & 15;
      let len = (this.buf[1] as number) & 127;
      let at = 2;
      if (len === 126) { if (this.buf.length < 4) return; len = this.buf.readUInt16BE(2); at = 4; } else if (len === 127) { if (this.buf.length < 10) return; len = Number(this.buf.readBigUInt64BE(2)); at = 10; }
      if (this.buf.length < at + len) return;
      const body = this.buf.subarray(at, at + len);
      this.buf = this.buf.subarray(at + len);
      if (op === 1) this.texts.push(body.toString());
      else if (op === 2) this.output += body.toString();
      else if (op === 8) this.closed = body.length >= 2 ? body.readUInt16BE(0) : 1005;
    }
  }

  frame(opcode: number, payload: Buffer, masked = true, fin = true): void {
    const len = payload.length;
    const first = (fin ? 0x80 : 0) | opcode;
    const head = len < 126 ? Buffer.from([first, (masked ? 0x80 : 0) | len]) : Buffer.from([first, (masked ? 0x80 : 0) | 126, len >> 8, len & 255]);
    if (!masked) { this.s.write(Buffer.concat([head, payload])); return; }
    const mask = randomBytes(4);
    const body = Buffer.from(payload);
    for (let i = 0; i < body.length; i++) body[i] = (body[i] as number) ^ (mask[i & 3] as number);
    this.s.write(Buffer.concat([head, mask, body]));
  }

  send(o: unknown): void { this.frame(1, Buffer.from(JSON.stringify(o))); }
  type(text: string): void { this.send({ t: 'i', d: text }); }
  end(): void { this.s.destroy(); }

  async until(pred: () => boolean, what: string, ms = 8000): Promise<void> {
    const t0 = Date.now();
    while (!pred()) {
      if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}; output so far: ${JSON.stringify(this.output.slice(-400))} texts ${JSON.stringify(this.texts)} closed ${this.closed}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  }
}

// ------------------------------------------------------------------ without a login

test('without a login only the page, its files and the hello call answer', async (ctx) => {
  if (!need(ctx)) return;
  const page = await call('/', { token: null });
  assert.equal(page.status, 200);
  assert.ok(page.text.includes('test page'));
  assert.equal((await call('/assets/app-1.js', { token: null })).status, 200);
  assert.deepEqual((await call('/api/hello', { token: null })).json, { name: 'MM AI Control Center', version: 'test', users: true });
  for (const path of ['/api/me', '/api/accounts', '/api/sessions', '/api/nothing', '/api/incidents/item?id=1', ...READS]) {
    assert.equal((await call(path, { token: null })).status, 401, path);
    assert.equal((await call(path, { token: 'x'.repeat(43) })).status, 401, path);
  }
  for (const path of ['/api/ask', '/api/ask/cancel', '/api/knowledge/rebuild', '/api/logout', '/api/activity', '/api/collection', '/api/settings/rates', '/api/settings/display', '/api/accounts/label', '/api/accounts/connect', '/api/sessions', '/api/sessions/action',
    '/api/incidents/ack', '/api/incidents/note', '/api/incidents/close', '/api/incidents/diagnose', '/api/watch/rule', '/api/watch/diagnosis']) {
    const r = await call(path, { token: null, body: { id: 'a1', text: 'a note', setting: { on: false }, diagnosis: { auto: true, severities: ['low'] }, repo: 'MmAiControl', account: 'a1', action: 'stop', label: 'x', question: 'what is the P&L?' } });
    assert.equal(r.status, 401, path);
  }
  assert.equal(host.list().length, 0, 'nothing was started');
  assert.equal(host.running(), 0);
  assert.deepEqual((ask.list() as { items: unknown[] }).items, [], 'a question was taken without a login');
  assert.equal(knowledge.status().ready, false, 'the index was built without a login');
  assert.equal((watcher.rulesView()['diagnosis'] as { auto: boolean }).auto, false, 'a setting of the Watcher was changed without a login');
  assert.ok((watcher.rulesView()['rules'] as { on: boolean; id: string }[]).every((r) => r.on === (r.id !== 'build-behind')));
});

test('every answer carries the protective headers and nothing is cached from the API', async (ctx) => {
  if (!need(ctx)) return;
  const r = await call('/api/hello', { token: null });
  const csp = r.headers.get('content-security-policy') ?? '';
  for (const part of ["default-src 'none'", "script-src 'self'", "frame-ancestors 'none'", "connect-src 'self'", "form-action 'none'"]) assert.ok(csp.includes(part), part);
  assert.ok(!csp.includes('unsafe-eval') && !/script-src[^;]*unsafe-inline/.test(csp));
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('set-cookie'), null, 'no cookie is ever set');
  assert.equal(r.headers.get('access-control-allow-origin'), null, 'no other origin is invited');
});

test('a wrong Host, a foreign Origin, a wrong method, a plain form and an oversized body are refused', async (ctx) => {
  if (!need(ctx)) return;
  assert.match(await raw(['GET /api/hello HTTP/1.1', 'Host: evil.example:46151', 'Connection: close']), /^HTTP\/1\.1 421/);
  assert.match(await raw(['GET /api/hello HTTP/1.1', `Host: 127.0.0.1:${PORT + 1}`, 'Connection: close']), /^HTTP\/1\.1 421/);
  // "localhost" can also mean ::1, where this server does not listen and another program could.
  assert.match(await raw(['GET /api/hello HTTP/1.1', `Host: localhost:${PORT}`, 'Connection: close']), /^HTTP\/1\.1 421/);
  assert.match(await raw(['GET /api/hello HTTP/1.1', `Host: [::1]:${PORT}`, 'Connection: close']), /^HTTP\/1\.1 421/);
  assert.equal((await call('/api/hello', { token: null, headers: { origin: `http://localhost:${PORT}` } })).status, 403);
  assert.match(await raw(['GET /api/hello HTTP/1.1', `Host: 127.0.0.1:${PORT}`, 'Connection: close']), /^HTTP\/1\.1 200/);
  assert.equal((await call('/api/hello', { token: null, headers: { origin: 'http://evil.example' } })).status, 403);
  assert.equal((await call('/api/hello', { token: null, headers: { origin: `http://127.0.0.1:${PORT + 1}` } })).status, 403, 'another local port is another origin');
  assert.equal((await call('/api/hello', { token: null, headers: { origin: 'null' } })).status, 403);
  for (const method of ['PUT', 'DELETE', 'PATCH', 'OPTIONS']) assert.equal((await call('/api/hello', { token: null, method })).status, 405, method);
  assert.equal((await call('/', { token: null, method: 'POST', body: {} })).status, 405);
  const login = { name: 'dev', password: PASSWORD };
  assert.equal((await call('/api/login', { token: null, body: login, headers: { 'x-mmctl': '0' } })).status, 400, 'the header a form cannot set is required');
  assert.equal((await call('/api/login', { token: null, body: `name=dev&password=${PASSWORD}`, headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status, 415);
  assert.equal((await call('/api/login', { token: null, body: JSON.stringify(login), headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await call('/api/login', { token: null, body: '{"name":' })).status, 400);
  assert.equal((await call('/api/login', { token: null, body: '[1]' })).status, 400);
  assert.equal((await call('/api/login', { token: null, body: { name: 'dev', password: 'x'.repeat(70_000) } })).status, 413);
});

test('only files of the built interface are served', async (ctx) => {
  if (!need(ctx)) return;
  for (const path of ['/assets/../secret.txt', '/assets/..%2fsecret.txt', '/assets/%2e%2e/secret.txt', '/..%2f..%2fsecret.txt', '/assets/app-1.js%00.html', '//etc/passwd', '/assets//app-1.js']) {
    const got = await raw([`GET ${path} HTTP/1.1`, `Host: 127.0.0.1:${PORT}`, 'Connection: close']);
    assert.ok(!got.includes('outside the interface folder') && !got.includes('root:'), path);
    assert.ok(/^HTTP\/1\.1 (200|400|404)/.test(got), `${path}: ${got.slice(0, 30)}`);
    if (/^HTTP\/1\.1 200/.test(got)) assert.ok(got.includes('test page'), `${path} served something other than the page`);
  }
  // A link is not a file of the interface, wherever it points: out of the folder, or at a file inside it.
  symlinkSync(join(dir, 'secret.txt'), join(ui, 'assets', 'linked.txt'));
  symlinkSync(join(ui, 'assets', 'app-1.js'), join(ui, 'assets', 'inside.js'));
  for (const name of ['linked.txt', 'inside.js']) {
    const got = await call(`/assets/${name}`, { token: null });
    assert.equal(got.status, 404, name);
    assert.ok(!got.text.includes('outside the interface folder') && !got.text.includes('console.log'), `${name} was served through a link`);
  }
  assert.equal((await call('/assets/app-1.js', { token: null })).text, 'console.log(1)');
});

test('the terminal channel does not open without the right origin, a login and a running session', async (ctx) => {
  if (!need(ctx)) return;
  assert.equal((await Channel.open({ Origin: 'http://evil.example' })).status, 403);
  assert.equal((await Channel.open({ Origin: '' })).status, 403, 'no Origin at all');
  assert.equal((await Channel.open({ Host: 'evil.example' })).status, 403);
  assert.equal((await Channel.open({ __path: '/ws/other' })).status, 400);
  assert.equal((await Channel.open({ 'Sec-WebSocket-Version': '8' })).status, 400);
  assert.equal((await Channel.open({ 'Sec-WebSocket-Key': 'short' })).status, 400);
  assert.equal((await Channel.open({ Host: `localhost:${PORT}`, Origin: `http://localhost:${PORT}` })).status, 403);
  // A refused caller does not keep its connection: the server closes it without waiting for the caller.
  const held = await Promise.all(Array.from({ length: 40 }, () => heldAfterRefusal()));
  assert.deepEqual(held.filter((closedByServer) => !closedByServer), [], 'a refused connection stayed open');
  // Pieces that never end, and a first message too large to be a login.
  const pieces = await Channel.open();
  pieces.frame(1, Buffer.from('{'), true, false);
  pieces.frame(0, Buffer.alloc(0), true, false);
  await pieces.until(() => pieces.closed !== null, 'a close');
  assert.equal(pieces.closed, 1008);
  const large = await Channel.open();
  large.frame(1, Buffer.alloc(5000, 0x20));
  await large.until(() => large.closed !== null, 'a close');
  assert.equal(large.closed, 1009);
  // Open, but the first message is not a valid login.
  for (const first of [{ t: 'i', d: 'id\r' }, { t: 'auth', token: 'x'.repeat(43), id: 'x' }, { t: 'auth' }, [1], 'text']) {
    const c = await Channel.open();
    assert.equal(c.status, 101);
    c.send(first);
    await c.until(() => c.closed !== null, 'a close');
    assert.ok(c.closed === 4401 || c.closed === 1007, `closed with ${c.closed}`);
    assert.equal(c.output, '');
  }
  const unmasked = await Channel.open();
  unmasked.frame(1, Buffer.from('{}'), false);
  await unmasked.until(() => unmasked.closed !== null, 'a close');
  assert.equal(unmasked.closed, 1002);
  const binary = await Channel.open();
  binary.frame(2, Buffer.from('{}'));
  await binary.until(() => binary.closed !== null, 'a close');
  assert.equal(binary.closed, 1003);
  const silent = await Channel.open();
  await silent.until(() => silent.closed !== null, 'the login deadline', 7000);
  assert.equal(silent.closed, 4401, 'a channel that never logs in is closed');
});

test('wrong logins are counted and the login closes; a right one works after the wait', async (ctx) => {
  if (!need(ctx)) return;
  // Twelve wrong tries sent together: five are checked, the rest are turned away unchecked.
  const together = await Promise.all(Array.from({ length: 12 }, (_, i) => call('/api/login', { token: null, body: { name: 'dev', password: `wrong password ${i}` } })));
  assert.deepEqual(together.map((r) => r.status).sort(), [401, 401, 401, 401, 401, 429, 429, 429, 429, 429, 429, 429]);
  const closed = await call('/api/login', { token: null, body: { name: 'dev', password: PASSWORD } });
  assert.equal(closed.status, 429, 'even the right password waits');
  assert.match(String(closed.json['error']), /try again in (30|29) s/);
  clock += 31_000;
  // More wrong tries never close it for longer than a minute.
  for (let i = 0; i < 4; i++) {
    assert.equal((await call('/api/login', { token: null, body: { name: 'dev', password: 'still a wrong one' } })).status, 401);
    assert.match(String((await call('/api/login', { token: null, body: { name: 'dev', password: PASSWORD } })).json['error']), /try again in (60|59) s/);
    clock += 61_000;
  }
  const ok = await call('/api/login', { token: null, body: { name: 'dev', password: PASSWORD } });
  assert.equal(ok.status, 200);
  token = ok.json['token'] as string;
  assert.ok(token.length >= 40);
  assert.equal((await call('/api/me')).json['user'], 'dev');
});

// ------------------------------------------------------------------ the whole flow

const READS = ['/api/ask', '/api/ask/item?id=x', '/api/knowledge?q=guardian', '/api/knowledge/doc?id=1', '/api/estate', '/api/live/site?site=aur', '/api/live/seats', '/api/live/positions?site=aur', '/api/live/pnl', '/api/live/fills', '/api/access', '/api/settings',
  // Iteration 4: the views read with the login.
  '/api/live/books?site=aur', '/api/live/hunters?site=aur', '/api/live/rolls?site=aur', '/api/live/volbot?site=ny51', '/api/live/reference?site=aur', '/api/live/timeline', '/api/live/timeline?site=aur&kind=message&seat=MM&severity=WARNING&hours=48&limit=20', '/api/live/logins',
  // Iteration 5: what is kept for the scrubber, and the desk's own resting size over time.
  '/api/live/history', '/api/live/heat?site=aur', '/api/live/heat?site=aur&minutes=60', '/api/live/ribbon?site=aur&instrument=101', '/api/live/ribbon?site=aur&instrument=101&minutes=30',
  // Iteration 6: the Watcher's incidents and rules, and the Development page.
  '/api/incidents', '/api/incidents?open=true&site=aur&rule=clock&severity=high&limit=5', '/api/incidents/summary', '/api/incidents/marks', '/api/watch/rules', '/api/development'];

test('the estate pages: every view answers from the collectors, with summaries only', async (ctx) => {
  if (!need(ctx)) return;
  live.start();
  let s: Record<string, unknown> = {};
  for (let i = 0; i < 200; i++) {
    s = (await call('/api/estate')).json;
    const v = (s['sites'] as { verdict: string; fillsToday: number | null; build: string | null }[] | undefined) ?? [];
    if (v[0]?.verdict === 'up' && v[1]?.verdict === 'up' && v[2]?.verdict === 'no stack' && v[0].fillsToday !== null && v[0].build !== null) break;
    clock += 100; // slower than the collector's own ticks, so nothing goes stale while waiting
    await new Promise((x) => setTimeout(x, 30));
  }
  const sites = s['sites'] as { site: string; verdict: string; build: string | null; seats: { group: string }[] }[];
  assert.deepEqual(sites.map((x) => [x.site, x.verdict, x.build]), [['aur', 'up', '012345678'], ['ny51', 'up', '012345678'], ['ny5', 'no stack', null]]);
  assert.deepEqual(sites[0]?.seats.map((x) => x.group), ['MM', 'SP_SECTORS', 'CREDIT_FUTURES', 'ROLL']);
  assert.equal(s['source'], 'replay');
  assert.equal(s['paused'], false);
  let everything = '';
  for (const path of READS.filter((p) => !p.startsWith('/api/ask') && !p.startsWith('/api/knowledge'))) {
    const r = await call(path);
    assert.equal(r.status, 200, path);
    everything += r.text;
  }
  // The planted non-display price and symbol, raw answers, and market prices never reach the page.
  for (const word of ['71.23', 'CLF7', '987.65', 'ACC-SAMPLE', 'sample-ledger-host', 'replay.token', 'replay-stand-in', '"raw"', '"bid"', '"ask"', '"mid"', '"mark"', 'last_price', '"body"']) assert.ok(!everything.includes(word), `${word} reached the page`);
  const pos = (await call('/api/live/positions?site=aur&book=MM')).json;
  assert.ok((pos['rows'] as { seat: string }[]).length > 0);
  assert.ok((pos['rows'] as { seat: string; instrumentId: number }[]).every((r) => r.seat === 'MM' && r.instrumentId !== 276));
  const fills = (await call('/api/live/fills?site=aur&seat=ROLL&limit=5')).json;
  assert.ok((fills['rows'] as { seat: string; site: string }[]).length > 0 && (fills['rows'] as { seat: string; site: string }[]).length <= 5);
  assert.ok((fills['rows'] as { seat: string; site: string }[]).every((r) => r.seat === 'ROLL' && r.site === 'aur'));
  const access = (await call('/api/access?kind=refused')).json;
  assert.deepEqual(access['rows'], [], 'the collectors asked for something the Guard refused');
  assert.ok(((await call('/api/access?site=aur&limit=3')).json['rows'] as unknown[]).length === 3);
});

test('incidents: the list of the Watcher, one incident, what a person may do to it, and nothing else', async (ctx) => {
  if (!need(ctx)) return;
  // The sample holds a Guardian that fired on the Roll seat: a rule with no hold, so one round opens it.
  let list: Record<string, unknown> = {};
  for (let i = 0; i < 200; i++) {
    watcher.tick();
    list = (await call('/api/incidents?open=true')).json;
    if ((list['rows'] as { rule: string }[]).some((r) => r.rule === 'guardian-fired')) break;
    clock += 100;
    await new Promise((x) => setTimeout(x, 30));
  }
  const rows = list['rows'] as { id: number; rule: string; subject: string; severity: string; title: string; evidence: string[] }[];
  const roll = rows.find((r) => r.rule === 'guardian-fired' && r.subject === 'aur/ROLL');
  assert.ok(roll, `the Guardian incident is not open: ${JSON.stringify(rows.map((r) => r.rule))}`);
  assert.equal(roll.title, 'Roll at AUR: its Guardian watchdog fired and was not re-armed');
  assert.equal(list['blind'], null);
  const sum = (await call('/api/incidents/summary')).json;
  assert.equal(sum['open'], rows.length); assert.ok(rows.length >= 1);
  assert.ok(((await call('/api/incidents/marks')).json['rows'] as { id: number }[]).some((m) => m.id === roll.id));
  const item = (await call(`/api/incidents/item?id=${roll.id}`)).json;
  assert.equal(item['id'], roll.id); assert.equal(item['canDiagnose'], true); assert.deepEqual(item['noteList'], []);
  assert.match(String(item['when']), /Guardian watchdog fired/);
  // The filters take the listed values only.
  assert.deepEqual(((await call('/api/incidents?rule=guardian-fired&site=aur&severity=high&limit=1')).json['rows'] as { id: number }[]).map((r) => r.id), [roll.id]);
  for (const bad of ['/api/incidents?open=yes', '/api/incidents?site=nowhere', '/api/incidents?rule=x', '/api/incidents?severity=urgent', '/api/incidents?limit=abc', '/api/incidents?before=0', '/api/incidents?other=1', '/api/incidents?site=aur&site=ny51',
    '/api/incidents/item', '/api/incidents/item?id=abc', '/api/incidents/item?id=99999', '/api/incidents/item?id=1.5', `/api/incidents/item?id=${roll.id}&x=1`, '/api/incidents/summary?at=5', '/api/incidents/marks?at=5', '/api/watch/rules?at=5', '/api/development?at=5']) {
    assert.equal((await call(bad)).status, 400, bad);
  }
  // A person acknowledges, notes and closes; each is written in their name.
  clock += 2000;
  const acked = await call('/api/incidents/ack', { body: { id: roll.id } });
  assert.equal(acked.status, 200); assert.equal(acked.json['ackedBy'], 'dev'); assert.equal(acked.json['closed'], null);
  const noted = await call('/api/incidents/note', { body: { id: roll.id, text: 'the desk knows: the seat is away' } });
  assert.deepEqual((noted.json['noteList'] as { by: string; text: string }[]).map((n) => [n.by, n.text]), [['dev', 'the desk knows: the seat is away']]);
  for (const [path, body] of [['/api/incidents/ack', { id: 'x' }], ['/api/incidents/ack', {}], ['/api/incidents/note', { id: roll.id }], ['/api/incidents/note', { id: roll.id, text: '' }], ['/api/incidents/note', { id: roll.id, text: 'x'.repeat(1001) }],
    ['/api/incidents/close', { id: 99_999 }], ['/api/incidents/diagnose', { id: -1 }], ['/api/watch/rule', { id: 'clock' }], ['/api/watch/rule', { id: 'nope', setting: { on: false } }], ['/api/watch/rule', { id: 'clock', setting: { on: false, limit: 4 } }],
    ['/api/watch/diagnosis', {}], ['/api/watch/diagnosis', { diagnosis: { auto: true, severities: ['urgent'] } }]] as [string, Record<string, unknown>][]) {
    assert.equal((await call(path, { body })).status, 400, `${path} ${JSON.stringify(body)}`);
  }
  // A first diagnosis is the one-shot answer: with no account connected it cannot be asked, and the page is told why. Nothing was started.
  const dia = await call('/api/incidents/diagnose', { body: { id: roll.id } });
  assert.equal(dia.status, 400); assert.match(String(dia.json['error']), /cannot be asked now/);
  assert.equal(host.running(), 0);
  assert.equal(((await call(`/api/incidents/item?id=${roll.id}`)).json['diagnosis'] as { state: string }).state, 'not asked');
  // The rules: a person switches one off and sets a limit; the automatic diagnosis stays a person's choice.
  const off = await call('/api/watch/rule', { body: { id: 'tps-hold', setting: { on: false } } });
  assert.equal((off.json['rules'] as { id: string; on: boolean }[]).find((r) => r.id === 'tps-hold')?.on, false);
  const lim = await call('/api/watch/rule', { body: { id: 'feed-stale', setting: { on: true, limit: 99_999 } } });
  assert.equal((lim.json['rules'] as { id: string; limit: { value: number } | null }[]).find((r) => r.id === 'feed-stale')?.limit?.value, 3600);
  await call('/api/watch/rule', { body: { id: 'tps-hold', setting: { on: true } } }); await call('/api/watch/rule', { body: { id: 'feed-stale', setting: { on: true, limit: 60 } } });
  const auto = await call('/api/watch/diagnosis', { body: { diagnosis: { auto: true, severities: ['critical'] } } });
  assert.deepEqual(auto.json['diagnosis'], { auto: true, severities: ['critical'], available: true, perHour: 6 });
  await call('/api/watch/diagnosis', { body: { diagnosis: { auto: false, severities: ['critical', 'high'] } } });
  // At a moment before it opened there was no such incident; at a later one it is shown without what came after.
  const opened = (item['opened'] as number);
  assert.equal((await call(`/api/incidents/item?id=${roll.id}&at=${opened - 1000}`)).status, 400);
  const then = (await call(`/api/incidents/item?id=${roll.id}&at=${opened}`)).json;
  assert.equal(then['acked'], null); assert.deepEqual(then['noteList'], []); assert.equal((then['replay'] as { at: number; covered: boolean }).at, opened); assert.equal(typeof (then['replay'] as { covered: unknown }).covered, 'boolean');
  assert.ok(!((await call(`/api/incidents?at=${opened - 1000}`)).json['rows'] as { id: number }[]).some((r) => r.id === roll.id));
  assert.ok(((await call(`/api/incidents?at=${opened}`)).json['rows'] as { id: number }[]).some((r) => r.id === roll.id));
  // Closed by hand: it stays closed while the Guardian is still fired.
  const closed = await call('/api/incidents/close', { body: { id: roll.id } });
  assert.equal(closed.json['closedBy'], 'dev');
  assert.equal((await call('/api/incidents/close', { body: { id: roll.id } })).status, 400);
  clock += 1000; watcher.tick();
  assert.ok(!((await call('/api/incidents?open=true')).json['rows'] as { rule: string; subject: string }[]).some((r) => r.rule === 'guardian-fired' && r.subject === 'aur/ROLL'));
  // Nothing the views may not hold reached the page through an incident.
  const everything = (await call('/api/incidents')).text + (await call('/api/incidents/summary')).text + (await call('/api/watch/rules')).text;
  for (const word of ['71.23', 'CLF7', '987.65', 'ACC-SAMPLE', 'sample-ledger-host', 'replay.token', '127.0.0.1', '512.5']) assert.ok(!everything.includes(word), `${word} reached the page`);
});

test('a view takes only the query it names, and only plain values', async (ctx) => {
  if (!need(ctx)) return;
  const bad = [
    '/api/live/site', '/api/live/site?site=nowhere', '/api/live/site?site=aur&site=ny51', '/api/live/site?site=aur&x=1', '/api/live/site?site=aur%27--',
    '/api/live/positions?site=aur&book=EVERYTHING', '/api/live/positions?book=MM', '/api/live/positions?site=aur&book=', '/api/live/positions?site=aur-trader-01',
    '/api/live/fills?site=x', '/api/live/fills?seat=mm%20or%201', '/api/live/fills?limit=-1', '/api/live/fills?limit=1e3', '/api/live/fills?before=abc', '/api/live/fills?strategy=a%20b', `/api/live/fills?strategy=${'a'.repeat(41)}`,
    '/api/access?kind=everything', '/api/access?site=nowhere', '/api/access?before=1;drop', '/api/access?limit=', '/api/access?order=asc',
    '/api/live/books', '/api/live/books?site=nowhere', '/api/live/books?site=aur&book=MM', '/api/live/hunters?site=ny-trader-01', '/api/live/rolls?site=', '/api/live/volbot?site=aur&site=ny51', '/api/live/reference?site=__proto__',
    '/api/live/timeline?site=x', '/api/live/timeline?kind=audit', '/api/live/timeline?seat=mm', '/api/live/timeline?severity=bad%20one', '/api/live/timeline?before=abc', '/api/live/timeline?beforeId=1', '/api/live/timeline?limit=1e3',
    '/api/live/timeline?hours=-1', '/api/live/timeline?x=1', '/api/live/logins?site=aur',
    '/api/estate?x=1', '/api/live/seats?site=aur', '/api/live/pnl?book=MM', '/api/settings?a=b', '/api/me?x=1', '/api/hello?x=1',
  ];
  for (const path of bad) assert.equal((await call(path)).status, 400, path);
  // Limits are clamped, not trusted.
  assert.ok(((await call('/api/access?limit=999999')).json['rows'] as unknown[]).length <= 500);
  assert.ok(((await call('/api/live/fills?limit=999999')).json['rows'] as unknown[]).length <= 500);
  assert.equal((await call('/api/live/nothing')).status, 404);
});

test('pause all collection: one call stops every read, and it says who paused', async (ctx) => {
  if (!need(ctx)) return;
  assert.equal((await call('/api/collection', { body: {} })).status, 400);
  assert.equal((await call('/api/collection', { body: { paused: 'yes' } })).status, 400);
  assert.equal((await call('/api/collection', { body: { paused: true }, token: null })).status, 401);
  assert.equal((await call('/api/collection', { method: 'GET' })).status, 404);
  const p = await call('/api/collection', { body: { paused: true } });
  assert.equal(p.status, 200);
  assert.equal(p.json['paused'], true);
  assert.equal(p.json['pausedBy'], 'dev');
  assert.ok((p.json['sites'] as { verdict: string }[]).every((x) => x.verdict === 'paused'));
  const before = ((await call('/api/access?limit=1')).json['rows'] as { id: number }[])[0]?.id;
  for (let i = 0; i < 10; i++) { clock += 5000; await new Promise((x) => setTimeout(x, 60)); }
  const after = ((await call('/api/access?limit=1')).json['rows'] as { id: number }[])[0]?.id;
  assert.equal(after, before, 'a read was made while collection was paused');
  const r = await call('/api/collection', { body: { paused: false } });
  assert.equal(r.json['paused'], false);
  assert.equal(r.json['pausedBy'], null);
  for (let i = 0; i < 40; i++) { clock += 1000; await new Promise((x) => setTimeout(x, 30)); }
  const later = ((await call('/api/access?limit=1')).json['rows'] as { id: number }[])[0]?.id ?? 0;
  assert.ok(later > (before ?? 0), 'reading did not start again after resume');
  assert.deepEqual((await call('/api/access?kind=refused')).json['rows'], []);
});

test('a moment: only the estate views take one, only a whole number of the kept days, and it is answered from what was written', async (ctx) => {
  if (!need(ctx)) return;
  live.snapshot();
  const then = clock;
  const views = ['/api/estate', '/api/live/site?site=aur', '/api/live/seats', '/api/live/positions?site=aur', '/api/live/positions?site=aur&book=MM', '/api/live/pnl', '/api/live/fills', '/api/live/books?site=aur', '/api/live/hunters?site=aur',
    '/api/live/rolls?site=aur', '/api/live/volbot?site=ny51', '/api/live/reference?site=aur', '/api/live/timeline', '/api/access', '/api/live/heat?site=aur', '/api/live/ribbon?site=aur&instrument=101', '/api/incidents', '/api/incidents?open=true'];
  let everything = '';
  for (const path of views) {
    const r = await call(`${path}${path.includes('?') ? '&' : '?'}at=${then}`);
    assert.equal(r.status, 200, path);
    assert.equal((r.json['replay'] as { at: number } | undefined)?.at, then, `${path} did not answer for the moment`);
    everything += r.text;
    assert.equal((await call(`${path}${path.includes('?') ? '&' : '?'}at=${then}`, { token: null })).status, 401, path);
  }
  for (const word of ['71.23', 'CLF7', '987.65', 'ACC-SAMPLE', 'sample-ledger-host', 'replay.token', 'replay-stand-in', '"raw"', '"bid"', '"ask"', '"mid"', '"mark"', 'last_price', '"body"']) assert.ok(!everything.includes(word), `${word} reached the page in a replay`);
  const e = (await call(`/api/estate?at=${then}`)).json;
  assert.equal(e['now'], then);
  assert.equal((e['replay'] as { at: number; covered: boolean }).at, then);
  assert.equal((e['replay'] as { at: number; covered: boolean }).covered, true);
  assert.equal((await call('/api/estate')).json['replay'], undefined, 'now is not a replay');
  // A moment that is not a plain whole number, twice, in the future, or older than what is kept.
  for (const at of ['abc', '-1', '1e12', '1.5', '', `${then}%20`, `${then};`, '0x10', '9'.repeat(17), String(then + 3_600_000), String(then - 8 * 86_400_000), '0']) {
    assert.equal((await call(`/api/estate?at=${at}`)).status, 400, `at=${at}`);
    assert.equal((await call(`/api/live/heat?site=aur&at=${at}`)).status, 400, `heat at=${at}`);
  }
  assert.equal((await call(`/api/estate?at=${then}&at=${then}`)).status, 400);
  assert.equal((await call(`/api/live/site?site=aur&at=${then}&x=1`)).status, 400);
  // Routes that are always about now refuse a moment: it is not in their query.
  for (const path of ['/api/settings', '/api/live/history', '/api/live/logins', '/api/me', '/api/accounts', '/api/sessions', '/api/ask', '/api/knowledge?q=guardian', '/api/hello']) {
    assert.equal((await call(`${path}${path.includes('?') ? '&' : '?'}at=${then}`)).status, 400, path);
  }
  // A moment inside the kept days at which nothing was written: said so, never the view of now.
  const none = await call(`/api/estate?at=${then - 86_400_000}`);
  assert.equal(none.status, 400);
  assert.match(String(none.json['error']), /nothing is kept/);
  // The heat-map takes a site and a window and nothing else.
  for (const path of ['/api/live/heat', '/api/live/heat?site=nowhere', '/api/live/heat?site=aur&minutes=abc', '/api/live/heat?site=aur&minutes=-5', '/api/live/heat?site=aur&x=1', '/api/live/heat?site=aur&site=ny51', '/api/live/history?site=aur']) assert.equal((await call(path)).status, 400, path);
  for (const path of ['/api/live/ribbon', '/api/live/ribbon?site=aur', '/api/live/ribbon?instrument=101', '/api/live/ribbon?site=nowhere&instrument=101', '/api/live/ribbon?site=aur&instrument=abc', '/api/live/ribbon?site=aur&instrument=-1', '/api/live/ribbon?site=aur&instrument=1.5', '/api/live/ribbon?site=aur&instrument=101&instrument=102', '/api/live/ribbon?site=aur&instrument=101&x=1', '/api/live/ribbon?site=aur&instrument=101&minutes=abc']) assert.equal((await call(path)).status, 400, path);
  const ribbon = (await call('/api/live/ribbon?site=aur&instrument=101&minutes=15')).json;
  assert.equal(ribbon['symbol'], 'SX01Z6'); assert.equal((ribbon['columns'] as unknown[]).length, 90);
  assert.ok(!JSON.stringify(ribbon).includes('price'));
  const heat = (await call('/api/live/heat?site=aur&minutes=999999')).json;
  assert.ok(JSON.stringify(heat).length < 400_000, 'a window is clamped');
  const h = (await call('/api/live/history')).json;
  assert.ok((h['runs'] as { from: number; to: number }[]).some((r) => r.from <= then && r.to >= then));
});

test('display: a person can set motion, rate and density to the offered values only', async (ctx) => {
  if (!need(ctx)) return;
  const good = { motion: false, fps: 15, density: 'low' };
  assert.equal((await call('/api/settings/display', { body: { display: good }, token: null })).status, 401);
  for (const display of [{ motion: 'no', fps: 15, density: 'low' }, { motion: true, fps: 60, density: 'low' }, { motion: true, fps: 31, density: 'low' }, { motion: true, fps: '30', density: 'low' }, { motion: true, fps: 30, density: 'huge' },
    { motion: true, fps: 30 }, { fps: 30, density: 'low' }, 'off', 5, null, [true, 30, 'low']]) {
    assert.equal((await call('/api/settings/display', { body: { display } })).status, 400, JSON.stringify(display));
  }
  assert.equal((await call('/api/settings/display', { body: {} })).status, 400);
  const r = await call('/api/settings/display', { body: { display: { ...good, extra: 'x', webgl: true } } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json['display'], good, 'only the three named values are kept');
  assert.deepEqual((await call('/api/estate')).json['display'], good);
  const back = { motion: true, fps: 30, density: 'normal' };
  assert.deepEqual((await call('/api/settings/display', { body: { display: back } })).json['display'], back);
});

test('rates: a person can set them only inside their bounds', async (ctx) => {
  if (!need(ctx)) return;
  assert.equal((await call('/api/settings/rates', { body: { rates: { fast: 1 } }, token: null })).status, 401);
  // A value that is not a number, a tier that does not exist, or no object at all: refused, nothing changed.
  for (const rates of [{ fast: 1, metrics: 'often' }, { nothing: 5 }, 'fast', 5, [1000], { fast: null }]) assert.equal((await call('/api/settings/rates', { body: { rates } })).status, 400, JSON.stringify(rates));
  assert.equal((await call('/api/settings/rates', { body: {} })).status, 400);
  const r = await call('/api/settings/rates', { body: { rates: { fast: 1, normal: 9_999_999, slow: 30_000.4 } } });
  assert.equal(r.status, 200);
  const rates = Object.fromEntries((r.json['rates'] as { tier: string; ms: number }[]).map((x) => [x.tier, x.ms]));
  assert.deepEqual(rates, { fast: 1000, normal: 15_000, metrics: 15_000, health: 10_000, slow: 30_000, box: 120_000 });
  const d = await call('/api/settings/rates', { body: { rates: null } });
  assert.deepEqual(Object.fromEntries((d.json['rates'] as { tier: string; ms: number }[]).map((x) => [x.tier, x.ms])), { fast: 2000, normal: 5000, metrics: 15_000, health: 10_000, slow: 60_000, box: 120_000 });
  const st = (await call('/api/settings')).json;
  assert.deepEqual((st['nonDisplay'] as { site: string; ids: number[] }[])[0], { site: 'aur', ids: [276, 277] });
});

test('knowledge: search and a document answer from the index, cleaned, and the query is strict', async (ctx) => {
  if (!need(ctx)) return;
  assert.equal((await call('/api/knowledge?q=guardian')).json['mode'], 'all');
  assert.deepEqual((await call('/api/knowledge?q=guardian')).json['hits'], [], 'nothing is indexed before a build');
  const built = await call('/api/knowledge/rebuild', { body: {} });
  assert.equal(built.status, 200);
  assert.deepEqual([(built.json['result'] as { files: number }).files, (built.json['status'] as { docs: number; ready: boolean }).docs, (built.json['status'] as { ready: boolean }).ready], [2, 2, true]);
  const found = (await call('/api/knowledge?q=dead-man%20grace&kind=record&limit=5')).json;
  const hits = found['hits'] as { doc: number; path: string; kind: string; from: number; snippet: string; body?: string }[];
  assert.deepEqual([hits.length, hits[0]?.path, hits[0]?.kind], [1, 'docs/program_records/2026-12/DEADMAN-1201.md', 'record']);
  assert.equal(hits[0]?.body, undefined, 'the list carries the snippet, not the passage');
  assert.deepEqual(((await call('/api/knowledge?q=dead-man%20grace&kind=runbook')).json['hits']), []);
  const doc = await call(`/api/knowledge/doc?id=${hits[0]?.doc}`);
  assert.equal(doc.status, 200);
  assert.ok(doc.text.includes('line withheld') && !doc.text.includes('hunter2'), 'a secret line reached the page');
  assert.equal((await call('/api/knowledge?q=hunter2')).json['hits']?.toString(), '');
  assert.equal((await call('/api/knowledge/doc?id=999')).status, 404);
  for (const bad of ['/api/knowledge?q=a&q=b', '/api/knowledge?q=a&kind=secret', '/api/knowledge?q=a&limit=999', '/api/knowledge?q=a&sql=1', `/api/knowledge?q=${'x'.repeat(201)}`, '/api/knowledge/doc?id=abc', '/api/knowledge/doc?id=1&path=/etc/passwd', '/api/knowledge/doc', '/api/ask?x=1', '/api/ask/item', '/api/ask/item?id=a&id=b']) {
    const r = await call(bad);
    assert.ok(r.status === 400 || r.status === 404, `${bad} gave ${r.status}`);
  }
  for (const q of ['%22', '%22%20OR%201%3D1', 'body%3Ax*', 'NEAR(', '%00']) assert.equal((await call(`/api/knowledge?q=${q}`)).status, 200, q);
});

test('development: the clones are read from their files; no program is run, no link is followed, and what is not read is said', async (ctx) => {
  if (!need(ctx)) return;
  const sha = (c: string): string => c.repeat(40);
  const git = join(clone, '.git');
  mkdirSync(join(git, 'refs', 'heads'), { recursive: true }); mkdirSync(join(git, 'refs', 'remotes', 'origin'), { recursive: true });
  writeFileSync(join(git, 'HEAD'), 'ref: refs/heads/master\n');
  writeFileSync(join(git, 'refs', 'heads', 'master'), `${sha('a')}\n`);
  writeFileSync(join(git, 'refs', 'remotes', 'origin', 'master'), `${sha('a')}\n`);
  writeFileSync(join(git, 'refs', 'remotes', 'origin', 'deadman-1201'), `${sha('b')}\n`);
  writeFileSync(join(git, 'refs', 'remotes', 'origin', 'not a branch;rm'), `${sha('c')}\n`);
  writeFileSync(join(git, 'refs', 'remotes', 'origin', 'garbage-1202'), 'not a commit\n');
  symlinkSync(join(dir, 'secret.txt'), join(git, 'refs', 'remotes', 'origin', 'linked-1203'));
  writeFileSync(join(git, 'packed-refs'), `# pack-refs with: peeled fully-peeled sorted\n${sha('d')} refs/remotes/origin/packed-1204\n${sha('a')} refs/remotes/origin/merged-1205\n${sha('e')} refs/remotes/origin/../../HEAD\n${sha('f')} refs/tags/v1\n`);
  writeFileSync(join(git, 'FETCH_HEAD'), '');
  mkdirSync(join(clone, 'db', 'migrations'), { recursive: true });
  for (const f of ['001_init.sql', '174_control_role.sql', '175_readonly_grants.sql', 'notes.txt', '9_x.sql', '176_Bad Name.sql']) writeFileSync(join(clone, 'db', 'migrations', f), '-- sample\n');
  await call('/api/knowledge/rebuild', { body: {} });
  for (let i = 0; i < 100 && !knowledge.status().ready; i++) await new Promise((r) => setTimeout(r, 30));
  const d = (await call('/api/development')).json;
  const [mm, own] = d['repos'] as { name: string; present: boolean; problem: string | null; branch: string | null; head: string | null; master: string | null; headAtMaster: boolean | null; fetchedAt: number | null; branches: { name: string; sha: string; atMaster: boolean }[] }[];
  assert.ok(mm && own);
  assert.equal(mm.name, 'MarketMaking'); assert.equal(mm.present, true); assert.equal(mm.branch, 'master'); assert.equal(mm.head, sha('a')); assert.equal(mm.master, sha('a')); assert.equal(mm.headAtMaster, true);
  assert.equal(typeof mm.fetchedAt, 'number');
  // A name that is not a plain branch name, a ref that is not a commit, a link and a ref that climbs out are all left out.
  assert.deepEqual(mm.branches, [{ name: 'deadman-1201', sha: sha('b'), atMaster: false }, { name: 'merged-1205', sha: sha('a'), atMaster: true }, { name: 'packed-1204', sha: sha('d'), atMaster: false }]);
  // The other clone of this test is a bare folder: said, not guessed.
  assert.equal(own.present, false); assert.match(String(own.problem), /not a plain folder|no clone/);
  assert.deepEqual(d['migrations'], { present: true, count: 3, newest: [{ n: 175, name: 'readonly_grants' }, { n: 174, name: 'control_role' }, { n: 1, name: 'init' }], highest: 175 });
  // The build matrix is the Core's own reading of the boxes, beside master; the records come from the index.
  const builds = d['builds'] as { sites: { site: string; services: { service: string; sha: string | null; stamp: { at: number | null; stale: boolean } }[] }[] };
  assert.deepEqual(builds.sites.map((x) => x.site), ['aur', 'ny51', 'ny5']);
  assert.equal(builds.sites[0]?.services[0]?.sha, '0123456789abcdef0123456789abcdef01234567');
  assert.equal(builds.sites[2]?.services[0]?.sha, null);
  assert.deepEqual((d['records'] as { path: string; title: string }[]).map((r) => r.path), ['docs/program_records/2026-12/DEADMAN-1201.md']);
  assert.deepEqual((d['notRead'] as { what: string }[]).map((x) => x.what), ['Pull requests and their checks', 'Pending migrations per site', 'Last gate report']);
  assert.ok(!JSON.stringify(d).includes('outside the interface folder') && !JSON.stringify(d).includes('hunter2'));
  assert.equal(host.running(), 0, 'a program was started for the Development page');
});

test('ask: with no account connected a question is refused and nothing is started', async (ctx) => {
  if (!need(ctx)) return;
  const s = (await call('/api/ask')).json;
  assert.match(String(s['unavailable']), /No Claude account is connected/);
  assert.deepEqual([s['busy'], s['account'], (s['items'] as unknown[]).length], [false, null, 0]);
  const r = await call('/api/ask', { body: { question: 'what is the P&L at aur?' } });
  assert.equal(r.status, 409);
  assert.match(String(r.json['error']), /No Claude account is connected/);
  assert.equal(host.running(), 0);
  assert.deepEqual(readdirSync(accounts.askPromptDir()), []);
});

test('connect two accounts, start a session, type, and see the usage it reported', async (ctx) => {
  if (!need(ctx)) return;
  let list = (await call('/api/accounts')).json;
  assert.equal((list['accounts'] as { connected: boolean }[]).filter((a) => a.connected).length, 0);
  assert.equal(list['recommended'], null);
  assert.equal((await call('/api/sessions', { body: { repo: 'MmAiControl', account: 'a1' } })).status, 409, 'an account that is not connected cannot run a session');
  for (const id of ['a1', 'a2']) {
    const c = (await call('/api/accounts/connect', { body: { id } })).json;
    assert.equal(c['kind'], 'connect');
    assert.equal((await call('/api/accounts/connect', { body: { id: 'a3' } })).status, 409, 'one connect terminal at a time');
    const ch = await Channel.open();
    ch.send({ t: 'auth', token, id: c['id'] });
    await ch.until(() => ch.output.includes('Type /login'), 'the login prompt');
    ch.type('/login\r');
    await ch.until(() => ch.output.includes('Login successful.'), 'the login');
    ch.type('/exit\r');
    await ch.until(() => ch.texts.some((t) => t.includes('"exit"')), 'the exit');
  }
  list = (await call('/api/accounts')).json;
  const acc = list['accounts'] as { id: string; connected: boolean; plan: string | null }[];
  assert.deepEqual(acc.filter((a) => a.connected).map((a) => [a.id, a.plan]), [['a1', 'max'], ['a2', 'max']]);
  assert.ok(!JSON.stringify(list).includes('fake-not-a-token'), 'no part of a login leaves the Core');

  const s = (await call('/api/sessions', { body: { repo: 'MmAiControl', account: 'a1', title: 'first' } })).json;
  assert.equal(s['state'], 'running');
  const ch = await Channel.open();
  ch.send({ t: 'auth', token, id: s['id'] });
  await ch.until(() => ch.texts.some((t) => t.includes('"ready"')), 'ready');
  await ch.until(() => ch.output.includes('deny-rules:'), 'the banner');
  assert.match(ch.output, new RegExp(`args: --session-id ${String(s['id'])} --settings `));
  assert.match(ch.output, /account=a1 /);
  assert.match(ch.output, /env-leak-check: clean/);
  assert.match(ch.output, /deny-rules: [2-9]\d/);
  ch.type('remember the word HERON\r');
  await ch.until(() => ch.output.includes('you said: remember the word HERON'), 'the echo');
  await ch.until(() => ch.output.includes('[status: Account 1]'), 'the status line');
  const a1 = ((await call('/api/accounts')).json['accounts'] as { id: string; inUse: number; usage: { fiveHour: { usedPct: number }; sevenDay: { usedPct: number } } }[])[0];
  assert.deepEqual([a1?.usage.fiveHour.usedPct, a1?.usage.sevenDay.usedPct, a1?.inUse], [12, 34, 1]);
  assert.equal((await call('/api/accounts')).json['recommended'], 'a2', 'the account with more room is proposed');
  // Typed input is bounded and odd messages are ignored, not fatal.
  ch.send({ t: 'r', c: 100, r: 30 });
  ch.send({ t: 'r', c: -1, r: 'x' });
  ch.send({ t: 'zzz' });
  ch.type('still here\r');
  await ch.until(() => ch.output.includes('you said: still here'), 'a second echo');
  ch.end();
});

test('continue on another account: one call, the same session, its memory intact', async (ctx) => {
  if (!need(ctx)) return;
  const id = ((await call('/api/sessions')).json['sessions'] as { id: string; kind: string }[]).find((x) => x.kind === 'work')?.id as string;
  assert.equal((await call('/api/sessions/action', { body: { id, action: 'continue', account: 'a3' } })).status, 409, 'not to an account that is not connected');
  assert.equal((await call('/api/sessions/action', { body: { id, action: 'continue', account: 'a1' } })).status, 409, 'not to the same account');
  const moved = (await call('/api/sessions/action', { body: { id, action: 'continue', account: 'a2' } }));
  assert.equal(moved.status, 200);
  assert.deepEqual([moved.json['mode'], moved.json['history']], ['resume', 'shared']);
  const rec = moved.json['session'] as { id: string; account: string; accounts: string[]; state: string };
  assert.deepEqual([rec.id, rec.account, rec.accounts, rec.state], [id, 'a2', ['a1', 'a2'], 'running']);
  const ch = await Channel.open();
  ch.send({ t: 'auth', token, id });
  await ch.until(() => ch.output.includes('resumed'), 'the resume');
  assert.match(ch.output, /account=a2 /);
  assert.match(ch.output, /--resume \S+ --allow-account-switch --settings /);
  assert.match(ch.output, /with 2 earlier messages: remember the word HERON \| still here/);
  const all = (await call('/api/sessions')).json;
  assert.equal(all['running'], 1, 'one process, not two');
  // Stop, resume on the same account, and the history is still there.
  assert.equal((await call('/api/sessions/action', { body: { id, action: 'stop' } })).status, 200);
  await ch.until(() => ch.texts.some((t) => t.includes('"exit"')), 'the exit');
  assert.equal((await call('/api/sessions/action', { body: { id, action: 'forget' } })).status, 200);
  assert.equal((await call('/api/sessions/action', { body: { id, action: 'resume' } })).status, 404);
  for (const b of [{ id, action: 'explode' }, { action: 'stop' }, { id: 5, action: 'stop' }, { id: 'x'.repeat(100), action: 'stop' }]) assert.equal((await call('/api/sessions/action', { body: b })).status, 400);
});

async function answered(id: string): Promise<Record<string, unknown>> {
  for (let i = 0; i < 400; i++) {
    const it = (await call(`/api/ask/item?id=${id}`)).json;
    if (it['finishedAt'] !== null && it['finishedAt'] !== undefined) return it;
    await new Promise((x) => setTimeout(x, 25));
  }
  throw new Error('the question was not answered in time');
}

test('ask: a question runs Claude Code headless with no tools, and the answer comes back with its cards', async (ctx) => {
  if (!need(ctx)) return;
  const reads = async (): Promise<number> => ((await call('/api/access?limit=1')).json['rows'] as { id: number }[])[0]?.id ?? 0;
  const s = (await call('/api/ask')).json;
  assert.deepEqual([s['unavailable'], (s['account'] as { account: string }).account], [null, 'a2'], 'the account with more room');
  // A session on the recommended account: the question goes to the other one.
  const busy = (await call('/api/sessions', { body: { repo: 'MmAiControl', account: 'a2' } })).json;
  const asked = await call('/api/ask', { body: { question: 'What should I check: P&L and positions at aur, and what is the dead-man grace?' } });
  assert.equal(asked.status, 200, asked.text);
  assert.equal(asked.json['account'], 'a1');
  assert.equal((await call('/api/ask', { body: { question: 'a second one at the same time' } })).status, 409);
  assert.equal((await call('/api/sessions', { body: { repo: 'MmAiControl', account: 'a1' } })).status, 409, 'the question holds a place under the cap');
  const item = await answered(String(asked.json['id']));
  assert.equal(item['state'], 'done', String(item['error']));
  const cards = item['cards'] as { id: string; tool: string; lines: string[]; stale: boolean; doc: { path: string } | null }[];
  assert.deepEqual(cards.slice(0, 3).map((c) => c.tool), ['estate', 'positions', 'pnl']);
  assert.ok(cards.some((c) => c.doc?.path.endsWith('DEADMAN-1201.md')));
  assert.match(String(item['answer']), /^Fake answer to "What should I check/);
  assert.match(String(item['answer']), /First card says: collection: running \(from a recorded file, not from the boxes\) \[E1\] \[E2\] \[E3\]$/);
  assert.deepEqual(item['cited'], ['E1', 'E2', 'E3']);
  assert.deepEqual((item['action'] as { title: string; steps: string[]; cautions: string[] }), { title: 'Check the seat', steps: ['Open the Seats page.', 'Call the operator.'], why: 'A person must decide.', cautions: [] });
  assert.equal((item['usage'] as { costUsd: number }).costUsd, 0.0123);
  const text = JSON.stringify(item);
  for (const word of ['71.23', 'CLF7', 'hunter2', 'fake-not-a-token', 'askPromptDir', accounts.root]) assert.ok(!text.includes(word), `${word} reached the page`);
  assert.deepEqual(readdirSync(accounts.askPromptDir()), [], 'the prompt file was left behind');
  assert.deepEqual(readdirSync(accounts.askDir()), [], 'the run wrote into its folder');
  assert.equal((await call('/api/sessions')).json['running'], 1, 'the run ended and gave its place back');

  // The round for more cards, with requests that are not on the menu; and nothing read from the estate for it.
  const before = await reads();
  live.setPaused(true, 'dev');
  const more = await answered(String((await call('/api/ask', { body: { question: 'FAKE-NEED hello' } })).json['id']));
  assert.equal(more['state'], 'done', String(more['error']));
  assert.deepEqual((more['calls'] as { by: string; tool: string; ok: boolean }[]).filter((c) => c.by === 'ai').map((c) => [c.tool, c.ok]), [['shell', false], ['site', false], ['positions', true], ['knowledge', true]]);
  assert.match(String(more['answer']), /\(second round\)$/);
  assert.equal(more['paused'], true);
  assert.ok((more['cards'] as { tool: string; stale: boolean }[]).filter((c) => c.tool !== 'knowledge').every((c) => c.stale));
  assert.equal(await reads(), before, 'a question read the estate');
  live.setPaused(false, 'dev');

  // An answer that breaks the rules is shown with what is wrong with it.
  const ghost = await answered(String((await call('/api/ask', { body: { question: 'FAKE-BADCITE hello' } })).json['id']));
  assert.deepEqual(ghost['cited'], ['E1']);
  assert.match((ghost['warnings'] as string[]).join(' '), /E99, which is not a card/);
  const crude = await answered(String((await call('/api/ask', { body: { question: 'FAKE-CRUDE hello' } })).json['id']));
  assert.ok(!String(crude['answer']).includes('71.25') && String(crude['answer']).includes('line withheld'));
  const act = await answered(String((await call('/api/ask', { body: { question: 'FAKE-ACTION hello' } })).json['id']));
  assert.equal((act['action'] as { cautions: string[] }).cautions.length, 1);
  const prose = await answered(String((await call('/api/ask', { body: { question: 'FAKE-PROSE hello' } })).json['id']));
  assert.match((prose['warnings'] as string[]).join(' '), /agreed form/);

  // Cancel stops the run's own process at once.
  const slow = (await call('/api/ask', { body: { question: 'FAKE-SLOW hello' } })).json;
  for (let i = 0; i < 200 && (await call(`/api/ask/item?id=${String(slow['id'])}`)).json['state'] !== 'thinking'; i++) await new Promise((x) => setTimeout(x, 20));
  assert.equal((await call('/api/sessions')).json['running'], 2);
  assert.equal((await call('/api/ask/cancel', { body: { id: 'other' } })).status, 409);
  assert.equal((await call('/api/ask/cancel', { body: { id: slow['id'] } })).status, 200);
  const gone = await answered(String(slow['id']));
  assert.deepEqual([gone['state'], gone['answer']], ['cancelled', null]);
  assert.equal((await call('/api/sessions')).json['running'], 1);
  for (const b of [{}, { question: 5 }, { question: 'x' }, { question: 'y'.repeat(1001) }]) assert.equal((await call('/api/ask', { body: b })).status, 400);
  assert.equal(((await call('/api/ask')).json['items'] as unknown[]).length, 7);

  // A cap of two with two sessions leaves no room for a question.
  const second = (await call('/api/sessions', { body: { repo: 'MmAiControl', account: 'a1' } })).json;
  const full = await call('/api/ask', { body: { question: 'is there room for this?' } });
  assert.equal(full.status, 409);
  assert.match(String(full.json['error']), /running a session|sessions are running/);
  for (const id of [busy['id'], second['id']]) {
    assert.equal((await call('/api/sessions/action', { body: { id, action: 'stop' } })).status, 200);
    assert.equal((await call('/api/sessions/action', { body: { id, action: 'forget' } })).status, 200);
  }
});

test('the session cap holds, and a login that ended locks the terminal', async (ctx) => {
  if (!need(ctx)) return;
  const one = (await call('/api/sessions', { body: { repo: 'MmAiControl', account: 'a1' } })).json;
  assert.equal((await call('/api/sessions', { body: { repo: 'MarketMaking', account: 'a2' } })).status, 200);
  const third = await call('/api/sessions', { body: { repo: 'MmAiControl', account: 'a2' } });
  assert.equal(third.status, 409);
  assert.match(String(third.json['error']), /already running/);
  const ch = await Channel.open();
  ch.send({ t: 'auth', token, id: one['id'] });
  await ch.until(() => ch.texts.some((t) => t.includes('"ready"')), 'ready');
  // Callers that upgrade and never log in fill their own waiting places, not the terminals: the
  // oldest of them is dropped, and a person's terminal still opens.
  const idle: Channel[] = [];
  for (let i = 0; i < 20; i++) idle.push(await Channel.open());
  assert.ok(idle.every((c) => c.status === 101));
  await (idle[11] as Channel).until(() => idle[11]?.closed !== null, 'the oldest waiting callers to be dropped');
  assert.deepEqual(idle.slice(0, 12).map((c) => c.closed), Array(12).fill(1013));
  assert.deepEqual(idle.slice(12).map((c) => c.closed), Array(8).fill(null));
  const person = await Channel.open();
  person.send({ t: 'auth', token, id: one['id'] });
  await person.until(() => person.texts.some((t) => t.includes('"ready"')), 'a terminal while callers wait');
  person.end();
  for (const c of idle) c.end();
  // Idle time: polling goes on, the terminal types by itself, nobody is there, and the login ends.
  clock += 29 * 60_000;
  assert.equal((await call('/api/sessions')).status, 200);
  ch.type('typed by nobody\r');
  await ch.until(() => ch.output.includes('you said: typed by nobody'), 'the echo');
  clock += 2 * 60_000;
  assert.equal((await call('/api/sessions')).status, 401, 'reads did not keep the login alive');
  ch.type('id\r');
  await ch.until(() => ch.closed !== null, 'the lock');
  assert.equal(ch.closed, 4401);
  assert.ok(!ch.output.includes('you said: id'), 'what was typed after the lock did not reach the session');
  assert.equal(host.get(String(one['id']))?.state, 'running', 'the session itself keeps running');
  // Logging in again reaches the same running session.
  token = (await call('/api/login', { token: null, body: { name: 'dev', password: PASSWORD } })).json['token'] as string;
  const again = await Channel.open();
  again.send({ t: 'auth', token, id: one['id'] });
  await again.until(() => again.output.includes('fake-claude account=a1'), 'the screen so far');
  assert.equal((await call('/api/logout', { body: {} })).status, 200);
  assert.equal((await call('/api/me')).status, 401);
  await again.until(() => again.closed !== null, 'the close after logout', 1000);
  assert.equal(again.closed, 4401);
});
