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
import { Store, type AccessFilter } from '../store/db.js';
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
/** A route of Sentinel that answered with an error status is not asked again for this long: each such answer writes an audit row there. */
const ERROR_HOLD_MS = 600_000;
const DAY_MS = 86_400_000;
/** Whole seconds, UTC: the only form of a time the Guard lets through to the blackout calendar. */
const zulu = (ms: number): string => `${new Date(ms).toISOString().slice(0, 19)}Z`;

type Verdict = 'up' | 'degraded' | 'no stack' | 'unreachable' | 'link failed' | 'paused' | 'not read';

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
  private maintainTimer: NodeJS.Timeout | null = null;
  private pausedBy: string | null = null;
  private pausedAt: number | null = null;
  private startedAt: number | null = null;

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
      onLink: (site, phase) => { if (phase !== 'up') { this.linkRtt.set(site, null); if (phase === 'failed') this.store.link(site, false, null); } },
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
    if (paused) { this.guard.pause(); this.box.pause(); this.db?.pause(); this.links?.downAll(); this.pausedBy = by; this.pausedAt = this.now(); }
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
        if (!r || !r.ok) { this.fail(p, failure ?? 'no answer'); return; }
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
      tok('messages', 'health', 'meridian', '/audit/messages', tr.messages, (j) => { const ev = readMessages(j); for (const e of ev) if (e.ts > tr.messageCursor) tr.messageCursor = e.ts; return keep(ev); }, {
        atLeastMs: 20_000, query: () => ({ since: String(Math.max(tr.messageCursor - 5000, this.now() - DAY_MS)), limit: '500' }),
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
      // ---- history from the box's database, as the role ai_read: two fixed statements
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
          m.health[service] = { state, ms: r ? r.ms : null, at: this.now(), checks: r && r.ok ? readHealthChecks(r.text) : {} };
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

  private quoting(site: Site): { both: number; one: number; orders: number; stamp: Stamp; feedAlive: boolean | null } {
    const m = this.model[site]; const rows = m.working.value?.rows ?? [];
    return {
      both: rows.filter((r) => r.bidQty !== null && r.askQty !== null && r.orders > 0).length,
      one: rows.filter((r) => (r.bidQty === null) !== (r.askQty === null) && r.orders > 0).length,
      orders: rows.reduce((a, r) => a + r.orders, 0), stamp: this.stamp(m.working, 'fast'), feedAlive: m.working.value?.feedAlive ?? null,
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
        fills: filled.get(g)?.n ?? 0, lastFillAt: filled.get(g)?.last ?? null,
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
            resting: this.fresh(m.working, 'fast') === null ? null : quoted.length,
          };
        })()),
      };
    });
  }

  /** What the read-only login adds to a seat: TRADER, blackout, its Guardian watchdog, its own book, and why it is dark when it is. */
  private seatMore(site: Site, g: SeatGroup, seen: { windows: number | null; gatewayOpen: boolean | null; resting: number | null }): Record<string, unknown> {
    const t = this.trading[site];
    const trader = this.fresh(t.trader, 'health'); const blackout = this.fresh(t.blackout, 'health'); const guardian = this.fresh(t.guardian, 'health');
    const tg = trader?.groups[g] ?? null; const bs = blackout?.seats.find((x) => x.group === g) ?? null;
    const sessions = (guardian?.sessions ?? []).filter((x) => x.seat === g);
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
      guardian: guardian ? { present, sessions: sessions.map((x) => ({ state: x.state, killOnly: x.killOnly, fresh: x.fresh, presence: x.presence, heartbeatAgeMs: x.heartbeatAgeMs, quoteStopFired: x.quoteStopFired, controller: x.controller })) } : null, guardianStamp: this.stamp(t.guardian, 'health'),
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
      host: m.host.value?.host ?? null, uptime: m.host.value?.uptime ?? null,
      engine: m.engineProcs.value ? (m.engineProcs.value.running ? 'running' : 'not running') : 'unknown', engineStamp: this.stamp(m.engineProcs, 'box'),
      session: m.session.value, clock: m.clock.value?.summary ?? null, clockLocked: m.clock.value?.locked ?? null, clockStamp: this.stamp(m.clock, 'box'),
      gateway: m.gateway.value === null ? null : m.gateway.value ? 'open' : 'closed', gatewayStamp: this.stamp(m.gateway, 'fast'),
      build: shas[0] ? shas[0].slice(0, 9) : null, buildsDiffer: shas.length > 1, builtAt: BUILD_SERVICES.map((s) => m.builds[s]?.value?.builtAt).find((x) => typeof x === 'string') ?? null,
      health: HEALTH_SERVICES.map((s) => ({ service: s, label: SERVICES[s].label, state: m.health[s] ? String(m.health[s]?.state) : 'not read', ms: m.health[s]?.ms ?? null, at: m.health[s]?.at ?? null, stale: this.stamp({ at: m.health[s]?.at ?? null }, 'health').stale })),
      pnl: m.pnl.value, pnlStamp: this.stamp(m.pnl, 'normal'),
      openPositions: (m.positions.value ?? []).filter(hasNet).length, positionsStamp: this.stamp(m.positions, 'normal'),
      fillsToday: m.fills.value?.total ?? null, fillsStamp: this.stamp(m.fills, 'normal'),
      outstanding: m.outstanding.value, outstandingStamp: this.stamp(m.outstanding, 'fast'),
      quoting: this.quoting(site),
      flags: engine ? { trader: engine.traderEnabled, quoter: engine.quoterEnabled, submitReady: engine.submitReady, coverHaltInstruments: engine.coverHaltInstruments } : null,
      staleFeeds: engine?.staleFeeds ?? null,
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
    };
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
        service: s, label: SERVICES[s].label, state: m.health[s] ? String(m.health[s]?.state) : 'not read', ms: m.health[s]?.ms ?? null, at: m.health[s]?.at ?? null, checks: m.health[s]?.checks ?? {},
        build: m.builds[s]?.value ?? null, latency: this.store.metricSeries(site, `health.${s}.ms`, t - 3_600_000, 120),
      })),
      processes: m.engineProcs.value?.processes ?? [],
      engineState: m.engine.value, engineStateStamp: this.stamp(m.engine, 'metrics'),
      sentinelState: m.sentinel.value, sentinelStamp: this.stamp(m.sentinel, 'slow'), conduit: m.conduit.value, conduitStamp: this.stamp(m.conduit, 'metrics'), deadmanState: m.deadman.value, deadmanStamp: this.stamp(m.deadman, 'health'),
      dealerweb: m.dealerweb.value ?? (m.dealerweb.error ? { enabled: null, state: m.dealerweb.error, mdLoggedOn: null, siLoggedOn: null, lastError: null } : null), eco: m.eco.value,
      pins: m.pins.value, unhedgedLots: (m.unhedged.value ?? []).slice(0, 200).map((u) => ({ ...u, symbol: u.instrumentId === null ? null : this.symbol(site, u.instrumentId) })),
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
      unhedged: (m.unhedged.value ?? []).length, unhedgedStamp: this.stamp(m.unhedged, 'slow'),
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

  fills(q: { site?: unknown; seat?: unknown; strategy?: unknown; beforeTs?: unknown; beforeId?: unknown; limit?: unknown }): Record<string, unknown> {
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
    const strategies = this.store.fillStrategies(this.now() - 7 * 86_400_000, q.site);
    return {
      now: this.now(), rows: rows.slice(0, limit).map((f) => ({ ...f, symbol: this.symbol(f.site, f.instrumentId) })), more: rows.length > limit, strategies,
      sites: SITES.map((s) => ({ site: s, sessionDate: this.model[s].fills.value?.sessionDate ?? null, total: this.model[s].fills.value?.total ?? null, stamp: this.stamp(this.model[s].fills, 'normal'), error: this.model[s].fills.error })),
    };
  }

  access(f: AccessFilter): Record<string, unknown> {
    if (f.site !== undefined && !isSite(f.site)) throw new ViewError('unknown site');
    const t = this.now();
    return { now: t, rows: this.store.access(f), totals: this.store.accessTotals(t - 3_600_000), routes: this.store.accessByRoute(t - 3_600_000) };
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
    const rows = (h.value ?? []).map((r) => {
      const card = cards.find((c) => c.instrumentId === r.instrumentId);
      return { ...r, symbol: this.symbol(site, r.instrumentId), seat: this.ownerOf(site, r.instrumentId, card?.id ?? null), set: card?.hunter ?? null };
    }).sort((a, b) => Number(b.armed) - Number(a.armed) || a.symbol.localeCompare(b.symbol));
    const auto = this.part(t.hunterAuto, 'slow');
    return {
      site, now: this.now(), login: this.loginOf(site),
      hunter: { stamp: h.stamp, error: h.error, rows, armed: rows.filter((r) => r.armed).length, halted: rows.filter((r) => r.halted).length, uncovered: rows.reduce((a, r) => a + r.uncoveredNow, 0) },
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
      checks: this.part(t.rollChecks, 'slow'), hunter: this.part(t.rollHunter, 'health'), hedge: this.part(t.rollHedge, 'slow'),
    };
  }

  volbot(siteIn: unknown): Record<string, unknown> {
    const site = this.site(siteIn); const t = this.trading[site];
    const v = this.part(t.volbot, 'health'); const a = this.part(t.autoCenter, 'health');
    return {
      site, now: this.now(), login: this.loginOf(site),
      volbot: { stamp: v.stamp, error: v.error, rows: (v.value ?? []).map((r) => ({ ...r, seat: this.ownerOf(site, r.instrumentId, r.symbol) })) },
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
  timeline(q: { site?: unknown; kind?: unknown; seat?: unknown; severity?: unknown; beforeTs?: unknown; beforeId?: unknown; beforeSite?: unknown; beforeKind?: unknown; limit?: unknown; hours?: unknown }): Record<string, unknown> {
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
    const t = this.now();
    const rows = this.store.events({
      ...(q.site !== undefined ? { site: q.site } : {}), ...(q.kind !== undefined ? { kind: q.kind } : {}), ...(q.seat !== undefined ? { seat: q.seat } : {}), ...(q.severity !== undefined ? { severity: q.severity } : {}),
      ...(q.beforeTs !== undefined ? { beforeTs: q.beforeTs } : {}), ...(q.beforeId !== undefined ? { beforeId: q.beforeId, beforeSite: q.beforeSite as string, beforeKind: q.beforeKind as string } : {}), sinceTs: t - hours * 3_600_000, limit: limit + 1,
    }).map((r) => ({ site: r.site as Site, ...(r.event as TimelineEvent) }));
    return {
      now: t, hours, rows: rows.slice(0, limit), more: rows.length > limit, counts: this.store.eventCounts(t - hours * 3_600_000, q.site),
      sites: SITES.map((s) => { const tr = this.trading[s]; return { site: s, verdict: this.verdict(s), login: this.loginOf(s), messages: { stamp: this.stampEvery(tr.messages, 'health', 20_000), error: tr.messages.error }, hunts: { stamp: this.stamp(tr.hunts, 'slow'), error: tr.hunts.error }, configs: { stamp: this.stamp(tr.configs, 'slow'), error: tr.configs.error } }; }),
    };
  }

  settings(): Record<string, unknown> {
    const rates = this.collector?.getRates() ?? cleanRates(null);
    return {
      source: this.source, paused: this.paused, pausedBy: this.pausedBy, fault: this.fault, pauseSaved: this.pauseSaved,
      rates: TIERS.map((t) => ({ tier: t, ms: rates[t], ...RATE_BOUNDS[t] })),
      nonDisplay: SITES.map((s) => ({ site: s, ids: NON_DISPLAY_IDS[s] })),
      store: this.store.stats(),
      sites: SITES.map((s) => ({ site: s, link: this.linkOf(s), reads: this.collector?.tasks(s).length ?? 0, login: this.loginOf(s) })),
    };
  }
}

export class ViewError extends Error {
  readonly status = 400;
}

const sum = <T>(rows: readonly T[], f: (r: T) => number): number => rows.reduce((a, r) => a + f(r), 0);
const hasNet = (p: Position): boolean => p.netFutures !== 0 || p.netEtf !== 0 || p.netRevcon !== 0 || p.netRevconStock !== 0;
