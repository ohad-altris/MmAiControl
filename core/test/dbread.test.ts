/**
 * The named database reads (iteration 4, design 6.4).
 *
 * What these tests hold: there is no free SQL; a statement is one of a fixed list, of named columns,
 * of a table that is not denied; it is explained before it is run and not run when the plan reads a
 * whole large table; the session asks for read-only before any statement; the password is never sent
 * in clear; a pause closes every session; a row of a non-display instrument is dropped.
 *
 * The wire client is tested against a stand-in server on this seat's own NY5 database lane (46395),
 * where nothing listens: NY5 is not reachable from this PC. When the port is in use the tests skip.
 */
import assert from 'node:assert/strict';
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { createServer, connect, type Server, type Socket } from 'node:net';
import { test } from 'node:test';
import { MemoryAccessLog } from '../src/guard/access-log.js';
import { fixedCredentials, type Credentials } from '../src/guard/credentials.js';
import { DB_DENIED, DB_QUERIES, DB_SMALL, DB_STATEMENT_MS, DbReader, DbRefusal, MAX_PLAN_COST, PgDbRunner, assertStatement, isDbQuery, planProblem, type DbRunner, isListed } from '../src/guard/dbread.js';
import { PLAIN, PgError, PgSession, type PgResult } from '../src/guard/pgwire.js';
import { DB_NAME, DB_USER, lanePort, type Site } from '../src/sites.js';

const PORT = 46395;
const PASSWORD = 'a-database-pass-2';
const OPTS = { timeoutMs: 1500, statementTimeoutMs: 5000, maxBytes: 256 * 1024 };
const TARGET = { port: PORT, user: 'control_read', password: PASSWORD, database: 'trading_db' };

// ------------------------------------------------------------------ the fixed list

test('a database read is one of a fixed list: named columns, no price, no denied table', () => {
  assert.deepEqual(Object.keys(DB_QUERIES).sort(), ['configVersions', 'huntEvents']);
  for (const [name, q] of Object.entries(DB_QUERIES)) {
    assertStatement(q.sql);
    assert.ok(!q.sql.includes('*'), `${name} selects every column`);
    assert.equal(q.sql.match(/\$\d/g)?.join(), '$1', `${name} takes more than its cursor`);
    // Newest first, after a cursor, and with its own limit (one more than is kept), so the plan is the plan of a short read.
    assert.ok(new RegExp(` WHERE \\w+ > \\$1::bigint ORDER BY \\w+ DESC LIMIT ${q.maxRows + 1}$`).test(q.sql), `${name} is not a read after a cursor, newest first, with its limit`);
    assert.ok(isListed(q.sql));
    assert.ok(q.maxRows >= 1 && q.maxRows <= 500);
    // A price at the trigger, a profit computed from prices, a configuration snapshot: none is selected.
    assert.ok(!/_px|price|profit|pnl|snapshot|config_json|payload|\bbid\b|\bask\b|nav|token|hash|password/i.test(q.sql.replace('quoter_config_versions', '')), `${name} selects a price, a snapshot or a secret`);
    assert.ok(q.param.source.startsWith('^') && q.param.source.endsWith('$'));
    for (const bad of ['', '-1', '1 OR 1=1', '1;', "1'", '1.5', '0x10', ' 1', '1\n', '9'.repeat(25)]) assert.ok(!q.param.test(bad), `${name} takes ${JSON.stringify(bad)} as a cursor`);
  }
  assert.ok(isDbQuery('huntEvents') && !isDbQuery('constructor') && !isDbQuery('__proto__') && !isDbQuery('toString') && !isDbQuery(undefined) && !isDbQuery('SELECT 1'));
  const refused = [
    'SELECT * FROM trading.hunt_events WHERE hunt_ts_ns > $1',
    'SELECT token_hash FROM trading.guardian_tokens WHERE id > $1',
    'SELECT seat_group FROM trading.positions WHERE instrument_id > $1',
    'SELECT event_type FROM trading.audit_log WHERE occurred_at > $1',
    'SELECT key FROM trading.idempotency_keys WHERE key > $1',
    'SELECT channel FROM trading.notify_outbox WHERE id > $1',
    'SELECT usename FROM pg_catalog.pg_user WHERE usesysid > $1',
    'SELECT table_name FROM information_schema.tables WHERE table_name > $1',
    'SELECT lots FROM trading.hunt_events WHERE hunt_ts_ns > $1; DELETE FROM trading.hunt_events',
    'SELECT lots FROM trading.hunt_events WHERE hunt_ts_ns > $1 -- x',
    'SELECT lots FROM trading.hunt_events WHERE hunt_ts_ns > $1 /* x */',
    'SELECT lots INTO x FROM trading.hunt_events WHERE hunt_ts_ns > $1',
    'SELECT lots FROM trading.hunt_events',
    'SELECT lots FROM public.hunt_events WHERE hunt_ts_ns > $1',
    'SELECT pg_sleep(10) FROM trading.hunt_events WHERE hunt_ts_ns > $1',
    'SELECT lots FROM trading.hunt_events WHERE hunt_ts_ns > $1 UNION SELECT lots FROM trading.current_positions WHERE lots > 0',
    'UPDATE trading.hunt_events SET lots = 0 WHERE hunt_ts_ns > $1',
    'DELETE FROM trading.hunt_events WHERE hunt_ts_ns > $1',
    'INSERT INTO trading.hunt_events (lots) VALUES ($1)',
    'COPY trading.hunt_events TO PROGRAM \'x\'',
    'SET default_transaction_read_only = off',
    'WITH x AS (DELETE FROM trading.hunt_events RETURNING lots) SELECT lots FROM x WHERE lots > $1',
    'SELECT lots FROM trading.hunt_events WHERE hunt_ts_ns > $1 FOR UPDATE',
    '',
  ];
  for (const sql of refused) assert.throws(() => assertStatement(sql), DbRefusal, sql);
  for (const t of ['guardian_tokens', 'idempotency_keys', 'notify_', 'positions', 'audit_log', 'pg_', 'information_schema']) assert.ok((DB_DENIED as readonly string[]).includes(t), `${t} is no longer denied`);
  for (const t of DB_SMALL) assert.ok(!DB_DENIED.some((d) => t.includes(d)));
  assert.equal(DB_USER, 'control_read');
  assert.equal(DB_NAME, 'trading_db');
  assert.ok(DB_STATEMENT_MS <= 5000);
});

test('a plan that reads a whole large table, costs too much or cannot be read is a refusal', () => {
  const plan = (p: unknown): string => JSON.stringify([{ Plan: p }]);
  assert.equal(planProblem(plan({ 'Node Type': 'Limit', 'Total Cost': 12.5, Plans: [{ 'Node Type': 'Index Scan', 'Relation Name': 'quoter_config_versions', 'Total Cost': 12.5 }] })), null);
  assert.equal(planProblem(plan({ 'Node Type': 'Sort', 'Total Cost': 40, Plans: [{ 'Node Type': 'Seq Scan', 'Relation Name': 'hunt_events', 'Total Cost': 30 }] })), null, 'a small table may be read whole');
  assert.equal(planProblem(plan({ 'Node Type': 'Seq Scan', 'Relation Name': 'quoter_config_versions', 'Total Cost': 40 })), 'plan-reads-a-whole-table');
  assert.equal(planProblem(plan({ 'Node Type': 'Sort', 'Total Cost': 40, Plans: [{ 'Node Type': 'Gather', Plans: [{ 'Node Type': 'Seq Scan', 'Relation Name': 'fills', 'Total Cost': 30 }] }] })), 'plan-reads-a-whole-table');
  assert.equal(planProblem(plan({ 'Node Type': 'Seq Scan', 'Total Cost': 1 })), 'plan-reads-a-whole-table', 'a whole-table read of something unnamed');
  assert.equal(planProblem(plan({ 'Node Type': 'Index Scan', 'Relation Name': 'audit_log', 'Total Cost': 5 })), 'denied-table');
  assert.equal(planProblem(plan({ 'Node Type': 'Nested Loop', 'Total Cost': 5, Plans: [{ 'Node Type': 'Index Scan', 'Relation Name': 'guardian_tokens' }] })), 'denied-table');
  assert.equal(planProblem(plan({ 'Node Type': 'Index Scan', 'Relation Name': 'hunt_events', 'Total Cost': MAX_PLAN_COST + 1 })), 'plan-too-costly');
  for (const bad of ['', 'not json', '{}', '[]', '[{}]', '[{"Plan":null}]', '[{"Plan":{"Node Type":"Index Scan"}}]', '[{"Plan":{"Total Cost":"1"}}]', '[{"Plan":{"Total Cost":null}}]']) assert.equal(planProblem(bad), 'plan-unreadable', bad);
  let deep: Record<string, unknown> = { 'Node Type': 'Seq Scan', 'Relation Name': 'fills' };
  for (let i = 0; i < 60; i++) deep = { 'Node Type': 'Limit', Plans: [deep] };
  assert.notEqual(planProblem(plan({ ...deep, 'Total Cost': 1 })), null, 'a plan too deep to read was passed');
});

// ------------------------------------------------------------------ the reader

class FakeRunner implements DbRunner {
  readonly runs: { site: Site; password: string; sql: string; param: string; maxRows: number }[] = [];
  closed = 0;
  answer: () => PgResult | Error = () => ({ columns: [], rows: [], more: false });
  async run(site: Site, password: string, sql: string, param: string, maxRows: number): Promise<PgResult> {
    this.runs.push({ site, password, sql, param, maxRows });
    const a = this.answer();
    if (a instanceof Error) throw a;
    return a;
  }
  close(): void { this.closed++; }
}
const HUNT_COLS = ['hunt_ts_ns', 'instrument_id', 'quoter_id', 'seat_group', 'side', 'lots', 'etf_qty', 'received_at'];

test('the database reader: a name and a cursor, a password or nothing, and every try in the log', async () => {
  const runner = new FakeRunner();
  const log = new MemoryAccessLog();
  const r = new DbReader(runner, fixedCredentials({ aur: { db: PASSWORD } }), log, () => 1000);
  const code = async (p: Promise<unknown>): Promise<string> => { try { await p; return 'ok'; } catch (e) { return e instanceof DbRefusal ? e.reason : `threw ${String(e)}`; } };
  assert.equal(await code(r.read('nowhere' as Site, 'huntEvents', '0')), 'bad-site');
  assert.equal(await code(r.read('aur-trader-01' as Site, 'huntEvents', '0')), 'bad-site');
  for (const name of ['positions', 'SELECT 1', '', 'constructor', '__proto__', 'huntEvents; DROP']) assert.equal(await code(r.read('aur', name as never, '0')), 'not-a-named-read', name);
  for (const param of ['', '-1', '1; DROP TABLE x', "1' OR '1'='1", '1.0', null, 5, ['1']]) assert.equal(await code(r.read('aur', 'huntEvents', param as string)), 'bad-param', String(param));
  assert.equal(await code(r.read('ny51', 'huntEvents', '0')), 'needs-login');
  assert.equal(runner.runs.length, 0, 'a refused read reached the database');
  assert.equal(log.entries.length, 17);
  assert.ok(log.entries.every((e) => e.decision === 'refused' && e.service === 'db'));
  // An allowed one: the fixed statement, the role's password, the limit of the list.
  runner.answer = () => ({ columns: HUNT_COLS, rows: [['1797270000000000000', '101', 'SX01Z6', 'MM', 'BUY', '2', '300', '2026-12-14 17:40:00+00']], more: false });
  const got = await r.read('aur', 'huntEvents', '1797000000000000000');
  assert.deepEqual(runner.runs, [{ site: 'aur', password: PASSWORD, sql: DB_QUERIES.huntEvents.sql, param: '1797000000000000000', maxRows: 500 }]);
  assert.deepEqual(got.rows, [{ hunt_ts_ns: '1797270000000000000', instrument_id: '101', quoter_id: 'SX01Z6', seat_group: 'MM', side: 'BUY', lots: '2', etf_qty: '300', received_at: '2026-12-14 17:40:00+00' }]);
  assert.deepEqual(log.entries.at(-1), { ts: new Date(1000).toISOString(), site: 'aur', service: 'db', path: 'huntEvents', decision: 'sent', status: 200, ms: 0, bytes: 1, dropped: 0 });
  assert.ok(!JSON.stringify(log.entries).includes(PASSWORD));
  // A row of a non-display instrument, or one that names crude, is dropped whole and counted.
  runner.answer = () => ({ columns: HUNT_COLS, rows: [
    ['3', '276', 'XX', 'MM', 'BUY', '1', '0', null], ['2', '0277', 'XX', 'MM', 'BUY', '1', '0', null], ['4', '300', 'CLF7', 'MM', 'SELL', '1', '0', null], ['5', '301', 'CL', 'MM', 'SELL', '1', '0', null],
    ['6', '302', 'QM-HUNT', 'MM', 'SELL', '1', '0', null], ['7', '303', 'SX02Z6', 'MM', 'crude', '1', '0', null], ['1', '101', 'SX01Z6', 'MM', 'BUY', '2', '300', null], ['8', '104', 'CLX', 'MM', 'BUY', '2', '300', null],
  ], more: true });
  const scrubbed = await r.read('aur', 'huntEvents', '0');
  assert.deepEqual(scrubbed.rows.map((x) => x['hunt_ts_ns']), ['1', '8']);
  assert.equal(scrubbed.dropped, 6);
  assert.equal(scrubbed.more, true);
  assert.equal(log.entries.at(-1)?.dropped, 6);
  // The refusal of a plan is a refusal; a failure of the database is a failure. Both are logged.
  runner.answer = () => new DbRefusal('plan-reads-a-whole-table');
  assert.equal(await code(r.read('aur', 'configVersions', '0')), 'plan-reads-a-whole-table');
  assert.deepEqual([log.entries.at(-1)?.decision, log.entries.at(-1)?.code], ['refused', 'plan-reads-a-whole-table']);
  runner.answer = () => new PgError('timeout', 'no answer');
  await assert.rejects(r.read('aur', 'configVersions', '0'), (e) => e instanceof PgError && e.kind === 'timeout');
  assert.deepEqual([log.entries.at(-1)?.decision, log.entries.at(-1)?.error], ['sent', 'timeout']);
  assert.equal(r.state('aur'), 'failing');
  assert.equal(r.state('ny51'), 'no password');
});

test('the database reader: a pause closes every session and refuses; a refused password is not sent again', async () => {
  const runner = new FakeRunner();
  let password: string | null = PASSWORD;
  const creds: Credentials = { password: (site, kind) => (site === 'aur' && kind === 'db' ? password : null), problem: () => null };
  const r = new DbReader(runner, creds, new MemoryAccessLog(), () => 1000);
  assert.equal(r.usable('aur'), true);
  assert.equal(r.state('aur'), 'not tried');
  r.pause();
  assert.equal(runner.closed, 1);
  await assert.rejects(r.read('aur', 'huntEvents', '0'), (e) => e instanceof DbRefusal && e.reason === 'paused');
  assert.equal(runner.runs.length, 0);
  r.resume();
  // A pause that comes while a statement runs: its rows are not handed on.
  let release: () => void = () => undefined;
  const held = new Promise<void>((ok) => { release = ok; });
  const slow: DbRunner = { run: async () => { await held; return { columns: ['hunt_ts_ns'], rows: [['1']], more: false }; }, close: () => undefined };
  const sr = new DbReader(slow, creds, new MemoryAccessLog(), () => 1000);
  const pending = sr.read('aur', 'huntEvents', '0');
  sr.pause();
  release();
  await assert.rejects(pending, (e) => e instanceof DbRefusal && e.reason === 'paused');
  // The database refuses the password: once.
  runner.answer = () => new PgError('auth', 'password authentication failed');
  await assert.rejects(r.read('aur', 'huntEvents', '0'), PgError);
  assert.equal(r.usable('aur'), false);
  assert.equal(r.state('aur'), 'refused');
  for (let i = 0; i < 20; i++) await assert.rejects(r.read('aur', 'huntEvents', '0'), (e) => e instanceof DbRefusal && e.reason === 'needs-login');
  assert.equal(runner.runs.length, 1, 'a refused password was sent to the database again');
  password = 'another-db-pass-3';
  assert.equal(r.usable('aur'), true);
  runner.answer = () => ({ columns: [], rows: [], more: false });
  await r.read('aur', 'huntEvents', '0');
  assert.equal(runner.runs.at(-1)?.password, 'another-db-pass-3');
  assert.equal(r.state('aur'), 'reading');
  password = null;
  assert.equal(r.usable('aur'), false);
  assert.equal(r.state('aur'), 'no password');
});

// ------------------------------------------------------------------ the wire client, against a stand-in server

type Auth = 'trust' | 'scram' | 'clear' | 'md5' | 'scram-liar' | 'scram-plus-only' | 'scram-slow' | 'starting' | 'full';
interface Stub { server: Server; seen: string[]; startup: Record<string, string>[]; auth: Auth; password: string; onQuery: (sql: string, param: string | null, max: number) => { columns: string[]; rows: (string | null)[][] } | { error: string; code: string } | 'hang' | 'huge' | 'garbage'; sockets: Set<Socket> }

const be = (type: string, ...parts: Buffer[]): Buffer => { const body = Buffer.concat(parts); const len = Buffer.alloc(4); len.writeInt32BE(body.length + 4); return Buffer.concat([Buffer.from(type, 'latin1'), len, body]); };
const i32 = (n: number): Buffer => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
const i16 = (n: number): Buffer => { const b = Buffer.alloc(2); b.writeInt16BE(n); return b; };
const cstr = (s: string): Buffer => Buffer.concat([Buffer.from(s, 'utf8'), Buffer.from([0])]);
const READY = be('Z', Buffer.from('T'));
const errorMsg = (code: string, text: string): Buffer => be('E', Buffer.from('S'), cstr('ERROR'), Buffer.from('C'), cstr(code), Buffer.from('M'), cstr(text), Buffer.from([0]));

function serve(stub: Stub, sock: Socket): void {
  stub.sockets.add(sock);
  sock.on('close', () => stub.sockets.delete(sock));
  sock.on('error', () => undefined);
  let buf: Buffer = Buffer.alloc(0);
  let started = false;
  let scram: { clientFirstBare: string; serverFirst: string; salt: Buffer; nonce: string } | null = null;
  let pending: { sql: string; param: string | null } | null = null;
  let silent = false;
  const rowDesc = (cols: string[]): Buffer => be('T', i16(cols.length), ...cols.map((c) => Buffer.concat([cstr(c), i32(0), i16(0), i32(25), i16(-1), i32(-1), i16(0)])));
  const dataRow = (row: (string | null)[]): Buffer => be('D', i16(row.length), ...row.map((v) => (v === null ? i32(-1) : Buffer.concat([i32(Buffer.byteLength(v)), Buffer.from(v, 'utf8')]))));
  sock.on('data', (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (!started) {
        if (buf.length < 4 || buf.length < buf.readInt32BE(0)) return;
        const len = buf.readInt32BE(0);
        const parts = buf.subarray(8, len).toString('utf8').split('\u0000').filter((x) => x !== '');
        const params: Record<string, string> = {};
        for (let i = 0; i + 1 < parts.length; i += 2) params[parts[i] as string] = parts[i + 1] as string;
        stub.startup.push(params);
        stub.seen.push(`startup ${buf.readInt32BE(4)}`);
        buf = buf.subarray(len);
        started = true;
        if (stub.auth === 'starting') { sock.write(errorMsg('57P03', 'the database system is starting up')); sock.end(); }
        else if (stub.auth === 'full') { sock.write(errorMsg('53300', 'sorry, too many clients already')); sock.end(); }
        else if (stub.auth === 'trust') sock.write(Buffer.concat([be('R', i32(0)), be('S', cstr('server_version'), cstr('16.4')), be('K', i32(1), i32(2)), be('Z', Buffer.from('I'))]));
        else if (stub.auth === 'clear') sock.write(be('R', i32(3)));
        else if (stub.auth === 'md5') sock.write(be('R', i32(5), Buffer.from([1, 2, 3, 4])));
        else if (stub.auth === 'scram-plus-only') sock.write(be('R', i32(10), cstr('SCRAM-SHA-256-PLUS'), Buffer.from([0])));
        else sock.write(be('R', i32(10), cstr('SCRAM-SHA-256'), Buffer.from([0])));
        continue;
      }
      if (buf.length < 5 || buf.length < buf.readInt32BE(1) + 1) return;
      const type = String.fromCharCode(buf[0] as number);
      const body = buf.subarray(5, buf.readInt32BE(1) + 1);
      buf = buf.subarray(buf.readInt32BE(1) + 1);
      if (type === 'p' && scram === null) {
        const end = body.indexOf(0);
        const first = body.subarray(end + 5).toString('utf8');
        stub.seen.push(`sasl-initial ${body.toString('utf8', 0, end)}`);
        const clientFirstBare = first.slice(3);
        const clientNonce = /r=([^,]+)/.exec(clientFirstBare)?.[1] ?? '';
        const salt = randomBytes(16);
        const nonce = clientNonce + randomBytes(12).toString('base64');
        const serverFirst = `r=${nonce},s=${salt.toString('base64')},i=${stub.auth === 'scram-slow' ? 5_000_000 : 4096}`;
        scram = { clientFirstBare, serverFirst, salt, nonce };
        sock.write(be('R', i32(11), Buffer.from(serverFirst, 'utf8')));
      } else if (type === 'p' && scram !== null) {
        const final = body.toString('utf8');
        stub.seen.push('sasl-final');
        const proof = Buffer.from(/p=(.+)$/.exec(final)?.[1] ?? '', 'base64');
        const withoutProof = final.slice(0, final.lastIndexOf(',p='));
        const salted = pbkdf2Sync(stub.password, scram.salt, 4096, 32, 'sha256');
        const clientKey = createHmac('sha256', salted).update('Client Key').digest();
        const storedKey = createHash('sha256').update(clientKey).digest();
        const authMessage = `${scram.clientFirstBare},${scram.serverFirst},${withoutProof}`;
        const sig = createHmac('sha256', storedKey).update(authMessage).digest();
        const recovered = Buffer.from(proof.map((b, i) => b ^ (sig[i] as number)));
        if (!createHash('sha256').update(recovered).digest().equals(storedKey)) { sock.write(errorMsg('28P01', 'password authentication failed for user "control_read"')); sock.end(); return; }
        const serverKey = createHmac('sha256', salted).update('Server Key').digest();
        const v = stub.auth === 'scram-liar' ? randomBytes(32) : createHmac('sha256', serverKey).update(authMessage).digest();
        sock.write(Buffer.concat([be('R', i32(12), Buffer.from(`v=${v.toString('base64')}`, 'utf8')), be('R', i32(0)), be('K', i32(1), i32(2)), be('Z', Buffer.from('I'))]));
      } else if (type === 'Q') {
        const sql = body.toString('utf8', 0, body.length - 1);
        stub.seen.push(`Q ${sql}`);
        sock.write(Buffer.concat([be('C', cstr(sql.split(' ')[0] as string)), READY]));
      } else if (type === 'P') {
        const nameEnd = body.indexOf(0);
        const sqlEnd = body.indexOf(0, nameEnd + 1);
        pending = { sql: body.toString('utf8', nameEnd + 1, sqlEnd), param: null };
      } else if (type === 'B' && pending) {
        let i = body.indexOf(0) + 1; i = body.indexOf(0, i) + 1;
        const formats = body.readInt16BE(i); i += 2 + formats * 2;
        const n = body.readInt16BE(i); i += 2;
        if (n > 0) { const len = body.readInt32BE(i); i += 4; pending.param = len < 0 ? null : body.toString('utf8', i, i + len); }
      } else if (type === 'E' && pending) {
        const max = body.readInt32BE(body.indexOf(0) + 1);
        stub.seen.push(`X ${pending.sql} [${pending.param}] max ${max}`);
        const a = stub.onQuery(pending.sql, pending.param, max);
        if (a === 'hang') { pending = null; silent = true; continue; }
        if (a === 'garbage') { sock.write(Buffer.from([0x44, 0x7f, 0xff, 0xff, 0xff, 1, 2, 3])); pending = null; continue; }
        if (a === 'huge') { const big = 'x'.repeat(60_000); sock.write(Buffer.concat([be('1'), be('2'), rowDesc(['c']), ...Array.from({ length: 12 }, () => dataRow([big]))])); pending = null; continue; }
        if ('error' in a) { sock.write(errorMsg(a.code, a.error)); pending = null; continue; }
        const sent = a.rows.slice(0, max);
        sock.write(Buffer.concat([be('1'), be('2'), rowDesc(a.columns), ...sent.map(dataRow), a.rows.length > max ? be('s') : be('C', cstr(`SELECT ${sent.length}`))]));
        pending = null;
      } else if (type === 'S') {
        if (!silent) sock.write(READY);
      } else if (type === 'X') {
        stub.seen.push('terminate');
        sock.end();
      } else if (type !== 'D') {
        stub.seen.push(`other ${type}`);
      }
    }
  });
}

const busy = (port: number): Promise<boolean> => new Promise((resolve) => {
  const s = connect({ host: '127.0.0.1', port });
  s.setTimeout(500, () => { s.destroy(); resolve(false); });
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('error', () => resolve(false));
});

/** Runs with the stand-in listening on the NY5 database lane. Returns false when that port is taken. */
async function withStub(auth: Auth, run: (stub: Stub) => Promise<void>): Promise<boolean> {
  if (await busy(PORT)) return false;
  const stub: Stub = { server: createServer(), seen: [], startup: [], auth, password: PASSWORD, onQuery: () => ({ columns: [], rows: [] }), sockets: new Set() };
  stub.server.on('connection', (s) => { serve(stub, s); });
  const ok = await new Promise<boolean>((resolve) => { stub.server.once('error', () => resolve(false)); stub.server.listen(PORT, '127.0.0.1', () => resolve(true)); });
  if (!ok) return false;
  try { await run(stub); } finally {
    for (const s of stub.sockets) s.destroy();
    await new Promise((r) => stub.server.close(() => r(null)));
  }
  return true;
}
const SKIP = `lane port ${PORT} is in use (is an NY5 link open?): close it and run again`;

test('the database client connects only to a database lane of this PC, as a plain name', () => {
  assert.equal(lanePort('ny5', 'postgres'), PORT);
  for (const port of [5432, 46100, 46180, 46181, 46394, 46396, 2223, 0, -1, 65536, Number.NaN]) assert.throws(() => new PgSession({ ...TARGET, port }, OPTS), (e) => e instanceof PgError && e.kind === 'bad-target', String(port));
  for (const user of ['', 'postgres;', 'control read', 'CONTROL_READ', 'a'.repeat(70), "x' --", 'control_read\u0000x']) assert.throws(() => new PgSession({ ...TARGET, user }, OPTS), PgError, user);
  for (const database of ['', 'trading db', 'x;y', '../x']) assert.throws(() => new PgSession({ ...TARGET, database }, OPTS), PgError, database);
  for (const ms of [0, 50, 30_001, 1.5, Number.NaN]) assert.throws(() => new PgSession(TARGET, { ...OPTS, statementTimeoutMs: ms }), PgError, String(ms));
  assert.deepEqual([...PLAIN], ['BEGIN TRANSACTION READ ONLY', 'ROLLBACK', 'SELECT 1']);
});

test('wire client: asks for read-only and a time limit before anything else, logs in by SCRAM, reads rows under a limit', async (ctx) => {
  const ran = await withStub('scram', async (stub) => {
    const s = new PgSession(TARGET, OPTS);
    await s.connect();
    assert.equal(s.open, true);
    assert.deepEqual(stub.startup, [{ user: 'control_read', database: 'trading_db', application_name: 'mm-ai-control', client_encoding: 'UTF8', options: '-c default_transaction_read_only=on -c statement_timeout=5000 -c idle_in_transaction_session_timeout=15000' }]);
    assert.deepEqual(stub.seen, ['startup 196608', 'sasl-initial SCRAM-SHA-256', 'sasl-final']);
    assert.ok(!JSON.stringify(stub.startup).includes(PASSWORD));
    await s.plain('BEGIN TRANSACTION READ ONLY');
    stub.onQuery = (_sql, param, max) => ({ columns: ['a', 'b'], rows: Array.from({ length: 10 }, (_, i) => [String(i), i % 2 ? null : `v${param}-${max}`]) });
    const r = await s.query('SELECT a, b FROM trading.hunt_events WHERE a > $1::bigint', ['7'], 4);
    assert.deepEqual(r.columns, ['a', 'b']);
    assert.deepEqual(r.rows, [['0', 'v7-5'], ['1', null], ['2', 'v7-5'], ['3', null]]);
    assert.equal(r.more, true);
    const all = await s.query('SELECT a, b FROM trading.hunt_events WHERE a > $1::bigint', ['7'], 50);
    assert.equal(all.rows.length, 10);
    assert.equal(all.more, false);
    await s.plain('ROLLBACK');
    // Nothing but the three fixed statements goes as plain text.
    for (const sql of ['COMMIT', 'BEGIN', 'SET default_transaction_read_only = off', 'ROLLBACK; DROP TABLE x', 'begin transaction read only', 'SELECT 1; SELECT 2']) await assert.rejects(s.plain(sql as never), (e) => e instanceof PgError && e.kind === 'bad-target', sql);
    await assert.rejects(s.query('SELECT 1', [], 0), PgError);
    await assert.rejects(s.query('SELECT 1', [], 5001), PgError);
    await assert.rejects(s.query('SELECT 1\u0000', [], 5), PgError);
    await assert.rejects(s.query('SELECT $1', ['a\u0000b'], 5), PgError);
    assert.deepEqual(stub.seen.filter((x) => x.startsWith('Q ')), ['Q BEGIN TRANSACTION READ ONLY', 'Q ROLLBACK']);
    // A statement the server refuses is an error of that statement; the session goes on.
    stub.onQuery = () => ({ error: 'canceling statement due to statement timeout after 5000 ms on row 12345', code: '57014' });
    await assert.rejects(s.query('SELECT a FROM trading.hunt_events WHERE a > $1', ['1'], 5), (e) => e instanceof PgError && e.kind === 'server' && e.sqlState === '57014' && !/\d{3}/.test(e.message));
    assert.equal(s.open, true);
    stub.onQuery = () => ({ columns: ['a'], rows: [['1']] });
    assert.equal((await s.query('SELECT a FROM trading.hunt_events WHERE a > $1', ['1'], 5)).rows.length, 1);
    s.end();
    s.end();
    assert.equal(s.open, false);
    await assert.rejects(s.query('SELECT 1', [], 5), PgError);
    await assert.rejects(s.connect(), (e) => e instanceof PgError && e.kind === 'closed');
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(stub.seen.includes('terminate'));
  });
  if (!ran) ctx.skip(SKIP);
});

test('wire client: the password is never sent in clear or as MD5, and a server that cannot prove itself is not believed', async (ctx) => {
  for (const auth of ['clear', 'md5', 'scram-plus-only'] as const) {
    const ran = await withStub(auth, async (stub) => {
      const s = new PgSession(TARGET, OPTS);
      // Not a refused password: nothing was said about the password at all.
      await assert.rejects(s.connect(), (e) => e instanceof PgError && e.kind === 'protocol', auth);
      await new Promise((r) => setTimeout(r, 30));
      assert.deepEqual(stub.seen, ['startup 196608'], `${auth}: something was sent after the server asked for the password`);
      assert.equal(s.open, false);
    });
    if (!ran) { ctx.skip(SKIP); return; }
  }
  // The wrong password: SCRAM proves nothing to the server, and the password itself never crossed.
  await withStub('scram', async (stub) => {
    const s = new PgSession({ ...TARGET, password: 'not-the-password' }, OPTS);
    await assert.rejects(s.connect(), (e) => e instanceof PgError && e.kind === 'auth' && e.sqlState === '28P01' && !e.message.includes('not-the-password'));
    assert.equal(s.open, false);
    assert.equal(stub.seen.length, 3);
  });
  // An impostor on the lane that accepts any proof cannot show it knows the password.
  await withStub('scram-liar', async () => {
    const s = new PgSession(TARGET, OPTS);
    await assert.rejects(s.connect(), (e) => e instanceof PgError && e.kind === 'protocol' && /prove/.test(e.message));
    assert.equal(s.open, false);
    await assert.rejects(s.plain('SELECT 1'), PgError);
  });
  // A server that asks for a key that would hold the Core's one thread for seconds is refused.
  await withStub('scram-slow', async () => {
    const t0 = Date.now();
    await assert.rejects(new PgSession(TARGET, OPTS).connect(), (e) => e instanceof PgError && e.kind === 'protocol');
    assert.ok(Date.now() - t0 < 1000);
  });
  // No password asked (a trusted loopback role): the session opens, and nothing of the password was sent.
  await withStub('trust', async (stub) => {
    const s = new PgSession(TARGET, OPTS);
    await s.connect();
    assert.deepEqual(stub.seen, ['startup 196608']);
    s.end();
  });
});

test('wire client: a silent, oversized or broken answer closes the session; it is never reused', async (ctx) => {
  const ran = await withStub('trust', async (stub) => {
    const s = new PgSession(TARGET, { ...OPTS, timeoutMs: 300 });
    await s.connect();
    stub.onQuery = () => 'hang';
    const t0 = Date.now();
    await assert.rejects(s.query('SELECT a FROM trading.hunt_events WHERE a > $1', ['1'], 5), (e) => e instanceof PgError && e.kind === 'timeout');
    assert.ok(Date.now() - t0 < 1500);
    assert.equal(s.open, false);
    await assert.rejects(s.plain('ROLLBACK'), PgError);
    const big = new PgSession(TARGET, OPTS);
    await big.connect();
    stub.onQuery = () => 'huge';
    await assert.rejects(big.query('SELECT a FROM trading.hunt_events WHERE a > $1', ['1'], 50), (e) => e instanceof PgError && e.kind === 'too-large');
    assert.equal(big.open, false);
    const odd = new PgSession(TARGET, OPTS);
    await odd.connect();
    stub.onQuery = () => 'garbage';
    await assert.rejects(odd.query('SELECT a FROM trading.hunt_events WHERE a > $1', ['1'], 50), (e) => e instanceof PgError && (e.kind === 'too-large' || e.kind === 'protocol'));
    assert.equal(odd.open, false);
    // One statement at a time.
    const one = new PgSession(TARGET, OPTS);
    await one.connect();
    stub.onQuery = () => ({ columns: ['a'], rows: [['1']] });
    const first = one.query('SELECT a FROM trading.hunt_events WHERE a > $1', ['1'], 5);
    await assert.rejects(one.query('SELECT a FROM trading.hunt_events WHERE a > $1', ['1'], 5), (e) => e instanceof PgError && e.kind === 'protocol');
    await first.catch(() => undefined);
    one.end();
    // The server goes away.
    const gone = new PgSession(TARGET, OPTS);
    await gone.connect();
    for (const sock of stub.sockets) sock.destroy();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(gone.open, false);
    await assert.rejects(gone.plain('SELECT 1'), PgError);
  });
  if (!ran) { ctx.skip(SKIP); return; }
  // Nothing listens: unreachable, not a hang.
  if (await busy(PORT)) return;
  await assert.rejects(new PgSession(TARGET, OPTS).connect(), (e) => e instanceof PgError && e.kind === 'unreachable');
});

test('the runner: read-only transaction, the plan first, the statement only when the plan is acceptable, always rolled back', async (ctx) => {
  const good = JSON.stringify([{ Plan: { 'Node Type': 'Limit', 'Total Cost': 20, Plans: [{ 'Node Type': 'Index Scan', 'Relation Name': 'quoter_config_versions', 'Total Cost': 20 }] } }]);
  const whole = JSON.stringify([{ Plan: { 'Node Type': 'Seq Scan', 'Relation Name': 'quoter_config_versions', 'Total Cost': 20 } }]);
  const ran = await withStub('scram', async (stub) => {
    const runner = new PgDbRunner();
    const sql = DB_QUERIES.configVersions.sql;
    stub.onQuery = (q) => (q.startsWith('EXPLAIN') ? { columns: ['QUERY PLAN'], rows: [[good]] } : { columns: ['version_id', 'quoter_id'], rows: [['9', 'SX01Z6'], ['8', 'SX02Z6']] });
    const r = await runner.run('ny5', PASSWORD, sql, '5', 300);
    assert.deepEqual(r.rows, [['9', 'SX01Z6'], ['8', 'SX02Z6']]);
    const steps = (): string[] => stub.seen.filter((x) => x.startsWith('Q ') || x.startsWith('X ')).map((x) => (x.startsWith('X EXPLAIN') ? 'explain' : x.startsWith('X ') ? `statement${x.slice(x.lastIndexOf(' ['))}` : x.slice(2)));
    assert.deepEqual(steps(), ['BEGIN TRANSACTION READ ONLY', 'explain', 'statement [5] max 301', 'ROLLBACK']);
    assert.ok(stub.seen.some((x) => x === `X EXPLAIN (FORMAT JSON) ${sql} [5] max 51`), 'the plan asked for is not the plan of the statement that is run');
    // The session is kept for the next read; two reads at once run one after the other.
    stub.seen.length = 0;
    await Promise.all([runner.run('ny5', PASSWORD, sql, '6', 300), runner.run('ny5', PASSWORD, DB_QUERIES.huntEvents.sql, '7', 500)]);
    assert.deepEqual(steps(), ['BEGIN TRANSACTION READ ONLY', 'explain', 'statement [6] max 301', 'ROLLBACK', 'BEGIN TRANSACTION READ ONLY', 'explain', 'statement [7] max 501', 'ROLLBACK']);
    assert.equal(stub.startup.length, 1, 'a second session was opened');
    // A plan that reads a whole table: the statement is not run, and the transaction is rolled back.
    stub.seen.length = 0;
    stub.onQuery = (q) => (q.startsWith('EXPLAIN') ? { columns: ['QUERY PLAN'], rows: [[whole]] } : { columns: ['version_id'], rows: [['1']] });
    await assert.rejects(runner.run('ny5', PASSWORD, sql, '5', 300), (e) => e instanceof DbRefusal && e.reason === 'plan-reads-a-whole-table');
    assert.deepEqual(steps(), ['BEGIN TRANSACTION READ ONLY', 'explain', 'ROLLBACK']);
    // The plan cannot be had (the server refuses it): the statement is not run either.
    stub.seen.length = 0;
    stub.onQuery = (q) => (q.startsWith('EXPLAIN') ? { error: 'permission denied for table quoter_config_versions', code: '42501' } : { columns: ['version_id'], rows: [['1']] });
    await assert.rejects(runner.run('ny5', PASSWORD, sql, '5', 300), (e) => e instanceof PgError && e.kind === 'server');
    assert.deepEqual(steps(), ['BEGIN TRANSACTION READ ONLY', 'explain', 'ROLLBACK']);
    // A statement that is not on the list never reaches the server, whoever hands it over: not one of another shape,
    // and not one of the right shape either.
    stub.seen.length = 0;
    for (const bad of ['SELECT lots FROM trading.hunt_events WHERE hunt_ts_ns > $1::bigint ORDER BY hunt_ts_ns DESC', `${sql} `, sql.replace('version_id,', 'version_id, snapshot,'), 'SELECT * FROM trading.fills WHERE fill_id > $1', 'DELETE FROM trading.hunt_events WHERE hunt_ts_ns > $1', 'SELECT token_hash FROM trading.guardian_tokens WHERE id > $1']) await assert.rejects(runner.run('ny5', PASSWORD, bad, '5', 10), DbRefusal);
    assert.deepEqual(steps(), []);
    // A changed password opens a new session; close ends it.
    stub.onQuery = (q) => (q.startsWith('EXPLAIN') ? { columns: ['QUERY PLAN'], rows: [[good]] } : { columns: ['version_id'], rows: [] });
    stub.password = 'a-new-db-password';
    await runner.run('ny5', 'a-new-db-password', sql, '5', 300);
    assert.equal(stub.startup.length, 2);
    runner.close();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(stub.sockets.size, 0, 'a session stayed open after close');
    // A session that died is not reused: the next read opens another.
    await runner.run('ny5', 'a-new-db-password', sql, '5', 300);
    for (const sock of stub.sockets) sock.destroy();
    await new Promise((r) => setTimeout(r, 30));
    await runner.run('ny5', 'a-new-db-password', sql, '5', 300);
    assert.equal(stub.startup.length, 4);
    runner.close();
  });
  if (!ran) ctx.skip(SKIP);
});

test('audit 4: a database that is starting, full or not the database is a failure to try again, never a refused password', async (ctx) => {
  for (const auth of ['starting', 'full'] as const) {
    const ran = await withStub(auth, async () => {
      const log = new MemoryAccessLog();
      const r = new DbReader(new PgDbRunner(), fixedCredentials({ ny5: { db: PASSWORD } }), log, () => 1000);
      await assert.rejects(r.read('ny5', 'huntEvents', '0'), (e) => e instanceof PgError && e.kind === 'server' && (e.sqlState === '57P03' || e.sqlState === '53300'), auth);
      assert.equal(r.usable('ny5'), true, `${auth}: the password was given up`);
      assert.equal(r.state('ny5'), 'failing');
      assert.deepEqual(log.entries.map((e) => `${e.decision} ${e.error ?? ''}`), ['sent server']);
      r.close();
    });
    if (!ran) { ctx.skip(SKIP); return; }
  }
  // An impostor, a server that wants the password in clear: the password is kept, the read fails.
  for (const auth of ['scram-liar', 'clear', 'md5'] as const) {
    await withStub(auth, async () => {
      const r = new DbReader(new PgDbRunner(), fixedCredentials({ ny5: { db: PASSWORD } }), new MemoryAccessLog(), () => 1000);
      await assert.rejects(r.read('ny5', 'huntEvents', '0'), (e) => e instanceof PgError && e.kind === 'protocol', auth);
      assert.equal(r.usable('ny5'), true, auth);
      r.close();
    });
  }
  // The one thing that is a refusal: the server says the password is wrong.
  await withStub('scram', async () => {
    const r = new DbReader(new PgDbRunner(), fixedCredentials({ ny5: { db: 'not-the-password' } }), new MemoryAccessLog(), () => 1000);
    await assert.rejects(r.read('ny5', 'huntEvents', '0'), (e) => e instanceof PgError && e.kind === 'auth');
    assert.equal(r.usable('ny5'), false);
    assert.equal(r.state('ny5'), 'refused');
    r.close();
  });
});

test('audit 4: a pause reaches a read that waits its turn and a session that is still connecting; the log says what was sent', async (ctx) => {
  const good = JSON.stringify([{ Plan: { 'Node Type': 'Limit', 'Total Cost': 20, Plans: [{ 'Node Type': 'Index Scan', 'Relation Name': 'hunt_events', 'Total Cost': 20 }] } }]);
  const whole = JSON.stringify([{ Plan: { 'Node Type': 'Seq Scan', 'Relation Name': 'quoter_config_versions', 'Total Cost': 20 } }]);
  const ran = await withStub('scram', async (stub) => {
    const log = new MemoryAccessLog();
    const r = new DbReader(new PgDbRunner(), fixedCredentials({ ny5: { db: PASSWORD } }), log, () => 1000);
    stub.onQuery = (q) => (q.startsWith('EXPLAIN') ? { columns: ['QUERY PLAN'], rows: [[good]] } : { columns: ['hunt_ts_ns'], rows: [['5']] });
    // Two reads asked together: the second waits for the first. The pause comes while the first connects.
    const a = r.read('ny5', 'huntEvents', '0');
    const b = r.read('ny5', 'configVersions', '0');
    for (let i = 0; i < 400 && stub.startup.length === 0; i++) await new Promise((res) => setImmediate(res));
    assert.equal(stub.startup.length, 1, 'the first read did not begin to connect');
    r.pause();
    await assert.rejects(a, (e) => e instanceof DbRefusal && e.reason === 'paused');
    await assert.rejects(b, (e) => e instanceof DbRefusal && e.reason === 'paused');
    await new Promise((res) => setTimeout(res, 60));
    assert.equal(stub.sockets.size, 0, 'a session stayed open after the pause');
    assert.ok(stub.startup.length <= 1, 'the read that waited its turn connected after the pause');
    assert.deepEqual(stub.seen.filter((x) => x.startsWith('Q ') || x.startsWith('X ')), [], 'a statement was sent after the pause');
    // The first had opened a session, and the log says so; the second sent nothing, and the log says that.
    assert.deepEqual(log.entries.map((e) => `${e.path} ${e.decision} ${e.error ?? e.code ?? ''}`), ['huntEvents sent dropped: paused', 'configVersions refused paused']);
    // After the pause it reads again, on a new session.
    r.resume();
    assert.equal((await r.read('ny5', 'huntEvents', '0')).rows.length, 1);
    // A plan that is refused was asked of the box: that is "sent", with the reason, and it is not a refused password.
    log.entries.length = 0;
    stub.onQuery = (q) => (q.startsWith('EXPLAIN') ? { columns: ['QUERY PLAN'], rows: [[whole]] } : { columns: ['version_id'], rows: [['1']] });
    await assert.rejects(r.read('ny5', 'configVersions', '0'), (e) => e instanceof DbRefusal && e.reason === 'plan-reads-a-whole-table' && e.sent);
    assert.deepEqual(log.entries.map((e) => `${e.decision} ${e.error ?? ''}`), ['sent dropped: plan-reads-a-whole-table']);
    assert.equal(r.usable('ny5'), true);
    r.close();
  });
  if (!ran) ctx.skip(SKIP);
});

test('audit 4: the shape check refuses a second SELECT, a join, a function call and a row lock; the list is what may run', () => {
  const base = 'SELECT lots FROM trading.hunt_events WHERE hunt_ts_ns > $1::bigint';
  for (const bad of [
    `${base} UNION SELECT snapshot FROM trading.quoter_config_versions`,
    'SELECT lots FROM trading.hunt_events WHERE hunt_ts_ns > (SELECT max(fill_id) FROM trading.fills)',
    "SELECT lots FROM trading.hunt_events WHERE set_config('statement_timeout', '0', false) = '0'",
    "SELECT lots FROM trading.hunt_events WHERE nextval('trading.x') > $1::bigint",
    'SELECT lots FROM trading.hunt_events WHERE lo_unlink(1) > $1::bigint',
    `${base} FOR SHARE`, `${base} FOR UPDATE`,
    'SELECT lots FROM trading.hunt_events h JOIN trading.fills f ON true WHERE h.lots > $1::bigint',
    'SELECT lots FROM trading.hunt_events, trading.fills WHERE lots > $1::bigint',
  ]) assert.throws(() => { assertStatement(bad); }, DbRefusal, bad);
  assertStatement(base);
  assert.equal(isListed(base), false, 'a statement of the right shape is not thereby on the list');
  for (const q of Object.values(DB_QUERIES)) assert.equal(isListed(q.sql), true);
  assert.equal(isListed(`${DB_QUERIES.huntEvents.sql};`), false);
});

test('audit 4: the wire client does not take what a server said unasked as the answer to its next statement', async (ctx) => {
  const ran = await withStub('scram', async (stub) => {
    const s = new PgSession(TARGET, OPTS);
    await s.connect();
    // The server speaks while nothing is asked: rows that nobody asked for.
    for (const sock of stub.sockets) sock.write(Buffer.concat([be('T', i16(1), cstr('a'), i32(0), i16(0), i32(25), i16(-1), i32(-1), i16(0)), be('D', i16(1), i32(1), Buffer.from('9')), be('C', cstr('SELECT 1')), READY]));
    // (Long enough for the stand-in's write to leave it: it waits for the acknowledgement of its last one.)
    await new Promise((r) => setTimeout(r, 200));
    await assert.rejects(s.query('SELECT a FROM trading.hunt_events WHERE a > $1', ['1'], 5), (e) => e instanceof PgError && e.kind === 'protocol');
    assert.equal(s.open, false);
  });
  if (!ran) ctx.skip(SKIP);
});

test('audit 2026-12-16: a connection that neither completes nor is refused ends at the time limit, and is not waited for after that', async () => {
  // A socket whose connect never calls back and never fails: a lane that takes the connection and says nothing.
  const { Socket } = await import('node:net');
  class Mute extends Socket { override connect(): this { return this; } }
  const s = new PgSession(TARGET, { ...OPTS, timeoutMs: 150, socket: () => new Mute() });
  const t0 = Date.now();
  await assert.rejects(s.connect(), (e) => e instanceof PgError && e.kind === 'timeout');
  assert.ok(Date.now() - t0 < 2000, 'the connect was waited for beyond its limit');
  assert.equal(s.open, false);
});
