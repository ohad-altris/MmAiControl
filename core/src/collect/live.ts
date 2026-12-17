/**
 * The live estate: the collection plan, the model it fills, and the views the interface reads.
 *
 * This is the only thing the interface code may use to learn about the estate. It reaches a box
 * only through the Guard and the named box reads; the plan below is a list of those reads and how
 * often each is made. Everything a view returns is a summary built here: no raw answer leaves.
 *
 * Sources: off (nothing is read), replay (a recorded fixture stands in for the estate, no link is
 * opened, history is kept in memory only) and live.
 */
import { readFileSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { summariseClock } from '../estate.js';
import { ReplayBoxRunner, ReplayDbRunner, ReplayTransport, loadFixture } from '../fixtures/fixture.js';
import { BoxReader, SshBoxRunner, type BoxRunner, type BoxTemplate } from '../guard/boxread.js';
import { FileCredentials, NO_CREDENTIALS, fixedCredentials, type Credentials } from '../guard/credentials.js';
import { DB_QUERIES, DbReader, PgDbRunner, type DbRunner } from '../guard/dbread.js';
import { Guard } from '../guard/guard.js';
import { LiveTransport, type Transport } from '../guard/transport.js';
import { LinkManager } from '../link/manager.js';
import { CONTROL_USER, NON_DISPLAY_IDS, SEAT_GROUPS, SEAT_LABEL, SERVICES, SITES, isSeatGroup, isSite, type SeatGroup, type Service, type Site } from '../sites.js';
import { RETENTION, SNAPSHOT_KEY_MS, Store, type AccessFilter, type IncidentRow } from '../store/db.js';
import { applyTo, compact, diff, expand, isOps, type Json } from './history.js';
import { WATCHER, type SeatFacts, type SiteFacts, type WatchFacts } from '../watch/rules.js';
import type { WatchStore } from '../watch/watcher.js';
import { Collector, RATE_BOUNDS, TIERS, cleanRates, mergeRates, type DbTask, type HttpTask, type LinkPhase, type Rates, type Task, type Tier } from './collector.js';
import {
  emptyTrading, readAutoCenter, readBlackoutSeats, readBreakdown, readCalendar, readCarry, readCarryChecks, readCarryDaily, readCatalogue, readConfigRows, readCreditLine, readForward,
  readGuardian, readHedgeAuto, readHunterAuto, readHunterState, readHuntRows, readMaInt, readMessages, readOtc, readPosCheck, readQuoterConfigs, readRegulation,
  readRollChecks, readRollHedge, readRollHunter, readRollPairs, readSeatBook, readSeatGroups, readStockGuards, readTrader, readVolbot, type TimelineEvent, type TradingModel,
} from './trading.js';
import {
  Unreadable, emptySite, mergeFills, readAllocations, readBuild, readConduit, readDeadman, readDealerweb, readEco, readEngine, readFills, readGateway, readGroupGateway,
  readHealthChecks, readInstruments, readOutstanding, readPinCount, readPnl, readPositions, readSentinel, readUnhedged, readWorking,
  type Fill, type Piece, type Position, type SiteModel,
  type UnhedgedLot,
} from './model.js';

export type LiveSource = { readonly kind: 'off' } | { readonly kind: 'replay'; readonly file: string } | { readonly kind: 'live' };

/** What the live estate needs of the link manager. */
type Links = Pick<LinkManager, 'up' | 'status' | 'down' | 'downAll'> & { carriesDatabase?: (site: Site) => boolean };

export interface LiveOptions {
  readonly source: LiveSource;
  /** The database file. Replay and off always use a store in memory. */
  readonly dbFile?: string;
  readonly capBytes?: number;
  /** The MarketMaking clone, read for the commit that master points at. Never fetched, never run. */
  readonly marketMakingClone?: string;
  readonly now?: () => number;
  /** For tests: stand-ins for the transport, the box runner and the links. */
  readonly transport?: Transport;
  readonly runner?: BoxRunner;
  readonly links?: Links;
  /** The passwords of the read-only login and of the database role. Live: the private file, unless given. */
  readonly credentials?: Credentials;
  readonly dbRunner?: DbRunner;
}

export const HEALTH_SERVICES: readonly Service[] = ['meridian', 'sentinel', 'pulse', 'oracle', 'prism', 'conduitAdmin'];
const BUILD_SERVICES: readonly Service[] = ['meridian', 'sentinel', 'pulse'];
/** A clock status file older than this was left by a probe that stopped: what it says is not the clock's state. */
export const CLOCK_FILE_MAX_AGE_MS = 300_000;
const BOX_READS: readonly BoxTemplate[] = ['hostUptime', 'engineProcs', 'clockStatus', 'newestSession'];
/** Seats a site is known to carry. Others appear when the site's own data names them. */
const EXPECTED_SEATS: Readonly<Record<Site, readonly SeatGroup[]>> = { aur: ['MM', 'SP_SECTORS', 'CREDIT_FUTURES', 'ROLL'], ny51: [], ny5: [] };
const SAMPLE_EVERY_MS = 10_000;
const MAINTAIN_EVERY_MS = 10 * 60_000;
const MAINTAIN_FIRST_MS = 30_000;
const MAINTAIN_MORE_MS = 5000;
/** A reading stamped further in the future than this is from before the clock went back: it is stale. */
const FUTURE_MS = 5000;
const THE_CORE = 'the Core';
const LOGIN_EVERY_MS = 5000;
/** How often what the views say is written down for the time scrubber. */
export const SNAP_EVERY_MS = 10_000;
/** After this many rows of changes a whole copy is written again. */
const SNAP_MAX_CHANGES = 400;
/** How many instruments with resting orders are written down per site. */
const RESTING_KEPT = 400;
/** A look counts for the moments up to this long after it: one and a half times the pace of the looks. After that the application was not looking. */
const LOOK_GRACE_MS = 1.5 * SNAP_EVERY_MS;
/** Parts of a view that are not kept with it: charts and lists that are read from their own tables for the moment shown. */
const SNAP_DROP: ReadonlySet<string> = new Set(['series', 'latency', 'linkSeries', 'tasks', 'pulses', 'display']);
/** A fill is drawn on the map for this long after it happened. */
const PULSE_MS = 60_000;
const HEAT_STEP_MS = 30_000;
export interface Display { readonly motion: boolean; readonly fps: number; readonly density: 'low' | 'normal' | 'high' }
const DISPLAY_DEFAULT: Display = { motion: true, fps: 30, density: 'normal' };
const FPS_CHOICES: readonly number[] = [10, 15, 20, 30];
/** A name from a box that is shown as one: it has a letter, so a number cannot pass as a name. */
const nameOk = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_. -]{1,24}$/.test(v) && /[A-Za-z]/.test(v);
/** A route of Sentinel that answered with an error status is not asked again for this long: each such answer writes an audit row there. */
const ERROR_HOLD_MS = 600_000;
const DAY_MS = 86_400_000;
/** Whole seconds, UTC: the only form of a time the Guard lets through to the blackout calendar. */
const zulu = (ms: number): string => `${new Date(ms).toISOString().slice(0, 19)}Z`;

type Verdict = 'up' | 'degraded' | 'no stack' | 'unreachable' | 'link failed' | 'not reachable' | 'paused' | 'not read';

interface Stamp { readonly at: number | null; readonly stale: boolean }

/**
 * P&L of some positions, summed the way Meridian sums its own total: a row whose mark is stale gives its
 * realised P&L only, because its open and basis figures were valued against a mark that is not current.
 */
function pnlOf(rows: readonly Position[]): { realised: number; unrealised: number; basis: number; total: number } {
  const realised = sum(rows, (p) => p.realised);
  const live = rows.filter((p) => !p.markStale);
  const unrealised = sum(live, (p) => p.unrealised);
  const basis = sum(live, (p) => p.basis);
  return { realised, unrealised, basis, total: realised + unrealised + basis };
}

/** A lot opened longer ago than this is the backlog Meridian keeps listing, not an event (the Watcher's `naked-lot`). */
export const LOT_RECENT_MS = 86_400_000;
/** What the Watcher is told of the unhedged lots: those of the last day before the reading, and the count of the older ones. A lot with no time is taken as new. */
export function unhedgedFact(lots: readonly UnhedgedLot[], readAt: number): { count: number; oldestAt: number | null; readAt: number; backlog: number } {
  const recent = lots.filter((u) => u.openedAt === null || u.openedAt >= readAt - LOT_RECENT_MS);
  return { count: recent.length, readAt, backlog: lots.length - recent.length, oldestAt: recent.reduce<number | null>((a, u) => (u.openedAt === null ? a : a === null ? u.openedAt : Math.min(a, u.openedAt)), null) };
}

/**
 * The Guardian sessions that stand for a seat. A session that names no seat is the site's own (Meridian: "site-wide") and
 * watches every seat, but only where no session of the site names a seat: where they do, Meridian judges a seat by its own
 * session alone, and a session without a name must not make a seat look watched (or fired) that its own watchdog left.
 */
export function seatSessions<T extends { readonly seat: SeatGroup | null }>(sessions: readonly T[], g: SeatGroup): T[] {
  const named = sessions.some((x) => x.seat !== null);
  return sessions.filter((x) => x.seat === g || (x.seat === null && !named));
}

export class LiveEstate {
  private readonly now: () => number;
  private store: Store;
  private stopped = false;
  /** Why the Core itself paused collection, when it did. */
  private fault: string | null = null;
  private pauseSaved = true;
  private readonly guard: Guard | null = null;
  private readonly box: BoxReader | null = null;
  private readonly db: DbReader | null = null;
  private readonly creds: Credentials = NO_CREDENTIALS;
  private readonly trading: Record<Site, TradingModel>;
  private loginTimer: NodeJS.Timeout | null = null;
  private readonly links: Links | null = null;
  private readonly collector: Collector | null = null;
  private readonly model: Record<Site, SiteModel>;
  private readonly lastSample = new Map<string, number>();
  private readonly linkRtt = new Map<Site, number | null>();
  /** The sites of which a service answered its health check since this Core started. A site that never did is "not read", not a failure the Watcher opens. */
  private readonly reachedSites = new Set<Site>();
  /** Since when the link to a site has failed without having been up again, and what it said. A pause closes the links on purpose and empties this. */
  private readonly linkFailed = new Map<Site, { since: number; detail: string }>();
  private maintainTimer: NodeJS.Timeout | null = null;
  private pausedBy: string | null = null;
  private pausedAt: number | null = null;
  private startedAt: number | null = null;
  private snapTimer: NodeJS.Timeout | null = null;
  private readonly snapLast = new Map<string, { kept: Json; keyTs: number; n: number }>();
  private snapTs = 0;
  /** The last look of this run that was written down. */
  private snapLooked = 0;
  /** When this run of the Core first wrote the views down: the name of its stretch in the history. */
  private snapRun: number | null = null;
  private readonly rebuiltCache = new Map<string, { view: Json; ts: number } | null>();

  constructor(private readonly o: LiveOptions) {
    this.now = o.now ?? Date.now;
    this.model = Object.fromEntries(SITES.map((s) => [s, emptySite()])) as Record<Site, SiteModel>;
    this.trading = Object.fromEntries(SITES.map((s) => [s, emptyTrading()])) as Record<Site, TradingModel>;
    const live = o.source.kind === 'live';
    const file = live && o.dbFile ? o.dbFile : ':memory:';
    let damaged = false;
    try { this.store = new Store(file, o.capBytes, this.now); } catch (e) {
      if (file === ':memory:') throw e;
      // The file cannot be opened as a database. It is history only: it is put aside, a new one is
      // started, and because the pause setting went with it, collection starts paused.
      damaged = true;
      const aside = `${file}.damaged-${new Date(this.now()).toISOString().replace(/[^0-9]/g, '').slice(0, 14)}`;
      for (const suffix of ['', '-wal', '-shm']) { try { renameSync(file + suffix, aside + suffix); } catch { /* not there */ } }
      this.store = new Store(file, o.capBytes, this.now);
    }
    // A request that cannot be written to the access log is not made: a failing database pauses collection.
    this.store.onFault = (what) => { this.onStoreFault(what); };
    if (o.source.kind === 'off') return;
    let transport = o.transport; let runner = o.runner;
    let dbRunner = o.dbRunner; let creds = o.credentials;
    if (o.source.kind === 'replay') {
      const f = loadFixture(o.source.file);
      transport ??= new ReplayTransport(f);
      runner ??= new ReplayBoxRunner(f);
      dbRunner ??= new ReplayDbRunner(f, Object.fromEntries(Object.entries(DB_QUERIES).map(([k, q]) => [k, q.sql]))) as DbRunner;
      // A fixture that holds the answers of the login's routes is replayed with a stand-in login; no real password exists in replay.
      const stand = { login: 'replay-stand-in', ...(f.db ? { db: 'replay-stand-in' } : {}) };
      creds ??= f.login ? fixedCredentials(Object.fromEntries(SITES.map((s) => [s, stand]))) : NO_CREDENTIALS;
    } else {
      transport ??= new LiveTransport();
      runner ??= new SshBoxRunner();
      dbRunner ??= new PgDbRunner();
      creds ??= new FileCredentials();
      // The database lane of a site is opened only when a person set a password for that database.
      this.links = o.links ?? new LinkManager({ withDatabase: (site) => this.db?.wanted(site) === true });
    }
    this.creds = creds;
    // Every request, sent or refused, is written to the store by the Guard, the box reader and the database reader themselves.
    this.guard = new Guard({ transport, log: this.store, now: this.now, credentials: creds });
    this.box = new BoxReader(runner, this.store, this.now);
    this.db = new DbReader(dbRunner, creds, this.store, this.now);
    const links = this.links;
    this.collector = new Collector({
      guard: this.guard, box: this.box, db: this.db, sites: SITES, now: this.now, rates: this.savedRates(),
      tasks: (site) => this.plan(site),
      ...(links ? {
        openLink: async (site: Site) => { const st = await links.up(site); return { up: st.state === 'up', detail: st.detail }; },
        linkAlive: (site: Site) => links.status(site).state === 'up',
      } : {}),
      onLink: (site, phase, detail) => {
        if (phase !== 'up') { this.linkRtt.set(site, null); if (phase === 'failed') this.store.link(site, false, null); }
        if (phase === 'failed') this.linkFailed.set(site, { since: this.linkFailed.get(site)?.since ?? this.now(), detail });
        else if (phase === 'up' || phase === 'off') this.linkFailed.delete(site);
      },
    });
    if (damaged) { this.fault = 'the database could not be opened and was put aside; a new one was started'; this.applyPause(true, THE_CORE); this.store.setSetting('paused', '1'); this.store.setSetting('pausedBy', THE_CORE); }
    else if (this.store.setting('paused') === '1') this.applyPause(true, this.store.setting('pausedBy') ?? 'an earlier run');
  }

  private onStoreFault(what: string): void {
    if (this.fault !== null || this.stopped) return;
    this.fault = `the database failed (${what}); reads cannot be logged, so none are made`;
    this.pauseSaved = false;
    this.applyPause(true, THE_CORE);
  }

  get source(): LiveSource['kind'] { return this.o.source.kind; }

  start(): void {
    if (!this.collector || this.startedAt !== null) return;
    this.startedAt = this.now();
    this.collector.start();
    this.upkeep(MAINTAIN_FIRST_MS);
    this.loginTick();
    this.loginTimer = setInterval(() => { this.loginTick(); }, LOGIN_EVERY_MS);
    this.loginTimer.unref();
    this.snapTimer = setInterval(() => { this.snapshot(); }, SNAP_EVERY_MS);
    this.snapTimer.unref();
  }

  /**
   * Sees to the read-only login of every site whose link is up. The Guard decides whether a call is made:
   * none while a token is good, none while paused, none for a password that was refused.
   */
  loginTick(): void {
    if (!this.guard || this.stopped || this.paused) return;
    for (const site of SITES) {
      if (this.links && this.linkOf(site).phase !== 'up') continue;
      // A database password that was set while the link was open: the link is opened again, now with the database
      // lane. It is this application's own ssh; the schedule opens it again in a few seconds.
      // And the other way round: a password that was taken away takes the lane with it.
      const lane = this.links?.carriesDatabase?.(site);
      if (lane !== undefined && lane !== (this.db?.wanted(site) === true)) { this.links?.down(site); continue; }
      // Only where Sentinel answers its health check now: a site with no stack is not sent a login.
      const h = this.model[site].health.sentinel;
      if (!h || h.state !== 200 || this.now() - h.at > 90_000) continue;
      void this.guard.ensureLogin(site).catch(() => undefined);
    }
  }

  private logged(site: Site, service: Service): boolean {
    const v = this.guard?.loginView(site);
    return v !== undefined && v.state === 'logged in' && (service !== 'meridian' || v.meridian);
  }

  /** History upkeep, in slices: when one pass left work, the next comes soon; otherwise every ten minutes. */
  private upkeep(inMs: number): void {
    this.maintainTimer = setTimeout(() => {
      if (this.stopped) return;
      let more = false;
      try { more = this.store.maintain().more; } catch { /* history upkeep must not stop collection */ }
      this.upkeep(more ? MAINTAIN_MORE_MS : MAINTAIN_EVERY_MS);
    }, inMs);
    this.maintainTimer.unref();
  }

  /** Stops collecting and closes every link and the store. Answers still in flight are dropped. */
  stop(): void {
    this.stopped = true;
    this.collector?.stop();
    if (this.maintainTimer) clearTimeout(this.maintainTimer);
    if (this.loginTimer) clearInterval(this.loginTimer);
    if (this.snapTimer) clearInterval(this.snapTimer);
    this.guard?.pause();
    this.box?.pause();
    this.db?.pause();
    this.links?.downAll();
    this.store.close();
  }

  // ---------------------------------------------------------------- pause and rates

  private applyPause(paused: boolean, by: string): void {
    if (!this.collector || !this.guard || !this.box) return;
    this.collector.setPaused(paused);
    if (paused) { this.guard.pause(); this.box.pause(); this.db?.pause(); this.links?.downAll(); this.linkFailed.clear(); this.pausedBy = by; this.pausedAt = this.now(); }
    else { this.guard.resume(); this.box.resume(); this.db?.resume(); this.pausedBy = null; this.pausedAt = null; }
  }

  /** "Pause all collection": nothing more is sent and every link is closed. It stays paused across a restart. */
  setPaused(paused: boolean, by: string): void {
    if (this.stopped) return;
    const who = by.replace(/[^\w.-]/g, '').slice(0, 40) || 'someone';
    if (!paused) this.fault = null;
    // The pause itself comes first and cannot fail. Saving it can: then the page says it was not saved.
    this.applyPause(paused, who);
    const a = this.store.setSetting('paused', paused ? '1' : '0');
    const b = this.store.setSetting('pausedBy', who);
    this.pauseSaved = a && b;
  }

  get paused(): boolean { return this.collector?.isPaused ?? false; }

  private savedRates(): Rates {
    try { return cleanRates(JSON.parse(this.store.setting('rates') ?? '{}')); } catch { return cleanRates(null); }
  }

  /** `null` puts every rate back to its default. Otherwise the tiers named are changed and the others stay. */
  setRates(input: unknown): Rates {
    let rates: Rates;
    try { rates = input === null ? cleanRates(null) : mergeRates(this.collector?.getRates() ?? this.savedRates(), input); } catch (e) { throw new ViewError(e instanceof Error ? e.message : 'bad rates'); }
    this.collector?.setRates(rates);
    this.store.setSetting('rates', JSON.stringify(rates));
    return rates;
  }

  // ---------------------------------------------------------------- the plan

  private set<T>(p: Piece<T>, read: () => T): void {
    if (this.stopped) return;
    try { p.value = read(); p.at = this.now(); p.error = null; p.errorAt = null; } catch (e) {
      // A parser's message can quote what it was reading: only our own wording is kept.
      p.error = e instanceof Unreadable ? e.message.slice(0, 120) : 'unreadable answer'; p.errorAt = this.now(); throw e;
    }
  }

  private fail<T>(p: Piece<T>, failure: string): void { if (this.stopped) return; p.error = failure.slice(0, 120); p.errorAt = this.now(); }

  private sample(site: Site, name: string, value: number | null): void {
    if (value === null) return;
    const k = `${site} ${name}`; const t = this.now();
    if (t - (this.lastSample.get(k) ?? 0) < SAMPLE_EVERY_MS) return;
    this.lastSample.set(k, t);
    this.store.metric(site, name, value);
  }

  /** The reads made at one site, and how often. This list is the whole of what collection does. */
  private plan(site: Site): Task[] {
    const m = this.model[site];
    const json = <T>(id: string, tier: Tier, service: Service, path: string, p: Piece<T>, read: (j: unknown) => T, extra: Partial<HttpTask> & { after?: (v: T) => void } = {}): HttpTask => ({
      kind: 'get', id, tier, service, path, ...extra,
      done: (r, failure) => {
        p.task = id;
        // A 503 that carries its answer (a health route the Guard keeps the body of) is read like a 200.
        if (!r || (!r.ok && !(extra.statusIsAnswer === true && r.status === 503 && r.json !== undefined))) { this.fail(p, failure ?? 'no answer'); return; }
        this.set(p, () => read(r.json));
        if (extra.after && p.value !== null) extra.after(p.value);
      },
    });
    const text = <T>(id: string, tier: Tier, service: Service, path: string, p: Piece<T>, read: (t: string) => T, after?: (v: T) => void): HttpTask => ({
      kind: 'get', id, tier, service, path,
      done: (r, failure) => {
        if (!r || !r.ok) { this.fail(p, failure ?? 'no answer'); return; }
        this.set(p, () => read(r.text));
        if (after && p.value !== null) after(p.value);
      },
    });
    const physical = (): Record<string, string> => ({ book: 'physical' });
    const tr = this.trading[site];
    /** A read that needs the login: asked only while the site has a token, and held back after an error answer. */
    const tok = <T>(id: string, tier: Tier, service: 'sentinel' | 'meridian', path: string, p: Piece<T>, read: (j: unknown) => T, extra: { query?: () => Record<string, string>; atLeastMs?: number; after?: (v: T) => void } = {}): HttpTask => json(id, tier, service, `/api/v1${path}`, p, read, {
      ...(extra.query ? { query: extra.query } : {}), ...(extra.after ? { after: extra.after } : {}),
      enabled: () => this.logged(site, service),
      atLeastMs: () => Math.max(extra.atLeastMs ?? 0, p.error?.startsWith('status ') ? ERROR_HOLD_MS : 0),
    });
    const keep = (events: TimelineEvent[]): number => { this.store.keepEvents(site, events); return events.length; };
    const dbTask = (name: DbTask['name'], p: Piece<number>, param: () => string, take: (rows: Parameters<DbTask['done']>[0] & object) => number): DbTask => ({
      kind: 'db', id: `db:${name}`, tier: 'slow', name, param, enabled: () => this.db?.usable(site) === true && this.links?.carriesDatabase?.(site) !== false,
      done: (r, failure) => { if (!r) { this.fail(p, failure ?? 'no answer'); return; } this.set(p, () => take(r)); },
    });
    const login: Task[] = [
      // ---- Sentinel with the read-only login: switches and states an operator watches
      tok('trader', 'health', 'sentinel', '/trader/state', tr.trader, readTrader),
      tok('blackout', 'health', 'sentinel', '/blackout/seat-states', tr.blackout, readBlackoutSeats),
      tok('quoters', 'health', 'sentinel', '/quoters/configs', tr.quoters, readQuoterConfigs, { after: (q) => { this.sample(site, 'quoters.enabled', q.filter((c) => c.enabled).length); } }),
      // ---- Meridian with the login: engine states it holds in memory
      tok('guardian', 'health', 'meridian', '/guardian/sessions', tr.guardian, readGuardian),
      tok('hunter', 'health', 'meridian', '/hunter/state', tr.hunter, readHunterState, { after: (h) => { this.sample(site, 'hunters.armed', h.filter((x) => x.armed).length); } }),
      tok('hedge-auto', 'health', 'meridian', '/hunter/hedge-auto/state', tr.hedgeAuto, readHedgeAuto),
      tok('auto-center', 'health', 'meridian', '/quoter/auto-center/state', tr.autoCenter, readAutoCenter),
      tok('volbot', 'health', 'meridian', '/volbot/state', tr.volbot, readVolbot),
      tok('roll-hunter', 'health', 'meridian', '/roll-hunter/state', tr.rollHunter, readRollHunter),
      tok('regulation', 'health', 'meridian', '/regulation/state', tr.regulation, readRegulation),
      // Only what is new: the newest message seen, less a few seconds, and never further back than a day.
      tok('messages', 'health', 'meridian', '/audit/messages', tr.messages, (j) => { const ev = readMessages(j); const t = this.now(); for (const e of ev) if (e.ts > tr.messageCursor) tr.messageCursor = Math.min(e.ts, t); return keep(ev); }, {
        // Never a moment ahead of this PC's clock either: a message stamped by a clock that runs ahead must not stop the read (the Guard refuses a time that is not recent).
        atLeastMs: 20_000, query: () => { const t = this.now(); return { since: String(Math.min(t, Math.max(tr.messageCursor - 5000, t - DAY_MS))), limit: '500' }; },
      }),
      // ---- slow: reference data, checks, and the reads that go to a database on the box
      tok('catalogue', 'slow', 'sentinel', '/instruments', tr.catalogue, readCatalogue),
      tok('seat-groups', 'slow', 'sentinel', '/seat-groups', tr.seatGroups, readSeatGroups),
      tok('calendar', 'slow', 'sentinel', '/blackout/calendar', tr.calendar, readCalendar, { query: () => ({ from: zulu(this.now() - 2 * 3_600_000), to: zulu(this.now() + 2 * DAY_MS) }) }),
      tok('carry', 'slow', 'sentinel', '/carry', tr.carry, readCarry),
      tok('carry-checks', 'slow', 'sentinel', '/carry/checks', tr.carryChecks, readCarryChecks),
      tok('carry-daily', 'slow', 'sentinel', '/carry/daily', tr.carryDaily, readCarryDaily, { atLeastMs: 300_000 }),
      tok('hunter-auto', 'slow', 'sentinel', '/hunters/auto-state', tr.hunterAuto, readHunterAuto),
      tok('roll-pairs', 'slow', 'sentinel', '/roll/pairs', tr.rollPairs, readRollPairs),
      tok('roll-checks', 'slow', 'sentinel', '/roll/checks', tr.rollChecks, readRollChecks),
      tok('ma-int', 'slow', 'sentinel', '/ma-int/state', tr.maInt, readMaInt),
      tok('stock-guards', 'slow', 'sentinel', '/guards/stock', tr.stockGuards, readStockGuards),
      tok('roll-hedge', 'slow', 'meridian', '/roll-hedge/state', tr.rollHedge, readRollHedge),
      tok('breakdown', 'slow', 'meridian', '/positions/breakdown', tr.breakdown, readBreakdown),
      tok('forward', 'slow', 'meridian', '/forward', tr.forward, readForward, { query: physical }),
      tok('otc', 'slow', 'meridian', '/deals/otc', tr.otc, readOtc, { query: () => ({ session: 'current', book: 'physical' }) }),
      // These two can make Meridian ask the other site: a little over the Guard's minute.
      tok('credit-line', 'slow', 'meridian', '/credit-line', tr.credit, readCreditLine, { atLeastMs: 61_000 }),
      tok('position-check', 'slow', 'meridian', '/position-check/latest', tr.posCheck, readPosCheck, { atLeastMs: 61_000 }),
      // ---- each seat's own book: an open route, asked only for a seat this site carries
      ...SEAT_GROUPS.map((g): HttpTask => json(`book:${g}`, 'health', 'meridian', '/api/v1/pnl/summary', tr.books[g], (j) => {
        const b = readSeatBook(j);
        // A Meridian with seat books switched off ignores the book and answers for the whole desk, without saying which book it served.
        if (b.served !== g) throw new Unreadable('the box did not serve this seat\'s book');
        return b;
      }, { query: () => ({ book: g }), enabled: () => this.aliveSeats(site).has(g) })),
      // ---- history from the box's database, as the role control_read: two fixed statements
      dbTask('huntEvents', tr.hunts, () => tr.huntCursor || `${BigInt(Math.max(0, this.now() - DAY_MS)) * 1_000_000n}`, (r) => {
        const ev = readHuntRows(r.rows);
        const newest = r.rows.map((x) => x['hunt_ts_ns']).filter((x): x is string => typeof x === 'string' && /^\d{16,19}$/.test(x)).sort().at(-1);
        if (newest !== undefined && (tr.huntCursor === '' || BigInt(newest) > BigInt(tr.huntCursor))) tr.huntCursor = newest;
        return keep(ev);
      }),
      dbTask('configVersions', tr.configs, () => String(tr.versionCursor), (r) => {
        const ev = readConfigRows(r.rows);
        for (const e of ev) { const v = Number(e.id); if (v > tr.versionCursor) tr.versionCursor = v; }
        return keep(ev);
      }),
    ];
    const tasks: Task[] = [
      // ---- fast: memory-only reads that Meridian already serves several times a second
      json('working-top', 'fast', 'meridian', '/api/v1/orders/working-top', m.working, readWorking, { after: (w) => { this.sample(site, 'quoting.instruments', w.rows.filter((r) => r.orders > 0).length); } }),
      json('gateway', 'fast', 'meridian', '/api/v1/gateway', m.gateway, readGateway),
      json('outstanding-count', 'fast', 'meridian', '/api/v1/orders/outstanding-count', m.outstanding, readOutstanding, { after: (n) => { this.sample(site, 'orders.outstanding', n); } }),
      // ---- normal: the desk's book. "physical" is the whole desk; with no book Meridian answers for one seat.
      json('positions', 'normal', 'meridian', '/api/v1/positions', m.positions, readPositions, { query: physical }),
      json('pnl', 'normal', 'meridian', '/api/v1/pnl/summary', m.pnl, readPnl, { query: physical, after: (p) => { this.sample(site, 'pnl.total', p.total); this.sample(site, 'pnl.realised', p.realised); this.sample(site, 'pnl.unrealised', p.unrealised); } }),
      {
        kind: 'get', id: 'fills', tier: 'normal', service: 'meridian', path: '/api/v1/fills/today',
        // Only what is new since the last answer. The first call asks from 0 and gets the session so far.
        query: () => ({ since: String(m.fillCursor), book: 'physical' }),
        // A Meridian that has no cursor answers every call with the whole session, from its database.
        // That is a heavy read: it is then made at the slow rate, not every few seconds.
        atLeastMs: () => (m.fillsWhole ? (this.collector?.getRates().slow ?? RATE_BOUNDS.slow.dflt) : 0),
        done: (r, failure) => {
          if (!r || !r.ok) { this.fail(m.fills, failure ?? 'no answer'); return; }
          this.set(m.fills, () => {
            const a = readFills(r.json);
            m.fillsWhole = a.snapshot && (a.cursor ?? 0) === 0 && a.fills.length > 0;
            this.store.keepFills(site, mergeFills(m, a));
            return { sessionDate: a.sessionDate, total: a.total };
          });
        },
      },
      json('instruments', 'normal', 'meridian', '/api/v1/market/quotes', m.instruments, (j) => new Map(readInstruments(j).map((i) => [i.instrumentId, i]))),
      // ---- health of each service; a site where none answers is asked for this and nothing else
      ...HEALTH_SERVICES.map((service): HttpTask => ({
        kind: 'get', id: `health:${service}`, tier: 'health', service, path: '/health', whenDown: true,
        done: (r, failure) => {
          const state = r ? r.status : failure === 'timeout' ? 'timeout' : failure === 'unreachable' ? 'no answer' : 'error';
          if (this.stopped) return;
          if (state === 200) this.reachedSites.add(site);
          m.health[service] = { state, ms: r ? r.ms : null, at: this.now(), checks: r && (r.ok || r.status === 503) ? readHealthChecks(r.text) : {} };
          if (service === 'conduitAdmin') {
            // The dead-man is read with Conduit's health. When that read fails the last value stays,
            // with its time, and is shown as stale: it is never shown as the present state.
            const d = r && r.ok ? readDeadman(r.text) : null;
            if (d) { m.deadman.value = d; m.deadman.at = this.now(); m.deadman.error = null; m.deadman.errorAt = null; } else this.fail(m.deadman, failure ?? 'not in the answer');
          }
          if (service === 'meridian') { this.linkRtt.set(site, r ? r.ms : null); this.store.link(site, true, r ? r.ms : null); }
          this.sample(site, `health.${service}.ms`, r && r.ok ? r.ms : null);
          const seen = HEALTH_SERVICES.map((s) => m.health[s]);
          if (seen.every((h) => h !== undefined)) this.collector?.setStack(site, seen.some((h) => h?.state === 200));
        },
      })),
      ...SEAT_GROUPS.map((g) => json(`gateway:${g}`, 'health', 'meridian', `/api/v1/gateway/group/${g}`, m.groupGateway[g], readGroupGateway)),
      // ---- metrics
      text('metrics:conduit', 'metrics', 'conduitAdmin', '/metrics', m.conduit, readConduit, (c) => { this.sample(site, 'conduit.sessions', c.sessions); }),
      text('metrics:engine', 'metrics', 'engineMetrics', '/metrics', m.engine, readEngine, (e) => { this.sample(site, 'engine.resting', e.resting); this.sample(site, 'engine.tps_held', e.tpsHeld); }),
      // ---- slow: build identity, and the reads that go to the database on the box
      ...BUILD_SERVICES.map((service) => json(`build:${service}`, 'slow', service, '/api/v1/build-info', (m.builds[service] ??= { value: null, at: null, error: null, errorAt: null }), readBuild)),
      // Sentinel's metrics page is large (about 750 kB at AUR) and only two numbers are taken from it.
      text('metrics:sentinel', 'slow', 'sentinelMetrics', '/metrics', m.sentinel, readSentinel, (s) => { this.sample(site, 'sentinel.active_quoters', s.activeQuoters); }),
      json('unhedged', 'slow', 'meridian', '/api/v1/unhedged-lots', m.unhedged, readUnhedged),
      json('pins', 'slow', 'meridian', '/api/v1/risk/last-prices', m.pins, readPinCount),
      json('allocations', 'slow', 'meridian', '/api/v1/positions/allocations', m.allocations, readAllocations, { statusIsAnswer: true }),
      // Answers 503 whenever the Dealerweb feed is not up, which is an answer and not a fault.
      json('dealerweb', 'slow', 'pulse', '/health.dealerweb', m.dealerweb, readDealerweb, { statusIsAnswer: true }),
      json('eco', 'slow', 'pulse', '/api/v1/eco/status', m.eco, readEco),
      // ---- the box itself: four fixed commands, each a new ssh login, so they are the rarest
      ...BOX_READS.map((template): Task => ({
        kind: 'box', id: `box:${template}`, tier: 'box', template, whenDown: true,
        done: (r, failure) => {
          const bad = !r || r.code === 255;
          if (template === 'hostUptime') {
            if (bad || r.code !== 0) { this.fail(m.host, failure ?? `exit ${r?.code ?? '?'}`); return; }
            const lines = r.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
            this.set(m.host, () => ({ host: lines[0]?.slice(0, 64) ?? null, uptime: lines[1]?.slice(0, 120) ?? null }));
          } else if (template === 'engineProcs') {
            if (bad) { this.fail(m.engineProcs, failure ?? 'ssh failed'); return; }
            const processes = r.code === 0 ? r.stdout.split('\n').filter(Boolean).map((p) => (p.split(' ')[1] ?? '').slice(0, 48)).slice(0, 40) : [];
            this.set(m.engineProcs, () => ({ running: processes.includes('apex'), processes }));
          } else if (template === 'clockStatus') {
            if (bad || r.code !== 0) { this.fail(m.clock, failure ?? 'no status file'); return; }
            this.set(m.clock, () => {
              const raw = JSON.parse(r.stdout) as Record<string, unknown>;
              const locked = [raw['locked'], raw['in_sync'], raw['synchronized'], raw['is_locked']].find((v): v is boolean => typeof v === 'boolean');
              const off = [raw['offset_ns'], raw['offset'], raw['last_offset_ns'], raw['phc_offset_ns']].find((v): v is number => typeof v === 'number');
              // The file says when its probe wrote it (unix seconds). A probe that died leaves "locked" standing: the engine
              // itself distrusts such a file, and so does this reading: locked is then not known, and the page says why.
              const written = typeof raw['updated_at'] === 'number' && Number.isFinite(raw['updated_at']) ? raw['updated_at'] * 1000 : null;
              // A recording is old by what it is: its file is judged only when the boxes themselves are read.
              const ageMs = written === null || this.source !== 'live' ? null : Math.abs(this.now() - written);
              if (ageMs !== null && ageMs > CLOCK_FILE_MAX_AGE_MS) return { summary: `status file written ${Math.round(ageMs / 60_000)} min ago: its probe is not writing`, locked: null, offsetNs: null };
              return { summary: summariseClock(raw).slice(0, 80), locked: locked ?? null, offsetNs: off ?? null };
            });
          } else {
            if (bad) { this.fail(m.session, failure ?? 'ssh failed'); return; }
            this.set(m.session, () => (r.code === 0 ? r.stdout.trim().slice(0, 40) || null : null));
          }
        },
      })),
      ...login,
    ];
    return tasks;
  }

  /** The seats a site carries, as far as anything read says. */
  private aliveSeats(site: Site): Set<SeatGroup> {
    const m = this.model[site];
    const alive = new Set<SeatGroup>(EXPECTED_SEATS[site]);
    const bySeat = m.conduit.value?.bySeat ?? {};
    for (const k of Object.keys(bySeat)) { const g = k.toUpperCase(); if (isSeatGroup(g) && (bySeat[k] ?? 0) > 0) alive.add(g); }
    for (const g of this.seatOf(site).values()) alive.add(g);
    return alive;
  }

  // ---------------------------------------------------------------- views

  private stamp(p: { at: number | null }, tier: Tier): Stamp {
    const rate = this.collector?.getRates()[tier] ?? RATE_BOUNDS[tier].dflt;
    const age = p.at === null ? null : this.now() - p.at;
    // Stale when it was not read again in three rates and five seconds, and also when its time is in
    // the future: then the clock went back, and how old the reading is cannot be known.
    return { at: p.at, stale: age === null || age > rate * 3 + 5000 || age < -FUTURE_MS };
  }

  private fresh<T>(p: Piece<T>, tier: Tier): T | null { return this.stamp(p, tier).stale ? null : p.value; }

  private linkOf(site: Site): { phase: LinkPhase; detail: string; rttMs: number | null; retryInS: number | null } {
    const rt = this.collector?.runtime().find((r) => r.site === site);
    if (!rt) return { phase: 'off', detail: 'nothing is read', rttMs: null, retryInS: null };
    return { phase: rt.link, detail: rt.linkDetail, rttMs: this.linkRtt.get(site) ?? null, retryInS: rt.linkRetryAt === null ? null : Math.max(0, Math.ceil((rt.linkRetryAt - this.now()) / 1000)) };
  }

  private verdict(site: Site): Verdict {
    if (!this.collector) return 'not read';
    if (this.paused) return 'paused';
    const link = this.linkOf(site);
    // A box this PC never reached since the Core started (ny5 has no route from here) is not a link that went down: it is not
    // read, and that is said without alarm. A link that was up and failed is "link failed".
    if (!this.reachedSites.has(site) && (link.phase === 'failed' || (link.phase !== 'up' && this.linkFailed.has(site)))) return 'not reachable';
    if (link.phase === 'failed') return 'link failed';
    if (link.phase !== 'up') return 'not read';
    const m = this.model[site];
    const hs = HEALTH_SERVICES.map((s) => m.health[s]).filter((h) => h !== undefined && this.now() - h.at < 90_000 && this.now() - h.at > -FUTURE_MS);
    if (hs.length < HEALTH_SERVICES.length) return m.host.error !== null && hs.length === 0 && m.host.value === null && m.host.errorAt !== null ? 'unreachable' : 'not read';
    if (hs.every((h) => h?.state === 200)) return 'up';
    return hs.some((h) => h?.state === 200) ? 'degraded' : 'no stack';
  }

  private symbol(site: Site, id: number): string {
    return this.model[site].instruments.value?.get(id)?.symbol ?? this.trading[site].catalogue.value?.find((c) => c.instrumentId === id)?.symbol ?? `#${id}`;
  }

  /** A stamp for a read that is made every `everyMs` at the least, whatever its tier's rate. */
  /** The stamp of the fills: a Meridian that has no cursor is asked at the slow rate, and a read that is not asked is not a read that is late. */
  private fillsStamp(site: Site): Stamp {
    const m = this.model[site];
    return this.stampEvery(m.fills, 'normal', m.fillsWhole ? (this.collector?.getRates().slow ?? RATE_BOUNDS.slow.dflt) : 0);
  }

  private stampEvery(p: { at: number | null }, tier: Tier, everyMs: number): Stamp {
    const rate = Math.max(everyMs, this.collector?.getRates()[tier] ?? RATE_BOUNDS[tier].dflt);
    const age = p.at === null ? null : this.now() - p.at;
    return { at: p.at, stale: age === null || age > rate * 3 + 5000 || age < -FUTURE_MS };
  }

  /** Which seat owns an instrument, by Sentinel's own table; by the name of a quoter when only that is known. */
  private ownerOf(site: Site, id: number | null, name: string | null): SeatGroup | null {
    const t = this.trading[site]; const g = t.seatGroups.value;
    if (id !== null) { const a = g?.byId[String(id)] ?? t.catalogue.value?.find((c) => c.instrumentId === id)?.seat; if (a) return a; }
    if (name !== null && g) { const up = name.toUpperCase(); return g.bySymbol[up] ?? g.bySymbol[up.split('_')[0] ?? ''] ?? null; }
    return null;
  }

  /** One piece of the login's model as a view: the value, how old it is, and why the last read failed. */
  private part<T>(p: Piece<T>, tier: Tier, everyMs = 0): { value: T | null; stamp: Stamp; error: string | null } {
    return { value: p.value, stamp: everyMs ? this.stampEvery(p, tier, everyMs) : this.stamp(p, tier), error: p.error };
  }

  /** Whether a password of the read-only login is set for a site: that one exists, never what it is. A site whose Sentinel was never asked has a login "not tried", which says nothing about it. */
  private hasLoginPassword(site: Site): boolean { return this.guard?.hasPassword(site) ?? false; }

  private loginOf(site: Site): Record<string, unknown> {
    const v = this.guard?.loginView(site);
    return { user: CONTROL_USER, state: v?.state ?? 'not tried', detail: v?.detail ?? '', since: v?.since ?? null, until: v?.until ?? null, meridian: v?.meridian ?? true, database: this.db?.state(site) ?? 'no password', problem: this.creds.problem() };
  }

  /** Which seat an instrument belongs to, as far as the site's own data says. */
  private seatOf(site: Site): Map<number, SeatGroup> {
    const m = this.model[site]; const out = new Map<number, SeatGroup>();
    for (const a of m.allocations.value ?? []) if (a.seat) out.set(a.instrumentId, a.seat);
    for (const f of m.recentFills) if (f.seat) out.set(f.instrumentId, f.seat);
    for (const p of m.positions.value ?? []) if (p.seat) out.set(p.instrumentId, p.seat);
    return out;
  }

  /**
   * The stamp of the desk's resting orders. Meridian says with the list whether its own view of the engine is alive
   * (`feed_alive`): when it says no, the rows are its last ones and a change would not have reached it, so the reading
   * is old whatever the time of the answer.
   */
  private workingStamp(site: Site): Stamp {
    const m = this.model[site]; const s = this.stamp(m.working, 'fast');
    return m.working.value?.feedAlive === false ? { at: s.at, stale: true } : s;
  }

  /** The desk's resting orders as read just now; null when they were not, or when Meridian says its own view of the engine is dead. */
  private workingNow(site: Site): unknown {
    const w = this.fresh(this.model[site].working, 'fast');
    return w === null || w.feedAlive === false ? null : w;
  }

  /** How many instruments our orders rest on have market data Meridian calls stale; null while the orders or the feed states were not read. */
  private staleQuotedCount(site: Site): number | null {
    const m = this.model[site]; const working = m.working.value; const instruments = m.instruments.value;
    if (!working || !instruments || working.feedAlive === false) return null;
    return working.rows.filter((r) => r.orders > 0 && instruments.get(r.instrumentId)?.stale === true).length;
  }

  private quoting(site: Site): { both: number; one: number; orders: number; stamp: Stamp; feedAlive: boolean | null } {
    const m = this.model[site]; const rows = m.working.value?.rows ?? [];
    return {
      both: rows.filter((r) => r.bidQty !== null && r.askQty !== null && r.orders > 0).length,
      one: rows.filter((r) => (r.bidQty === null) !== (r.askQty === null) && r.orders > 0).length,
      orders: rows.reduce((a, r) => a + r.orders, 0), stamp: this.workingStamp(site), feedAlive: m.working.value?.feedAlive ?? null,
    };
  }

  private seatsOf(site: Site): unknown[] {
    const m = this.model[site]; const seatOf = this.seatOf(site);
    const positions = m.positions.value ?? []; const working = m.working.value?.rows ?? [];
    const bySeat = m.conduit.value?.bySeat ?? {};
    const siteGw = m.gateway.value;
    const alive = this.aliveSeats(site);
    // Counted in the database, which holds every fill of the day; the list in memory is only the newest few hundred.
    const filled = new Map(this.store.fillsBySeat(site, this.now() - 86_400_000).map((r) => [r.seat, r]));
    return SEAT_GROUPS.filter((g) => alive.has(g)).map((g) => {
      const mine = positions.filter((p) => p.seat === g);
      const quoted = working.filter((r) => seatOf.get(r.instrumentId) === g && r.orders > 0);
      const windows = Object.entries(bySeat).filter(([k]) => k.toUpperCase() === g).reduce((a, [, v]) => a + v, 0);
      const gw = m.groupGateway[g];
      return {
        site, group: g, label: SEAT_LABEL[g],
        windows: m.conduit.value ? windows : null, windowsStamp: this.stamp(m.conduit, 'metrics'),
        // A seat can send orders when the site gateway is open and its own group is. On a site without per-seat gateways
        // every group answers open, so only the site gateway counts there; a closed site gateway closes every seat.
        gateway: gw.value ? { open: siteGw === false ? false : gw.value.siteDisabled ? (siteGw ?? null) : gw.value.open, siteDisabled: gw.value.siteDisabled, siteOpen: siteGw } : null,
        gatewayStamp: (() => { const a = this.stamp(gw, 'health'); const b = this.stamp(m.gateway, 'fast'); return { at: a.at, stale: a.stale || b.stale }; })(),
        pnl: mine.length ? pnlOf(mine) : null,
        openPositions: mine.filter(hasNet).length, positionsStamp: this.stamp(m.positions, 'normal'),
        quoting: { both: quoted.filter((r) => r.bidQty !== null && r.askQty !== null).length, one: quoted.filter((r) => (r.bidQty === null) !== (r.askQty === null)).length },
        quotingStamp: this.workingStamp(site),
        fills: filled.get(g)?.n ?? 0, lastFillAt: filled.get(g)?.last ?? null,
        ...this.cardsOf(site, g, quoted),
        ...this.seatMore(site, g, (() => {
          // What a reason may be built on: only what was read just now. An old reading explains nothing about now.
          const conduit = this.fresh(m.conduit, 'metrics');
          const labelled = Object.keys(conduit?.bySeat ?? {}).some((k) => k.toUpperCase() === g);
          const unlabelled = Object.entries(conduit?.bySeat ?? {}).some(([k, v]) => !isSeatGroup(k.toUpperCase()) && v > 0);
          const gwNow = this.fresh(gw, 'health'); const siteNow = this.fresh(m.gateway, 'fast');
          return {
            // Windows that carry no seat label could be this seat's: then "none logged in" is not known.
            windows: conduit === null || (!labelled && unlabelled) ? null : windows,
            gatewayOpen: gwNow === null ? null : siteNow === false ? false : gwNow.siteDisabled ? siteNow : gwNow.open === false ? false : siteNow === null ? null : gwNow.open,
            resting: this.workingNow(site) === null ? null : quoted.length,
          };
        })()),
      };
    });
  }

  /**
   * The quoter cards of a seat for the map: one entry per instrument the seat has orders resting on, and, where the
   * login read the cards, one per card that rests nothing (held when it is enabled, off when it is not).
   * Sizes are the desk's own resting quantities. Null when the resting orders were not read just now.
   */
  private cardsOf(site: Site, g: SeatGroup, quoted: readonly { instrumentId: number; bidQty: number | null; askQty: number | null }[]): { cards: { name: string; state: 'both' | 'one' | 'held' | 'off'; size: number }[] | null; cardsRead: boolean; cardsLeftOut: number } {
    if (this.workingNow(site) === null) return { cards: null, cardsRead: false, cardsLeftOut: 0 };
    const out: { name: string; state: 'both' | 'one' | 'held' | 'off'; size: number }[] = quoted.map((r) => ({
      name: this.symbol(site, r.instrumentId), state: r.bidQty !== null && r.askQty !== null ? 'both' as const : 'one' as const, size: Math.max(0, r.bidQty ?? 0) + Math.max(0, r.askQty ?? 0),
    })).sort((a, b) => b.size - a.size);
    const cards = this.fresh(this.trading[site].quoters, 'health');
    // An instrument that rests orders is not "held", whichever seat its orders were counted under: a new instrument has no
    // position, fill or allocation yet, so the site's own data does not say whose it is, while Sentinel's card does.
    const resting = new Set([...quoted.map((r) => r.instrumentId), ...(this.model[site].working.value?.rows ?? []).filter((r) => r.orders > 0).map((r) => r.instrumentId)]);
    for (const c of cards ?? []) {
      if (c.instrumentId === null || resting.has(c.instrumentId) || this.ownerOf(site, c.instrumentId, c.id) !== g) continue;
      out.push({ name: this.symbol(site, c.instrumentId), state: c.enabled ? 'held' : 'off', size: 0 });
    }
    return { cards: out.slice(0, 24), cardsRead: cards !== null, cardsLeftOut: Math.max(0, out.length - 24) };
  }

  /** What the read-only login adds to a seat: TRADER, blackout, its Guardian watchdog, its own book, and why it is dark when it is. */
  private seatMore(site: Site, g: SeatGroup, seen: { windows: number | null; gatewayOpen: boolean | null; resting: number | null }): Record<string, unknown> {
    const t = this.trading[site];
    const trader = this.fresh(t.trader, 'health'); const blackout = this.fresh(t.blackout, 'health'); const guardian = this.fresh(t.guardian, 'health');
    const tg = trader?.groups[g] ?? null; const bs = blackout?.seats.find((x) => x.group === g) ?? null;
    const sessions = seatSessions(guardian?.sessions ?? [], g);
    const watch = sessions.filter((x) => !x.killOnly);
    // Whether the watchdog sees the seat is its heartbeat and its presence check. Whether it is armed is another matter
    // (a watchdog that fired and was not re-armed still sees an operator who came back), and is said separately.
    const present = guardian === null ? null : watch.length === 0 ? null : watch.some((x) => x.fresh === true && x.presence !== 'absent');
    const book = t.books[g];
    // Each reason is a fact that was read, in the order an operator would check them. None is a guess.
    const reasons: string[] = [];
    if (seen.resting === 0) {
      if (seen.gatewayOpen === false) reasons.push('the gateway is closed');
      if (trader?.enabled === false) reasons.push('TRADER is off for the site');
      if (tg?.enabled === false) reasons.push('TRADER is off for this seat');
      if (bs?.enabled === true && blackout?.locked === true) reasons.push('a blackout window is on');
      if (watch.some((x) => x.state === 'killed')) reasons.push('its Guardian watchdog fired and was not re-armed');
      else if (present === false) reasons.push('its Guardian watchdog does not see the seat');
      if (watch.some((x) => x.quoteStopFired)) reasons.push('a quote-stop was sent for this seat');
      if (seen.windows === 0) reasons.push('no trading window is logged in');
      const cards = (this.fresh(t.quoters, 'health') ?? []).filter((c) => this.ownerOf(site, c.instrumentId, c.id) === g);
      if (cards.length > 0 && cards.every((c) => !c.enabled)) reasons.push('every quoter of the seat is disabled');
    }
    return {
      trader: trader ? { site: trader.enabled, seat: tg?.enabled ?? null, by: tg?.by ?? null, at: tg?.at ?? null } : null, traderStamp: this.stamp(t.trader, 'health'),
      blackout: blackout ? { enabled: bs?.enabled ?? null, locked: blackout.locked, lockedUntil: blackout.lockedUntil, by: bs?.by ?? null, at: bs?.at ?? null } : null, blackoutStamp: this.stamp(t.blackout, 'health'),
      guardian: guardian ? { present, sessions: sessions.map((x) => ({ state: x.state, killOnly: x.killOnly, fresh: x.fresh, presence: x.presence, heartbeatAgeMs: x.heartbeatAgeMs, quoteStopFired: x.quoteStopFired })) } : null, guardianStamp: this.stamp(t.guardian, 'health'),
      hedgeAuto: this.fresh(t.hedgeAuto, 'health')?.known === true ? (t.hedgeAuto.value?.groups[g] ?? null) : null,
      book: book.value ? { ...book.value.pnl, open: book.value.positions.filter(hasNet).length } : null, bookStamp: this.stamp(book, 'health'), bookError: book.error,
      reasons,
    };
  }

  private siteSummary(site: Site): Record<string, unknown> {
    const m = this.model[site];
    const builds = BUILD_SERVICES.map((s) => m.builds[s]?.value?.sha).filter((x): x is string => typeof x === 'string');
    const shas = [...new Set(builds)];
    const tasks = this.collector?.tasks(site) ?? [];
    const count = (state: string): number => tasks.filter((t) => t.state === state).length;
    const engine = this.fresh(m.engine, 'metrics');
    return {
      site, verdict: this.verdict(site), link: this.linkOf(site), login: this.loginOf(site),
      host: m.host.value?.host ?? null, uptime: m.host.value?.uptime ?? null, hostStamp: this.stamp(m.host, 'box'), sessionStamp: this.stamp(m.session, 'box'),
      engine: m.engineProcs.value ? (m.engineProcs.value.running ? 'running' : 'not running') : 'unknown', engineStamp: this.stamp(m.engineProcs, 'box'),
      session: m.session.value, clock: m.clock.value?.summary ?? null, clockLocked: m.clock.value?.locked ?? null, clockStamp: this.stamp(m.clock, 'box'),
      gateway: m.gateway.value === null ? null : m.gateway.value ? 'open' : 'closed', gatewayStamp: this.stamp(m.gateway, 'fast'),
      build: shas[0] ? shas[0].slice(0, 9) : null, buildsDiffer: shas.length > 1, builtAt: BUILD_SERVICES.map((s) => m.builds[s]?.value?.builtAt).find((x) => typeof x === 'string') ?? null,
      health: HEALTH_SERVICES.map((s) => ({ service: s, label: SERVICES[s].label, state: m.health[s] ? String(m.health[s]?.state) : 'not read', ms: m.health[s]?.ms ?? null, at: m.health[s]?.at ?? null, stale: this.stamp({ at: m.health[s]?.at ?? null }, 'health').stale })),
      pnl: m.pnl.value, pnlStamp: this.stamp(m.pnl, 'normal'),
      openPositions: (m.positions.value ?? []).filter(hasNet).length, positionsStamp: this.stamp(m.positions, 'normal'),
      fillsToday: m.fills.value?.total ?? null, fillsStamp: this.fillsStamp(site),
      outstanding: m.outstanding.value, outstandingStamp: this.stamp(m.outstanding, 'fast'),
      quoting: this.quoting(site),
      flags: engine ? { trader: engine.traderEnabled, quoter: engine.quoterEnabled, submitReady: engine.submitReady, coverHaltInstruments: engine.coverHaltInstruments } : null,
      // Two different things. `staleFeeds`: instruments our orders rest on whose market data Meridian calls stale: a fault.
      // `quietFeeds`: every instrument of the engine with no tick for a minute, closed and illiquid lines included: a count, not a fault.
      staleFeeds: this.staleQuotedCount(site), quietFeeds: engine?.staleFeeds ?? null,
      // How late the relay of New York books runs into this engine, where it takes one. Milliseconds, read with the engine's metrics.
      relay: engine?.relay ?? null, relayStamp: this.stamp(m.engine, 'metrics'),
      venues: [...new Set(m.recentFills.map((f) => f.venue).filter(nameOk))].sort().slice(0, 6),
      windows: m.conduit.value?.sessions ?? null, windowsStamp: this.stamp(m.conduit, 'metrics'),
      // Armed means the gateway is closed when the windows are lost. Disabling every quoter as well is a second, separate setting.
      deadman: m.deadman.value ? { enabled: m.deadman.value.enabled, armed: m.deadman.value.armed, disableAll: m.deadman.value.disableAll } : null, deadmanStamp: this.stamp(m.deadman, 'health'),
      unhedged: m.unhedged.value?.length ?? null,
      seats: this.seatsOf(site),
      collectors: { total: tasks.length, ok: count('ok'), slow: count('slow'), failing: count('failing'), backedOff: count('backed off'), stopped: count('stopped'), waiting: count('waiting'), notAsked: count('not asked') },
    };
  }

  /** Everything the top bar and the map need. */
  overview(): Record<string, unknown> {
    const since = this.now() - 60_000;
    const perMin = this.store.accessTotals(since - 60_000).filter((t) => t.minute === Math.floor(since / 60_000));
    return {
      source: this.source, paused: this.paused, pausedBy: this.pausedBy, pausedAt: this.pausedAt, startedAt: this.startedAt, now: this.now(),
      // Set when the Core paused collection by itself, or when a pause could not be saved for the next start.
      fault: this.fault, pauseSaved: this.pauseSaved,
      sites: SITES.map((s) => this.siteSummary(s)),
      lastMinute: Object.fromEntries(SITES.map((s) => { const t = perMin.find((x) => x.site === s); return [s, { sent: t?.sent ?? 0, failed: t?.failed ?? 0, refused: t?.refused ?? 0 }]; })),
      master: this.master(),
      pulses: this.pulses(this.now()), display: this.display(),
    };
  }

  /** The desk's own fills of the last minute, for the map: who, which side, how many, where. No price. */
  private pulses(at: number): { id: string; site: Site; seat: SeatGroup | null; side: string; qty: number; venue: string | null; ts: number }[] {
    const live = at >= this.now() - 1000;
    const rows = live
      ? SITES.flatMap((site) => this.model[site].recentFills.filter((f) => f.ts > at - PULSE_MS && f.ts <= at + FUTURE_MS).map((f) => ({ site, f })))
      : this.store.fills({ beforeTs: at + 1, limit: 200 }).filter((r) => r.ts > at - PULSE_MS && isSite(r.site)).map((r) => ({ site: r.site as Site, f: r.fill as Fill }));
    return rows.slice(-120).map(({ site, f }) => ({ id: String(f.id).slice(0, 80), site, seat: isSeatGroup(f.seat) ? f.seat : null, side: f.side === 'BUY' || f.side === 'SELL' ? f.side : '?', qty: Number.isFinite(f.qty) ? f.qty : 0, venue: nameOk(f.venue) ? f.venue : null, ts: f.ts }));
  }

  /** How the map moves: a person's choice, kept in the database. */
  display(): Display {
    try {
      const v = JSON.parse(this.store.setting('display') ?? 'null') as Partial<Display> | null;
      if (v && typeof v.motion === 'boolean' && FPS_CHOICES.includes(v.fps as number) && (v.density === 'low' || v.density === 'normal' || v.density === 'high')) return { motion: v.motion, fps: v.fps as number, density: v.density };
    } catch { /* not a setting this version wrote */ }
    return DISPLAY_DEFAULT;
  }

  setDisplay(input: unknown): Display {
    const v = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
    if (typeof v['motion'] !== 'boolean' || !FPS_CHOICES.includes(v['fps'] as number) || (v['density'] !== 'low' && v['density'] !== 'normal' && v['density'] !== 'high')) throw new ViewError('not a display setting');
    const d: Display = { motion: v['motion'], fps: v['fps'] as number, density: v['density'] };
    if (!this.store.setSetting('display', JSON.stringify(d))) throw new ViewError('the setting could not be saved');
    return d;
  }

  /** The commit master pointed at when the local MarketMaking clone was last fetched. A file read; git is not run. */
  private master(): { sha: string; asOf: number } | null {
    const dir = this.o.marketMakingClone;
    if (!dir) return null;
    for (const [file, re] of [[join(dir, '.git', 'refs', 'remotes', 'origin', 'master'), /^([0-9a-f]{40})\s*$/], [join(dir, '.git', 'packed-refs'), /^([0-9a-f]{40}) refs\/remotes\/origin\/master$/m]] as const) {
      try {
        const st = statSync(file);
        if (!st.isFile() || st.size > 8_000_000) continue;
        const m = re.exec(readFileSync(file, 'utf8'));
        if (m) return { sha: m[1] as string, asOf: st.mtimeMs };
      } catch { /* not there */ }
    }
    return null;
  }

  siteDetail(site: unknown): Record<string, unknown> {
    if (!isSite(site)) throw new ViewError('unknown site');
    const m = this.model[site]; const t = this.now();
    return {
      ...this.siteSummary(site), now: t, master: this.master(),
      services: HEALTH_SERVICES.map((s) => ({
        service: s, label: SERVICES[s].label, state: m.health[s] ? String(m.health[s]?.state) : 'not read', ms: m.health[s]?.ms ?? null, at: m.health[s]?.at ?? null, stale: this.stamp({ at: m.health[s]?.at ?? null }, 'health').stale, checks: m.health[s]?.checks ?? {},
        build: m.builds[s]?.value ?? null, latency: this.store.metricSeries(site, `health.${s}.ms`, t - 3_600_000, 120),
      })),
      processes: m.engineProcs.value?.processes ?? [],
      engineState: m.engine.value, engineStateStamp: this.stamp(m.engine, 'metrics'),
      sentinelState: m.sentinel.value, sentinelStamp: this.stamp(m.sentinel, 'slow'), conduit: m.conduit.value, conduitStamp: this.stamp(m.conduit, 'metrics'), deadmanState: m.deadman.value, deadmanStamp: this.stamp(m.deadman, 'health'),
      dealerweb: m.dealerweb.value ?? (m.dealerweb.error ? { enabled: null, state: m.dealerweb.error, mdLoggedOn: null, siLoggedOn: null, lastError: null } : null), eco: m.eco.value,
      dealerwebStamp: this.stamp(m.dealerweb, 'slow'), ecoStamp: this.stamp(m.eco, 'slow'), pinsStamp: this.stamp(m.pins, 'slow'),
      pins: m.pins.value, unhedgedStamp: this.stamp(m.unhedged, 'slow'), unhedgedLots: (m.unhedged.value ?? []).slice(0, 200).map((u) => ({ ...u, symbol: u.instrumentId === null ? null : this.symbol(site, u.instrumentId) })),
      linkSeries: this.store.linkSeries(site, t - 6 * 3_600_000, 240),
      tasks: this.collector?.tasks(site) ?? [],
    };
  }

  seats(): Record<string, unknown> {
    return { now: this.now(), paused: this.paused, source: this.source, seats: SITES.flatMap((s) => this.seatsOf(s)), sites: SITES.map((s) => ({ site: s, verdict: this.verdict(s), unlabeledWindows: this.model[s].conduit.value?.bySeat['unlabeled'] ?? null, windows: this.model[s].conduit.value?.sessions ?? null, windowsStamp: this.stamp(this.model[s].conduit, 'metrics'), deadman: this.model[s].deadman.value, deadmanStamp: this.stamp(this.model[s].deadman, 'health') })) };
  }

  positions(site: unknown, book: unknown): Record<string, unknown> {
    if (!isSite(site)) throw new ViewError('unknown site');
    if (book !== 'physical' && !isSeatGroup(book)) throw new ViewError('unknown book');
    const m = this.model[site];
    const rows = (m.positions.value ?? []).filter((p) => (book === 'physical' || p.seat === book) && (hasNet(p) || p.total !== 0))
      .map((p) => ({ ...p, symbol: this.symbol(site, p.instrumentId), feedStale: m.instruments.value?.get(p.instrumentId)?.stale ?? null }))
      .sort((a, b) => Math.abs(b.total) - Math.abs(a.total));
    return {
      site, book, now: this.now(), stamp: this.stamp(m.positions, 'normal'), error: m.positions.error, rows,
      totals: pnlOf(rows), staleMarks: rows.filter((p) => p.markStale).length,
      books: ['physical', ...SEAT_GROUPS.filter((g) => (m.positions.value ?? []).some((p) => p.seat === g))],
      unhedged: m.unhedged.value === null ? null : m.unhedged.value.length, unhedgedStamp: this.stamp(m.unhedged, 'slow'),
    };
  }

  pnl(): Record<string, unknown> {
    const t = this.now();
    return {
      now: t,
      sites: SITES.map((site) => {
        const m = this.model[site];
        const bySeat = SEAT_GROUPS.map((g) => { const mine = (m.positions.value ?? []).filter((p) => p.seat === g); return { group: g, label: SEAT_LABEL[g], positions: mine.length, ...pnlOf(mine) }; }).filter((s) => s.positions > 0);
        return { site, verdict: this.verdict(site), pnl: m.pnl.value, stamp: this.stamp(m.pnl, 'normal'), error: m.pnl.error, bySeat, series: this.store.metricSeries(site, 'pnl.total', t - 12 * 3_600_000, 240) };
      }),
    };
  }

  fills(q: { site?: unknown; seat?: unknown; strategy?: unknown; beforeTs?: unknown; beforeId?: unknown; limit?: unknown }, asOf?: number): Record<string, unknown> {
    if (q.site !== undefined && !isSite(q.site)) throw new ViewError('unknown site');
    if (q.seat !== undefined && !isSeatGroup(q.seat)) throw new ViewError('unknown seat');
    if (q.strategy !== undefined && (typeof q.strategy !== 'string' || !/^[\w.:-]{1,40}$/.test(q.strategy))) throw new ViewError('bad strategy');
    if (q.beforeTs !== undefined && (typeof q.beforeTs !== 'number' || !Number.isFinite(q.beforeTs))) throw new ViewError('bad time');
    if (q.beforeId !== undefined && (typeof q.beforeId !== 'string' || !/^[\w.:-]{1,80}$/.test(q.beforeId) || q.beforeTs === undefined)) throw new ViewError('bad fill id');
    const limit = typeof q.limit === 'number' && Number.isInteger(q.limit) ? Math.min(500, Math.max(1, q.limit)) : 200;
    // The filters run in the database, and one row more than asked is fetched to know whether there are older ones.
    const rows = this.store.fills({
      ...(q.site !== undefined ? { site: q.site } : {}), ...(q.seat !== undefined ? { seat: q.seat } : {}), ...(q.strategy !== undefined ? { strategy: q.strategy } : {}),
      ...(q.beforeTs !== undefined ? { beforeTs: q.beforeTs } : {}), ...(q.beforeId !== undefined ? { beforeId: q.beforeId } : {}), limit: limit + 1,
    }).map((r) => ({ site: r.site as Site, ...(r.fill as Fill) }));
    const strategies = this.store.fillStrategies((asOf ?? this.now()) - 7 * 86_400_000, q.site, asOf);
    return {
      now: this.now(), rows: rows.slice(0, limit).map((f) => ({ ...f, symbol: this.symbol(f.site, f.instrumentId) })), more: rows.length > limit, strategies,
      sites: SITES.map((s) => ({ site: s, sessionDate: this.model[s].fills.value?.sessionDate ?? null, total: this.model[s].fills.value?.total ?? null, stamp: this.fillsStamp(s), error: this.model[s].fills.error })),
    };
  }

  access(f: AccessFilter, asOf?: number): Record<string, unknown> {
    if (f.site !== undefined && !isSite(f.site)) throw new ViewError('unknown site');
    const t = asOf ?? this.now();
    return { now: t, rows: this.store.access(asOf === undefined ? f : { ...f, untilTs: asOf }), totals: this.store.accessTotals(t - 3_600_000, asOf), routes: this.store.accessByRoute(t - 3_600_000, asOf) };
  }

  // ---------------------------------------------------------------- views of what the read-only login reads

  private site(site: unknown): Site {
    if (!isSite(site)) throw new ViewError('unknown site');
    return site;
  }

  /** Where the login stands at every site. Never a password and never a token. */
  logins(): Record<string, unknown> {
    return { now: this.now(), source: this.source, sites: SITES.map((s) => ({ site: s, verdict: this.verdict(s), ...this.loginOf(s) })) };
  }

  /** Each seat's own book, the net of every book per instrument, and the desk-wide checks: credit line, position check, forwards, OTC deals. */
  books(siteIn: unknown): Record<string, unknown> {
    const site = this.site(siteIn); const t = this.trading[site];
    const seats = SEAT_GROUPS.filter((g) => this.aliveSeats(site).has(g) || t.books[g].value !== null).map((g) => {
      const b = t.books[g];
      const rows = (b.value?.positions ?? []).filter((p) => hasNet(p) || p.total !== 0).map((p) => ({ ...p, symbol: this.symbol(site, p.instrumentId) })).sort((a, c) => Math.abs(c.total) - Math.abs(a.total));
      return { group: g, label: SEAT_LABEL[g], stamp: this.stamp(b, 'health'), error: b.error, pnl: b.value?.pnl ?? null, open: rows.filter(hasNet).length, staleMarks: rows.filter((p) => p.markStale).length, rows: rows.slice(0, 300) };
    });
    const bd = this.part(t.breakdown, 'slow');
    const nz = (n: { futures: number; etf: number; revcon: number } | undefined): boolean => n !== undefined && (n.futures !== 0 || n.etf !== 0 || n.revcon !== 0);
    const fw = this.part(t.forward, 'slow');
    return {
      site, now: this.now(), login: this.loginOf(site), seats,
      breakdown: { stamp: bd.stamp, error: bd.error, drift: (bd.value ?? []).filter((r) => r.drift).length, rows: (bd.value ?? []).filter((r) => r.drift || nz(r.physical) || Object.values(r.books).some(nz)).slice(0, 500) },
      credit: this.part(t.credit, 'slow', 61_000), posCheck: this.part(t.posCheck, 'slow', 61_000),
      forward: { stamp: fw.stamp, error: fw.error, gateMode: fw.value?.gateMode ?? null, rows: (fw.value?.rows ?? []).map((r) => ({ ...r, entries: r.entries.filter((e) => e.status === 'OPEN').slice(0, 50) })).filter((r) => (r.openEntries ?? 0) > 0 || (r.lots ?? 0) !== 0).slice(0, 200) },
      otc: { ...this.part(t.otc, 'slow'), value: (t.otc.value ?? []).slice(0, 200) },
    };
  }

  /** Hunters: the engine's state per instrument beside the thresholds the desk set, the automatic thresholds, and the hunts executed. */
  hunters(siteIn: unknown): Record<string, unknown> {
    const site = this.site(siteIn); const t = this.trading[site];
    const cards = t.quoters.value ?? [];
    const h = this.part(t.hunter, 'health');
    // A row for every card that has a hunter configured, as the operators' panel lists them, with the engine's frame over
    // it where the engine sent one. A card with no frame yet says so (`frame: false`): its counts are not zero, they are not told.
    const frames = h.value ?? []; const seen = new Set(frames.map((r) => r.instrumentId));
    const blank = { armed: false, engineArmed: null, orderAmount: null, stackMax: null, sellStackMax: null, usedBuy: null, usedSell: null, availBuy: null, availSell: null, uncoveredNow: null, uncoveredTotal: null, misses: null, halted: false, haltReason: null, profitValid: null, at: null };
    const rows = [
      ...frames.map((r) => { const card = cards.find((c) => c.instrumentId === r.instrumentId); return { ...r, frame: true, enabled: card?.enabled ?? null, symbol: this.symbol(site, r.instrumentId), seat: this.ownerOf(site, r.instrumentId, card?.id ?? null), set: card?.hunter ?? null }; }),
      ...(h.value === null ? [] : cards.filter((c) => c.hunter !== null && c.instrumentId !== null && !seen.has(c.instrumentId)).map((c) => ({ ...blank, instrumentId: c.instrumentId as number, frame: false, enabled: c.enabled, symbol: this.symbol(site, c.instrumentId as number), seat: this.ownerOf(site, c.instrumentId, c.id), set: c.hunter }))),
    ].sort((a, b) => Number(b.armed || b.set?.armed === true) - Number(a.armed || a.set?.armed === true) || a.symbol.localeCompare(b.symbol));
    const auto = this.part(t.hunterAuto, 'slow');
    return {
      site, now: this.now(), login: this.loginOf(site),
      hunter: { stamp: h.stamp, error: h.error, rows, armed: rows.filter((r) => r.armed).length, halted: rows.filter((r) => r.halted).length, uncovered: rows.reduce((a, r) => a + (r.uncoveredNow ?? 0), 0), noFrame: rows.filter((r) => !r.frame).length },
      auto: { stamp: auto.stamp, error: auto.error, enabled: auto.value?.enabled ?? null, studyDate: auto.value?.studyDate ?? null, rows: (auto.value?.rows ?? []).map((r) => ({ ...r, seat: this.ownerOf(site, null, r.quoter) })) },
      hedgeAuto: this.part(t.hedgeAuto, 'health'),
      hunts: { stamp: this.stamp(t.hunts, 'slow'), error: t.hunts.error, database: this.db?.state(site) ?? 'no password', rows: this.store.events({ site, kind: 'hunt', limit: 60 }).map((r) => r.event) },
      series: this.store.metricSeries(site, 'hunters.armed', this.now() - 12 * 3_600_000, 240),
    };
  }

  rolls(siteIn: unknown): Record<string, unknown> {
    const site = this.site(siteIn); const t = this.trading[site];
    const pairs = this.part(t.rollPairs, 'slow');
    return {
      site, now: this.now(), login: this.loginOf(site),
      pairs: { stamp: pairs.stamp, error: pairs.error, rows: (pairs.value ?? []).map((p) => ({ ...p, roll: p.rollId === null ? null : this.symbol(site, p.rollId), near: p.nearId === null ? null : this.symbol(site, p.nearId), far: p.farId === null ? null : this.symbol(site, p.farId), etf: p.etfId === null ? null : this.symbol(site, p.etfId), pending: p.version !== null && p.appliedVersion !== null && p.version !== p.appliedVersion })) },
      checks: this.part(t.rollChecks, 'slow'), hunter: this.rollHunterRows(site), hedge: this.part(t.rollHedge, 'slow'),
    };
  }

  /** The roll hunter as the operators' panel lists it: a row per card with a roll hunter configured, the engine's frame over it, what the desk set beside it. */
  private rollHunterRows(site: Site): Record<string, unknown> {
    const t = this.trading[site]; const p = this.part(t.rollHunter, 'health');
    if (p.value === null) return p;
    const cards = (t.quoters.value ?? []).filter((c) => c.rollHunter !== null);
    const cardOf = (id: number | null, symbol: string): (typeof cards)[number] | undefined => cards.find((c) => (id !== null && c.instrumentId === id) || c.id === symbol);
    const seen = new Set<string>();
    const rows = p.value.map((r) => { const c = cardOf(r.instrumentId, r.symbol); if (c) seen.add(c.id); return { ...r, frame: true, seat: this.ownerOf(site, r.instrumentId, c?.id ?? r.symbol), set: c?.rollHunter ?? null, pairId: c?.roll?.pairId ?? null, savedVersion: c?.versionId ?? null }; });
    const rest = cards.filter((c) => !seen.has(c.id)).map((c) => ({ symbol: c.instrumentId === null ? c.id : this.symbol(site, c.instrumentId), instrumentId: c.instrumentId, state: null, ratesValid: null, twoSided: null, stale: null, buyAvail: null, sellAvail: null, buyCap: null, sellCap: null, appliedVersion: null, ownAtTouch: null, unbound: null, at: null, frame: false, seat: this.ownerOf(site, c.instrumentId, c.id), set: c.rollHunter, pairId: c.roll?.pairId ?? null, savedVersion: c.versionId }));
    return { ...p, value: [...rows, ...rest] };
  }

  volbot(siteIn: unknown): Record<string, unknown> {
    const site = this.site(siteIn); const t = this.trading[site];
    const v = this.part(t.volbot, 'health'); const a = this.part(t.autoCenter, 'health');
    // As above: a row per card with VolBot configured, the engine's frame over it.
    const vcards = (t.quoters.value ?? []).filter((c) => c.volbot !== null);
    const vseen = new Set<string>();
    const vrows = (v.value ?? []).map((r) => { const c = vcards.find((x) => (r.instrumentId !== null && x.instrumentId === r.instrumentId) || x.id === r.symbol); if (c) vseen.add(c.id); return { ...r, frame: true, seat: this.ownerOf(site, r.instrumentId, r.symbol), set: c?.volbot ?? null, savedVersion: c?.versionId ?? null }; });
    const vrest = v.value === null ? [] : vcards.filter((c) => !vseen.has(c.id)).map((c) => ({ symbol: c.instrumentId === null ? c.id : this.symbol(site, c.instrumentId), instrumentId: c.instrumentId, state: null, active: null, netPosition: null, totalVolume: null, sessionVolume: null, iterations: null, timeouts: null, participation: null, restingSide: null, restingQty: null, killSwitch: null, sessionLimit: null, hasOrphan: null, degradedTape: null, lastAbort: null, at: null, ladderMode: null, startingSideMode: null, flags: [], orphanRemaining: null, cancelAttempts: null, configVersion: null, applied: null, frame: false, seat: this.ownerOf(site, c.instrumentId, c.id), set: c.volbot, savedVersion: c.versionId }));
    return {
      site, now: this.now(), login: this.loginOf(site),
      volbot: { stamp: v.stamp, error: v.error, rows: [...vrows, ...vrest] },
      autoCenter: { stamp: a.stamp, error: a.error, rows: (a.value ?? []).map((r) => ({ ...r, seat: this.ownerOf(site, r.instrumentId, r.symbol) })) },
      regulation: this.part(t.regulation, 'health'),
    };
  }

  /** Reference data: the quoter cards as configured, the instrument table, carry and its checks, MA-INT, the stock guards, the blackout calendar. */
  reference(siteIn: unknown): Record<string, unknown> {
    const site = this.site(siteIn); const t = this.trading[site];
    const q = this.part(t.quoters, 'health'); const c = this.part(t.catalogue, 'slow');
    const g = t.seatGroups.value;
    return {
      site, now: this.now(), login: this.loginOf(site),
      quoters: { stamp: q.stamp, error: q.error, enabled: (q.value ?? []).filter((x) => x.enabled).length, pending: (q.value ?? []).filter((x) => x.pushStatus !== null && x.pushStatus !== 'ACKNOWLEDGED').length, rows: (q.value ?? []).map((x) => ({ ...x, seat: this.ownerOf(site, x.instrumentId, x.id) })) },
      catalogue: { stamp: c.stamp, error: c.error, count: c.value?.length ?? null, rows: (c.value ?? []).slice(0, 1500) },
      seatGroups: { stamp: this.stamp(t.seatGroups, 'slow'), error: t.seatGroups.error, instruments: g ? Object.keys(g.byId).length : null, shared: g?.shared ?? null, bySeat: g ? SEAT_GROUPS.map((s) => ({ group: s, instruments: Object.values(g.byId).filter((x) => x === s).length })) : [] },
      carry: this.part(t.carry, 'slow'), carryChecks: this.part(t.carryChecks, 'slow'), carryDaily: this.part(t.carryDaily, 'slow', 300_000),
      maInt: this.part(t.maInt, 'slow'), stockGuards: this.part(t.stockGuards, 'slow'), calendar: this.part(t.calendar, 'slow'), blackout: this.part(t.blackout, 'health'), trader: this.part(t.trader, 'health'),
    };
  }

  /** One stream of events from every site: operator messages, executed hunts, configuration versions. From the local database. */
  timeline(q: { site?: unknown; kind?: unknown; seat?: unknown; severity?: unknown; beforeTs?: unknown; beforeId?: unknown; beforeSite?: unknown; beforeKind?: unknown; limit?: unknown; hours?: unknown }, asOf?: number): Record<string, unknown> {
    if (q.site !== undefined && !isSite(q.site)) throw new ViewError('unknown site');
    if (q.kind !== undefined && q.kind !== 'message' && q.kind !== 'hunt' && q.kind !== 'config') throw new ViewError('unknown kind of event');
    if (q.seat !== undefined && !isSeatGroup(q.seat)) throw new ViewError('unknown seat');
    if (q.severity !== undefined && (typeof q.severity !== 'string' || !/^[A-Z]{3,10}$/.test(q.severity))) throw new ViewError('bad severity');
    if (q.beforeTs !== undefined && (typeof q.beforeTs !== 'number' || !Number.isFinite(q.beforeTs))) throw new ViewError('bad time');
    if (q.beforeId !== undefined && (typeof q.beforeId !== 'string' || !/^[\w.:-]{1,80}$/.test(q.beforeId) || q.beforeTs === undefined)) throw new ViewError('bad event id');
    // The place of the last event of the page before is its time, site, kind and id together: all of them, or the time alone.
    if ((q.beforeId !== undefined) !== (q.beforeSite !== undefined) || (q.beforeId !== undefined) !== (q.beforeKind !== undefined)) throw new ViewError('bad event id');
    if (q.beforeSite !== undefined && !isSite(q.beforeSite)) throw new ViewError('bad event id');
    if (q.beforeKind !== undefined && q.beforeKind !== 'message' && q.beforeKind !== 'hunt' && q.beforeKind !== 'config') throw new ViewError('bad event id');
    const limit = typeof q.limit === 'number' && Number.isInteger(q.limit) ? Math.min(500, Math.max(1, q.limit)) : 200;
    const hours = typeof q.hours === 'number' && Number.isInteger(q.hours) ? Math.min(24 * 90, Math.max(1, q.hours)) : 24;
    const t = asOf ?? this.now();
    const rows = this.store.events({
      ...(q.site !== undefined ? { site: q.site } : {}), ...(q.kind !== undefined ? { kind: q.kind } : {}), ...(q.seat !== undefined ? { seat: q.seat } : {}), ...(q.severity !== undefined ? { severity: q.severity } : {}),
      ...(q.beforeTs !== undefined ? { beforeTs: q.beforeTs } : asOf !== undefined ? { beforeTs: asOf + 1 } : {}), ...(q.beforeId !== undefined ? { beforeId: q.beforeId, beforeSite: q.beforeSite as string, beforeKind: q.beforeKind as string } : {}), sinceTs: t - hours * 3_600_000, limit: limit + 1,
    }).map((r) => ({ site: r.site as Site, ...(r.event as TimelineEvent) }));
    return {
      now: t, hours, rows: rows.slice(0, limit), more: rows.length > limit, counts: this.store.eventCounts(t - hours * 3_600_000, q.site, asOf),
      sites: SITES.map((s) => { const tr = this.trading[s]; return { site: s, verdict: this.verdict(s), login: this.loginOf(s), messages: { stamp: this.stampEvery(tr.messages, 'health', 20_000), error: tr.messages.error }, hunts: { stamp: this.stamp(tr.hunts, 'slow'), error: tr.hunts.error }, configs: { stamp: this.stamp(tr.configs, 'slow'), error: tr.configs.error } }; }),
    };
  }

  // ---------------------------------------------------------------- the time scrubber: what the views said

  /** Our own resting size per instrument, at the top of each side. It is what the quote heat-map is drawn from. No market data. */
  resting(siteIn: unknown): Record<string, unknown> {
    const site = this.site(siteIn); const m = this.model[site]; const seatOf = this.seatOf(site);
    const rows = (m.working.value?.rows ?? []).filter((r) => r.orders > 0).map((r) => ({ id: r.instrumentId, symbol: this.symbol(site, r.instrumentId), seat: seatOf.get(r.instrumentId) ?? null, size: Math.max(0, r.bidQty ?? 0) + Math.max(0, r.askQty ?? 0), sides: (r.bidQty !== null ? 1 : 0) + (r.askQty !== null ? 1 : 0),
      // Each side by itself, for the quote ribbon: our own quantity, or null when we rest nothing on that side. Never a price.
      bidQty: r.bidQty === null ? null : Math.max(0, r.bidQty), askQty: r.askQty === null ? null : Math.max(0, r.askQty) }))
      .sort((a, b) => a.id - b.id);
    return { site, now: this.now(), stamp: this.workingStamp(site), error: m.working.error, rows: rows.slice(0, RESTING_KEPT), leftOut: Math.max(0, rows.length - RESTING_KEPT) };
  }

  /** Every view that is written down, by the name it is kept under. */
  private snapViews(): [name: string, make: () => unknown][] {
    const out: [string, () => unknown][] = [['overview', () => this.overview()], ['seats', () => this.seats()], ['pnl', () => this.pnl()]];
    for (const site of SITES) {
      out.push([`site:${site}`, () => this.siteDetail(site)], [`positions:${site}`, () => this.positions(site, 'physical')], [`books:${site}`, () => this.books(site)],
        // The hunts of a moment are read from the events table when it is shown again.
        [`hunters:${site}`, () => { const h = this.hunters(site); return { ...h, hunts: { ...(h['hunts'] as Record<string, unknown>), rows: [] } }; }],
        [`rolls:${site}`, () => this.rolls(site)], [`volbot:${site}`, () => this.volbot(site)], [`reference:${site}`, () => this.reference(site)], [`resting:${site}`, () => this.resting(site)]);
    }
    return out;
  }

  /**
   * Writes down what every view says now, as the changes since the time before. Called every SNAP_EVERY_MS while the
   * Core has a source. It reads nothing from the estate: the views are made from what was already read.
   */
  snapshot(): void {
    if (!this.collector || this.stopped) return;
    const t = this.now();
    // A clock that went back, in this run or since an earlier one: a row with an earlier time would be applied before the ones already written.
    if (this.snapTs === 0) this.snapTs = Math.max(0, ...this.store.snapRuns(t - RETENTION.snapshotMs - SNAPSHOT_KEY_MS).map((r) => r.to));
    if (t <= this.snapTs) return;
    // A stretch without a look inside one run (writes that failed, a frozen machine, a clock set forward) is a gap like
    // the one between two runs: the looks after it are a new stretch, and begin with whole copies.
    if (this.snapRun === null || (this.snapLooked !== 0 && t - this.snapLooked > LOOK_GRACE_MS)) { this.snapRun = t; this.snapLast.clear(); }
    for (const [name, make] of this.snapViews()) {
      let kept: Json;
      try { kept = compact(make(), SNAP_DROP); } catch { continue; }
      const last = this.snapLast.get(name);
      const ops = last ? diff(last.kept, kept) : null;
      if (ops !== null && ops.length === 0 && last && t - last.keyTs < SNAPSHOT_KEY_MS) continue;
      const changes = ops === null ? null : JSON.stringify(ops);
      const whole = !last || changes === null || t - last.keyTs >= SNAPSHOT_KEY_MS || last.n >= SNAP_MAX_CHANGES || changes.length > 100_000;
      if (!this.store.snapKeep(name, t, whole, whole ? JSON.stringify(kept) : changes)) return;
      this.snapLast.set(name, whole || !last ? { kept, keyTs: t, n: 0 } : { kept, keyTs: last.keyTs, n: last.n + 1 });
    }
    if (this.store.snapBeat(this.snapRun, t)) { this.snapTs = t; this.snapLooked = t; }
    this.rebuiltCache.clear();
  }

  /** What a view said at a moment, as it was kept; null when nothing that old or that recent is kept. */
  private rebuilt(name: string, at: number): { view: Json; ts: number } | null {
    const key = `${name}@${at}`;
    const hit = this.rebuiltCache.get(key);
    if (hit !== undefined) return hit;
    let out: { view: Json; ts: number } | null = null;
    try {
      const rows = this.store.snapAt(name, at);
      const from = rows.map((r) => r.whole).lastIndexOf(true);
      if (from >= 0) {
        let v = JSON.parse((rows[from] as { json: string }).json) as Json;
        for (const r of rows.slice(from + 1)) { const ops: unknown = JSON.parse(r.json); if (!isOps(ops)) throw new Error('not a list of changes'); v = applyTo(v, ops); }
        out = { view: v, ts: (rows[rows.length - 1] as { ts: number }).ts };
      }
    } catch { out = null; /* a row that cannot be read: that moment is not shown, rather than shown wrong */ }
    if (this.rebuiltCache.size > 64) this.rebuiltCache.clear();
    this.rebuiltCache.set(key, out);
    return out;
  }

  /** Whether the application was looking at a moment, and the last time it looked at or before it. */
  private lookedAt(at: number): { covered: boolean; beat: number | null } {
    const runs = this.store.snapRuns(at - RETENTION.snapshotMs - SNAPSHOT_KEY_MS).filter((r) => r.from <= at);
    const run = runs[runs.length - 1];
    if (!run) return { covered: false, beat: null };
    return { covered: at <= run.to + LOOK_GRACE_MS, beat: Math.min(at, run.to) };
  }

  /** A moment the scrubber may name, for a view that keeps its own history (the incidents): checked like any other. */
  momentOf(atIn: unknown): number { return this.moment(atIn); }

  private moment(atIn: unknown): number {
    const t = this.now();
    if (typeof atIn !== 'number' || !Number.isInteger(atIn) || atIn > t + FUTURE_MS || atIn < t - RETENTION.snapshotMs) throw new ViewError('that moment is not kept: the scrubber goes back seven days');
    return Math.min(atIn, t);
  }

  /** What the scrubber can go to: the stretches of time the application was looking in, within the last seven days. */
  history(): Record<string, unknown> {
    // Seven days, or less: when the database reached its cap the oldest history went first, and what is gone is not offered.
    const t = this.now(); const from = Math.max(t - RETENTION.snapshotMs, this.store.snapOldest() ?? t);
    return { now: t, from, every: SNAP_EVERY_MS, keptMs: RETENTION.snapshotMs, source: this.source, runs: this.store.snapRuns(from).filter((r) => r.to >= from).map((r) => ({ from: Math.max(from, r.from), to: r.to })).slice(-500) };
  }

  /**
   * A view as it was at a moment. It is made from what was written down then and from the tables of history,
   * and never from the model of now. Every reading on it carries the time of then; when the application was not
   * running at that moment, every reading is marked old. `replay` on the answer says which it is.
   */
  replay(name: string, q: Record<string, unknown>, atIn: unknown): Record<string, unknown> {
    const at = this.moment(atIn);
    const look = this.lookedAt(at);
    const note = (kept: number | null): Record<string, unknown> => ({ at, covered: look.covered, lookedAt: look.beat, keptAt: kept });
    const kept = (view: string): Record<string, unknown> => {
      const r = this.rebuilt(view, at);
      if (r === null || look.beat === null) throw new ViewError('nothing is kept for that moment');
      // The states of a view (a verdict, a link, a count) are not readings with a time of their own: for a moment nobody
      // was looking they cannot be marked old one by one, so the view is not shown at all. The scrubber says where the last look was.
      if (!look.covered) throw new ViewError('the application was not looking at that moment');
      const v = expand(r.view, look.beat, look.covered) as Record<string, unknown>;
      return { ...v, now: at, replay: note(r.ts) };
    };
    // A list at a moment ends there, whatever place in it the caller names.
    const until = (f: Record<string, unknown>): Record<string, unknown> => (typeof f['beforeTs'] === 'number' && f['beforeTs'] <= at + 1 ? f
      : Object.fromEntries([...Object.entries(f).filter(([k]) => !k.startsWith('before')), ['beforeTs', at + 1]]));
    switch (name) {
      case 'overview': return { ...kept('overview'), pulses: this.pulses(at), display: this.display() };
      case 'seats': return kept('seats');
      case 'pnl': { const v = kept('pnl'); return { ...v, sites: (v['sites'] as Record<string, unknown>[]).map((s) => ({ ...s, series: this.store.metricSeries(String(s['site']), 'pnl.total', at - 12 * 3_600_000, 240, at) })) }; }
      case 'site': {
        const site = this.site(q['site']); const v = kept(`site:${site}`);
        return { ...v, tasks: [], linkSeries: this.store.linkSeries(site, at - 6 * 3_600_000, 240, at),
          services: (v['services'] as Record<string, unknown>[]).map((x) => ({ ...x, latency: this.store.metricSeries(site, `health.${String(x['service'])}.ms`, at - 3_600_000, 120, at) })) };
      }
      case 'positions': {
        const site = this.site(q['site']); const book = q['book'] ?? 'physical';
        if (book !== 'physical' && !isSeatGroup(book)) throw new ViewError('unknown book');
        const v = kept(`positions:${site}`);
        if (book === 'physical') return v;
        const rows = (v['rows'] as (Position & { markStale?: boolean })[]).filter((p) => p.seat === book);
        return { ...v, book, rows, totals: pnlOf(rows), staleMarks: rows.filter((p) => p.markStale).length };
      }
      case 'books': return kept(`books:${this.site(q['site'])}`);
      case 'hunters': {
        const site = this.site(q['site']); const v = kept(`hunters:${site}`);
        return { ...v, hunts: { ...(v['hunts'] as Record<string, unknown>), rows: this.store.events({ site, kind: 'hunt', beforeTs: at + 1, limit: 60 }).map((r) => r.event) }, series: this.store.metricSeries(site, 'hunters.armed', at - 12 * 3_600_000, 240, at) };
      }
      case 'rolls': return kept(`rolls:${this.site(q['site'])}`);
      case 'volbot': return kept(`volbot:${this.site(q['site'])}`);
      case 'reference': return kept(`reference:${this.site(q['site'])}`);
      // These three are lists from their own tables: at a moment they end there. What they say of "now" (how fresh the read was) is not kept.
      case 'fills': { const v = this.fills(until(q), at); return { ...v, now: at, replay: note(null), sites: SITES.map((s) => ({ site: s, sessionDate: null, total: null, error: null, stamp: { at: null, stale: true } })) }; }
      // The state of a site and of its login beside the list are those of now: they are not given for another moment.
      case 'timeline': return { ...this.timeline(until(q), at), replay: note(null), sites: [] };
      case 'access': return { ...this.access(q, at), replay: note(null) };
      default: throw new ViewError('this view has no history');
    }
  }

  /**
   * The quote heat-map: our own resting size per instrument over the last minutes before a moment (or before now),
   * one column every 30 seconds, from what was written down. A cell is null where the orders were not read on time
   * or the application was not looking. No market data: sizes are the desk's own orders.
   */
  heat(siteIn: unknown, atIn?: unknown, minutesIn?: unknown): Record<string, unknown> {
    const site = this.site(siteIn);
    const to = atIn === undefined ? this.now() : this.moment(atIn);
    const minutes = typeof minutesIn === 'number' && Number.isInteger(minutesIn) ? Math.min(120, Math.max(5, minutesIn)) : 30;
    const from = to - minutes * 60_000;
    const { columns, states, cut } = this.restingOver(site, from, to, HEAT_STEP_MS);
    const cells = new Map<number, { symbol: string; seat: string | null; sizes: (number | null)[]; max: number }>();
    const read = states.map((st) => st !== null);
    states.forEach((st, ci) => {
      for (const x of st ?? []) {
        if (typeof x.id !== 'number' || typeof x.size !== 'number') continue;
        let cell = cells.get(x.id);
        if (!cell) { cell = { symbol: typeof x.symbol === 'string' ? x.symbol : `#${x.id}`, seat: typeof x.seat === 'string' ? x.seat : null, sizes: columns.map(() => null), max: 0 }; cells.set(x.id, cell); }
        cell.sizes[ci] = x.size; cell.max = Math.max(cell.max, x.size);
      }
    });
    // An instrument with nothing resting in a column that was read rests nothing there: that is a zero, not a gap.
    const all = [...cells.entries()].map(([id, c]) => ({ id, symbol: c.symbol, seat: c.seat, max: c.max, sizes: c.sizes.map((v, i) => (read[i] ? v ?? (cut.has(i) ? null : 0) : null)) })).sort((a, b) => b.max - a.max);
    return { site, now: this.now(), from, to, stepMs: HEAT_STEP_MS, columns, read, rows: all.slice(0, 60), leftOut: Math.max(0, all.length - 60), ...(atIn === undefined ? {} : { replay: { at: to, ...this.lookedAt(to) } }) };
  }

  /**
   * What the resting orders of a site were, column by column over a window, from what was written down. A column is null
   * where the orders were not read on time or the application was not looking; `cut` names the columns in which more
   * instruments rested orders than were written down. It reads the history only (H1, H2).
   */
  private restingOver(site: Site, from: number, to: number, stepMs: number): { columns: number[]; states: ({ id?: unknown; symbol?: unknown; seat?: unknown; size?: unknown; bidQty?: unknown; askQty?: unknown }[] | null)[]; cut: Set<number> } {
    const view = `resting:${site}`;
    // Every row from the last whole copy before the window to its end, in order.
    let rows = this.store.snapAt(view, to);
    for (let i = 0; i < 4 && rows.length > 0 && (rows[0] as { ts: number }).ts > from; i++) {
      const before = this.store.snapAt(view, (rows[0] as { ts: number }).ts - 1);
      if (before.length === 0) break;
      rows = [...before, ...rows];
    }
    const runs = this.store.snapRuns(from - SNAPSHOT_KEY_MS);
    const looked = (t: number): boolean => runs.some((r) => r.from <= t && t <= r.to + LOOK_GRACE_MS);
    const columns: number[] = []; for (let t = from + stepMs; t <= to; t += stepMs) columns.push(t);
    const cut = new Set<number>();
    let state: Json = null; let next = 0; let broken = false;
    const states = columns.map((c, ci) => {
      for (; next < rows.length && (rows[next] as { ts: number }).ts <= c; next++) {
        const r = rows[next] as { whole: boolean; json: string };
        try { const j: unknown = JSON.parse(r.json); if (r.whole) { state = j as Json; broken = false; } else if (!broken && state !== null && isOps(j)) state = applyTo(state, j); else broken = true; } catch { broken = true; }
      }
      const st = state as { stamp?: unknown; rows?: unknown; leftOut?: unknown } | null;
      // On time then: the stamp is the mark compact() leaves, not an old reading.
      const ok = !broken && st !== null && typeof st === 'object' && looked(c) && typeof st.stamp === 'object' && st.stamp !== null && !Object.hasOwn(st.stamp, 'stale') && Array.isArray(st.rows);
      if (!ok) return null;
      // More instruments rested orders than are written down: one that is not in the list is then not known to rest nothing.
      if (typeof st.leftOut === 'number' && st.leftOut > 0) cut.add(ci);
      // A copy: the state goes on changing with the next rows.
      return (st.rows as Record<string, unknown>[]).map((x) => ({ id: x['id'], symbol: x['symbol'], seat: x['seat'], size: x['size'], bidQty: x['bidQty'], askQty: x['askQty'] }));
    });
    return { columns, states, cut };
  }

  /**
   * The quote ribbon of one instrument: the desk's own resting quantity on each side, every ten seconds over the last
   * minutes before a moment (or before now), with the desk's own fills of the instrument marked by time, side and
   * quantity. No price is on it: not the market's, not a reference, and not the price of an order or a fill (C6, H8).
   * A column is null where the orders were not read; a side is null where what was written down then did not say it.
   */
  ribbon(siteIn: unknown, instrumentIn: unknown, atIn?: unknown, minutesIn?: unknown): Record<string, unknown> {
    const site = this.site(siteIn);
    if (typeof instrumentIn !== 'number' || !Number.isSafeInteger(instrumentIn) || instrumentIn < 0) throw new ViewError('unknown instrument');
    const to = atIn === undefined ? this.now() : this.moment(atIn);
    const minutes = typeof minutesIn === 'number' && Number.isInteger(minutesIn) ? Math.min(60, Math.max(5, minutesIn)) : 15;
    const from = to - minutes * 60_000;
    // An instrument the Guard takes out of every answer: nothing of it is known here, which is not "nothing rested".
    const withheld = NON_DISPLAY_IDS[site].includes(instrumentIn);
    const { columns, states, cut } = withheld ? { columns: [] as number[], states: [], cut: new Set<number>() } : this.restingOver(site, from, to, SNAP_EVERY_MS);
    const qty = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
    let known = false; let was: string | null = null;
    const cols = states.map((st, ci): { bidQty: number | null; askQty: number | null; sides: boolean } | null => {
      if (st === null) return null;
      const x = st.find((r) => r.id === instrumentIn);
      // Not in a list that was cut short: whether it rested anything then is not known.
      if (!x) return cut.has(ci) ? null : { bidQty: 0, askQty: 0, sides: true };
      known = true; if (nameOk(x.symbol)) was = x.symbol;
      // Written down before each side was kept by itself: the total is known, the sides are not.
      const sides = x.bidQty !== undefined || x.askQty !== undefined;
      return sides ? { bidQty: qty(x.bidQty) ?? 0, askQty: qty(x.askQty) ?? 0, sides: true } : { bidQty: null, askQty: null, sides: false };
    });
    // The desk's own fills of this instrument in the window: when, which side, how many. The price stays on the Fills page.
    const fills: { ts: number; side: string; qty: number; strategy: string | null; seat: SeatGroup | null }[] = [];
    let beforeTs: number | undefined = withheld ? undefined : to + 1; let beforeId: string | undefined; let more = false; let otherSide = 0;
    for (let page = 0; page < 5 && beforeTs !== undefined; page++) {
      const got = this.store.fills({ site, beforeTs, fromTs: from, ...(beforeId !== undefined ? { beforeId } : {}), limit: 1000 });
      for (const r of got) {
        const f = r.fill as Fill; if (r.ts < from || f.instrumentId !== instrumentIn) continue;
        // A side is BUY or SELL. Anything else a box sent is counted and said, not drawn as one of the two.
        const side = typeof f.side === 'string' ? f.side.toUpperCase() : '';
        if (side !== 'BUY' && side !== 'SELL') { otherSide++; continue; }
        // The strategy is a name; one that is not a name (it could carry a figure) is left out, like every name from a box.
        fills.push({ ts: r.ts, side, qty: f.qty, strategy: nameOk(f.strategy) && !/\d[.,]\d/.test(f.strategy) ? f.strategy : null, seat: f.seat });
      }
      const last = got[got.length - 1];
      if (got.length < 1000 || !last) { beforeTs = undefined; } else { beforeTs = last.ts; beforeId = last.id; more = page === 4; }
    }
    if (fills.length > 0 || otherSide > 0) known = true;
    // The name it had in the window when the history says one (a moment shown again), else the name it has now.
    const named = this.symbol(site, instrumentIn);
    const symbol = atIn !== undefined && was !== null ? was : named !== `#${instrumentIn}` ? named : was ?? named;
    return {
      site, instrument: instrumentIn, symbol, known, withheld, now: this.now(), from, to, stepMs: SNAP_EVERY_MS, columns, cols,
      // `fillsLeftOut` counts what was found and is not sent; `fillsCut` says the search itself stopped before the window's start.
      fills: fills.sort((a, b) => a.ts - b.ts).slice(-300), fillsLeftOut: Math.max(0, fills.length - 300), fillsCut: more, fillsOtherSide: otherSide,
      ...(atIn === undefined ? {} : { replay: { at: to, ...this.lookedAt(to) } }),
    };
  }

  /**
   * The incidents the Watcher keeps, as a reading for Ask and the chats: those open now and those that closed in the
   * last day. From the local database only; whether each is still being checked is said with it.
   */
  incidents(): Record<string, unknown> {
    const t = this.now();
    const row = (r: IncidentRow): Record<string, unknown> => ({ rule: r.rule, severity: r.severity, title: r.title, site: r.site, seat: r.seat, opened: r.opened, closed: r.closed,
      // Who closed it, as a kind: a person's name is not part of a reading.
      closedBy: r.closedBy === null ? null : r.closedBy === WATCHER ? 'the Watcher (the condition cleared)' : r.closedBy === 'rule switched off' ? 'its rule was switched off' : 'a person, by hand',
      acked: r.acked, lastSeen: r.lastSeen, unknownSince: r.closed === null ? r.unknownSince : null, evidence: r.evidence.slice(0, 8) });
    const open = this.store.incidents({ open: true, limit: 60 });
    const closed = this.store.incidents({ open: false, sinceTs: t - 86_400_000, limit: 30 });
    return { now: t, source: this.source, paused: this.paused, open: open.map(row), closed: closed.map(row) };
  }

  /**
   * One incident whole, as a reading for the chats: what was read, the notes people wrote on it and the first diagnosis.
   * From the local database only. A person's name is not part of a reading: who did something is given as a kind.
   */
  incident(idIn: unknown): Record<string, unknown> {
    if (typeof idIn !== 'number' || !Number.isSafeInteger(idIn) || idIn < 1) throw new ViewError('unknown incident');
    const r = this.store.incident(idIn);
    if (!r) throw new ViewError('no such incident');
    const d = r.diagnosis !== null && typeof r.diagnosis === 'object' ? (r.diagnosis as Record<string, unknown>) : null;
    return {
      now: this.now(), source: this.source, paused: this.paused, id: r.id, rule: r.rule, severity: r.severity, title: r.title, site: r.site, seat: r.seat, opened: r.opened, closed: r.closed,
      closedBy: r.closedBy === null ? null : r.closedBy === WATCHER ? 'the Watcher (the condition cleared)' : r.closedBy === 'rule switched off' ? 'its rule was switched off' : 'a person, by hand',
      acked: r.acked, lastSeen: r.lastSeen, unknownSince: r.closed === null ? r.unknownSince : null, evidence: r.evidence.slice(0, 20),
      notes: this.store.incidentNotes(r.id).slice(-40).map((n) => ({ ts: n.ts, text: n.text })),
      diagnosis: d ? { state: typeof d['state'] === 'string' ? d['state'] : null, at: typeof d['doneAt'] === 'number' ? d['doneAt'] : null, answer: typeof d['answer'] === 'string' ? d['answer'] : null } : null,
    };
  }

  /** The instrument a symbol names at a site, from what was read there (the instrument table, then the catalogue). Null when no instrument has that name. */
  instrumentOf(siteIn: unknown, symbolIn: unknown): number | null {
    const site = this.site(siteIn);
    if (typeof symbolIn !== 'string' || !nameOk(symbolIn)) return null;
    const want = symbolIn.toUpperCase();
    for (const [id, i] of this.model[site].instruments.value ?? []) if (typeof i.symbol === 'string' && i.symbol.toUpperCase() === want) return id;
    return this.trading[site].catalogue.value?.find((c) => typeof c.symbol === 'string' && c.symbol.toUpperCase() === want)?.instrumentId ?? null;
  }

  /** The part of the local database the Watcher keeps its incidents and its two settings in. Nothing else of the store is handed out. */
  watchStore(): WatchStore {
    const s = this.store;
    return {
      incidentOpen: (i) => s.incidentOpen(i), incidentSeen: (id, ts, title, ev) => s.incidentSeen(id, ts, title, ev), incidentUnknown: (id, since) => s.incidentUnknown(id, since),
      incidentClose: (id, ts, by) => s.incidentClose(id, ts, by), incidentAck: (id, ts, by) => s.incidentAck(id, ts, by), incidentDiagnosis: (id, json) => s.incidentDiagnosis(id, json),
      incidentNote: (id, ts, by, text) => s.incidentNote(id, ts, by, text), incidentNotes: (id) => s.incidentNotes(id), incident: (id) => s.incident(id), incidents: (f) => s.incidents(f),
      incidentNoteCounts: (ids, at) => s.incidentNoteCounts(ids, at),
      getSetting: (key) => s.setting(key), setSetting: (key, value) => s.setSetting(key, value),
    };
  }

  /**
   * What the Watcher's rules judge: the readings they rest on, each with whether it was made on time. Made from the
   * model the views are made from; it reads nothing. No price is in it: a lot is a count and a time, a message a type.
   */
  watchFacts(accounts: WatchFacts['accounts'] = null): WatchFacts {
    const t = this.now();
    const sites = SITES.map((site): SiteFacts => {
      const m = this.model[site]; const tr = this.trading[site];
      const tasks = this.collector?.tasks(site) ?? [];
      const count = (state: string): number => tasks.filter((x) => x.state === state).length;
      const stackDown = this.collector?.runtime().find((x) => x.site === site)?.stackUp === false;
      // "On time" for a rule: read within three of its tier's rates, as on the pages. A read the collector slowed down
      // (a slow or failing box) arrives once a minute at most: while it arrives on that schedule it is still the reading of
      // now, or a rule could never hold for its time exactly when a box is in trouble. A reading that stopped arriving is old.
      const slowed = (tier: Tier): number => Math.max(0, ...tasks.filter((x) => x.tier === tier && x.state === 'backed off').map((x) => x.intervalMs));
      const onTime = (p: { at: number | null }, tier: Tier): boolean => {
        if (!this.stamp(p, tier).stale) return true;
        // A site whose stack is down is asked for its health every thirty seconds, whatever the rate set: that is its schedule.
        // By the reading's own read where that is known: another read of the tier being slowed says nothing about this one.
        const own = (p as { task?: string }).task; const mine = own === undefined ? undefined : tasks.find((x) => x.id === own);
        const late = mine === undefined ? slowed(tier) : mine.state === 'backed off' ? mine.intervalMs : 0;
        const every = Math.max(late, tier === 'health' && stackDown ? 30_000 : 0); const age = p.at === null ? null : t - p.at;
        return every > 0 && age !== null && age >= -FUTURE_MS && age <= every + 10_000;
      };
      const val = <T>(p: Piece<T>, tier: Tier): T | null => (onTime(p, tier) ? p.value : null);
      const engine = val(m.engine, 'metrics');
      // A list Meridian calls dead (`feed_alive` false) is its last one: an old reading, whatever the time of the answer (W3).
      const workingRead = val(m.working, 'fast'); const working = workingRead?.feedAlive === false ? null : workingRead;
      const instruments = val(m.instruments, 'normal');
      const unhedged = val(m.unhedged, 'slow');
      const seatOf = this.seatOf(site);
      const messagesFresh = !this.stampEvery(tr.messages, 'health', 20_000).stale || onTime(tr.messages, 'health');
      const trader = val(tr.trader, 'health'); const blackout = val(tr.blackout, 'health'); const guardian = val(tr.guardian, 'health');
      const cards = val(tr.quoters, 'health');
      const siteGw = val(m.gateway, 'fast');
      const login = this.loginOf(site);
      const link = this.linkOf(site); const failed = this.linkFailed.get(site) ?? null;
      // Whose an instrument is: Sentinel's own table first (it knows a card before its first fill), then the site's data.
      const owner = (id: number): SeatGroup | null => this.ownerOf(site, id, null) ?? seatOf.get(id) ?? null;
      const restingIds = new Set((working?.rows ?? []).filter((r) => r.orders > 0).map((r) => r.instrumentId));
      return {
        site, reached: this.reachedSites.has(site), link: { phase: link.phase, detail: link.phase === 'up' ? link.detail : failed?.detail ?? link.detail, failedSince: link.phase === 'up' ? null : failed?.since ?? null },
        services: HEALTH_SERVICES.map((s) => ({ service: s, label: SERVICES[s].label, state: m.health[s] ? String(m.health[s]?.state) : 'not read', fresh: onTime({ at: m.health[s]?.at ?? null }, 'health') })),
        builds: BUILD_SERVICES.map((s) => { const b = m.builds[s]; return { service: s, sha: b?.value?.sha ?? null, dirty: b?.value?.dirty ?? null, fresh: b !== undefined && onTime(b, 'slow') }; }),
        clockLocked: { value: m.clock.value?.locked ?? null, fresh: onTime(m.clock, 'box') },
        engine: { value: engine ? { coverHalt: engine.coverHaltInstruments, tpsHeld: engine.tpsHeld, relay: engine.relay ? { srcP99Ms: engine.relay.srcP99Ms, clockLocked: engine.relay.clockLocked, fed: engine.relay.fed } : null } : null, fresh: engine !== null },
        staleQuoted: working === null || instruments === null ? null
          : working.rows.filter((r) => r.orders > 0).flatMap((r) => { const i = instruments.get(r.instrumentId); return i?.stale ? [{ name: this.symbol(site, r.instrumentId), ageS: i.tickAgeMs === null ? null : i.tickAgeMs / 1000 }] : []; }).slice(0, 60),
        unhedged: unhedged === null || m.unhedged.at === null ? null : unhedgedFact(unhedged, m.unhedged.at),
        critical: !messagesFresh ? null : this.store.events({ site, kind: 'message', severity: 'CRITICAL', sinceTs: t - 600_000, limit: 50 }).map((r) => r.event as TimelineEvent).filter((e) => nameOk(e.type)).map((e) => ({ type: e.type, ts: e.ts, seat: e.seat })),
        login: { state: String(login['state']), hasPassword: this.hasLoginPassword(site) },
        collectors: { total: tasks.length, failing: count('failing'), backedOff: count('backed off') },
        seats: SEAT_GROUPS.filter((g) => this.aliveSeats(site).has(g)).map((g): SeatFacts => {
          const gw = val(m.groupGateway[g], 'health');
          const tg = trader?.groups[g] ?? null; const bs = blackout?.seats.find((x) => x.group === g) ?? null;
          const watch = seatSessions(guardian?.sessions ?? [], g).filter((x) => !x.killOnly);
          const ages = watch.map((x) => x.heartbeatAgeMs).filter((x): x is number => x !== null);
          // Enabled cards of the seat on instruments that rest no order of ours, at any seat. More cards than can be named: not told.
          const held = working === null || cards === null ? null : cards.filter((c) => c.enabled && c.instrumentId !== null && !restingIds.has(c.instrumentId) && this.ownerOf(site, c.instrumentId, c.id) === g).map((c) => this.symbol(site, c.instrumentId as number));
          return {
            group: g, label: SEAT_LABEL[g],
            gatewayOpen: gw === null ? null : siteGw === false ? false : gw.siteDisabled ? siteGw : gw.open === false ? false : siteGw === null ? null : gw.open,
            // Off when either switch is off; on only when the seat's own switch was read on. The site's switch alone does not say it.
            traderOn: trader === null ? null : trader.enabled === false || tg?.enabled === false ? false : tg?.enabled === true ? (trader.enabled === null ? null : true) : null,
            // A window is on for the seat when the schedule is in force and the seat's row is enabled. Whether it is in force, when not told, is not guessed.
            blackout: blackout === null ? null : blackout.locked === false ? false : blackout.locked === null ? null : bs?.enabled === true,
            held,
            resting: working === null ? null : [...restingIds].filter((id) => owner(id) === g).length,
            // Seen when a watchdog with a fresh heartbeat does not say "absent"; not seen only when every watchdog told whether its heartbeat is fresh.
            guardian: guardian === null || watch.length === 0 ? null : { sees: watch.some((x) => x.fresh === true && x.presence !== 'absent') ? true : watch.every((x) => x.fresh !== null) ? false : null, killed: watch.some((x) => x.state === 'killed'), quoteStop: watch.some((x) => x.quoteStopFired), heartbeatAgeMs: ages.length ? Math.min(...ages) : null },
          };
        }),
      };
    });
    // A pause the Core made itself in an earlier run (its database was damaged) is still the Core's own stop after a restart.
    const fault = this.fault ?? (this.paused && this.pausedBy === THE_CORE ? 'collection was paused by the Core itself in an earlier run and nobody has resumed it' : null);
    return { now: t, source: this.source, paused: this.paused, fault, master: this.master()?.sha ?? null, sites, accounts };
  }

  /** Whether the application was looking at a moment (H3): the Watcher judged nothing at a moment it was not. */
  wasLooking(at: number): boolean { return this.lookedAt(at).covered; }

  /** The build every service of every box reports, beside the commit master pointed at when the local clone was last fetched. For the Development page. */
  builds(): Record<string, unknown> {
    return {
      now: this.now(), source: this.source, paused: this.paused, master: this.master(),
      sites: SITES.map((site) => ({
        site, verdict: this.verdict(site),
        services: BUILD_SERVICES.map((s) => { const b = this.model[site].builds[s]; return { service: s, label: SERVICES[s].label, sha: b?.value?.sha ?? null, dirty: b?.value?.dirty ?? null, builtAt: b?.value?.builtAt ?? null, stamp: b ? this.stamp(b, 'slow') : { at: null, stale: true }, error: b?.error ?? null }; }),
      })),
    };
  }

  settings(): Record<string, unknown> {
    const rates = this.collector?.getRates() ?? cleanRates(null);
    return {
      source: this.source, paused: this.paused, pausedBy: this.pausedBy, fault: this.fault, pauseSaved: this.pauseSaved,
      rates: TIERS.map((t) => ({ tier: t, ms: rates[t], ...RATE_BOUNDS[t] })),
      nonDisplay: SITES.map((s) => ({ site: s, ids: NON_DISPLAY_IDS[s] })),
      store: this.store.stats(), display: this.display(), history: { every: SNAP_EVERY_MS, keptMs: RETENTION.snapshotMs },
      sites: SITES.map((s) => ({ site: s, link: this.linkOf(s), reads: this.collector?.tasks(s).length ?? 0, login: this.loginOf(s) })),
    };
  }
}

export class ViewError extends Error {
  readonly status = 400;
}

const sum = <T>(rows: readonly T[], f: (r: T) => number): number => rows.reduce((a, r) => a + f(r), 0);
const hasNet = (p: Position): boolean => p.netFutures !== 0 || p.netEtf !== 0 || p.netRevcon !== 0 || p.netRevconStock !== 0;
