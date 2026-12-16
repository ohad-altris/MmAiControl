/** Login, terminal channel framing, account manager and session host, each on its own and offline. */
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { Duplex } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { ACCOUNT_IDS, AccountManager, effective, parseUsage, recommend, type Account } from '../src/local/accounts.js';
import { LoginThrottle, SessionStore, UserStore, passwordProblem, validName } from '../src/local/auth.js';
import { MAX_RECORDS, SessionError, SessionHost, cleanTitle, type Pty, type PtyOptions } from '../src/local/sessions.js';
import { FrameParser, MAX_FRAGMENTS, MAX_MESSAGE, MAX_MESSAGE_BEFORE_LOGIN, ProtocolError, WsConnection, acceptKey, encodeFrame, validKey } from '../src/local/ws.js';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'mmctl-test-'));

// ------------------------------------------------------------------ login

test('a user logs in with the right password and nothing else', async () => {
  const dir = tmp();
  const store = new UserStore(join(dir, 'users.json'));
  await store.setPassword('dev', 'correct horse battery');
  assert.deepEqual(await store.verify('dev', 'correct horse battery'), { name: 'dev', mode: 'developer' });
  for (const [n, p] of [['dev', 'correct horse batterx'], ['dev', ''], ['nobody', 'correct horse battery'], ['dev', 'x'.repeat(300)], [null, null], [{}, []], ['__proto__', 'correct horse battery']] as const) {
    assert.equal(await store.verify(n, p), null);
  }
  assert.equal(statSync(join(dir, 'users.json')).mode & 0o777, 0o600);
  const stored = readFileSync(join(dir, 'users.json'), 'utf8');
  assert.ok(!stored.includes('correct horse'), 'the password is stored');
  await store.setPassword('dev', 'another long password');
  assert.equal(await store.verify('dev', 'correct horse battery'), null);
  assert.deepEqual(store.names(), ['dev']);
});

test('weak passwords and odd names are refused', async () => {
  const store = new UserStore(join(tmp(), 'users.json'));
  await assert.rejects(store.setPassword('dev', 'short'));
  await assert.rejects(store.setPassword('Dev', 'long enough password'));
  await assert.rejects(store.setPassword('../x', 'long enough password'));
  assert.ok(passwordProblem(12345) !== null && passwordProblem('x'.repeat(257)) !== null && passwordProblem('x'.repeat(12)) === null);
  assert.ok(validName('ohad') && !validName('a') && !validName('1abc') && !validName('a b') && !validName(''));
});

test('five wrong logins close the login for a while, and a right one clears it', () => {
  let t = 0;
  const th = new LoginThrottle(() => t);
  for (let i = 0; i < 4; i++) { th.failed(); assert.equal(th.waitSeconds(), 0); }
  th.failed();
  assert.equal(th.waitSeconds(), 30);
  t += 30_000;
  assert.equal(th.waitSeconds(), 0);
  th.failed();
  assert.equal(th.waitSeconds(), 60);
  for (let i = 0; i < 200; i++) th.failed();
  assert.equal(th.waitSeconds(), 60, 'never more than a minute: wrong tries cannot keep the owner out for long');
  th.succeeded();
  assert.equal(th.waitSeconds(), 0);
});

test('tries sent together are counted together: five at most are checked before the login closes', () => {
  let t = 0;
  const th = new LoginThrottle(() => t);
  const claimed = Array.from({ length: 50 }, () => th.begin()).filter(Boolean).length;
  assert.equal(claimed, 5, 'no more than five tries are being checked at once');
  for (let i = 0; i < 5; i++) th.failed();
  assert.equal(th.waitSeconds(), 30);
  assert.equal(th.begin(), false, 'closed');
  t += 30_000;
  // After the first closing, one try at a time: each wrong one closes it again.
  assert.equal(th.begin(), true);
  assert.equal(th.begin(), false, 'a second try waits for the first to be judged');
  th.failed();
  assert.equal(th.waitSeconds(), 60);
  t += 60_000;
  assert.equal(th.begin(), true);
  th.succeeded();
  assert.equal(Array.from({ length: 9 }, () => th.begin()).filter(Boolean).length, 5, 'a right login starts the count again');
});

test('logins that ended are dropped by the sweep', () => {
  let t = 0;
  const s = new SessionStore(() => t, 1000, 5000);
  for (let i = 0; i < 20; i++) s.create('dev', 'developer');
  t += 500;
  const kept = s.create('dev', 'developer').token;
  assert.equal(s.count(), 21);
  t += 600;
  s.sweep();
  assert.equal(s.count(), 1);
  assert.ok(s.get(kept));
});

test('a session ends after idle time or the absolute limit, and polling does not extend it', () => {
  let t = 1000;
  const s = new SessionStore(() => t, 30 * 60_000, 12 * 3600_000);
  const { token } = s.create('dev', 'developer');
  assert.equal(s.get(token)?.user, 'dev');
  t += 29 * 60_000;
  assert.ok(s.get(token), 'a read does not end it early');
  t += 2 * 60_000;
  assert.equal(s.get(token), null, 'reads did not extend it');
  const b = s.create('dev', 'developer').token;
  for (let i = 0; i < 30; i++) { t += 25 * 60_000; s.touch(b); }
  assert.equal(s.get(b), null, 'the absolute limit holds even with activity');
  const c = s.create('dev', 'developer').token;
  s.end(c);
  assert.equal(s.get(c), null);
  for (const bad of [undefined, null, 5, '', 'short', 'x'.repeat(200), {}]) assert.equal(s.get(bad), null);
  assert.notEqual(s.create('dev', 'developer').token, s.create('dev', 'developer').token);
});

// ------------------------------------------------------------------ terminal channel framing

function masked(opcode: number, payload: Buffer, fin = true): Buffer {
  const len = payload.length;
  const head = len < 126 ? Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | len]) : len < 65536 ? Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | 126, len >> 8, len & 255]) : (() => { const h = Buffer.alloc(10); h[0] = (fin ? 0x80 : 0) | opcode; h[1] = 0x80 | 127; h.writeBigUInt64BE(BigInt(len), 2); return h; })();
  const mask = Buffer.from([1, 2, 3, 4]);
  const body = Buffer.from(payload);
  for (let i = 0; i < body.length; i++) body[i] = (body[i] as number) ^ (mask[i & 3] as number);
  return Buffer.concat([head, mask, body]);
}

test('frames of every length class are read back, whole or in pieces', () => {
  assert.equal(acceptKey('dGhlIHNhbXBsZSBub25jZQ=='), 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=', 'the RFC example');
  assert.ok(validKey('dGhlIHNhbXBsZSBub25jZQ==') && !validKey('short') && !validKey(undefined));
  for (const n of [0, 1, 125, 126, 65535, 65536, 200_000]) {
    const payload = Buffer.alloc(n, 0x61);
    const wire = masked(1, payload);
    const whole = new FrameParser().push(wire);
    assert.equal(whole.length, 1);
    assert.ok(whole[0]?.payload.equals(payload) && whole[0].fin && whole[0].opcode === 1);
    const p = new FrameParser();
    const got = [...p.push(wire.subarray(0, 1)), ...p.push(wire.subarray(1, 7)), ...p.push(wire.subarray(7))];
    assert.ok(got.length === 1 && got[0]?.payload.equals(payload));
    assert.equal(encodeFrame(2, payload).length, n + (n < 126 ? 2 : n < 65536 ? 4 : 10));
  }
  const two = new FrameParser().push(Buffer.concat([masked(1, Buffer.from('a')), masked(1, Buffer.from('b'))]));
  assert.deepEqual(two.map((f) => f.payload.toString()), ['a', 'b']);
});

test('frames outside the limits are refused', () => {
  const bad = (wire: Buffer, code: number): void => {
    assert.throws(() => new FrameParser().push(wire), (e) => e instanceof ProtocolError && e.code === code);
  };
  bad(Buffer.from([0x81, 0x01, 0x61]), 1002); // not masked
  bad(Buffer.from([0xc1, 0x80, 1, 2, 3, 4]), 1002); // reserved bit
  bad(Buffer.from([0x83, 0x80, 1, 2, 3, 4]), 1002); // unknown opcode
  bad(masked(9, Buffer.alloc(126)), 1002); // long control frame
  bad(masked(8, Buffer.alloc(2), false), 1002); // fragmented control frame
  const huge = Buffer.alloc(10); huge[0] = 0x81; huge[1] = 0xff; huge.writeBigUInt64BE(BigInt(MAX_MESSAGE + 1), 2);
  bad(huge, 1009);
  const huge64 = Buffer.alloc(10); huge64[0] = 0x81; huge64[1] = 0xff; huge64.writeBigUInt64BE(2n ** 63n, 2);
  bad(huge64, 1009);
});

/** A socket that records what the server writes and whether it was destroyed. */
function fakeSocket(): { sock: Duplex; wrote: () => Buffer; feed: (b: Buffer) => void } {
  const out: Buffer[] = [];
  const sock = new Duplex({ read() { /* fed by hand */ }, write(chunk: Buffer, _enc, cb) { out.push(chunk); cb(); } });
  return { sock, wrote: () => Buffer.concat(out), feed: (b) => { sock.emit('data', b); } };
}
const closeCode = (wire: Buffer): number | null => {
  for (let at = 0; at + 2 <= wire.length;) {
    const len = wire[at + 1] as number;
    if (len > 125) return null;
    if (((wire[at] as number) & 15) === 8) return wire.readUInt16BE(at + 2);
    at += 2 + len;
  }
  return null;
};

test('a message in pieces: empty pieces and too many pieces close the channel, and nothing is kept', () => {
  // Empty pieces that never end: each cost the server an object and the sender six bytes.
  const a = fakeSocket();
  const ca = new WsConnection(a.sock);
  a.feed(masked(1, Buffer.from('x'), false));
  a.feed(masked(0, Buffer.alloc(0), false));
  assert.equal(closeCode(a.wrote()), 1008);
  assert.equal(ca.open, false);
  assert.ok(a.sock.destroyed);
  // An empty first piece is the same.
  const b = fakeSocket();
  new WsConnection(b.sock);
  b.feed(masked(1, Buffer.alloc(0), false));
  assert.equal(closeCode(b.wrote()), 1008);
  // Many small pieces.
  const c = fakeSocket();
  const cc = new WsConnection(c.sock);
  cc.trust();
  c.feed(masked(1, Buffer.from('x'), false));
  for (let i = 1; i < MAX_FRAGMENTS; i++) c.feed(masked(0, Buffer.from('x'), false));
  assert.equal(cc.open, true, `${MAX_FRAGMENTS} pieces are accepted`);
  c.feed(masked(0, Buffer.from('x'), false));
  assert.equal(closeCode(c.wrote()), 1008);
  // A message in a few pieces is still read.
  const d = fakeSocket();
  const cd = new WsConnection(d.sock);
  const got: string[] = [];
  cd.on({ onText: (t) => got.push(t) });
  d.feed(Buffer.concat([masked(1, Buffer.from('he'), false), masked(0, Buffer.from('ll'), false), masked(9, Buffer.from('p')), masked(0, Buffer.from('o'))]));
  assert.deepEqual(got, ['hello']);
  assert.equal(cd.open, true);
});

test('before the login a connection may send little and is owed little', () => {
  const a = fakeSocket();
  const ca = new WsConnection(a.sock);
  a.feed(masked(1, Buffer.alloc(MAX_MESSAGE_BEFORE_LOGIN + 1, 0x61)));
  assert.equal(closeCode(a.wrote()), 1009, 'a large first message is refused before it is read');
  assert.equal(ca.open, false);
  // Only the header of a huge frame is enough to refuse it.
  const b = fakeSocket();
  new WsConnection(b.sock);
  b.feed(masked(1, Buffer.alloc(100_000, 0x61)).subarray(0, 14));
  assert.equal(closeCode(b.wrote()), 1009);
  // In pieces it is the same limit.
  const c = fakeSocket();
  new WsConnection(c.sock);
  c.feed(masked(1, Buffer.alloc(3000, 0x61), false));
  c.feed(masked(0, Buffer.alloc(3000, 0x61)));
  assert.equal(closeCode(c.wrote()), 1009);
  // After the login the full size is accepted.
  const d = fakeSocket();
  const cd = new WsConnection(d.sock);
  let n = 0;
  cd.on({ onText: (t) => { n = t.length; } });
  cd.trust();
  d.feed(masked(1, Buffer.alloc(200_000, 0x61)));
  assert.equal(n, 200_000);
});

test('a long message arriving in small reads is not copied again for every read', () => {
  const p = new FrameParser();
  const wire = masked(1, Buffer.alloc(MAX_MESSAGE, 0x61));
  const t0 = process.hrtime.bigint();
  let frames = 0;
  for (let at = 0; at < wire.length; at += 64) frames += p.push(wire.subarray(at, Math.min(wire.length, at + 64))).length;
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.equal(frames, 1);
  assert.ok(ms < 400, `took ${ms.toFixed(0)} ms; the quadratic version took seconds`);
});

// ------------------------------------------------------------------ accounts

test('the account folders are private, share their history, and get the status line', () => {
  const root = join(tmp(), 'accounts');
  const m = new AccountManager(root);
  m.ensure();
  m.ensure(); // twice is the same as once
  assert.equal(statSync(root).mode & 0o777, 0o700);
  for (const id of ACCOUNT_IDS) {
    assert.equal(statSync(m.dir(id)).mode & 0o777, 0o700);
    assert.ok(lstatSync(join(m.dir(id), 'projects')).isSymbolicLink());
    assert.equal(readlinkSync(join(m.dir(id), 'projects')), '../shared/projects');
    assert.ok(m.shared(id) && !m.connected(id));
    const settings = JSON.parse(readFileSync(join(m.dir(id), 'settings.json'), 'utf8')) as { statusLine: { command: string } };
    assert.equal(settings.statusLine.command, m.statusLineScript);
    assert.ok(existsSync(m.connectDir(id)));
  }
  assert.equal(statSync(m.statusLineScript).mode & 0o777, 0o700);
  // The script saves what it is handed, under the account folder it is run for, and prints the label.
  const r = spawnSync(m.statusLineScript, [], { input: '{"rate_limits":{"five_hour":{"used_percentage":7}}}', encoding: 'utf8', env: { CLAUDE_CONFIG_DIR: m.dir('a2'), MMCTL_ACCOUNT_LABEL: 'Account 2', PATH: process.env['PATH'] ?? '' } });
  assert.equal(r.stdout, 'Account 2');
  assert.equal(m.usage('a2').fiveHour.usedPct, 7);
  assert.equal(m.usage('a1').readAt, null);
  assert.equal(spawnSync(m.statusLineScript, [], { input: '{}', encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '' } }).status, 0, 'with no folder it does nothing');
});

test('existing settings and an existing history folder are kept', () => {
  const root = join(tmp(), 'accounts');
  mkdirSync(join(root, 'a1', 'projects'), { recursive: true });
  writeFileSync(join(root, 'a1', 'settings.json'), JSON.stringify({ theme: 'dark', permissions: { deny: ['x'] } }));
  mkdirSync(join(root, 'a2'), { recursive: true });
  writeFileSync(join(root, 'a2', 'settings.json'), 'not json at all');
  const m = new AccountManager(root);
  m.ensure();
  const s = JSON.parse(readFileSync(join(root, 'a1', 'settings.json'), 'utf8')) as Record<string, unknown>;
  assert.equal(s['theme'], 'dark');
  assert.deepEqual(s['permissions'], { deny: ['x'] });
  assert.ok(s['statusLine']);
  assert.ok(!m.shared('a1') && m.shared('a3'), 'a real folder is not replaced by a link');
  assert.equal(readFileSync(join(root, 'a2', 'settings.json'), 'utf8'), 'not json at all', 'a file that cannot be read is left alone');
});

test('only the plan name is read from a login file', () => {
  const root = join(tmp(), 'accounts');
  const m = new AccountManager(root);
  m.ensure();
  writeFileSync(join(m.dir('a1'), '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'SECRET-TOKEN', refreshToken: 'SECRET-REFRESH', subscriptionType: 'max' } }));
  writeFileSync(join(m.dir('a2'), '.credentials.json'), JSON.stringify({ claudeAiOauth: { subscriptionType: '<script>alert(1)</script>' } }));
  writeFileSync(join(m.dir('a3'), '.credentials.json'), 'garbage');
  const text = JSON.stringify(m.list());
  assert.ok(!text.includes('SECRET'));
  assert.equal(m.get('a1').plan, 'max');
  assert.equal(m.get('a2').plan, null);
  assert.ok(m.get('a3').connected && m.get('a3').plan === null);
  m.setLabel('a1', '  Desk one\u0007 ');
  assert.equal(m.label('a1'), 'Desk one');
  assert.throws(() => { m.setLabel('a1', ''); });
  assert.throws(() => { m.setLabel('a1', 'x'.repeat(41)); });
});

test('usage readings: shapes, resets and what is unknown', () => {
  const now = 1_800_000_000_000;
  const u = parseUsage(JSON.stringify({ rate_limits: { five_hour: { used_percentage: 64.4, resets_at: now / 1000 + 600 }, seven_day: { used_percentage: 81, resets_at: new Date(now - 1000).toISOString() } } }), now - 5000, now);
  assert.equal(u.fiveHour.usedPct, 64.4);
  assert.equal(u.fiveHour.resetsAt, now + 600_000);
  assert.ok(!u.fiveHour.passed && u.sevenDay.passed);
  assert.equal(effective(u.sevenDay), 0, 'a reading from before the reset counts as 0');
  assert.equal(effective(u.fiveHour), 64.4);
  assert.equal(parseUsage(JSON.stringify({ rate_limits: { five_hour: { used_percentage: 250 } } }), 1, now).fiveHour.usedPct, 100);
  for (const bad of ['', 'x', '[]', '{}', '{"rate_limits":5}', '{"rate_limits":null}']) assert.equal(parseUsage(bad, 1, now).readAt, null);
  const odd = parseUsage('{"rate_limits":{"five_hour":{"used_percentage":"12","resets_at":{}},"seven_day":"x"}}', 1, now);
  assert.ok(odd.fiveHour.usedPct === null && odd.fiveHour.resetsAt === null && odd.sevenDay.usedPct === null);
});

test('the recommended account has the most weekly room among those that can work', () => {
  const w = (usedPct: number | null, passed = false): Account['usage']['fiveHour'] => ({ usedPct, resetsAt: null, passed });
  const a = (id: Account['id'], connected: boolean, week: number | null, five: number | null = 0, passed = false): Account => ({ id, label: id, connected, login: { state: 'unknown', checkedAt: null, expiresAt: null, tier: null, error: null }, models: [], reportAt: null, plan: null, shared: true, usage: { fiveHour: w(five), sevenDay: w(week, passed), readAt: 1 } });
  assert.equal(recommend([a('a1', true, 100), a('a2', true, 81), a('a3', true, 23), a('a4', true, 40), a('a5', false, 0)]), 'a3');
  assert.equal(recommend([a('a1', true, 95), a('a2', true, 90)]), null, 'none below the weekly stop');
  assert.equal(recommend([a('a1', true, 10, 100), a('a2', true, 50, 0)]), 'a2', 'an account at its 5-hour limit is passed over');
  assert.equal(recommend([a('a1', true, 30), a('a2', true, null, null)]), 'a2', 'an account never read counts as unused');
  assert.equal(recommend([a('a1', true, 30), a('a2', true, 99, 0, true)]), 'a2', 'a week that has reset counts as 0');
  assert.equal(recommend([a('a2', true, 30), a('a1', true, 30)]), 'a1', 'ties go to the lower number');
  assert.equal(recommend([]), null);
});

test('a session history is found, shared or copied, never moved', () => {
  const root = join(tmp(), 'accounts');
  mkdirSync(join(root, 'a2', 'projects'), { recursive: true }); // a2 has its own history folder
  const m = new AccountManager(root);
  m.ensure();
  const id = '11111111-2222-4333-8444-555555555555';
  mkdirSync(join(m.dir('a1'), 'projects', '-repo'), { recursive: true });
  writeFileSync(join(m.dir('a1'), 'projects', '-repo', `${id}.jsonl`), 'history\n');
  assert.equal(m.shareSession('a1', 'a3', id), 'shared', 'a3 sees it through the shared folder');
  assert.equal(m.shareSession('a1', 'a2', id), 'copied');
  assert.equal(readFileSync(join(m.dir('a2'), 'projects', '-repo', `${id}.jsonl`), 'utf8'), 'history\n');
  assert.ok(existsSync(join(m.dir('a1'), 'projects', '-repo', `${id}.jsonl`)), 'the original stays');
  assert.equal(m.shareSession('a1', 'a2', '99999999-2222-4333-8444-555555555555'), 'not found');
});

// ------------------------------------------------------------------ session host

class FakePty implements Pty {
  static all: FakePty[] = [];
  /** When set, the next start fails, as when the program is missing. */
  static failNext = false;
  readonly pid = 4242;
  written: string[] = [];
  killed: string[] = [];
  private data: ((d: string) => void) | null = null;
  private exit: ((e: { exitCode: number }) => void) | null = null;
  constructor(readonly file: string, readonly args: readonly string[], readonly options: PtyOptions) {
    if (FakePty.failNext) { FakePty.failNext = false; throw new Error('could not start'); }
    FakePty.all.push(this);
  }
  onData(l: (d: string) => void): void { this.data = l; }
  onExit(l: (e: { exitCode: number }) => void): void { this.exit = l; }
  write(d: string): void { this.written.push(d); }
  resize(): void { /* nothing */ }
  kill(signal?: string): void { this.killed.push(signal ?? 'SIGHUP'); queueMicrotask(() => { this.exit?.({ exitCode: 129 }); }); }
  emit(d: string): void { this.data?.(d); }
  end(code: number): void { this.exit?.({ exitCode: code }); }
}

function hostWith(over: { cap?: number; continueMode?: 'resume' | 'handover' } = {}): { host: SessionHost; accounts: AccountManager; dir: string; repo: string } {
  FakePty.all = [];
  const dir = tmp();
  const repo = join(dir, 'repo'); mkdirSync(repo);
  const accounts = new AccountManager(join(dir, 'accounts'));
  accounts.ensure();
  for (const id of ['a1', 'a2', 'a3'] as const) writeFileSync(join(accounts.dir(id), '.credentials.json'), '{}');
  const host = new SessionHost({
    spawn: (file, args, options) => new FakePty(file, args, options), claude: '/opt/claude', repos: { MmAiControl: repo, MarketMaking: join(dir, 'missing') },
    accounts, dataDir: join(dir, 'data'), denySettings: '/cfg/deny.json', cap: over.cap ?? 2, ...(over.continueMode ? { continueMode: over.continueMode } : {}),
  });
  return { host, accounts, dir, repo };
}
const last = (): FakePty => FakePty.all.at(-1) as FakePty;

test('a session starts Claude Code, in the repository, under the account, with the deny rules and a clean environment', () => {
  process.env['SECRET_FOR_TEST'] = 'leak'; process.env['ANTHROPIC_API_KEY'] = 'leak'; process.env['CLAUDECODE'] = '1';
  const { host, accounts, repo } = hostWith();
  const rec = host.start({ repo: 'MmAiControl', account: 'a1', title: ' Fix\u0000 it ' });
  delete process.env['SECRET_FOR_TEST']; delete process.env['ANTHROPIC_API_KEY']; delete process.env['CLAUDECODE'];
  const p = last();
  assert.equal(p.file, '/opt/claude');
  assert.deepEqual(p.args, ['--session-id', rec.id, '--settings', '/cfg/deny.json']);
  assert.equal(p.options.cwd, repo);
  assert.equal(p.options.env['CLAUDE_CONFIG_DIR'], accounts.dir('a1'));
  for (const k of Object.keys(p.options.env)) assert.ok(['TERM', 'COLORTERM', 'CLAUDE_CONFIG_DIR', 'MMCTL_ACCOUNT_LABEL', 'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TZ', 'WSL_DISTRO_NAME', 'WSL_INTEROP', 'WSLENV'].includes(k), `${k} reached the session`);
  assert.equal(rec.title, 'Fix  it');
  assert.equal(rec.state, 'running');
  assert.equal(host.inUse('a1'), 1);
});

test('what cannot be started is refused', () => {
  const { host } = hostWith({ cap: 1 });
  assert.throws(() => host.start({ repo: 'Elsewhere', account: 'a1' }), (e) => e instanceof SessionError && e.status === 400);
  assert.throws(() => host.start({ repo: '../../etc', account: 'a1' }), SessionError);
  assert.throws(() => host.start({ repo: 'MarketMaking', account: 'a1' }), (e) => e instanceof SessionError && /not cloned/.test(e.message));
  assert.throws(() => host.start({ repo: 'MmAiControl', account: 'a9' }), (e) => e instanceof SessionError && e.status === 400);
  assert.throws(() => host.start({ repo: 'MmAiControl', account: 'a4' }), (e) => e instanceof SessionError && /not connected/.test(e.message));
  assert.throws(() => host.start({ repo: 'MmAiControl', account: '__proto__' }), SessionError);
  host.start({ repo: 'MmAiControl', account: 'a1' });
  assert.throws(() => host.start({ repo: 'MmAiControl', account: 'a2' }), (e) => e instanceof SessionError && /already running/.test(e.message));
  assert.equal(FakePty.all.length, 1, 'nothing was started for a refused request');
});

test('stop, resume and forget', async () => {
  const { host, accounts } = hostWith();
  const rec = host.start({ repo: 'MmAiControl', account: 'a1' });
  assert.throws(() => host.resume(rec.id), SessionError);
  assert.throws(() => { host.forget(rec.id); }, SessionError);
  await host.stop(rec.id);
  assert.deepEqual(last().killed, ['SIGHUP']);
  assert.equal(host.get(rec.id)?.state, 'stopped');
  assert.equal(host.get(rec.id)?.exitCode, 129);
  // Nothing was said yet, so Claude Code kept no history: the session is begun again under the same id, not resumed.
  host.resume(rec.id);
  assert.deepEqual(last().args, ['--session-id', rec.id, '--settings', '/cfg/deny.json']);
  await host.stop(rec.id);
  mkdirSync(join(accounts.dir('a1'), 'projects', '-repo'), { recursive: true });
  writeFileSync(join(accounts.dir('a1'), 'projects', '-repo', `${rec.id}.jsonl`), 'h\n');
  host.resume(rec.id);
  assert.deepEqual(last().args, ['--resume', rec.id, '--settings', '/cfg/deny.json'], 'the same account needs no switch flag');
  await host.stop(rec.id);
  host.forget(rec.id);
  assert.equal(host.get(rec.id), null);
  assert.throws(() => host.resume('nope'), (e) => e instanceof SessionError && e.status === 404);
});

test('continue on another account: the old process is stopped first, the history follows, the switch flag is given', async () => {
  const { host, accounts } = hostWith();
  const rec = host.start({ repo: 'MmAiControl', account: 'a1' });
  const first = last();
  mkdirSync(join(accounts.dir('a1'), 'projects', '-repo'), { recursive: true });
  writeFileSync(join(accounts.dir('a1'), 'projects', '-repo', `${rec.id}.jsonl`), 'h\n');
  await assert.rejects(host.continueOn(rec.id, 'a1'), (e) => e instanceof SessionError && /already on that account/.test(e.message));
  await assert.rejects(host.continueOn(rec.id, 'a5'), (e) => e instanceof SessionError && /not connected/.test(e.message));
  assert.equal(FakePty.all.length, 1);
  const r = await host.continueOn(rec.id, 'a2');
  assert.deepEqual(first.killed, ['SIGHUP'], 'the first process was stopped');
  assert.equal(FakePty.all.length, 2);
  assert.deepEqual(last().args, ['--resume', rec.id, '--allow-account-switch', '--settings', '/cfg/deny.json']);
  assert.equal(last().options.env['CLAUDE_CONFIG_DIR'], accounts.dir('a2'));
  assert.equal(r.record.id, rec.id);
  assert.deepEqual(r.record.accounts, ['a1', 'a2']);
  assert.equal(r.history, 'shared');
  assert.equal(host.runningWork(), 1, 'one process, not two');
  // Two clicks at once start one process.
  const both = await Promise.allSettled([host.continueOn(rec.id, 'a3'), host.continueOn(rec.id, 'a3')]);
  assert.equal(both.filter((x) => x.status === 'fulfilled').length, 1);
  assert.equal(FakePty.all.length, 3);
});

test('hand-over mode starts a new session that is told where the earlier history is', async () => {
  const { host, accounts } = hostWith({ continueMode: 'handover' });
  const rec = host.start({ repo: 'MmAiControl', account: 'a1' });
  mkdirSync(join(accounts.dir('a1'), 'projects', '-repo'), { recursive: true });
  writeFileSync(join(accounts.dir('a1'), 'projects', '-repo', `${rec.id}.jsonl`), 'h\n');
  const r = await host.continueOn(rec.id, 'a2');
  assert.equal(r.mode, 'handover');
  assert.notEqual(r.record.id, rec.id);
  assert.equal(last().args[0], '--session-id');
  assert.ok((last().args.at(-1) as string).includes(`${rec.id}.jsonl`));
  assert.equal(host.get(rec.id)?.account, 'a1', 'the earlier session is unchanged');
  assert.equal(host.get(rec.id)?.state, 'stopped');
});

test('a viewer gets what is on screen, then what follows; typing and resizing are bounded', async () => {
  const { host } = hostWith();
  const rec = host.start({ repo: 'MmAiControl', account: 'a1' });
  const p = last();
  p.emit('hello ');
  const seen: string[] = []; let exit: number | null | undefined;
  const a = host.attach(rec.id, { data: (c) => { seen.push(c.toString()); }, exit: (c) => { exit = c; } });
  assert.ok(a);
  p.emit('world');
  assert.deepEqual(seen, ['hello ', 'world']);
  host.write(rec.id, 'ls\r');
  host.write(rec.id, 'x'.repeat(70_000));
  host.write('unknown', 'x');
  assert.deepEqual(p.written, ['ls\r'], 'an oversized write is dropped');
  for (const [c, r] of [[0, 0], [100000, 5], ['80', 24], [80.5, 24], [80, 1000]] as const) host.resize(rec.id, c, r);
  host.resize(rec.id, 100, 30);
  assert.equal(host.attach(rec.id, { data: () => {}, exit: () => {} })?.cols, 100);
  p.end(0);
  assert.equal(exit, 0);
  assert.equal(host.attach(rec.id, { data: () => {}, exit: () => {} }), null);
  await host.stop(rec.id); // stopping a stopped session is nothing
});

test('the session list survives a restart as stopped sessions; a connect terminal does not', async () => {
  const { host, accounts, dir, repo } = hostWith();
  const rec = host.start({ repo: 'MmAiControl', account: 'a2', title: 'kept' });
  const c = host.connect('a5');
  assert.equal(last().options.cwd, accounts.connectDir('a5'));
  assert.deepEqual(last().args, ['--settings', '/cfg/deny.json'], 'a connect terminal is Claude Code too: it gets the deny rules');
  assert.throws(() => host.connect('a4'), (e) => e instanceof SessionError && /another connect/.test(e.message));
  assert.equal(host.runningWork(), 1, 'a connect terminal is not a work session');
  assert.equal(host.running(), 2, 'but it is a process, and counts under the cap');
  assert.throws(() => host.start({ repo: 'MmAiControl', account: 'a1' }), (e) => e instanceof SessionError && /already running/.test(e.message));
  await host.stop(c.id);
  assert.equal(host.get(c.id), null);
  writeFileSync(join(dir, 'data', 'sessions.json'), JSON.stringify({ sessions: [...(JSON.parse(readFileSync(join(dir, 'data', 'sessions.json'), 'utf8')) as { sessions: unknown[] }).sessions, { id: '../../x', kind: 'work', repo: 'MmAiControl', account: 'a1' }, { id: rec.id.replace(/^./, 'z'), kind: 'work', repo: 'Nope', account: 'a1' }] }));
  const again = new SessionHost({ spawn: (f, a, o) => new FakePty(f, a, o), claude: '/opt/claude', repos: { MmAiControl: repo, MarketMaking: repo }, accounts, dataDir: join(dir, 'data'), denySettings: '/cfg/deny.json', cap: 2 });
  assert.deepEqual(again.list().map((r) => [r.id, r.title, r.state, r.account]), [[rec.id, 'kept', 'stopped', 'a2']]);
  mkdirSync(join(accounts.dir('a2'), 'projects', '-repo'), { recursive: true });
  writeFileSync(join(accounts.dir('a2'), 'projects', '-repo', `${rec.id}.jsonl`), 'h\n');
  again.resume(rec.id);
  assert.equal(last().args[0], '--resume');
  assert.equal(cleanTitle('a'.repeat(200)).length, 80);
  assert.equal(cleanTitle(5), '');
});

test('a connect terminal is refused when the cap is reached', () => {
  const { host } = hostWith({ cap: 2 });
  host.start({ repo: 'MmAiControl', account: 'a1' });
  host.start({ repo: 'MmAiControl', account: 'a2' });
  assert.throws(() => host.connect('a5'), (e) => e instanceof SessionError && /already running/.test(e.message));
  assert.equal(FakePty.all.length, 2);
});

test('a start that fails leaves nothing behind', async () => {
  const { host, accounts } = hostWith();
  FakePty.failNext = true;
  assert.throws(() => host.start({ repo: 'MmAiControl', account: 'a1' }), /could not start/);
  assert.deepEqual(host.list(), []);
  assert.equal(host.running(), 0);
  FakePty.failNext = true;
  assert.throws(() => host.connect('a5'), /could not start/);
  assert.deepEqual(host.list(), []);
  host.connect('a5'); // and the place was not left taken
  await host.stopAll();

  // Continue: the move fails, and the session is as it was, stopped on its first account.
  const rec = host.start({ repo: 'MmAiControl', account: 'a1' });
  mkdirSync(join(accounts.dir('a1'), 'projects', '-repo'), { recursive: true });
  writeFileSync(join(accounts.dir('a1'), 'projects', '-repo', `${rec.id}.jsonl`), 'h\n');
  await host.stop(rec.id);
  FakePty.failNext = true;
  await assert.rejects(host.continueOn(rec.id, 'a2'), /could not start/);
  assert.deepEqual([host.get(rec.id)?.account, host.get(rec.id)?.accounts, host.get(rec.id)?.state], ['a1', ['a1'], 'stopped']);
  assert.equal(host.running(), 0);
  FakePty.failNext = true;
  assert.throws(() => host.resume(rec.id), /could not start/);
  assert.equal(host.get(rec.id)?.state, 'stopped');
  host.resume(rec.id);
  assert.equal(host.get(rec.id)?.state, 'running');
});

test('a hand-over that fails does not change the earlier session', async () => {
  const { host } = hostWith({ continueMode: 'handover' });
  const rec = host.start({ repo: 'MmAiControl', account: 'a1' });
  FakePty.failNext = true;
  await assert.rejects(host.continueOn(rec.id, 'a2'), /could not start/);
  assert.deepEqual(host.list().map((r) => [r.id, r.account, r.accounts]), [[rec.id, 'a1', ['a1']]]);
});

test('a move that would pass the cap is refused before the session is stopped', async () => {
  const { host } = hostWith({ cap: 2 });
  const a = host.start({ repo: 'MmAiControl', account: 'a1' });
  await host.stop(a.id);
  host.start({ repo: 'MmAiControl', account: 'a2' });
  const c = host.start({ repo: 'MmAiControl', account: 'a3' });
  const before = FakePty.all.length;
  await assert.rejects(host.continueOn(a.id, 'a2'), (e) => e instanceof SessionError && /already running/.test(e.message));
  assert.equal(FakePty.all.length, before);
  // And a running one may move: its own place is the one it takes.
  const moved = await host.continueOn(c.id, 'a1');
  assert.equal(moved.record.state, 'running');
  assert.equal(host.running(), 2);
});

test('the list of sessions and a session\'s trail of accounts are bounded', async () => {
  const { host, accounts } = hostWith({ cap: 1 });
  const rec = host.start({ repo: 'MmAiControl', account: 'a1' });
  mkdirSync(join(accounts.dir('a1'), 'projects', '-repo'), { recursive: true });
  writeFileSync(join(accounts.dir('a1'), 'projects', '-repo', `${rec.id}.jsonl`), 'h\n');
  for (let i = 0; i < 20; i++) await host.continueOn(rec.id, i % 2 === 0 ? 'a2' : 'a1');
  assert.equal(host.get(rec.id)?.accounts.length, 12);
  assert.equal(host.get(rec.id)?.accounts.at(-1), 'a1');
  await host.stop(rec.id);
  for (let i = 1; i < MAX_RECORDS; i++) { const r = host.start({ repo: 'MmAiControl', account: 'a1' }); await host.stop(r.id); }
  assert.equal(host.list().length, MAX_RECORDS);
  assert.throws(() => host.start({ repo: 'MmAiControl', account: 'a1' }), (e) => e instanceof SessionError && /forget some first/.test(e.message));
  host.forget(rec.id);
  host.start({ repo: 'MmAiControl', account: 'a1' });
});

test('a usage reading is taken only from a plain small file, and a label keeps no control character', () => {
  const m = new AccountManager(join(tmp(), 'accounts'));
  m.ensure();
  const file = join(m.dir('a1'), 'usage-last.json');
  const reading = JSON.stringify({ rate_limits: { five_hour: { used_percentage: 10 }, seven_day: { used_percentage: 20 } } });
  writeFileSync(file, reading);
  assert.equal(m.usage('a1').fiveHour.usedPct, 10);
  // A named pipe at that path would hold a read for ever; a link could point anywhere.
  assert.equal(spawnSync('mkfifo', [join(m.dir('a2'), 'usage-last.json')]).status, 0);
  assert.equal(m.usage('a2').readAt, null);
  symlinkSync(file, join(m.dir('a3'), 'usage-last.json'));
  assert.equal(m.usage('a3').readAt, null);
  writeFileSync(join(m.dir('a4'), 'usage-last.json'), 'x'.repeat(1_000_001));
  assert.equal(m.usage('a4').readAt, null);
  m.setLabel('a1', 'Desk\u009b31m\u0085 one\u001b');
  assert.equal(m.label('a1'), 'Desk31m one');
  assert.equal(cleanTitle('a\u009bb'), 'a b');
});
