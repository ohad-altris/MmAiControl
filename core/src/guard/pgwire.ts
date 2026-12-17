/**
 * The only place in the application that speaks to a box's database.
 *
 * A small client for the PostgreSQL wire protocol (version 3), written here so that the application
 * takes no database library as a runtime dependency. It can do four things and nothing else: log in
 * (no password asked, or SCRAM-SHA-256; a server that asks for the password in clear or as MD5 is
 * refused), run one of three fixed transaction statements, run one statement with parameters and a
 * row limit the server enforces, and close. It connects only to 127.0.0.1 on one of this PC's own
 * database lanes. Every session asks the server for read-only transactions and a statement time limit
 * in its first message, before any statement exists.
 *
 * Which statements are run is not decided here: `dbread.ts` holds the fixed list.
 */
import { createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto';
import { Socket } from 'node:net';
import { SITES, lanePort } from '../sites.js';

export type PgFailure = 'unreachable' | 'timeout' | 'auth' | 'protocol' | 'too-large' | 'server' | 'bad-target' | 'closed';

export class PgError extends Error {
  /** `sqlState` is the server's five-character code when the server refused a statement. */
  constructor(readonly kind: PgFailure, message: string, readonly sqlState: string | null = null) {
    super(message);
    this.name = 'PgError';
  }
}

export interface PgTarget {
  readonly port: number;
  readonly user: string;
  readonly password: string;
  readonly database: string;
}

export interface PgResult {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly (string | null)[])[];
  /** The server had more rows than the limit. */
  readonly more: boolean;
}

export interface PgOptions {
  /** The socket of a session. Default: a new one of `node:net`. A test hands in one that never connects. */
  readonly socket?: () => Socket;
  readonly timeoutMs: number;
  readonly statementTimeoutMs: number;
  readonly maxBytes: number;
}

/** The three statements that are sent as plain text. Everything else goes with parameters. */
export const PLAIN = ['BEGIN TRANSACTION READ ONLY', 'ROLLBACK', 'SELECT 1'] as const;
export type Plain = (typeof PLAIN)[number];

const DB_LANES = new Set(SITES.map((s) => lanePort(s, 'postgres')));
const NAME = /^[a-z_][a-z0-9_]{0,62}$/;
/** PostgreSQL's default is 4096. The key is computed on the Core's one thread, so a server may not ask for much more. */
const MAX_ITERATIONS = 100_000;

const cstr = (s: string): Buffer => Buffer.concat([Buffer.from(s, 'utf8'), Buffer.from([0])]);
const i32 = (n: number): Buffer => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
const i16 = (n: number): Buffer => { const b = Buffer.alloc(2); b.writeInt16BE(n); return b; };
const msg = (type: string, ...parts: Buffer[]): Buffer => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from(type, 'latin1'), i32(body.length + 4), body]); };

interface Frame { readonly type: string; readonly body: Buffer }

/** The fields of an ErrorResponse: only the code and the primary message are read. */
/** A start-up error is a refused login only when the server says so (28P01 wrong password, 28000 not allowed): a
 *  server that is starting, full or shutting down is a failure to try again, never a reason to give a password up. */
function startError(body: Buffer): PgError {
  const e = readError(body);
  return new PgError(e.code === '28P01' || e.code === '28000' ? 'auth' : 'server', e.message, e.code);
}

function readError(body: Buffer): { code: string | null; message: string } {
  let code: string | null = null; let message = 'the server refused';
  let i = 0;
  while (i < body.length && body[i] !== 0) {
    const kind = String.fromCharCode(body[i] as number);
    const end = body.indexOf(0, i + 1);
    if (end < 0) break;
    const text = body.toString('utf8', i + 1, end);
    if (kind === 'C') code = /^[0-9A-Z]{5}$/.test(text) ? text : null;
    // The message can quote a value: it is kept short and with its digits masked.
    if (kind === 'M') message = text.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\d[\d.,]*\d/g, '#').slice(0, 160);
    i = end + 1;
  }
  return { code, message };
}

export class PgSession {
  private sock: Socket | null = null;
  private buf: Buffer = Buffer.alloc(0);
  private waiting: { want: (f: Frame) => void; fail: (e: PgError) => void } | null = null;
  private readonly queue: Frame[] = [];
  private dead: PgError | null = null;
  private busy = false;
  private received = 0;

  constructor(private readonly target: PgTarget, private readonly o: PgOptions) {
    if (!DB_LANES.has(target.port)) throw new PgError('bad-target', `port ${target.port} is not a database lane`);
    if (!NAME.test(target.user) || !NAME.test(target.database)) throw new PgError('bad-target', 'user or database name is not a plain name');
    if (!Number.isInteger(o.statementTimeoutMs) || o.statementTimeoutMs < 100 || o.statementTimeoutMs > 30_000) throw new PgError('bad-target', 'statement time limit out of range');
  }

  get open(): boolean { return this.sock !== null && this.dead === null; }

  private kill(e: PgError): void {
    if (this.dead === null) this.dead = e;
    const s = this.sock; this.sock = null;
    if (s) { s.removeAllListeners(); s.on('error', () => undefined); s.destroy(); }
    const w = this.waiting; this.waiting = null;
    if (w) w.fail(this.dead);
  }

  private onData(chunk: Buffer): void {
    this.received += chunk.length;
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
    for (;;) {
      if (this.buf.length < 5) return;
      const len = this.buf.readInt32BE(1);
      if (len < 4 || len > this.o.maxBytes) { this.kill(new PgError('too-large', 'a message is over the size cap')); return; }
      if (this.buf.length < len + 1) return;
      const f: Frame = { type: String.fromCharCode(this.buf[0] as number), body: this.buf.subarray(5, len + 1) };
      this.buf = this.buf.subarray(len + 1);
      // Notices, parameter reports and notifications are not answers to anything asked here.
      if (f.type === 'N' || f.type === 'S' || f.type === 'A') continue;
      const w = this.waiting;
      if (w) { this.waiting = null; w.want(f); } else this.queue.push(f);
    }
  }

  private next(): Promise<Frame> {
    const q = this.queue.shift();
    if (q) return Promise.resolve(q);
    if (this.dead) return Promise.reject(this.dead);
    return new Promise<Frame>((want, fail) => { this.waiting = { want, fail }; });
  }

  private send(b: Buffer): void {
    if (!this.sock || this.dead) throw this.dead ?? new PgError('closed', 'the session is closed');
    this.sock.write(b);
  }

  /** Runs one exchange under the time limit. A session that failed or timed out is closed: it is never reused. */
  private async guarded<T>(what: () => Promise<T>): Promise<T> {
    if (this.busy) throw new PgError('protocol', 'one statement at a time');
    // Anything the server sent while nothing was asked is not the answer to what is asked now.
    if (this.queue.length > 0) { const e = new PgError('protocol', 'the server spoke while nothing was asked'); this.kill(e); throw e; }
    this.busy = true;
    // The time limit ends the exchange itself, not only the socket: while the connection is still being made nothing
    // waits for an answer, so closing the socket alone would leave this call, and every read queued behind it, open for ever.
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_ok, fail) => { timer = setTimeout(() => { const e = new PgError('timeout', `no answer in ${this.o.timeoutMs} ms`); this.kill(e); fail(e); }, this.o.timeoutMs); });
    const run = what(); run.catch(() => undefined);
    try { return await Promise.race([run, late]); } catch (e) {
      const err = e instanceof PgError ? e : new PgError('protocol', 'unexpected answer');
      // A statement the server refused leaves the session usable only after its ReadyForQuery, which was read.
      if (err.kind !== 'server') this.kill(err);
      throw err;
    } finally { clearTimeout(timer); this.busy = false; }
  }

  async connect(): Promise<void> {
    if (this.sock || this.dead) throw new PgError('closed', 'a session connects once');
    const sock = this.o.socket ? this.o.socket() : new Socket();
    this.sock = sock;
    sock.setNoDelay(true);
    sock.on('data', (c: Buffer) => { this.onData(c); });
    sock.on('error', () => { this.kill(new PgError('unreachable', 'the connection failed')); });
    sock.on('close', () => { this.kill(new PgError('closed', 'the server closed the connection')); });
    await this.guarded(async () => {
      await new Promise<void>((ok, fail) => {
        const onErr = (): void => { fail(new PgError('unreachable', 'the connection failed')); };
        sock.once('error', onErr);
        sock.connect({ host: '127.0.0.1', port: this.target.port }, () => { sock.off('error', onErr); ok(); });
      });
      // Read-only transactions and the time limit are asked for here, before any statement.
      const options = `-c default_transaction_read_only=on -c statement_timeout=${this.o.statementTimeoutMs} -c idle_in_transaction_session_timeout=15000`;
      const params = Buffer.concat([cstr('user'), cstr(this.target.user), cstr('database'), cstr(this.target.database), cstr('application_name'), cstr('mm-ai-control'), cstr('client_encoding'), cstr('UTF8'), cstr('options'), cstr(options), Buffer.from([0])]);
      const body = Buffer.concat([i32(196608), params]);
      this.send(Buffer.concat([i32(body.length + 4), body]));
      await this.login();
      for (;;) {
        const f = await this.next();
        if (f.type === 'K') continue;
        if (f.type === 'Z') return;
        if (f.type === 'E') throw startError(f.body);
        throw new PgError('protocol', 'unexpected message at start');
      }
    });
  }

  private async login(): Promise<void> {
    const f = await this.next();
    if (f.type === 'E') throw startError(f.body);
    if (f.type !== 'R' || f.body.length < 4) throw new PgError('protocol', 'no authentication request');
    const kind = f.body.readInt32BE(0);
    if (kind === 0) return;
    // 3 is the password in clear and 5 is MD5: neither is sent from this PC.
    if (kind !== 10) throw new PgError('protocol', 'the server asks for a kind of login this application does not use');
    const offered = f.body.toString('utf8', 4).split('\u0000').filter(Boolean);
    if (!offered.includes('SCRAM-SHA-256')) throw new PgError('protocol', 'the server does not offer SCRAM-SHA-256');
    const nonce = randomBytes(18).toString('base64');
    const firstBare = `n=,r=${nonce}`;
    const first = Buffer.from(`n,,${firstBare}`, 'utf8');
    this.send(msg('p', cstr('SCRAM-SHA-256'), i32(first.length), first));
    const c = await this.next();
    if (c.type === 'E') throw startError(c.body);
    if (c.type !== 'R' || c.body.readInt32BE(0) !== 11) throw new PgError('protocol', 'no SCRAM challenge');
    const serverFirst = c.body.toString('utf8', 4);
    const part = (text: string, key: string): string | null => text.split(',').find((p) => p.startsWith(`${key}=`))?.slice(2) ?? null;
    const r = part(serverFirst, 'r'); const s = part(serverFirst, 's'); const it = Number(part(serverFirst, 'i'));
    if (r === null || s === null || !r.startsWith(nonce) || r.length === nonce.length || !Number.isInteger(it) || it < 1 || it > MAX_ITERATIONS) throw new PgError('protocol', 'bad SCRAM challenge');
    const salted = pbkdf2Sync(Buffer.from(this.target.password.normalize('NFKC'), 'utf8'), Buffer.from(s, 'base64'), it, 32, 'sha256');
    const clientKey = createHmac('sha256', salted).update('Client Key').digest();
    const storedKey = createHash('sha256').update(clientKey).digest();
    const finalNoProof = `c=biws,r=${r}`;
    const authMessage = `${firstBare},${serverFirst},${finalNoProof}`;
    const sig = createHmac('sha256', storedKey).update(authMessage).digest();
    const proof = Buffer.alloc(32);
    for (let i = 0; i < 32; i++) proof[i] = (clientKey[i] as number) ^ (sig[i] as number);
    this.send(msg('p', Buffer.from(`${finalNoProof},p=${proof.toString('base64')}`, 'utf8')));
    const d = await this.next();
    if (d.type === 'E') throw startError(d.body);
    if (d.type !== 'R' || d.body.readInt32BE(0) !== 12) throw new PgError('protocol', 'no SCRAM result');
    // The server proves that it knows the password too: an impostor on the lane is not believed.
    const v = part(d.body.toString('utf8', 4), 'v');
    const serverKey = createHmac('sha256', salted).update('Server Key').digest();
    const expect = createHmac('sha256', serverKey).update(authMessage).digest();
    const got = Buffer.from(v ?? '', 'base64');
    if (got.length !== expect.length || !timingSafeEqual(got, expect)) throw new PgError('protocol', 'the server did not prove itself');
    const ok = await this.next();
    if (ok.type === 'E') throw startError(ok.body);
    if (ok.type !== 'R' || ok.body.readInt32BE(0) !== 0) throw new PgError('protocol', 'login not confirmed');
  }

  /** One of the three fixed statements. */
  async plain(sql: Plain): Promise<void> {
    if (!(PLAIN as readonly string[]).includes(sql)) throw new PgError('bad-target', 'not one of the fixed statements');
    await this.guarded(async () => {
      this.send(msg('Q', cstr(sql)));
      let err: PgError | null = null;
      for (;;) {
        const f = await this.next();
        if (f.type === 'E') { const e = readError(f.body); err = new PgError('server', e.message, e.code); continue; }
        if (f.type === 'Z') { if (err) throw err; return; }
        if (f.type !== 'C' && f.type !== 'T' && f.type !== 'D' && f.type !== 'I') throw new PgError('protocol', 'unexpected message');
      }
    });
  }

  /** One statement with text parameters. The server stops after `maxRows` rows. */
  async query(sql: string, params: readonly (string | null)[], maxRows: number): Promise<PgResult> {
    if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > 5000) throw new PgError('bad-target', 'row limit out of range');
    if (sql.includes('\u0000') || params.some((p) => p?.includes('\u0000'))) throw new PgError('bad-target', 'a zero byte in a statement');
    return this.guarded(async () => {
      this.received = 0;
      const bind = Buffer.concat([cstr(''), cstr(''), i16(0), i16(params.length), ...params.map((p) => { if (p === null) return i32(-1); const b = Buffer.from(p, 'utf8'); return Buffer.concat([i32(b.length), b]); }), i16(0)]);
      // One more row than the limit is asked for, to know whether there were more.
      this.send(Buffer.concat([msg('P', cstr(''), cstr(sql), i16(0)), msg('B', bind), msg('D', Buffer.from('P'), cstr('')), msg('E', cstr(''), i32(maxRows + 1)), msg('S')]));
      let columns: string[] = []; const rows: (string | null)[][] = []; let err: PgError | null = null;
      for (;;) {
        const f = await this.next();
        if (this.received > this.o.maxBytes) throw new PgError('too-large', 'the answer is over the size cap');
        if (f.type === 'E') { const e = readError(f.body); err = new PgError('server', e.message, e.code); continue; }
        if (f.type === 'Z') {
          if (err) throw err;
          return { columns, rows: rows.slice(0, maxRows), more: rows.length > maxRows };
        }
        if (f.type === 'T') {
          const n = f.body.readInt16BE(0); let i = 2; columns = [];
          for (let k = 0; k < n; k++) { const end = f.body.indexOf(0, i); if (end < 0) throw new PgError('protocol', 'bad row description'); columns.push(f.body.toString('utf8', i, end)); i = end + 19; }
        } else if (f.type === 'D') {
          const n = f.body.readInt16BE(0); let i = 2; const row: (string | null)[] = [];
          for (let k = 0; k < n; k++) { const len = f.body.readInt32BE(i); i += 4; if (len < 0) row.push(null); else { row.push(f.body.toString('utf8', i, i + len)); i += len; } }
          rows.push(row);
        } else if (!['1', '2', 'n', 'C', 's', 'I', 't'].includes(f.type)) throw new PgError('protocol', 'unexpected message');
      }
    });
  }

  /** Says goodbye and closes. Safe to call twice. */
  end(): void {
    if (this.sock && !this.dead) { try { this.sock.write(msg('X')); } catch { /* closing anyway */ } }
    this.kill(new PgError('closed', 'the session was closed'));
  }
}
