/**
 * The read-only login (iteration 4): the one call of the application that is not a GET.
 *
 * What these tests hold: it goes to two paths of Sentinel's lane and nowhere else; the password comes
 * from a private file and is never sent twice after a refusal; a token is kept only for the read-only
 * role, lives in memory, goes only on the routes whose rule asks for it, and never reaches the log.
 */
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { MemoryAccessLog } from '../src/guard/access-log.js';
import { FileCredentials, NO_CREDENTIALS, fixedCredentials, listSecrets, passwordIssue, writeSecret, type Credentials } from '../src/guard/credentials.js';
import { Guard, GuardRefusal, LOGIN_GAP_MS, REFRESH_AHEAD_MS, MIN_TOKEN_MS } from '../src/guard/guard.js';
import { LOGIN_PATH, LiveTransport, REFRESH_PATH, TransportError, assertLoginUrl, assertToken, type LoginBody, type RawResponse, type Transport, type TransportOptions } from '../src/guard/transport.js';
import { CONTROL_USER, SITES } from '../src/sites.js';

const PASSWORD = 'a-test-password-1';
const TOKEN = 'aaaaaaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbb.cccccccccccc';
const TOKEN_2 = 'dddddddddddddddddddd.eeeeeeeeeeeeeeeeeeee.ffffffffffff';
const T0 = Date.parse('2026-12-15T08:00:00Z');

interface Call { readonly url: string; readonly body: LoginBody }
class Scripted implements Transport {
  readonly logins: Call[] = [];
  readonly gets: { url: string; bearer: string | undefined }[] = [];
  /** What the next login answers; a function so a test can change it between calls. */
  loginAnswer: (c: Call) => Partial<RawResponse> | Error = () => ({});
  getAnswer: (url: string) => Partial<RawResponse> = () => ({});
  constructor(private readonly clock: { now: number }, private readonly role = 'readonly') {}
  async login(url: string, body: LoginBody, _o: TransportOptions): Promise<RawResponse> {
    assertLoginUrl(url, body);
    const c = { url, body };
    this.logins.push(c);
    const a = this.loginAnswer(c);
    if (a instanceof Error) throw a;
    const token = 'bearer' in body ? TOKEN_2 : TOKEN;
    return { status: 200, contentType: 'application/json', ms: 3, body: JSON.stringify({ token, user_id: 'ALTRIS-SVC-CONTROL', role: this.role, seat: 'SERVICE', expires_at: Math.floor(this.clock.now / 1000) + 86_400 }), ...a };
  }
  async get(url: string, o: TransportOptions): Promise<RawResponse> {
    this.gets.push({ url, bearer: o.bearer });
    return { status: 200, contentType: 'application/json', body: '{"enabled":true}', ms: 2, ...this.getAnswer(url) };
  }
}

function rig(creds: Credentials = fixedCredentials({ aur: { login: PASSWORD } }), role = 'readonly'): { clock: { now: number }; t: Scripted; log: MemoryAccessLog; g: Guard } {
  const clock = { now: T0 };
  const t = new Scripted(clock, role);
  const log = new MemoryAccessLog();
  return { clock, t, log, g: new Guard({ transport: t, log, now: () => clock.now, credentials: creds }) };
}
const TRADER = { site: 'aur', service: 'sentinel', path: '/api/v1/trader/state' } as const;
const HUNTER = { site: 'aur', service: 'meridian', path: '/api/v1/hunter/state' } as const;

test('the login call goes to two paths of a Sentinel lane and to nothing else', () => {
  const pw = { username: CONTROL_USER, password: PASSWORD };
  assert.equal(assertLoginUrl('http://127.0.0.1:46181/api/auth/login', pw).pathname, LOGIN_PATH);
  assert.equal(assertLoginUrl('http://127.0.0.1:46281/api/auth/refresh', { bearer: TOKEN }).pathname, REFRESH_PATH);
  const bad: [string, LoginBody][] = [
    ['http://127.0.0.1:46180/api/auth/login', pw], // Meridian's lane
    ['http://127.0.0.1:46182/api/auth/login', pw], // Pulse
    ['http://127.0.0.1:46195/api/auth/login', pw], // the database lane
    ['http://127.0.0.1:8081/api/auth/login', pw], ['http://localhost:46181/api/auth/login', pw], ['https://127.0.0.1:46181/api/auth/login', pw],
    ['http://127.0.0.1:46181/api/auth/login?x=1', pw], ['http://127.0.0.1:46181/api/auth/login/', pw], ['http://127.0.0.1:46181/api/auth/logout', pw],
    ['http://127.0.0.1:46181/api/v1/trader/state', pw], ['http://127.0.0.1:46181/api/v1/trader/enable', pw], ['http://127.0.0.1:46181/api/auth/users', pw],
    // The password goes to the login path only, the token to the refresh path only.
    ['http://127.0.0.1:46181/api/auth/refresh', pw], ['http://127.0.0.1:46181/api/auth/login', { bearer: TOKEN }],
    ['http://user:pw@127.0.0.1:46181/api/auth/login', pw], ['http://127.0.0.1:46181/api/auth/login#x', pw], ['http://127.0.0.1:46181/api/auth/%6cogin', pw],
  ];
  for (const [url, body] of bad) assert.throws(() => assertLoginUrl(url, body), TransportError, url);
  for (const t of ['', 'short', 'has space aaaaaaaaaaaaaaaaaaaaaaaa', `line\nbreak${'a'.repeat(30)}`, `x${'a'.repeat(30)}\r\nHost: evil`, 'a'.repeat(5000), `${'a'.repeat(30)}"`]) assert.throws(() => assertToken(t), TransportError);
  assert.equal(assertToken(TOKEN), TOKEN);
});

test('the live transport refuses a login to anything else before it opens a connection', async () => {
  const t = new LiveTransport();
  const o = { timeoutMs: 500, maxBytes: 1000 };
  await assert.rejects(t.login('http://127.0.0.1:46180/api/auth/login', { username: CONTROL_USER, password: PASSWORD }, o), (e) => e instanceof TransportError && e.kind === 'bad-target');
  await assert.rejects(t.login('http://127.0.0.1:46181/api/v1/trader/enable', { username: CONTROL_USER, password: PASSWORD }, o), (e) => e instanceof TransportError && e.kind === 'bad-target');
  await assert.rejects(t.login('http://127.0.0.1:46181/api/auth/refresh', { bearer: 'not a token' }, o), (e) => e instanceof TransportError && e.kind === 'bad-target');
  await assert.rejects(t.get('http://127.0.0.1:46181/health', { ...o, bearer: 'bad\r\ntoken' }), (e) => e instanceof TransportError && e.kind === 'bad-target');
  // The database lane is not an HTTP lane.
  await assert.rejects(t.get('http://127.0.0.1:46195/health', o), (e) => e instanceof TransportError && e.kind === 'bad-target');
});

test('without a password there is no login: nothing is sent, and the routes of the login stay refused', async () => {
  for (const creds of [NO_CREDENTIALS, fixedCredentials({ ny51: { login: PASSWORD } }), fixedCredentials({ aur: { db: PASSWORD } })]) {
    const r = rig(creds);
    const v = await r.g.ensureLogin('aur');
    assert.equal(v.state, 'no password');
    assert.equal(r.t.logins.length, 0);
    await assert.rejects(r.g.get(TRADER), (e) => e instanceof GuardRefusal && e.code === 'needs-login');
    assert.equal(r.t.gets.length, 0);
  }
  const noOptions = new Guard({ transport: new Scripted({ now: T0 }), log: new MemoryAccessLog() });
  assert.equal((await noOptions.ensureLogin('aur')).state, 'no password');
  await assert.rejects(noOptions.ensureLogin('nowhere' as never), GuardRefusal);
});

test('a login: the fixed name, once; the token goes only where a rule asks for it and never into the log', async () => {
  const r = rig();
  const v = await r.g.ensureLogin('aur');
  assert.equal(v.state, 'logged in');
  assert.deepEqual(r.t.logins, [{ url: 'http://127.0.0.1:46181/api/auth/login', body: { username: 'control.center', password: PASSWORD } }]);
  assert.equal(v.until, T0 + 86_400_000);
  // Asked again and again, nothing more is sent while the token is good.
  for (let i = 0; i < 50; i++) { r.clock.now += 60_000; await r.g.ensureLogin('aur'); }
  assert.equal(r.t.logins.length, 1);
  await r.g.get(TRADER);
  await r.g.get(HUNTER);
  await r.g.get({ site: 'aur', service: 'meridian', path: '/api/v1/gateway' });
  await r.g.get({ site: 'aur', service: 'sentinel', path: '/health' });
  await r.g.get({ site: 'aur', service: 'pulse', path: '/api/v1/eco/status' });
  assert.deepEqual(r.t.gets.map((x) => [new URL(x.url).port, x.bearer !== undefined]), [['46181', true], ['46180', true], ['46180', false], ['46181', false], ['46182', false]]);
  assert.ok(r.t.gets.filter((x) => x.bearer !== undefined).every((x) => x.bearer === TOKEN));
  // Another site has no token because this one has.
  await assert.rejects(r.g.get({ ...TRADER, site: 'ny51' }), (e) => e instanceof GuardRefusal && e.code === 'needs-login');
  // The log holds the call, its status and its size: no token, no password, no name.
  const logged = JSON.stringify(r.log.entries);
  for (const secret of [TOKEN, PASSWORD, 'aaaaaaaa', 'control.center', 'Bearer']) assert.ok(!logged.includes(secret), `${secret} is in the access log`);
  assert.deepEqual(r.log.entries.filter((e) => e.path === LOGIN_PATH).map((e) => [e.site, e.service, e.decision, e.status]), [['aur', 'sentinel', 'sent', 200]]);
  // And the view of the login a page may see holds neither.
  const view = JSON.stringify(r.g.loginView('aur'));
  assert.ok(!view.includes(TOKEN) && !view.includes(PASSWORD));
  assert.deepEqual(Object.keys(r.g.loginView('aur')).sort(), ['detail', 'meridian', 'since', 'state', 'until']);
});

test('a token of any role but read-only is not kept, and that password is not sent again', async () => {
  for (const role of ['admin', 'trader', 'service', 'READONLY', '', 'readonly ']) {
    const r = rig(undefined, role);
    const v = await r.g.ensureLogin('aur');
    assert.equal(v.state, 'refused', role);
    assert.match(v.detail, /not of the read-only role/);
    await assert.rejects(r.g.get(TRADER), (e) => e instanceof GuardRefusal && e.code === 'needs-login');
    for (let i = 0; i < 30; i++) { r.clock.now += 600_000; await r.g.ensureLogin('aur'); }
    assert.equal(r.t.logins.length, 1, `${role}: the login was tried again`);
    assert.equal(r.t.gets.length, 0);
  }
});

test('post-audit 2026-12-16: a refused password that was away for a moment is still refused, says so, and is not sent again', async () => {
  let password: string | null = PASSWORD;
  const creds: Credentials = { password: (site, kind) => (site === 'aur' && kind === 'login' ? password : null), problem: () => null };
  const r = rig(creds);
  r.t.loginAnswer = () => ({ status: 401, body: '{"error":"invalid credentials"}' });
  assert.equal((await r.g.ensureLogin('aur')).state, 'refused');
  password = null; r.clock.now += 300_000;
  assert.equal((await r.g.ensureLogin('aur')).state, 'no password');
  password = PASSWORD; r.clock.now += 300_000;
  const v = await r.g.ensureLogin('aur');
  assert.equal(v.state, 'refused', 'the page would say "not tried" for ever, with no reason');
  assert.match(v.detail, /refused/);
  assert.equal(r.t.logins.length, 1);
});

test('a refused password is never sent a second time; a changed one is tried once', async () => {
  let password = PASSWORD;
  const creds: Credentials = { password: (site, kind) => (site === 'aur' && kind === 'login' ? password : null), problem: () => null };
  const r = rig(creds);
  r.t.loginAnswer = (c) => ('password' in c.body && c.body.password === 'the-right-one-9' ? {} : { status: 401, body: '{"error":"invalid credentials"}' });
  assert.equal((await r.g.ensureLogin('aur')).state, 'refused');
  for (let i = 0; i < 200; i++) { r.clock.now += 300_000; await r.g.ensureLogin('aur'); }
  assert.equal(r.t.logins.length, 1, 'Sentinel counts failed logins: a refused password must not be repeated');
  password = 'another-wrong-1';
  r.clock.now += LOGIN_GAP_MS;
  assert.equal((await r.g.ensureLogin('aur')).state, 'refused');
  assert.equal(r.t.logins.length, 2);
  password = 'the-right-one-9';
  // Even a new password waits out the gap between two calls.
  await r.g.ensureLogin('aur');
  assert.equal(r.t.logins.length, 2);
  r.clock.now += LOGIN_GAP_MS;
  assert.equal((await r.g.ensureLogin('aur')).state, 'logged in');
  assert.equal(r.t.logins.length, 3);
  // The password is taken away: the token goes with it.
  password = null as unknown as string;
  assert.equal((await r.g.ensureLogin('aur')).state, 'no password');
  await assert.rejects(r.g.get(TRADER), (e) => e instanceof GuardRefusal && e.code === 'needs-login');
});

test('a limited or failing login is waited out: never two calls inside the gap, and slower after each failure', async () => {
  const r = rig();
  r.t.loginAnswer = () => ({ status: 429, body: '' });
  assert.equal((await r.g.ensureLogin('aur')).state, 'waiting');
  for (let i = 0; i < 89; i++) { r.clock.now += 1000; await r.g.ensureLogin('aur'); }
  assert.equal(r.t.logins.length, 1, 'asked again inside the wait Sentinel set');
  r.clock.now += 2000;
  await r.g.ensureLogin('aur');
  assert.equal(r.t.logins.length, 2);
  // Sentinel does not answer: tried again, but each time later, and never closer than the gap.
  const f = rig();
  f.t.loginAnswer = () => new TransportError('unreachable', 'ECONNREFUSED');
  const at: number[] = [];
  for (let i = 0; i < 3600; i++) { const n = f.t.logins.length; await f.g.ensureLogin('aur'); if (f.t.logins.length > n) at.push(f.clock.now - T0); f.clock.now += 1000; }
  assert.deepEqual(at, [0, 30_000, 90_000, 210_000, 510_000, 1_110_000, 1_710_000, 2_310_000, 2_910_000, 3_510_000]);
  assert.equal(f.g.loginView('aur').state, 'failed');
  assert.deepEqual(f.log.entries.map((e) => e.error), at.map(() => 'unreachable'));
  // An answer that is not a login answer is a failure too, and its body is not kept anywhere.
  for (const body of ['', 'not json', '[]', '{"token":5,"role":"readonly"}', '{"token":"short","role":"readonly"}', `{"token":"${'a'.repeat(30)}\\nX: y","role":"readonly"}`, '{"role":"readonly"}']) {
    const b = rig();
    b.t.loginAnswer = () => ({ body });
    assert.equal((await b.g.ensureLogin('aur')).state, 'failed', body);
    await assert.rejects(b.g.get(TRADER), GuardRefusal);
  }
  const s500 = rig();
  s500.t.loginAnswer = () => ({ status: 503, body: `{"token":"${TOKEN}","role":"readonly"}` });
  assert.equal((await s500.g.ensureLogin('aur')).state, 'failed');
  await assert.rejects(s500.g.get(TRADER), GuardRefusal);
});

test('two calls at once make one login', async () => {
  const r = rig();
  await Promise.all([r.g.ensureLogin('aur'), r.g.ensureLogin('aur'), r.g.ensureLogin('aur')]);
  assert.equal(r.t.logins.length, 1);
});

test('the token is renewed two hours before it ends, with the token and not the password', async () => {
  const r = rig();
  await r.g.ensureLogin('aur');
  r.clock.now = T0 + 86_400_000 - REFRESH_AHEAD_MS - 1000;
  await r.g.ensureLogin('aur');
  assert.equal(r.t.logins.length, 1);
  r.clock.now += 2000;
  const v = await r.g.ensureLogin('aur');
  assert.equal(v.state, 'logged in');
  assert.deepEqual(r.t.logins[1], { url: 'http://127.0.0.1:46181/api/auth/refresh', body: { bearer: TOKEN } });
  await r.g.get(TRADER);
  assert.equal(r.t.gets.at(-1)?.bearer, TOKEN_2);
  // A renewal that fails keeps the token it has while that is still good.
  const f = rig();
  await f.g.ensureLogin('aur');
  f.clock.now = T0 + 86_400_000 - REFRESH_AHEAD_MS + 1000;
  f.t.loginAnswer = () => new TransportError('timeout', 'no answer');
  assert.equal((await f.g.ensureLogin('aur')).state, 'logged in');
  await f.g.get(TRADER);
  assert.equal(f.t.gets.at(-1)?.bearer, TOKEN);
  // A renewal Sentinel refuses drops it, and the next call is a login with the password.
  f.clock.now += 60_000;
  f.t.loginAnswer = (c) => ('bearer' in c.body ? { status: 401, body: '' } : {});
  assert.equal((await f.g.ensureLogin('aur')).state, 'failed');
  await assert.rejects(f.g.get(TRADER), GuardRefusal);
  f.clock.now += LOGIN_GAP_MS;
  assert.equal((await f.g.ensureLogin('aur')).state, 'logged in');
  assert.ok('password' in (f.t.logins.at(-1) as Call).body);
});

test('a token is not used in its last minute, and a token that never ends is given a day at most', async () => {
  const r = rig();
  r.t.loginAnswer = () => ({ body: JSON.stringify({ token: TOKEN, role: 'readonly', expires_at: Math.floor(T0 / 1000) + 400 * 86_400 }) });
  const v = await r.g.ensureLogin('aur');
  assert.equal(v.until, T0 + 86_400_000);
  const s = rig();
  s.t.loginAnswer = () => ({ body: JSON.stringify({ token: TOKEN, role: 'readonly', expires_at: Math.floor(T0 / 1000) + 600 }) });
  await s.g.ensureLogin('aur');
  await s.g.get(TRADER);
  s.clock.now = T0 + 600_000 - 59_000;
  await assert.rejects(s.g.get(TRADER), (e) => e instanceof GuardRefusal && e.code === 'needs-login');
  assert.equal(s.t.gets.length, 1, 'a request went out with a token about to end, or with none');
  assert.equal(s.g.loginView('aur').until, null);
  // A login answer without an end is believed for twelve hours.
  const n = rig();
  n.t.loginAnswer = () => ({ body: JSON.stringify({ token: TOKEN, role: 'readonly' }) });
  assert.equal((await n.g.ensureLogin('aur')).until, T0 + 12 * 3_600_000);
});

test('Sentinel no longer takes the token: it is dropped. Meridian does not take it: only Meridian is not asked with it', async () => {
  const r = rig();
  await r.g.ensureLogin('aur');
  r.t.getAnswer = (url) => (url.includes(':46180/') ? { status: 401, body: '{"error":"bad token"}' } : {});
  const res = await r.g.get(HUNTER);
  assert.equal(res.status, 401);
  assert.equal(res.text, '', 'the body of an error answer is not kept');
  assert.equal(r.g.loginView('aur').meridian, false);
  await assert.rejects(r.g.get(HUNTER), (e) => e instanceof GuardRefusal && e.code === 'needs-login');
  await r.g.get(TRADER); // Sentinel's routes go on
  assert.equal(r.t.gets.filter((x) => x.url.includes(':46180/')).length, 1, 'Meridian was asked again with a token it refused');
  // Sentinel answers 401 to a token route: the token is gone for both, and the login is made again after the gap.
  r.t.getAnswer = () => ({ status: 401, body: '' });
  await r.g.get(TRADER);
  assert.equal(r.g.loginView('aur').state, 'failed');
  await assert.rejects(r.g.get(TRADER), (e) => e instanceof GuardRefusal && e.code === 'needs-login');
  await r.g.ensureLogin('aur');
  assert.equal(r.t.logins.length, 1, 'logged in again inside the gap');
  r.clock.now += LOGIN_GAP_MS;
  r.t.getAnswer = () => ({});
  assert.equal((await r.g.ensureLogin('aur')).state, 'logged in');
  assert.equal(r.g.loginView('aur').meridian, true, 'a new token is tried on Meridian again');
  // A 401 on an open route is nothing to do with the login.
  r.t.getAnswer = () => ({ status: 401, body: '' });
  await r.g.get({ site: 'aur', service: 'meridian', path: '/api/v1/gateway' });
  assert.equal(r.g.loginView('aur').state, 'logged in');
});

test('paused: no login is made, and an answer that arrives during a pause is not used', async () => {
  const r = rig();
  r.g.pause();
  await r.g.ensureLogin('aur');
  assert.equal(r.t.logins.length, 0);
  r.g.resume();
  // The pause comes while the call is out.
  let release: () => void = () => undefined;
  const held = new Promise<void>((ok) => { release = ok; });
  const slow = new Scripted(r.clock);
  const g = new Guard({ transport: { get: slow.get.bind(slow), login: async (u, b, o) => { await held; return slow.login(u, b, o); } }, log: new MemoryAccessLog(), now: () => r.clock.now, credentials: fixedCredentials({ aur: { login: PASSWORD } }) });
  const pending = g.ensureLogin('aur');
  g.pause();
  release();
  await pending;
  g.resume();
  await assert.rejects(g.get(TRADER), (e) => e instanceof GuardRefusal && e.code === 'needs-login');
});

test('the login is one name on every site; the names are fixed in the source', () => {
  assert.equal(CONTROL_USER, 'control.center');
  assert.deepEqual([...SITES], ['aur', 'ny51', 'ny5']);
});

// ------------------------------------------------------------------ the passwords file

test('the passwords file: private, plain, this user\'s; anything else is not used', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mmctl-cred-'));
  const file = join(dir, 'sub', 'estate-login.json');
  // No file: no password and no complaint.
  assert.equal(new FileCredentials(file).password('aur', 'login'), null);
  assert.equal(new FileCredentials(file).problem(), null);
  writeSecret(file, 'aur', 'login', PASSWORD);
  writeSecret(file, 'aur', 'db', 'a-database-pass-2');
  writeSecret(file, 'ny51', 'login', 'ny-password-33');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(join(dir, 'sub')).mode & 0o777, 0o700);
  const c = new FileCredentials(file);
  assert.equal(c.password('aur', 'login'), PASSWORD);
  assert.equal(c.password('aur', 'db'), 'a-database-pass-2');
  assert.equal(c.password('ny51', 'db'), null);
  assert.equal(c.password('ny5', 'login'), null);
  assert.deepEqual(listSecrets(file), { problem: null, set: [{ site: 'aur', kind: 'login' }, { site: 'aur', kind: 'db' }, { site: 'ny51', kind: 'login' }] });
  assert.ok(!JSON.stringify(listSecrets(file)).includes(PASSWORD));
  // A change is taken up without a restart; a removal too.
  writeSecret(file, 'aur', 'login', 'changed-password-4');
  assert.equal(c.password('aur', 'login'), 'changed-password-4');
  writeSecret(file, 'aur', 'login', null);
  assert.equal(c.password('aur', 'login'), null);
  assert.equal(c.password('aur', 'db'), 'a-database-pass-2');
  // Readable by others: not used, and nothing is written over it.
  chmodSync(file, 0o644);
  assert.equal(c.password('aur', 'db'), null);
  assert.match(c.problem() ?? '', /mode 600/);
  assert.throws(() => writeSecret(file, 'aur', 'login', PASSWORD), /nothing was changed/);
  chmodSync(file, 0o640);
  assert.equal(new FileCredentials(file).password('aur', 'db'), null);
  chmodSync(file, 0o600);
  assert.equal(c.password('aur', 'db'), 'a-database-pass-2');
  // A link is not followed, even to a file that would be fine.
  const link = join(dir, 'link.json');
  symlinkSync(file, link);
  assert.equal(new FileCredentials(link).password('aur', 'db'), null);
  assert.match(new FileCredentials(link).problem() ?? '', /not a plain file/);
  assert.equal(new FileCredentials(dir).password('aur', 'db'), null);
  // Not JSON, not a table, a site that does not exist, a password that is none: nothing is taken from it.
  const odd = join(dir, 'odd.json');
  for (const text of ['', 'not json', '[]', '"x"', 'null', '{"aur":"x"}', '{"aur":{"login":5}}', '{"aur":{"login":"short"}}', '{"nowhere":{"login":"long-enough-1"}}', '{"__proto__":{"login":"long-enough-1"}}', `{"aur":{"login":"line\\nbreak-123"}}`, '{"aur":{"other":"long-enough-1"}}']) {
    writeFileSync(odd, text, { mode: 0o600 });
    const f = new FileCredentials(odd);
    for (const site of SITES) assert.equal(f.password(site, 'login'), null, text);
  }
  writeFileSync(odd, JSON.stringify({ aur: { login: 'x'.repeat(200) }, pad: 'y'.repeat(20_000) }), { mode: 0o600 });
  assert.match(new FileCredentials(odd).problem() ?? '', /too large/);
  // What may be a password, and where it may be set.
  for (const p of [undefined, null, 5, '', 'seven77', 'x'.repeat(257), 'has\ttab-inside', 'has\nnewline-inside', 'nul\u0000inside-it']) assert.notEqual(passwordIssue(p), null);
  assert.equal(passwordIssue('eight888'), null);
  for (const site of ['nowhere', 'aur-trader-01', '__proto__', '', undefined]) assert.throws(() => writeSecret(file, site, 'login', PASSWORD), /unknown site/);
  assert.throws(() => writeSecret(file, 'aur', 'login', 'short'), /at least 8/);
  // The file holds the passwords and nothing that says whose they are beyond the site.
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, 'utf8')) as object).sort(), ['aur', 'ny51']);
});

test('audit 4: a refusal that arrives during a pause is remembered: the refused password does not go out again', async () => {
  const clock = { now: T0 };
  for (const status of [401, 429]) {
    let release: () => void = () => undefined;
    let held = new Promise<void>((ok) => { release = ok; });
    const t = new Scripted(clock);
    t.loginAnswer = () => ({ status, body: '{}' });
    const g = new Guard({ transport: { get: t.get.bind(t), login: async (u, b, o) => { await held; return t.login(u, b, o); } }, log: new MemoryAccessLog(), now: () => clock.now, credentials: fixedCredentials({ aur: { login: PASSWORD } }) });
    for (let round = 0; round < 4; round++) {
      const pending = g.ensureLogin('aur');
      g.pause();
      release();
      await pending;
      g.resume();
      clock.now += status === 401 ? 3_600_000 : LOGIN_GAP_MS + 1000;
      held = new Promise<void>((ok) => { release = ok; });
    }
    // Refused: once, however long ago. Limited: not again inside the 90 seconds Sentinel's limiter needs.
    assert.equal(t.logins.length, status === 401 ? 1 : 2, `status ${status}: ${t.logins.length} logins over four pauses`);
    if (status === 401) assert.equal(g.loginView('aur').state, 'refused');
  }
});

test('audit 4: a token that has already ended is not a login; a short one is renewed at half its life, never every 30 seconds', async () => {
  for (const life of [-3600, 0, 30, 300]) {
    const r = rig();
    r.t.loginAnswer = () => ({ body: JSON.stringify({ token: TOKEN, role: 'readonly', expires_at: Math.floor(r.clock.now / 1000) + life }) });
    for (let i = 0; i < 120; i++) { await r.g.ensureLogin('aur'); r.clock.now += 30_000; }
    assert.equal(r.g.loginView('aur').state, 'failed', `a token with ${life} s to live was kept`);
    assert.match(r.g.loginView('aur').detail, /clock/);
    // One hour: 30 s, 60 s, 120 s, 300 s, then every 600 s.
    assert.ok(r.t.logins.length <= 10, `${r.t.logins.length} logins in an hour for a token with ${life} s to live`);
    assert.ok(r.t.logins.every((c) => 'password' in c.body), 'a token that was not kept was sent to be renewed');
    await assert.rejects(r.g.get(TRADER), (e) => e instanceof GuardRefusal && e.code === 'needs-login');
  }
  assert.ok(MIN_TOKEN_MS >= 300_000);
  // A one-hour token: renewed at half its life, so two calls an hour and not one every 30 seconds.
  const r = rig();
  r.t.loginAnswer = () => ({ body: JSON.stringify({ token: TOKEN, role: 'readonly', expires_at: Math.floor(r.clock.now / 1000) + 3600 }) });
  for (let i = 0; i < 120; i++) { await r.g.ensureLogin('aur'); r.clock.now += 30_000; }
  assert.equal(r.g.loginView('aur').state, 'logged in');
  assert.ok(r.t.logins.length >= 2 && r.t.logins.length <= 3, `${r.t.logins.length} calls in an hour for a one-hour token`);
  // The usual day-long token is still renewed two hours before its end.
  const d = rig();
  await d.g.ensureLogin('aur');
  d.clock.now += 86_400_000 - REFRESH_AHEAD_MS - 60_000;
  await d.g.ensureLogin('aur');
  assert.equal(d.t.logins.length, 1);
  d.clock.now += 120_000;
  await d.g.ensureLogin('aur');
  assert.equal(d.t.logins.length, 2);
});

test('audit 4: the live transport puts a token on a Sentinel or a Meridian lane and on no other', async () => {
  const t = new LiveTransport();
  // Pulse, Prism, the engine's metrics, Conduit's admin port, the database lane: refused before any connection is opened.
  for (const port of [46182, 46183, 46184, 46185, 46186, 46195, 46282, 46395]) {
    await assert.rejects(t.get(`http://127.0.0.1:${port}/api/v1/trader/state`, { timeoutMs: 200, maxBytes: 1000, bearer: TOKEN }), (e) => e instanceof TransportError && e.kind === 'bad-target', String(port));
  }
});

test('audit 4: the password command takes two typed lines, also with Windows line ends, and writes a private file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mmctl-login-cli-'));
  const run = (args: string[], input: string): Promise<{ code: number | null; out: string }> => new Promise((resolve) => {
    const c = spawn(process.execPath, [join(process.cwd(), 'core', 'dist', 'src', 'cli', 'estate-login.js'), ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    c.stdout.on('data', (d: Buffer) => { out += d.toString(); });
    c.stderr.on('data', (d: Buffer) => { out += d.toString(); });
    c.on('exit', (code) => { resolve({ code, out }); });
    c.stdin.end(input);
  });
  const secret = 'a typed password 1';
  for (const [name, nl] of [['lf', '\n'], ['crlf', '\r\n'], ['cr', '\r']] as const) {
    const file = join(dir, `${name}.json`);
    const r = await run(['set', 'aur', '--file', file], `${secret}${nl}${secret}${nl}`);
    assert.equal(r.code, 0, `${name}: ${r.out}`);
    assert.ok(!r.out.includes(secret), `${name}: the password was printed`);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(new FileCredentials(file).password('aur', 'login'), secret);
    assert.equal(new FileCredentials(file).password('aur', 'db'), null);
  }
  const differ = await run(['set', 'aur', '--file', join(dir, 'differ.json')], `${secret}\r\nanother password 2\r\n`);
  assert.notEqual(differ.code, 0);
  assert.ok(!differ.out.includes(secret) && !differ.out.includes('another password'));
  // Never an argument: a password on the command line is not taken.
  const arg = await run(['set', 'aur', secret, '--file', join(dir, 'arg.json')], '');
  assert.notEqual(arg.code, 0);
  const list = await run(['list', '--file', join(dir, 'lf.json')], '');
  assert.ok(list.out.includes('aur') && !list.out.includes(secret));
});
