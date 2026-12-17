/**
 * The local database: one SQLite file on this PC. It holds what the collectors read, for charts and
 * for the Access log page. The boxes remain the record; this is a cache with a size cap and a
 * retention time per table, and it can be deleted at any time without losing anything but history.
 *
 * It uses the SQLite that is built into Node (node:sqlite), so it adds no dependency. Everything
 * written here has already passed the Guard's non-display scrub; nothing in this file reads the
 * estate, and no secret is ever stored.
 *
 * A write that fails (disk full, file locked or damaged) never throws into the caller: the Guard
 * calls write() after a request has been sent, and a throw there would look like a failed read. The
 * failure is counted and reported through onFault, and the owner of the store decides what to do
 * (the live estate pauses collection: a read that cannot be logged is not made).
 */
import { chmodSync, closeSync, openSync } from 'node:fs';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { AccessEntry, AccessLog } from '../guard/access-log.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;

/** How long each kind of row is kept. */
export const RETENTION = {
  /** Every single request. */
  accessRawMs: 2 * DAY,
  /** Refusals and failed requests, one by one. */
  accessProblemMs: 90 * DAY,
  /** Requests per minute, per site and route. */
  accessMinuteMs: 30 * DAY,
  linkMs: 30 * DAY,
  /** Gauge samples as read. Older ones are kept as one-minute averages. */
  metricRawMs: DAY,
  metricMinuteMs: 90 * DAY,
  fillMs: 90 * DAY,
  /** Timeline events: operator messages, executed hunts, configuration versions. */
  eventMs: 90 * DAY,
  /** What the views said, as changes, for the time scrubber. */
  snapshotMs: 7 * DAY,
  /** Incidents that are closed, and their notes. An open one is kept for as long as it is open. */
  incidentMs: 90 * DAY,
} as const;
/** A whole copy of a view is kept at least this often, so a moment is never rebuilt from more than this much history. */
export const SNAPSHOT_KEY_MS = 6 * HOUR;

export const DEFAULT_CAP_BYTES = 1024 * 1024 * 1024;
export const MIN_CAP_BYTES = 16 * 1024 * 1024;
/** fill_cache gained columns in version 2. It is a cache: an older one is dropped and filled again. */
const SCHEMA_VERSION = 2;

export interface AccessRow {
  readonly id: number; readonly ts: number; readonly site: string; readonly service: string; readonly path: string;
  readonly decision: 'sent' | 'refused'; readonly code: string | null; readonly status: number | null; readonly ms: number | null;
  readonly bytes: number | null; readonly dropped: number | null; readonly error: string | null;
}

export interface AccessFilter {
  readonly site?: string;
  /** 'problem' is every refusal and every request that failed or was answered with an error status. */
  readonly kind?: 'all' | 'sent' | 'refused' | 'problem';
  readonly beforeId?: number;
  /** Only requests made up to this time. */
  readonly untilTs?: number;
  readonly limit?: number;
}

export interface MinuteTotal { readonly minute: number; readonly site: string; readonly sent: number; readonly failed: number; readonly refused: number }
export interface Point { readonly ts: number; readonly value: number }
export interface LinkPoint { readonly ts: number; readonly up: boolean; readonly rttMs: number | null }
export interface FillRow { readonly site: string; readonly id: string; readonly ts: number; readonly fill: unknown }
export interface FillFilter {
  readonly site?: string; readonly seat?: string; readonly strategy?: string;
  /** Only fills older than this one: its time and, for fills of the same millisecond, its id. */
  readonly beforeTs?: number; readonly beforeId?: string;
  /** Only fills at or after this time: a window is then read from the index, not the whole table before its end. */
  readonly fromTs?: number;
  readonly limit?: number;
}
export interface EventIn { readonly kind: string; readonly id: string; readonly ts: number; readonly type: string; readonly seat?: string | null; readonly severity?: string | null }
export interface EventRow { readonly site: string; readonly event: unknown }
export interface IncidentRow {
  readonly id: number; readonly rule: string; readonly subject: string; readonly site: string | null; readonly seat: string | null; readonly severity: string; readonly title: string;
  readonly opened: number; readonly closed: number | null; readonly closedBy: string | null; readonly acked: number | null; readonly ackedBy: string | null;
  readonly lastSeen: number; readonly unknownSince: number | null; readonly evidence: string[]; readonly diagnosis: unknown;
}
export interface IncidentFilter { readonly open?: boolean; readonly at?: number; readonly site?: string; readonly rule?: string; readonly severity?: string; readonly sinceTs?: number; readonly beforeId?: number; readonly limit?: number;
  /** Only those whose first diagnosis is awaited (asked, or waiting to be asked). */
  readonly awaited?: boolean }
interface RawIncident { id: number; rule: string; subject: string; site: string | null; seat: string | null; severity: string; title: string; opened: number; closed: number | null; closed_by: string | null; acked: number | null; acked_by: string | null; last_seen: number; unknown_since: number | null; evidence: string; diagnosis: string | null }
const INCIDENT_COLS = 'id, rule, subject, site, seat, severity, title, opened, closed, closed_by, acked, acked_by, last_seen, unknown_since, evidence, diagnosis';
function incidentRow(r: RawIncident): IncidentRow {
  const parse = (t: string | null): unknown => { if (t === null) return null; try { return JSON.parse(t) as unknown; } catch { return null; } };
  const ev = parse(r.evidence);
  return { id: r.id, rule: r.rule, subject: r.subject, site: r.site, seat: r.seat, severity: r.severity, title: r.title, opened: r.opened, closed: r.closed, closedBy: r.closed_by, acked: r.acked, ackedBy: r.acked_by,
    lastSeen: r.last_seen, unknownSince: r.unknown_since, evidence: Array.isArray(ev) ? ev.filter((x): x is string => typeof x === 'string') : [], diagnosis: parse(r.diagnosis) };
}
export interface EventFilter {
  readonly site?: string; readonly kind?: string; readonly seat?: string; readonly severity?: string;
  readonly sinceTs?: number; readonly beforeTs?: number; readonly beforeId?: string; readonly limit?: number;
  /** With `beforeTs` and `beforeId`: the site and the kind of the last event of the page before. Two sites can hold an
   *  event with the same time and the same id, so the place in the list is all four. */
  readonly beforeSite?: string; readonly beforeKind?: string;
}
export interface SnapRow { readonly ts: number; readonly whole: boolean; readonly json: string }
export interface SnapRun { readonly from: number; readonly to: number }
export interface StoreStats { readonly bytes: number; readonly capBytes: number; readonly rows: Readonly<Record<string, number>>; readonly oldestMs: number | null; readonly faults: number; readonly lastFault: string | null }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS access_log (
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, site TEXT NOT NULL, service TEXT NOT NULL, path TEXT NOT NULL,
  decision TEXT NOT NULL, code TEXT, status INTEGER, ms INTEGER, bytes INTEGER, dropped INTEGER, error TEXT, problem INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS access_ts ON access_log (ts);
CREATE INDEX IF NOT EXISTS access_problem ON access_log (problem, id);
CREATE INDEX IF NOT EXISTS access_site ON access_log (site, id);
CREATE INDEX IF NOT EXISTS access_decision ON access_log (decision, id);
CREATE TABLE IF NOT EXISTS access_minute (
  minute INTEGER NOT NULL, site TEXT NOT NULL, service TEXT NOT NULL, path TEXT NOT NULL,
  sent INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, refused INTEGER NOT NULL DEFAULT 0,
  ms_sum INTEGER NOT NULL DEFAULT 0, ms_max INTEGER NOT NULL DEFAULT 0, bytes INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (minute, site, service, path)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS link_sample (ts INTEGER NOT NULL, site TEXT NOT NULL, up INTEGER NOT NULL, rtt_ms INTEGER, PRIMARY KEY (site, ts)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS link_ts ON link_sample (ts);
CREATE TABLE IF NOT EXISTS metric_sample (site TEXT NOT NULL, name TEXT NOT NULL, ts INTEGER NOT NULL, value REAL NOT NULL, PRIMARY KEY (site, name, ts)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS metric_sample_ts ON metric_sample (ts);
CREATE TABLE IF NOT EXISTS metric_minute (site TEXT NOT NULL, name TEXT NOT NULL, ts INTEGER NOT NULL, value REAL NOT NULL, PRIMARY KEY (site, name, ts)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS metric_minute_ts ON metric_minute (ts);
CREATE TABLE IF NOT EXISTS fill_cache (site TEXT NOT NULL, fill_id TEXT NOT NULL, ts INTEGER NOT NULL, seat TEXT, strategy TEXT, json TEXT NOT NULL, PRIMARY KEY (site, fill_id)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS fill_ts ON fill_cache (ts, fill_id);
CREATE INDEX IF NOT EXISTS fill_site_seat ON fill_cache (site, seat, ts);
CREATE TABLE IF NOT EXISTS event (site TEXT NOT NULL, kind TEXT NOT NULL, event_id TEXT NOT NULL, ts INTEGER NOT NULL, seat TEXT, type TEXT NOT NULL, severity TEXT, json TEXT NOT NULL, PRIMARY KEY (site, kind, event_id)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS event_ts ON event (ts, event_id);
CREATE TABLE IF NOT EXISTS setting (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS snapshot (view TEXT NOT NULL, ts INTEGER NOT NULL, whole INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY (view, ts)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS snapshot_ts ON snapshot (ts);
CREATE TABLE IF NOT EXISTS snapshot_run (start INTEGER PRIMARY KEY, last INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS incident (
  id INTEGER PRIMARY KEY AUTOINCREMENT, rule TEXT NOT NULL, subject TEXT NOT NULL, site TEXT, seat TEXT, severity TEXT NOT NULL, title TEXT NOT NULL,
  opened INTEGER NOT NULL, closed INTEGER, closed_by TEXT, acked INTEGER, acked_by TEXT, last_seen INTEGER NOT NULL, unknown_since INTEGER,
  evidence TEXT NOT NULL, diagnosis TEXT);
CREATE INDEX IF NOT EXISTS incident_opened ON incident (opened);
CREATE INDEX IF NOT EXISTS incident_open ON incident (closed, rule, subject);
CREATE TABLE IF NOT EXISTS incident_note (id INTEGER PRIMARY KEY AUTOINCREMENT, incident INTEGER NOT NULL, ts INTEGER NOT NULL, by TEXT NOT NULL, text TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS incident_note_of ON incident_note (incident, id);
`;

const TABLES = ['access_log', 'access_minute', 'link_sample', 'metric_sample', 'metric_minute', 'fill_cache', 'event', 'setting', 'snapshot', 'incident', 'incident_note'] as const;
const clampInt = (v: unknown, lo: number, hi: number, dflt: number): number => (typeof v === 'number' && Number.isInteger(v) ? Math.min(hi, Math.max(lo, v)) : dflt);
const short = (v: unknown, n: number): string => (typeof v === 'string' ? v : v === null || v === undefined ? '' : typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint' ? String(v) : JSON.stringify(v) ?? '').slice(0, n);
const textOrNull = (v: unknown, n: number): string | null => (typeof v === 'string' && v.length > 0 ? v.slice(0, n) : null);

export class Store implements AccessLog {
  private readonly db: DatabaseSync;
  private readonly st: Record<string, StatementSync> = {};
  private closed = false;
  private faults = 0;
  private lastFault: string | null = null;
  /** Called on every failed write, with what failed. Set by the owner of the store. */
  onFault: ((what: string) => void) | null = null;

  /**
   * @param file a path, or ':memory:' for a store that is gone when the Core stops
   * @param capBytes the file is kept under this size by dropping the oldest history
   */
  constructor(file: string, private readonly capBytes: number = DEFAULT_CAP_BYTES, private readonly now: () => number = Date.now) {
    if (!Number.isFinite(capBytes) || capBytes < MIN_CAP_BYTES) throw new Error(`the database cap must be at least ${MIN_CAP_BYTES} bytes`);
    // It holds the desk's fills: the file is made private before SQLite writes a byte into it.
    if (file !== ':memory:') closeSync(openSync(file, 'a', 0o600));
    this.db = new DatabaseSync(file);
    // auto_vacuum has to be chosen before the first table exists.
    this.db.exec('PRAGMA auto_vacuum = INCREMENTAL; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 2000;');
    const version = Number(Object.values(this.db.prepare('PRAGMA user_version').get() as Record<string, number>)[0]);
    if (version !== SCHEMA_VERSION) this.db.exec(`DROP TABLE IF EXISTS fill_cache; PRAGMA user_version = ${SCHEMA_VERSION};`);
    this.db.exec(SCHEMA);
    if (file !== ':memory:') for (const f of [file, `${file}-wal`, `${file}-shm`]) { try { chmodSync(f, 0o600); } catch { /* not created yet */ } }
  }

  private q(sql: string): StatementSync {
    return (this.st[sql] ??= this.db.prepare(sql));
  }

  /** Runs a write. A failure is counted and reported, never thrown. Returns false when it failed. */
  private safe(what: string, f: () => void): boolean {
    if (this.closed) return false;
    try { f(); return true; } catch (e) {
      this.faults += 1;
      this.lastFault = what + ': ' + (e instanceof Error ? e.message.slice(0, 160) : 'failed');
      try { this.onFault?.(this.lastFault); } catch { /* the owner's handler must not make it worse */ }
      return false;
    }
  }

  /** Runs a read. A closed or failing store answers with nothing. */
  private read<T>(empty: T, f: () => T): T {
    if (this.closed) return empty;
    try { return f(); } catch (e) {
      this.faults += 1;
      this.lastFault = 'read: ' + (e instanceof Error ? e.message.slice(0, 160) : 'failed');
      return empty;
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try { this.db.close(); } catch { /* already gone */ }
  }

  // ---------------------------------------------------------------- access log

  /** The Guard and the box reader call this for every request, sent or refused. It never throws. */
  write(e: AccessEntry): void {
    this.safe('access log', () => {
      const ts = Date.parse(e.ts) || this.now();
      const failed = e.decision === 'sent' && (e.error !== undefined || (typeof e.status === 'number' && e.service !== 'box' && (e.status < 200 || e.status >= 400)));
      const problem = e.decision === 'refused' || failed ? 1 : 0;
      const site = short(e.site, 40); const service = short(e.service, 40); const path = short(e.path, 240);
      this.q('INSERT INTO access_log (ts, site, service, path, decision, code, status, ms, bytes, dropped, error, problem) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(ts, site, service, path, e.decision, e.code ?? null, e.status ?? null, e.ms ?? null, e.bytes ?? null, e.dropped ?? null, e.error ?? null, problem);
      const sent = e.decision === 'sent' ? 1 : 0;
      this.q(`INSERT INTO access_minute (minute, site, service, path, sent, failed, refused, ms_sum, ms_max, bytes) VALUES (?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT (minute, site, service, path) DO UPDATE SET sent = sent + excluded.sent, failed = failed + excluded.failed, refused = refused + excluded.refused,
        ms_sum = ms_sum + excluded.ms_sum, ms_max = max(ms_max, excluded.ms_max), bytes = bytes + excluded.bytes`)
        .run(Math.floor(ts / 60_000), site, service, path, sent, failed ? 1 : 0, sent ? 0 : 1, e.ms ?? 0, e.ms ?? 0, e.bytes ?? 0);
    });
  }

  access(f: AccessFilter = {}): AccessRow[] {
    return this.read([], () => {
      const where: string[] = []; const args: (string | number)[] = [];
      if (f.site !== undefined) { where.push('site = ?'); args.push(short(f.site, 40)); }
      if (f.kind === 'sent' || f.kind === 'refused') { where.push('decision = ?'); args.push(f.kind); }
      if (f.kind === 'problem') where.push('problem = 1');
      if (f.beforeId !== undefined) { where.push('id < ?'); args.push(clampInt(f.beforeId, 0, Number.MAX_SAFE_INTEGER, 0)); }
      if (f.untilTs !== undefined) { where.push('ts <= ?'); args.push(clampInt(f.untilTs, 0, Number.MAX_SAFE_INTEGER, 0)); }
      args.push(clampInt(f.limit, 1, 500, 200));
      const rows = this.q(`SELECT id, ts, site, service, path, decision, code, status, ms, bytes, dropped, error FROM access_log ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`).all(...args);
      return rows as unknown as AccessRow[];
    });
  }

  /** Requests per site per minute since a time. */
  accessTotals(sinceMs: number, untilMs = Number.MAX_SAFE_INTEGER): MinuteTotal[] {
    return this.read([], () => this.q('SELECT minute, site, sum(sent) AS sent, sum(failed) AS failed, sum(refused) AS refused FROM access_minute WHERE minute >= ? AND minute <= ? GROUP BY minute, site ORDER BY minute')
      .all(Math.floor(sinceMs / 60_000), Math.floor(untilMs / 60_000)) as unknown as MinuteTotal[]);
  }

  /** Requests per route since a time: how many, how many failed, and how long they took. */
  accessByRoute(sinceMs: number, untilMs = Number.MAX_SAFE_INTEGER): { site: string; service: string; path: string; sent: number; failed: number; refused: number; msAvg: number; msMax: number }[] {
    return this.read([], () => this.q(`SELECT site, service, path, sum(sent) AS sent, sum(failed) AS failed, sum(refused) AS refused,
      CASE WHEN sum(sent) > 0 THEN round(sum(ms_sum) * 1.0 / sum(sent)) ELSE 0 END AS msAvg, max(ms_max) AS msMax
      FROM access_minute WHERE minute >= ? AND minute <= ? GROUP BY site, service, path ORDER BY site, service, path`).all(Math.floor(sinceMs / 60_000), Math.floor(untilMs / 60_000)) as never);
  }

  // ---------------------------------------------------------------- samples

  link(site: string, up: boolean, rttMs: number | null): void {
    this.safe('link sample', () => { this.q('INSERT OR REPLACE INTO link_sample (ts, site, up, rtt_ms) VALUES (?,?,?,?)').run(this.now(), short(site, 40), up ? 1 : 0, rttMs === null ? null : Math.round(rttMs)); });
  }

  linkSeries(site: string, sinceMs: number, maxPoints = 240, untilMs = Number.MAX_SAFE_INTEGER): LinkPoint[] {
    return this.read([], () => {
      const rows = this.q('SELECT ts, up, rtt_ms FROM link_sample WHERE site = ? AND ts >= ? AND ts <= ? ORDER BY ts').all(short(site, 40), sinceMs, untilMs) as unknown as { ts: number; up: number; rtt_ms: number | null }[];
      return thin(rows, maxPoints).map((r) => ({ ts: r.ts, up: r.up === 1, rttMs: r.rtt_ms }));
    });
  }

  metric(site: string, name: string, value: number): void {
    if (!Number.isFinite(value)) return;
    this.safe('sample', () => { this.q('INSERT OR REPLACE INTO metric_sample (site, name, ts, value) VALUES (?,?,?,?)').run(short(site, 40), short(name, 120), this.now(), value); });
  }

  /** Samples as read where they are still kept, one-minute averages before that. */
  metricSeries(site: string, name: string, sinceMs: number, maxPoints = 240, untilMs = Number.MAX_SAFE_INTEGER): Point[] {
    return this.read([], () => {
      const a = [short(site, 40), short(name, 120), sinceMs, untilMs] as const;
      const old = this.q('SELECT ts, value FROM metric_minute WHERE site = ? AND name = ? AND ts >= ? AND ts <= ? ORDER BY ts').all(...a) as unknown as Point[];
      const raw = this.q('SELECT ts, value FROM metric_sample WHERE site = ? AND name = ? AND ts >= ? AND ts <= ? ORDER BY ts').all(...a) as unknown as Point[];
      return thin([...old, ...raw], maxPoints).map((p) => ({ ts: p.ts, value: p.value }));
    });
  }

  // ---------------------------------------------------------------- fills

  /** Keeps fills by site and fill id, in one transaction. A fill already known is left as it is. */
  keepFills(site: string, fills: readonly { readonly id: string; readonly ts: number; readonly seat?: string | null; readonly strategy?: string | null }[]): void {
    if (fills.length === 0) return;
    this.safe('fills', () => {
      const ins = this.q('INSERT OR IGNORE INTO fill_cache (site, fill_id, ts, seat, strategy, json) VALUES (?,?,?,?,?,?)');
      this.db.exec('BEGIN');
      try {
        for (const f of fills) ins.run(short(site, 40), short(f.id, 80), f.ts, textOrNull(f.seat, 40), textOrNull(f.strategy, 40), JSON.stringify(f));
        this.db.exec('COMMIT');
      } catch (e) { try { this.db.exec('ROLLBACK'); } catch { /* nothing open */ } throw e; }
    });
  }

  /** Newest first. The filters are applied in the database, so a narrow filter reaches old fills too. */
  fills(f: FillFilter = {}): FillRow[] {
    return this.read([], () => {
      const where: string[] = []; const args: (string | number)[] = [];
      if (f.site !== undefined) { where.push('site = ?'); args.push(short(f.site, 40)); }
      if (f.seat !== undefined) { where.push('seat = ?'); args.push(short(f.seat, 40)); }
      if (f.strategy !== undefined) { where.push('strategy = ?'); args.push(short(f.strategy, 40)); }
      if (f.beforeTs !== undefined && f.beforeId !== undefined) { where.push('(ts < ? OR (ts = ? AND fill_id < ?))'); args.push(f.beforeTs, f.beforeTs, short(f.beforeId, 80)); }
      else if (f.beforeTs !== undefined) { where.push('ts < ?'); args.push(f.beforeTs); }
      if (f.fromTs !== undefined) { where.push('ts >= ?'); args.push(f.fromTs); }
      args.push(clampInt(f.limit, 1, 1001, 200));
      const rows = this.q(`SELECT site, fill_id, ts, json FROM fill_cache ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ts DESC, fill_id DESC LIMIT ?`).all(...args) as unknown as { site: string; fill_id: string; ts: number; json: string }[];
      return rows.map((r) => ({ site: r.site, id: r.fill_id, ts: r.ts, fill: JSON.parse(r.json) as unknown }));
    });
  }

  /** How many fills each seat of a site has since a time, and when the last one was. */
  fillsBySeat(site: string, sinceMs: number): { seat: string | null; n: number; last: number }[] {
    return this.read([], () => this.q('SELECT seat, count(*) AS n, max(ts) AS last FROM fill_cache WHERE site = ? AND ts >= ? GROUP BY seat').all(short(site, 40), sinceMs) as never);
  }

  /** The strategy tags seen since a time, at most 60. */
  fillStrategies(sinceMs: number, site?: string, untilMs?: number): string[] {
    const until = untilMs ?? Number.MAX_SAFE_INTEGER;
    return this.read([], () => (site === undefined
      ? this.q('SELECT DISTINCT strategy FROM fill_cache WHERE ts >= ? AND ts <= ? AND strategy IS NOT NULL ORDER BY strategy LIMIT 60').all(sinceMs, until)
      : this.q('SELECT DISTINCT strategy FROM fill_cache WHERE ts >= ? AND ts <= ? AND site = ? AND strategy IS NOT NULL ORDER BY strategy LIMIT 60').all(sinceMs, until, short(site, 40))
    ).map((r) => String((r as { strategy: string }).strategy)));
  }

  // ---------------------------------------------------------------- timeline events

  /** Keeps events by site, kind and id. One already known is left as it is. Returns how many were new. */
  keepEvents(site: string, events: readonly EventIn[]): number {
    let fresh = 0;
    if (events.length === 0) return 0;
    this.safe('events', () => {
      const ins = this.q('INSERT OR IGNORE INTO event (site, kind, event_id, ts, seat, type, severity, json) VALUES (?,?,?,?,?,?,?,?)');
      this.db.exec('BEGIN');
      try {
        for (const e of events) fresh += Number(ins.run(short(site, 40), short(e.kind, 16), short(e.id, 80), e.ts, textOrNull(e.seat, 40), short(e.type, 64), textOrNull(e.severity, 16), JSON.stringify(e)).changes);
        this.db.exec('COMMIT');
      } catch (e) { try { this.db.exec('ROLLBACK'); } catch { /* nothing open */ } throw e; }
    });
    return fresh;
  }

  /** Newest first, filtered in the database. */
  events(f: EventFilter = {}): EventRow[] {
    return this.read([], () => {
      const where: string[] = []; const args: (string | number)[] = [];
      if (f.site !== undefined) { where.push('site = ?'); args.push(short(f.site, 40)); }
      if (f.kind !== undefined) { where.push('kind = ?'); args.push(short(f.kind, 16)); }
      if (f.seat !== undefined) { where.push('seat = ?'); args.push(short(f.seat, 40)); }
      if (f.severity !== undefined) { where.push('severity = ?'); args.push(short(f.severity, 16)); }
      if (f.sinceTs !== undefined) { where.push('ts >= ?'); args.push(f.sinceTs); }
      if (f.beforeTs !== undefined && f.beforeId !== undefined) { where.push('(ts < ? OR (ts = ? AND (site, kind, event_id) < (?, ?, ?)))'); args.push(f.beforeTs, f.beforeTs, short(f.beforeSite ?? '\uffff', 40), short(f.beforeKind ?? '\uffff', 16), short(f.beforeId, 80)); }
      else if (f.beforeTs !== undefined) { where.push('ts < ?'); args.push(f.beforeTs); }
      args.push(clampInt(f.limit, 1, 1001, 200));
      const rows = this.q(`SELECT site, json FROM event ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ts DESC, site DESC, kind DESC, event_id DESC LIMIT ?`).all(...args) as unknown as { site: string; json: string }[];
      return rows.map((r) => ({ site: r.site, event: JSON.parse(r.json) as unknown }));
    });
  }

  /** How many events there are per ten minutes since a time, for the strip above the timeline. */
  eventCounts(sinceMs: number, site?: string, untilMs = Number.MAX_SAFE_INTEGER): { ts: number; n: number; bad: number }[] {
    return this.read([], () => (site === undefined
      ? this.q("SELECT (ts / 600000) * 600000 AS ts, count(*) AS n, sum(severity IN ('CRITICAL','ERROR','WARNING','WARN')) AS bad FROM event WHERE ts >= ? AND ts <= ? GROUP BY ts / 600000 ORDER BY 1").all(sinceMs, untilMs)
      : this.q("SELECT (ts / 600000) * 600000 AS ts, count(*) AS n, sum(severity IN ('CRITICAL','ERROR','WARNING','WARN')) AS bad FROM event WHERE ts >= ? AND ts <= ? AND site = ? GROUP BY ts / 600000 ORDER BY 1").all(sinceMs, untilMs, short(site, 40))
    ) as never);
  }

  // ---------------------------------------------------------------- settings

  setting(key: string): string | null {
    return this.read(null, () => {
      const r = this.q('SELECT value FROM setting WHERE key = ?').get(short(key, 80)) as { value: string } | undefined;
      return r ? r.value : null;
    });
  }

  /** Returns false when the value could not be saved. */
  setSetting(key: string, value: string): boolean {
    return this.safe('setting', () => { this.q('INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(short(key, 80), short(value, 4000)); });
  }

  // ---------------------------------------------------------------- history of the views

  /** Keeps what a view said at a time: a whole copy, or the changes since the row before. Returns false when it could not be kept. */
  snapKeep(view: string, ts: number, whole: boolean, json: string): boolean {
    return this.safe('snapshot', () => { this.q('INSERT OR REPLACE INTO snapshot (view, ts, whole, json) VALUES (?, ?, ?, ?)').run(short(view, 60), Math.round(ts), whole ? 1 : 0, json); });
  }

  /**
   * What is needed to rebuild a view at `ts`: the last whole copy at or before it and every change after that copy up to `ts`.
   * Empty when no whole copy that recent is kept.
   */
  snapAt(view: string, ts: number): SnapRow[] {
    return this.read([], () => {
      const key = this.q('SELECT ts FROM snapshot WHERE view = ? AND ts <= ? AND whole = 1 ORDER BY ts DESC LIMIT 1').get(view, Math.round(ts)) as { ts: number } | undefined;
      if (!key || ts - key.ts > SNAPSHOT_KEY_MS + RETENTION.snapshotMs) return [];
      return (this.q('SELECT ts, whole, json FROM snapshot WHERE view = ? AND ts >= ? AND ts <= ? ORDER BY ts').all(view, key.ts, Math.round(ts)) as { ts: number; whole: number; json: string }[])
        .map((r) => ({ ts: r.ts, whole: r.whole === 1, json: r.json }));
    });
  }

  /** The time of the oldest row of history that is still kept; null when there is none. The cap can make it younger than seven days. */
  snapOldest(): number | null {
    return this.read(null, () => { const r = this.q('SELECT ts FROM snapshot ORDER BY ts LIMIT 1').get() as { ts: number } | undefined; return r ? r.ts : null; });
  }

  /** Marks that the application looked at `last`, in the run that began at `start`. */
  snapBeat(start: number, last: number): boolean {
    return this.safe('snapshot', () => { this.q('INSERT INTO snapshot_run (start, last) VALUES (?, ?) ON CONFLICT (start) DO UPDATE SET last = excluded.last').run(Math.round(start), Math.round(last)); });
  }

  /** The stretches of time in which the application was looking, oldest first, from `sinceMs` on. */
  snapRuns(sinceMs: number): SnapRun[] {
    return this.read([], () => (this.q('SELECT start, last FROM snapshot_run WHERE last >= ? ORDER BY start DESC LIMIT 2000').all(Math.round(sinceMs)) as { start: number; last: number }[]).map((r) => ({ from: r.start, to: r.last })).reverse());
  }

  // ---------------------------------------------------------------- incidents

  /** Opens an incident and returns its number; null when it could not be written. */
  incidentOpen(i: { rule: string; subject: string; site: string | null; seat: string | null; severity: string; title: string; opened: number; evidence: readonly string[] }): number | null {
    let id: number | null = null;
    this.safe('incident', () => {
      const r = this.q('INSERT INTO incident (rule, subject, site, seat, severity, title, opened, last_seen, evidence) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(short(i.rule, 40), short(i.subject, 80), textOrNull(i.site, 40), textOrNull(i.seat, 40), short(i.severity, 12), short(i.title, 240), Math.round(i.opened), Math.round(i.opened), JSON.stringify(i.evidence.map((l) => short(l, 300)).slice(0, 20)));
      id = Number(r.lastInsertRowid);
    });
    return id;
  }

  /** What an open incident says now: seen again at `ts` with these words, or not judged since `unknownSince`. */
  incidentSeen(id: number, ts: number, title: string, evidence: readonly string[]): boolean {
    return this.safe('incident', () => { this.q('UPDATE incident SET last_seen = ?, title = ?, evidence = ?, unknown_since = NULL WHERE id = ? AND closed IS NULL').run(Math.round(ts), short(title, 240), JSON.stringify(evidence.map((l) => short(l, 300)).slice(0, 20)), id); });
  }

  incidentUnknown(id: number, since: number | null): boolean {
    return this.safe('incident', () => { this.q('UPDATE incident SET unknown_since = ? WHERE id = ? AND closed IS NULL').run(since === null ? null : Math.round(since), id); });
  }

  incidentClose(id: number, ts: number, by: string): boolean {
    return this.safe('incident', () => { this.q('UPDATE incident SET closed = ?, closed_by = ? WHERE id = ? AND closed IS NULL').run(Math.round(ts), short(by, 40), id); });
  }

  incidentAck(id: number, ts: number, by: string): boolean {
    return this.safe('incident', () => { this.q('UPDATE incident SET acked = ?, acked_by = ? WHERE id = ? AND acked IS NULL').run(Math.round(ts), short(by, 40), id); });
  }

  incidentDiagnosis(id: number, json: string): boolean {
    // A text that is cut is no longer JSON: one that does not fit is not written.
    if (json.length > 60_000) return false;
    return this.safe('incident', () => { this.q('UPDATE incident SET diagnosis = ? WHERE id = ?').run(json, id); });
  }

  incidentNote(id: number, ts: number, by: string, text: string): boolean {
    return this.safe('incident', () => { this.q('INSERT INTO incident_note (incident, ts, by, text) SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM incident WHERE id = ?)').run(id, Math.round(ts), short(by, 40), short(text, 2000), id); });
  }

  incidentNotes(id: number): { id: number; ts: number; by: string; text: string }[] {
    return this.read([], () => this.q('SELECT id, ts, by, text FROM incident_note WHERE incident = ? ORDER BY id LIMIT 200').all(id) as { id: number; ts: number; by: string; text: string }[]);
  }

  incident(id: number): IncidentRow | null {
    return this.read(null, () => { const r = this.q(`SELECT ${INCIDENT_COLS} FROM incident WHERE id = ?`).get(id) as RawIncident | undefined; return r ? incidentRow(r) : null; });
  }

  /**
   * Incidents, newest first. `open` true gives those open now, or at `at` when a moment is named (opened by then and
   * not yet closed then); `at` alone hides what was opened after it.
   */
  incidents(f: IncidentFilter = {}): IncidentRow[] {
    return this.read([], () => {
      const where: string[] = []; const args: (string | number)[] = [];
      if (f.at !== undefined) { where.push('opened <= ?'); args.push(Math.round(f.at)); }
      if (f.open === true) { if (f.at === undefined) where.push('closed IS NULL'); else { where.push('(closed IS NULL OR closed > ?)'); args.push(Math.round(f.at)); } }
      if (f.open === false) { if (f.at === undefined) where.push('closed IS NOT NULL'); else { where.push('closed IS NOT NULL AND closed <= ?'); args.push(Math.round(f.at)); } }
      if (f.site !== undefined) { where.push('site = ?'); args.push(short(f.site, 40)); }
      if (f.rule !== undefined) { where.push('rule = ?'); args.push(short(f.rule, 40)); }
      if (f.severity !== undefined) { where.push('severity = ?'); args.push(short(f.severity, 12)); }
      if (f.sinceTs !== undefined) { where.push('(closed IS NULL OR closed >= ?)'); args.push(Math.round(f.sinceTs)); }
      if (f.beforeId !== undefined) { where.push('id < ?'); args.push(Math.round(f.beforeId)); }
      if (f.awaited === true) { where.push('(diagnosis LIKE ? OR diagnosis LIKE ?)'); args.push('%"state":"asked"%', '%"state":"waiting"%'); }
      const limit = clampInt(f.limit, 1, 501, 200);
      return (this.q(`SELECT ${INCIDENT_COLS} FROM incident ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`).all(...args, limit) as unknown as RawIncident[]).map(incidentRow);
    });
  }

  /** How many notes each of these incidents has. */
  incidentNoteCounts(ids: readonly number[], at?: number): Map<number, number> {
    const out = new Map<number, number>();
    if (ids.length === 0) return out;
    this.read(null, () => { for (const id of ids.slice(0, 600)) { const r = this.q('SELECT count(*) AS n FROM incident_note WHERE incident = ? AND ts <= ?').get(id, at === undefined ? Number.MAX_SAFE_INTEGER : Math.round(at)) as { n: number }; if (r.n > 0) out.set(id, r.n); } return null; });
    return out;
  }

  // ---------------------------------------------------------------- upkeep

  private bytes(): number {
    const n = (name: string): number => Number(Object.values(this.db.prepare(`PRAGMA ${name}`).get() as Record<string, number>)[0]);
    return (n('page_count') - n('freelist_count')) * n('page_size');
  }

  stats(): StoreStats {
    return this.read({ bytes: 0, capBytes: this.capBytes, rows: {}, oldestMs: null, faults: this.faults, lastFault: this.lastFault }, () => {
      const rows: Record<string, number> = {};
      for (const t of TABLES) rows[t] = Number((this.db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n);
      const oldest = (this.q('SELECT min(ts) AS t FROM access_log').get() as { t: number | null }).t;
      return { bytes: this.bytes(), capBytes: this.capBytes, rows, oldestMs: oldest, faults: this.faults, lastFault: this.lastFault };
    });
  }

  /**
   * Retention and the size cap. Called on a timer.
   *
   * It works in slices, because it runs on the same thread as everything else: one call deletes at
   * most a slice of time from each table (an hour of single requests, a day of anything else), and
   * says `more` when there is more to do, so the caller comes back soon instead of stopping the
   * Core for seconds after a long time off. Old gauge samples become one-minute averages first.
   * If the file is still over its cap, the oldest tenth of the bulk history goes, then of the rest.
   */
  maintain(): { deleted: number; bytes: number; more: boolean } {
    let deleted = 0; let more = false; let bytes = 0;
    this.safe('upkeep', () => {
      const t = this.now();
      const run = (sql: string, ...args: number[]): number => { const n = Number(this.q(sql).run(...args).changes); deleted += n; return n; };
      /** How far to delete in `table` this time: up to `edge`, but at most `span` past its oldest row. */
      const slice = (table: string, col: string, edge: number, span: number, extra = ''): number => {
        const lo = (this.q(`SELECT min(${col}) AS v FROM ${table} ${extra ? `WHERE ${extra}` : ''}`).get() as { v: number | null }).v;
        if (lo === null || lo >= edge) return edge;
        const upTo = Math.min(edge, lo + span);
        if (upTo < edge) more = true;
        return upTo;
      };
      // On a whole minute: a minute averaged in two parts would keep the average of its second part only.
      const rawEdge = Math.floor(slice('metric_sample', 'ts', t - RETENTION.metricRawMs, 6 * HOUR) / 60_000) * 60_000;
      this.q('INSERT OR REPLACE INTO metric_minute (site, name, ts, value) SELECT site, name, (ts / 60000) * 60000, avg(value) FROM metric_sample WHERE ts < ? GROUP BY site, name, ts / 60000').run(rawEdge);
      run('DELETE FROM metric_sample WHERE ts < ?', rawEdge);
      run('DELETE FROM metric_minute WHERE ts < ?', slice('metric_minute', 'ts', t - RETENTION.metricMinuteMs, 7 * DAY));
      run('DELETE FROM access_log WHERE problem = 0 AND ts < ?', slice('access_log', 'ts', t - RETENTION.accessRawMs, HOUR, 'problem = 0'));
      run('DELETE FROM access_log WHERE ts < ?', slice('access_log', 'ts', t - RETENTION.accessProblemMs, DAY));
      run('DELETE FROM access_minute WHERE minute < ?', slice('access_minute', 'minute', Math.floor((t - RETENTION.accessMinuteMs) / 60_000), 1440));
      run('DELETE FROM link_sample WHERE ts < ?', slice('link_sample', 'ts', t - RETENTION.linkMs, 7 * DAY));
      run('DELETE FROM fill_cache WHERE ts < ?', slice('fill_cache', 'ts', t - RETENTION.fillMs, 7 * DAY));
      run('DELETE FROM event WHERE ts < ?', slice('event', 'ts', t - RETENTION.eventMs, 7 * DAY));
      // A whole copy can be as old as SNAPSHOT_KEY_MS when the changes after it are still wanted.
      run('DELETE FROM snapshot WHERE ts < ?', slice('snapshot', 'ts', t - RETENTION.snapshotMs - SNAPSHOT_KEY_MS, 6 * HOUR));
      run('DELETE FROM snapshot_run WHERE last < ?', t - RETENTION.snapshotMs - SNAPSHOT_KEY_MS);
      run('DELETE FROM incident_note WHERE incident IN (SELECT id FROM incident WHERE closed IS NOT NULL AND closed < ?)', t - RETENTION.incidentMs);
      run('DELETE FROM incident WHERE closed IS NOT NULL AND closed < ?', t - RETENTION.incidentMs);
      // Over the cap: the oldest tenth of the bulk history (single requests that went well, samples,
      // per-minute counts). Fills and the record of refusals and failures go only when nothing else is left.
      for (let round = 0; round < 2 && this.bytes() > this.capBytes; round++) {
        // The history behind the scrubber goes first: it is the largest and the least needed.
        if (run('DELETE FROM snapshot WHERE ts <= (SELECT ts FROM snapshot ORDER BY ts LIMIT 1 OFFSET (SELECT count(*) / 5 FROM snapshot))') > 0) {
          // The changes left behind by the cut have no whole copy before them and can show nothing: they go too (H7).
          // One pass for the first whole copy of each view, then one cut by the key per view: not a search per row.
          const firsts = this.q('SELECT view, min(ts) AS ts FROM snapshot WHERE whole = 1 GROUP BY view').all() as unknown as { view: string; ts: number }[];
          const cut = this.q('DELETE FROM snapshot WHERE view = ? AND whole = 0 AND ts < ?');
          for (const f of firsts) deleted += Number(cut.run(f.view, f.ts).changes);
          run('DELETE FROM snapshot WHERE whole = 0 AND view NOT IN (SELECT view FROM snapshot WHERE whole = 1)');
          this.db.exec('PRAGMA incremental_vacuum;'); continue;
        }
        let n = run('DELETE FROM access_log WHERE id IN (SELECT id FROM access_log WHERE problem = 0 ORDER BY id LIMIT (SELECT max(1, count(*) / 10) FROM access_log WHERE problem = 0))');
        for (const [table, col] of [['access_minute', 'minute'], ['metric_sample', 'ts'], ['metric_minute', 'ts'], ['link_sample', 'ts']] as const) {
          n += run(`DELETE FROM ${table} WHERE ${col} <= (SELECT ${col} FROM ${table} ORDER BY ${col} LIMIT 1 OFFSET (SELECT count(*) / 10 FROM ${table}))`);
        }
        if (n < 100) {
          n += run('DELETE FROM access_log WHERE id IN (SELECT id FROM access_log ORDER BY id LIMIT (SELECT max(1, count(*) / 10) FROM access_log))');
          n += run('DELETE FROM fill_cache WHERE ts <= (SELECT ts FROM fill_cache ORDER BY ts LIMIT 1 OFFSET (SELECT count(*) / 10 FROM fill_cache))');
          n += run('DELETE FROM event WHERE ts <= (SELECT ts FROM event ORDER BY ts LIMIT 1 OFFSET (SELECT count(*) / 10 FROM event))');
        }
        this.db.exec('PRAGMA incremental_vacuum;');
        if (n === 0) break;
      }
      this.db.exec('PRAGMA incremental_vacuum; PRAGMA wal_checkpoint(TRUNCATE);');
      bytes = this.bytes();
      if (bytes > this.capBytes) more = true;
    });
    return { deleted, bytes, more };
  }
}

/** At most `max` rows, evenly spaced, always keeping the last one. */
function thin<T>(rows: readonly T[], max: number): T[] {
  if (rows.length <= max) return [...rows];
  const step = rows.length / max;
  const out: T[] = [];
  for (let i = 0; i < max; i++) out.push(rows[Math.min(rows.length - 1, Math.floor(i * step))] as T);
  out[out.length - 1] = rows[rows.length - 1] as T;
  return out;
}
