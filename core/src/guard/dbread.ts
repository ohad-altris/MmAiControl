/**
 * Named database reads (design 6.4): history that no route serves.
 *
 * The application never has free SQL on a box. A database read is one of the fixed statements below,
 * chosen by name, with a cursor as its only parameter. Every one of them:
 *
 *  - runs as the role `control_read`, inside `BEGIN TRANSACTION READ ONLY`, in a session that asked the
 *    server for read-only transactions and a 5 second statement limit before any statement existed;
 *  - is explained first (`EXPLAIN (FORMAT JSON)`, which runs nothing): a plan that reads a whole table
 *    outside the short list of small ones, or that costs more than the cap, is refused and the
 *    statement is not run;
 *  - names its columns (never `*`), so a column that holds a market price or a snapshot is not fetched;
 *  - has a row limit the server enforces.
 *
 * `guardian_tokens` (password hashes), `idempotency_keys` and the `notify_*` tables are never read:
 * The role once used (`ai_read`) could select them and `control_read` cannot; the refusal stays here too. `positions` and `audit_log` are too large to
 * read except through an index, and no statement below touches them.
 */
import { createHash } from 'node:crypto';
import { DB_NAME, DB_USER, NON_DISPLAY_IDS, isSite, lanePort, type Site } from '../sites.js';
import type { AccessLog } from './access-log.js';
import type { Credentials } from './credentials.js';
import { PgError, PgSession, type PgResult } from './pgwire.js';
import { namesCrude } from './redact.js';

export interface DbQuery {
  readonly sql: string;
  /** How the one parameter must look. */
  readonly param: RegExp;
  readonly maxRows: number;
  readonly gives: string;
  /** Columns that name an instrument: a row whose value there is non-display is dropped. */
  readonly idColumn?: string;
  readonly symbolColumn?: string;
}

export const DB_QUERIES = {
  // Executed hunts, newest first. The prices at the trigger (fut_px, etf_px) and the profit computed from them
  // are market data and are not selected.
  huntEvents: {
    sql: 'SELECT hunt_ts_ns, instrument_id, quoter_id, seat_group, side, lots, etf_qty, received_at FROM trading.hunt_events WHERE hunt_ts_ns > $1::bigint ORDER BY hunt_ts_ns DESC LIMIT 501',
    param: /^\d{1,19}$/, maxRows: 500, gives: 'executed hunts since a time', idColumn: 'instrument_id', symbolColumn: 'quoter_id',
  },
  // Who saved which quoter's configuration, and whether the engine took it. The snapshot itself is not selected:
  // it is large and holds reference prices.
  configVersions: {
    sql: 'SELECT version_id, quoter_id, created_at, user_id, change_comment, is_rollback, push_status FROM trading.quoter_config_versions WHERE version_id > $1::bigint ORDER BY version_id DESC LIMIT 301',
    param: /^\d{1,18}$/, maxRows: 300, gives: 'configuration versions after a version', symbolColumn: 'quoter_id',
  },
} as const satisfies Record<string, DbQuery>;

export type DbQueryName = keyof typeof DB_QUERIES;
export function isDbQuery(x: unknown): x is DbQueryName { return typeof x === 'string' && Object.hasOwn(DB_QUERIES, x); }

/** Tables no statement may name, whatever is added to the list above. */
export const DB_DENIED = ['guardian_tokens', 'idempotency_keys', 'notify_', 'positions', 'current_positions', 'audit_log', 'order_message_audit', 'order_lifecycle', 'pg_', 'information_schema'] as const;
/** Tables small enough that reading them whole is acceptable. */
export const DB_SMALL = ['hunt_events', 'quoter_hunter_auto_state', 'trader_group_state', 'blackout_seat_state', 'roll_pairs'] as const;
export const MAX_PLAN_COST = 50_000;
export const DB_STATEMENT_MS = 5000;

/** Throws unless a statement is a single SELECT of named columns from one table that touches no denied table.
 *  It is a check of the shape, for the list above when it grows; what may be run is the list itself (`isListed`). */
export function assertStatement(sql: string): void {
  const low = sql.toLowerCase();
  if (/\b(union|intersect|except|join|for (update|share|no key|key))\b|\(/.test(low.replace(/\$1::bigint/g, ''))) throw new DbRefusal('not-a-fixed-statement');
  if (/\bfrom [^ ]+(,| +[a-z_]+ *,| +[a-z_]+ +where)/.test(low)) throw new DbRefusal('not-a-fixed-statement');
  if ((low.match(/\bselect\b/g) ?? []).length !== 1 || (low.match(/\bfrom\b/g) ?? []).length !== 1) throw new DbRefusal('not-a-fixed-statement');
  if (!/^select [a-z_0-9, ]+ from trading\.[a-z_]+ where /.test(low)) throw new DbRefusal('not-a-fixed-statement');
  if (/[;*]|--|\/\*|\b(insert|update|delete|drop|alter|create|grant|copy|call|do|set|into|truncate|execute|listen|notify|vacuum|lock)\b/.test(low)) throw new DbRefusal('not-a-fixed-statement');
  for (const d of DB_DENIED) if (low.includes(d)) throw new DbRefusal('denied-table');
}

/** True for the text of a statement on the list, exactly. */
export function isListed(sql: string): boolean { return Object.values(DB_QUERIES).some((q) => q.sql === sql); }

export class DbRefusal extends Error {
  /** `sent` is true when something did reach the box before the refusal (a session, the question for the plan). */
  constructor(readonly reason: string, readonly sent = false) { super(`database read refused: ${reason}`); this.name = 'DbRefusal'; }
}

/** What a plan says it would do. Any whole-table read outside the small list, or a cost over the cap, is a refusal. */
export function planProblem(explainJson: string): string | null {
  let j: unknown;
  try { j = JSON.parse(explainJson); } catch { return 'plan-unreadable'; }
  const top = Array.isArray(j) && j[0] !== null && typeof j[0] === 'object' ? (j[0] as Record<string, unknown>)['Plan'] : null;
  if (top === null || typeof top !== 'object') return 'plan-unreadable';
  const cost = (top as Record<string, unknown>)['Total Cost'];
  if (typeof cost !== 'number' || !Number.isFinite(cost)) return 'plan-unreadable';
  if (cost > MAX_PLAN_COST) return 'plan-too-costly';
  let problem: string | null = null;
  const walk = (n: unknown, depth: number): void => {
    if (n === null || typeof n !== 'object' || depth > 40) { if (depth > 40) problem = 'plan-unreadable'; return; }
    const o = n as Record<string, unknown>;
    const type = o['Node Type']; const rel = o['Relation Name'];
    if (typeof rel === 'string' && DB_DENIED.some((d) => rel.toLowerCase().includes(d))) problem = 'denied-table';
    if (type === 'Seq Scan' && !(typeof rel === 'string' && (DB_SMALL as readonly string[]).includes(rel))) problem ??= 'plan-reads-a-whole-table';
    if (Array.isArray(o['Plans'])) for (const c of o['Plans']) walk(c, depth + 1);
  };
  walk(top, 0);
  return problem;
}

export interface DbRows { readonly rows: readonly Readonly<Record<string, string | null>>[]; readonly more: boolean; readonly ms: number; readonly dropped: number }

/** Runs one statement on one site's database. Implemented live by the wire client, in replay by a fixture. */
export interface DbRunner {
  /** Explains, then runs. Throws DbRefusal when the plan is refused, PgError when the database fails. */
  run(site: Site, password: string, sql: string, param: string, maxRows: number): Promise<PgResult>;
  close(site?: Site): void;
}

/** One session per site, kept while it works, opened again after a failure. */
export class PgDbRunner implements DbRunner {
  private readonly sessions = new Map<Site, { s: PgSession; password: string }>();
  private readonly chain = new Map<Site, Promise<unknown>>();
  /** Counts the closes. A read that was asked for before a close does not connect or run after it. */
  private closes = 0;

  run(site: Site, password: string, sql: string, param: string, maxRows: number): Promise<PgResult> {
    // One statement at a time on a session: a second read of the same site waits for the first.
    const prev = this.chain.get(site) ?? Promise.resolve();
    const asked = this.closes;
    const next = prev.catch(() => undefined).then(() => this.once(site, password, sql, param, maxRows, asked));
    this.chain.set(site, next.catch(() => undefined));
    return next;
  }

  private async once(site: Site, password: string, sql: string, param: string, maxRows: number, asked: number): Promise<PgResult> {
    // The list itself, not a likeness of it: nothing else is ever sent as a statement, whoever hands it over.
    if (!isListed(sql)) throw new DbRefusal('not-a-fixed-statement');
    assertStatement(sql);
    if (asked !== this.closes) throw new DbRefusal('closed');
    let held = this.sessions.get(site);
    if (held && (!held.s.open || held.password !== password)) { held.s.end(); this.sessions.delete(site); held = undefined; }
    if (!held) {
      const s = new PgSession({ port: lanePort(site, 'postgres'), user: DB_USER, password, database: DB_NAME }, { timeoutMs: DB_STATEMENT_MS + 3000, statementTimeoutMs: DB_STATEMENT_MS, maxBytes: 4 * 1024 * 1024 });
      await s.connect();
      // Closed (a pause, a stop) while it connected: the session is ended here and nothing is asked on it.
      if (asked !== this.closes) { s.end(); throw new DbRefusal('closed', true); }
      held = { s, password };
      this.sessions.set(site, held);
    }
    const s = held.s;
    try {
      await s.plain('BEGIN TRANSACTION READ ONLY');
      try {
        const plan = await s.query(`EXPLAIN (FORMAT JSON) ${sql}`, [param], 50);
        const problem = planProblem(plan.rows.map((r) => r[0] ?? '').join('\n'));
        if (problem) throw new DbRefusal(problem, true);
        return await s.query(sql, [param], maxRows);
      } finally {
        if (s.open) await s.plain('ROLLBACK').catch(() => { s.end(); });
      }
    } catch (e) {
      if (!s.open) this.sessions.delete(site);
      throw e;
    }
  }

  close(site?: Site): void {
    this.closes += 1;
    for (const [k, v] of this.sessions) if (site === undefined || k === site) { v.s.end(); this.sessions.delete(k); }
  }
}

export type DbState = 'no password' | 'not tried' | 'reading' | 'refused' | 'failing';
const fingerprint = (password: string): string => createHash('sha256').update(password).digest('hex');

export class DbReader {
  private paused = false;
  /** The password a site's database refused, as a fingerprint: it is not sent again until it is changed. */
  private readonly refusedFor = new Map<Site, string>();
  private readonly last = new Map<Site, 'ok' | 'failed'>();
  constructor(private readonly runner: DbRunner, private readonly creds: Credentials, private readonly log: AccessLog, private readonly now: () => number = Date.now) {}

  /** Pausing closes every database session in the same call. */
  pause(): void { this.paused = true; this.runner.close(); }
  resume(): void { this.paused = false; }
  close(): void { this.runner.close(); }
  /** True when a person set a password for this site's database: only then is a lane to it opened at all. */
  wanted(site: Site): boolean { return this.creds.password(site, 'db') !== null; }
  /** True when a read of this site can be tried: a password is set, and it is not one the database already refused. */
  usable(site: Site): boolean {
    const p = this.creds.password(site, 'db');
    return p !== null && this.refusedFor.get(site) !== fingerprint(p);
  }
  state(site: Site): DbState {
    const p = this.creds.password(site, 'db');
    if (p === null) return 'no password';
    if (this.refusedFor.get(site) === fingerprint(p)) return 'refused';
    const l = this.last.get(site);
    return l === undefined ? 'not tried' : l === 'ok' ? 'reading' : 'failing';
  }

  async read(site: Site, name: DbQueryName, param: string): Promise<DbRows> {
    const base = { ts: new Date(this.now()).toISOString(), site: String(site), service: 'db', path: String(name).slice(0, 60) };
    const refuse = (reason: string): never => { this.log.write({ ...base, decision: 'refused', code: reason }); throw new DbRefusal(reason); };
    if (this.paused) refuse('paused');
    if (!isSite(site)) refuse('bad-site');
    if (!isDbQuery(name)) refuse('not-a-named-read');
    const q: DbQuery = DB_QUERIES[name];
    if (typeof param !== 'string' || !q.param.test(param)) refuse('bad-param');
    const password = this.creds.password(site, 'db');
    if (password === null) return refuse('needs-login');
    // A password the database refused is not tried a second time: each try is a failed login in its log.
    if (this.refusedFor.get(site) === fingerprint(password)) return refuse('needs-login');
    const t0 = this.now();
    let res: PgResult;
    try { res = await this.runner.run(site, password, q.sql, param, q.maxRows); } catch (e) {
      if (e instanceof DbRefusal) {
        // Closed under it by a pause is the pause; and what did reach the box is logged as sent, whatever came of it.
        const reason = e.reason === 'closed' && this.paused ? 'paused' : e.reason;
        if (!e.sent) return refuse(reason);
        this.log.write({ ...base, decision: 'sent', ms: this.now() - t0, error: `dropped: ${reason}` });
        throw new DbRefusal(reason, true);
      }
      if (e instanceof PgError && e.kind === 'auth') this.refusedFor.set(site, fingerprint(password));
      // A pause closed the session under the statement: that is the pause, not a fault of the database.
      if (this.paused) { this.log.write({ ...base, decision: 'sent', ms: this.now() - t0, error: 'dropped: paused' }); throw new DbRefusal('paused', true); }
      this.last.set(site, 'failed');
      this.log.write({ ...base, decision: 'sent', error: e instanceof PgError ? e.kind : 'error' });
      throw e;
    }
    // A pause that came while the statement ran: its rows are not used. The statement did run, and the log says so.
    if (this.paused) { this.log.write({ ...base, decision: 'sent', ms: this.now() - t0, error: 'dropped: paused' }); throw new DbRefusal('paused', true); }
    const ids = new Set(NON_DISPLAY_IDS[site]);
    let dropped = 0;
    const rows: Record<string, string | null>[] = [];
    for (const r of res.rows) {
      const o: Record<string, string | null> = {};
      res.columns.forEach((c, i) => { o[c] = r[i] ?? null; });
      const id = q.idColumn ? Number(o[q.idColumn]) : NaN;
      const sym = q.symbolColumn ? o[q.symbolColumn] ?? '' : '';
      // The same fence as every HTTP answer: a row of a non-display instrument is dropped whole.
      if (ids.has(id) || Object.values(o).some((v) => v !== null && namesCrude(v)) || /^(?:M?CL|QM|BZ)(?:$|[^A-Za-z])/i.test(sym)) { dropped++; continue; }
      rows.push(o);
    }
    const ms = this.now() - t0;
    this.last.set(site, 'ok');
    this.log.write({ ...base, decision: 'sent', status: 200, ms, bytes: rows.length, dropped });
    return { rows, more: res.more, ms, dropped };
  }
}
