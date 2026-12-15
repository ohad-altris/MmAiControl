/**
 * Fixture recorder and replayer.
 *
 * A fixture is one JSON file holding the answers the estate gave during a run: HTTP answers as the
 * transport saw them, and box-read answers. Recording wraps the live transport and runner; replaying
 * stands in for them, so the application and its tests run with no connection to any box.
 *
 * Recording happens below the Guard, so a fixture can only ever contain allowed reads. Bodies are
 * passed through the non-display scrub before they are written.
 */
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { trimBoxOutput, type BoxResult, type BoxRunner } from '../guard/boxread.js';
import { scrubBody, scrubText } from '../guard/redact.js';
import { TransportError, assertLoginUrl, type LoginBody, type RawResponse, type Transport, type TransportFailure, type TransportOptions } from '../guard/transport.js';
import { NON_DISPLAY_IDS, SITES } from '../sites.js';

export interface HttpRecord {
  readonly url: string;
  readonly status?: number;
  readonly contentType?: string;
  readonly body?: string;
  readonly ms?: number;
  /** Set instead of status when the call failed. */
  readonly error?: TransportFailure;
}

export interface BoxRecord {
  readonly alias: string;
  readonly command: string;
  readonly code: number;
  readonly stdout: string;
  readonly ms: number;
}

export interface Fixture {
  readonly version: 1;
  readonly recordedAt: string;
  readonly note: string;
  readonly http: HttpRecord[];
  readonly box: BoxRecord[];
  /** True when the fixture holds answers of routes that need the read-only login: replay then stands in for the login too. */
  readonly login?: boolean;
  /** Answers of the named database reads, by site and name. */
  readonly db?: DbRecord[];
}

export interface DbRecord {
  readonly site: string;
  readonly name: string;
  readonly columns: readonly string[];
  readonly rows: readonly (readonly (string | null)[])[];
}

export function emptyFixture(note: string, recordedAt: string): Fixture {
  return { version: 1, recordedAt, note, http: [], box: [] };
}

export function loadFixture(file: string): Fixture {
  const f = JSON.parse(readFileSync(file, 'utf8')) as Fixture;
  if (f.version !== 1 || !Array.isArray(f.http) || !Array.isArray(f.box)) throw new Error(`${file} is not a version 1 fixture`);
  return f;
}

export function saveFixture(file: string, f: Fixture): void {
  mkdirSync(dirname(file), { recursive: true });
  // A recording of the real estate holds the desk's positions and fills, and market prices as the
  // boxes sent them (only non-display instruments are removed): it is written for this user only.
  writeFileSync(file, `${JSON.stringify(f, null, 1)}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}

/** Every listed non-display id of every site: a fixture is scrubbed with the widest set. */
const ALL_IDS = new Set(SITES.flatMap((s) => NON_DISPLAY_IDS[s]));


export class RecordingTransport implements Transport {
  constructor(private readonly inner: Transport, private readonly into: Fixture) {}
  async get(url: string, opts: TransportOptions): Promise<RawResponse> {
    try {
      const r = await this.inner.get(url, opts);
      // Nothing unscrubbed is ever stored. An answer the scrub cannot read is stored as a failure.
      let body: string;
      try { body = scrubBody(r.body, 'auto', ALL_IDS).text; } catch { this.into.http.push({ url, error: 'bad-body' }); return r; }
      const okStatus = r.status >= 200 && r.status < 300;
      this.into.http.push({ url, status: r.status, contentType: r.contentType, body: okStatus ? body : '', ms: r.ms });
      return r;
    } catch (e) {
      if (e instanceof TransportError) this.into.http.push({ url, error: e.kind });
      throw e;
    }
  }
  /** A login is passed on and never recorded: its answer is a token. */
  login(url: string, body: LoginBody, opts: TransportOptions): Promise<RawResponse> { return this.inner.login(url, body, opts); }
}

export class RecordingBoxRunner implements BoxRunner {
  constructor(private readonly inner: BoxRunner, private readonly into: Fixture) {}
  async run(alias: string, command: string): Promise<BoxResult> {
    const r = await this.inner.run(alias, command);
    this.into.box.push({ alias, command, code: r.code, stdout: scrubText(trimBoxOutput(command, r.stdout), ALL_IDS).value, ms: r.ms });
    return r;
  }
}

/**
 * Serves recorded answers. Several records for one key are served in order; the last one repeats.
 * A request with no record fails as "unreachable", exactly as a dead link would.
 */
export class ReplayTransport implements Transport {
  private readonly byUrl = new Map<string, HttpRecord[]>();
  private readonly cursor = new Map<string, number>();
  readonly misses: string[] = [];
  constructor(f: Fixture) {
    for (const r of f.http) {
      const list = this.byUrl.get(r.url) ?? [];
      list.push(r);
      this.byUrl.set(r.url, list);
    }
  }
  async get(url: string, _opts: TransportOptions): Promise<RawResponse> {
    // A read whose query holds a time (a window, a cursor in time) is recorded once, with `*` in its place.
    const list = this.byUrl.get(url) ?? this.byUrl.get(url.replace(/([?&](?:since|from|to)=)[^&]*/g, '$1*'));
    if (!list || list.length === 0) {
      this.misses.push(url);
      throw new TransportError('unreachable', 'no record in the fixture');
    }
    const key = list[0]?.url ?? url;
    const i = this.cursor.get(key) ?? 0;
    this.cursor.set(key, Math.min(i + 1, list.length - 1));
    const r = list[i] as HttpRecord;
    if (r.error) throw new TransportError(r.error, 'recorded failure');
    return { status: r.status ?? 0, contentType: r.contentType ?? '', body: r.body ?? '', ms: r.ms ?? 0 };
  }
  /** The stand-in for the login: a made-up token of the read-only role, good for a day. No fixture holds a real one. */
  async login(url: string, body: LoginBody, _opts: TransportOptions): Promise<RawResponse> {
    assertLoginUrl(url, body);
    this.logins += 1;
    return { status: 200, contentType: 'application/json', body: JSON.stringify({ token: REPLAY_TOKEN, user_id: 'REPLAY', role: 'readonly', seat: 'SERVICE', expires_at: Math.floor(Date.now() / 1000) + 86_400 }), ms: 1 };
  }
  logins = 0;
}

export const REPLAY_TOKEN = 'replay.token.of-no-estate';

export class ReplayBoxRunner implements BoxRunner {
  private readonly byKey = new Map<string, BoxRecord[]>();
  private readonly cursor = new Map<string, number>();
  constructor(f: Fixture) {
    for (const r of f.box) {
      const k = `${r.alias}\u0000${r.command}`;
      const list = this.byKey.get(k) ?? [];
      list.push(r);
      this.byKey.set(k, list);
    }
  }
  async run(alias: string, command: string): Promise<BoxResult> {
    const k = `${alias}\u0000${command}`;
    const list = this.byKey.get(k);
    if (!list || list.length === 0) return { code: 255, stdout: '', ms: 0 };
    const i = this.cursor.get(k) ?? 0;
    this.cursor.set(k, Math.min(i + 1, list.length - 1));
    const r = list[i] as BoxRecord;
    return { code: r.code, stdout: r.stdout, ms: r.ms };
  }
}

/** Serves the recorded rows of a named database read, whatever the cursor. The statement is not looked at beyond its table. */
export class ReplayDbRunner {
  constructor(private readonly f: Fixture, private readonly names: Readonly<Record<string, string>>) {}
  async run(site: string, _password: string, sql: string, _param: string, maxRows: number): Promise<{ columns: readonly string[]; rows: readonly (readonly (string | null)[])[]; more: boolean }> {
    const name = Object.entries(this.names).find(([, q]) => q === sql)?.[0];
    const rec = (this.f.db ?? []).find((r) => r.site === site && r.name === name);
    if (!rec) return { columns: [], rows: [], more: false };
    return { columns: rec.columns, rows: rec.rows.slice(0, maxRows), more: rec.rows.length > maxRows };
  }
  close(): void { /* nothing is open */ }
}
