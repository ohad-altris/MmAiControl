/**
 * The live model: what the collectors last read from each site, each piece with the time it was
 * read. And the readers that turn an answer into a piece of the model.
 *
 * The readers are deliberately narrow. They copy only the fields named here, check every type, and
 * cap every list, so an answer of an unexpected shape becomes "unreadable", never something odd in
 * the model. They run after the Guard's non-display scrub.
 *
 * Market prices are not kept. Bid, ask, mid, mark and last price are market data, and whether this
 * application may display them is an open question for the desk (program record READONLYROLE-1204,
 * section 8). The model keeps quantities, P&L, and the prices of the desk's own fills. A position's
 * notional is not kept either: divided by the quantity it gives the mark back.
 *
 * Free text a box sends (a reason, an error, a health word) is kept short and with its numbers
 * masked: the scrub knows rows by their instrument, and cannot know what a sentence says.
 */
import { SEAT_GROUPS, isSeatGroup, type SeatGroup, type Service } from '../sites.js';

// ------------------------------------------------------------------ small helpers

export type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);
export const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
export const int = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) ? v : null);
export const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
/** A short printable string, or null. Control characters never reach the model. */
export const str = (v: unknown, max = 64): string | null => (typeof v === 'string' && v.length > 0 ? v.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').slice(0, max) : null);
/** Free text from a box: every run of two or more digits (with its decimals) becomes '#', so no price or id rides in a sentence. */
export const words = (v: unknown, max: number): string | null => { const s = str(v, max * 2); return s === null ? null : s.replace(/\d[\d.,]*\d/g, '#').slice(0, max); };
export const list = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
export const time = (v: unknown): number | null => { if (typeof v !== 'string') return null; const t = Date.parse(v); return Number.isFinite(t) ? t : null; };
/** How many times something happened: some builds send a number, some a flag. */
const count = (v: unknown): number | null => (typeof v === 'boolean' ? (v ? 1 : 0) : int(v));
export const seat = (v: unknown): SeatGroup | null => { const s = typeof v === 'string' ? v.toUpperCase() : ''; return isSeatGroup(s) ? s : null; };

export class Unreadable extends Error {
  constructor(what: string) { super(`unreadable answer: ${what}`); this.name = 'Unreadable'; }
}
export const need = (v: unknown, what: string): Obj => { if (!isObj(v)) throw new Unreadable(what); return v; };
export const needList = (v: unknown, what: string): unknown[] => { if (!Array.isArray(v)) throw new Unreadable(what); return v; };

// ------------------------------------------------------------------ Prometheus text

export interface Sample { readonly name: string; readonly labels: Readonly<Record<string, string>>; readonly value: number }

const LINE = /^([A-Za-z_:][A-Za-z0-9_:]*)(?:\{([^}]*)\})?\s+(\S+)/;
const LABEL = /([A-Za-z_][A-Za-z0-9_]*)="((?:[^"\\]|\\.)*)"/g;

/** Reads the exposition format. Only the metric names in `want` are kept; lines it cannot read are skipped. */
export function parseMetrics(text: string, want: ReadonlySet<string>, maxSamples = 5000): Sample[] {
  const out: Sample[] = [];
  for (const line of text.split('\n')) {
    if (line.length === 0 || line.charCodeAt(0) === 35 || line.length > 2000) continue;
    const m = LINE.exec(line);
    if (!m || !want.has(m[1] as string)) continue;
    const value = Number(m[3]);
    if (!Number.isFinite(value)) continue;
    const labels: Record<string, string> = {};
    if (m[2]) { LABEL.lastIndex = 0; for (let l = LABEL.exec(m[2]); l !== null; l = LABEL.exec(m[2])) labels[l[1] as string] = (l[2] as string).slice(0, 80); }
    out.push({ name: m[1] as string, labels, value });
    if (out.length >= maxSamples) break;
  }
  return out;
}

const one = (s: readonly Sample[], name: string): number | null => s.find((x) => x.name === name && Object.keys(x.labels).length === 0)?.value ?? null;

// ------------------------------------------------------------------ pieces of the model

export interface Position {
  readonly instrumentId: number; readonly type: string | null; readonly seat: SeatGroup | null;
  readonly netFutures: number; readonly netEtf: number; readonly netRevcon: number; readonly netRevconStock: number;
  readonly avgEntry: number | null; readonly realised: number; readonly unrealised: number; readonly basis: number; readonly total: number;
  readonly markStale: boolean; readonly retired: boolean; readonly at: number | null;
}
export interface Pnl { readonly realised: number; readonly unrealised: number; readonly basis: number; readonly total: number }
export interface Fill {
  readonly id: string; readonly instrumentId: number; readonly side: string; readonly qty: number; readonly price: number | null; readonly ts: number;
  readonly strategy: string | null; readonly venue: string | null; readonly seat: SeatGroup | null; readonly seq: number | null;
}
export interface FillsAnswer { readonly sessionDate: string | null; readonly cursor: number | null; readonly snapshot: boolean; readonly total: number | null; readonly fills: Fill[] }
/** Our own resting orders at the top, per instrument: sizes and count. Their prices are not needed by any page and are not kept. */
export interface WorkingRow { readonly instrumentId: number; readonly bidQty: number | null; readonly askQty: number | null; readonly orders: number; readonly ageMs: number | null }
export interface Working { readonly feedAlive: boolean | null; readonly snapshotFresh: boolean | null; readonly snapshotAgeMs: number | null; readonly rows: WorkingRow[] }
/** What is kept of a market quote: which instrument it is and whether its feed is alive. No price. */
export interface InstrumentInfo { readonly instrumentId: number; readonly symbol: string | null; readonly assetType: string | null; readonly hasQuote: boolean; readonly stale: boolean; readonly tickAgeMs: number | null }
export interface UnhedgedLot { readonly id: number; readonly openedAt: number | null; readonly instrumentId: number | null; readonly quoter: string | null; readonly coverMode: string | null; readonly qty: number; readonly price: number | null; readonly reason: string | null; readonly status: string | null; readonly sessionDate: number | null; readonly reasonCode: string | null }
export interface Allocation { readonly instrumentId: number; readonly symbol: string | null; readonly ownerSymbol: string | null; readonly seat: SeatGroup | null; readonly net: number }
export interface GroupGateway { readonly open: boolean; readonly siteDisabled: boolean }
export interface ConduitState { readonly sessions: number | null; readonly bySeat: Readonly<Record<string, number>>; readonly byPanel: Readonly<Record<string, number>>; readonly watchdogEnabled: boolean | null; readonly watchdogFires: number }
export interface Deadman { readonly enabled: boolean | null; readonly armed: boolean | null; readonly disableAll: boolean | null; readonly graceSec: number | null; readonly guardianDownSent: number | null; readonly disableAllSent: number | null; readonly seatAware: boolean | null }
export interface EngineState {
  readonly gatewayOpen: boolean | null; readonly traderEnabled: boolean | null; readonly quoterEnabled: boolean | null; readonly submitReady: boolean | null;
  readonly coverHaltInstruments: number | null; readonly tpsHeld: number | null; readonly resting: number; readonly restingQty: number; readonly staleFeeds: number; readonly worstTickAgeS: number | null;
  /** The relay of New York books into this engine: how late, in milliseconds. Null where the engine reports none. */
  readonly relay: { readonly srcP99Ms: number; readonly transportP99Ms: number | null; readonly clockLocked: boolean | null; readonly fed: number } | null;
}
export interface SentinelState { readonly activeQuoters: number | null; readonly pendingPushes: number | null }
export interface Build { readonly sha: string | null; readonly dirty: boolean | null; readonly builtAt: string | null }
export interface Dealerweb { readonly enabled: boolean | null; readonly state: string | null; readonly mdLoggedOn: boolean | null; readonly siLoggedOn: boolean | null; readonly lastError: string | null; readonly reason?: string | null }
export interface Eco { readonly running: boolean | null; readonly outcome: string | null; readonly finishedAt: number | null; readonly rows: number | null; readonly tzOk: boolean | null }

// ------------------------------------------------------------------ readers

export function readPositions(json: unknown): Position[] {
  return needList(json, 'positions').slice(0, 5000).flatMap((r): Position[] => {
    if (!isObj(r)) return [];
    const id = int(r['instrument_id']);
    if (id === null) return [];
    return [{
      instrumentId: id, type: str(r['instrument_type'], 24), seat: seat(r['seat_group']),
      netFutures: int(r['net_futures']) ?? 0, netEtf: int(r['net_etf']) ?? 0, netRevcon: int(r['net_revcon']) ?? 0, netRevconStock: int(r['net_revcon_stock']) ?? 0,
      avgEntry: num(r['avg_entry_price']), realised: num(r['realised_pnl']) ?? 0, unrealised: num(r['unrealised_pnl']) ?? 0, basis: num(r['basis_pnl']) ?? 0, total: num(r['total_pnl']) ?? 0,
      markStale: r['mark_stale'] === true, retired: r['retired'] === true, at: time(r['timestamp']),
    }];
  });
}

export function readPnl(json: unknown): Pnl {
  const o = need(json, 'pnl');
  const total = num(o['total_pnl']);
  if (total === null) throw new Unreadable('pnl has no total');
  return { realised: num(o['total_realised_pnl']) ?? 0, unrealised: num(o['total_unrealised_pnl']) ?? 0, basis: num(o['total_basis_pnl']) ?? 0, total };
}

function readFill(r: unknown): Fill | null {
  if (!isObj(r)) return null;
  const id = str(r['fill_id'], 80); const inst = int(r['instrument_id']); const qty = int(r['qty']);
  const ts = time(r['timestamp']);
  if (id === null || inst === null || qty === null || ts === null) return null;
  return { id, instrumentId: inst, side: str(r['side'], 8) ?? '?', qty, price: num(r['price']), ts, strategy: str(r['strategy_tag'], 40), venue: str(r['venue'], 24), seat: seat(r['seat_group']), seq: int(r['ingest_seq']) };
}

export const MAX_CURSOR = 1e15;

/** The answer of /fills/today with `since`: an envelope. Without it the route gives a bare list. */
export function readFills(json: unknown): FillsAnswer {
  const fills = (rows: unknown): Fill[] => list(rows, 20_000).flatMap((r) => { const f = readFill(r); return f ? [f] : []; });
  if (Array.isArray(json)) return { sessionDate: null, cursor: null, snapshot: true, total: json.length, fills: fills(json) };
  const o = need(json, 'fills');
  // The cursor goes into the next request, where the Guard takes a whole number of at most 15 digits.
  // One that would be refused there is not taken here, so a single odd answer cannot stop the read.
  const c = int(o['cursor']);
  return { sessionDate: str(o['session_date'], 12), cursor: c !== null && c >= 0 && c < MAX_CURSOR ? c : null, snapshot: o['snapshot'] === true, total: int(o['total']), fills: fills(o['fills']) };
}

export function readWorking(json: unknown): Working {
  const o = need(json, 'working-top');
  return {
    feedAlive: bool(o['feed_alive']), snapshotFresh: bool(o['snapshot_fresh']), snapshotAgeMs: num(o['snapshot_age_ms']),
    rows: list(o['rows'], 5000).flatMap((r): WorkingRow[] => {
      if (!isObj(r)) return [];
      const id = int(r['instrument_id']);
      return id === null ? [] : [{ instrumentId: id, bidQty: num(r['bid_qty']), askQty: num(r['ask_qty']), orders: int(r['orders']) ?? 0, ageMs: num(r['age_ms']) }];
    }),
  };
}

/** Meridian says -1 for an instrument that never ticked: that is "no tick time", not a fresh tick. */
const tickAge = (v: unknown): number | null => { const n = num(v); return n === null || n < 0 ? null : n; };

/** From /market/quotes only the identity and the feed state of each instrument are taken. */
export function readInstruments(json: unknown): InstrumentInfo[] {
  const o = need(json, 'quotes');
  return list(o['quotes'], 10_000).flatMap((r): InstrumentInfo[] => {
    if (!isObj(r)) return [];
    const id = int(r['instrument_id']);
    return id === null ? [] : [{ instrumentId: id, symbol: str(r['symbol'], 32), assetType: str(r['asset_type'], 24), hasQuote: r['has_quote'] === true, stale: r['is_stale'] === true, tickAgeMs: tickAge(r['real_tick_age_ms']) }];
  });
}

export function readGateway(json: unknown): boolean {
  const open = bool(need(json, 'gateway')['open']);
  if (open === null) throw new Unreadable('gateway has no open flag');
  return open;
}

export function readGroupGateway(json: unknown): GroupGateway {
  const o = need(json, 'group gateway');
  const open = bool(o['open']);
  if (open === null) throw new Unreadable('group gateway has no open flag');
  return { open, siteDisabled: o['site_disabled'] === true };
}

export function readOutstanding(json: unknown): number {
  const n = int(need(json, 'outstanding-count')['count']);
  if (n === null) throw new Unreadable('outstanding-count has no count');
  return n;
}

export function readUnhedged(json: unknown): UnhedgedLot[] {
  return needList(json, 'unhedged lots').slice(0, 2000).flatMap((r): UnhedgedLot[] => {
    if (!isObj(r)) return [];
    const id = int(r['id']);
    const inst = int(r['traded_instrument_id']);
    // A lot that does not say which instrument it is cannot be told from a non-display one: its price is not kept. Meridian
    // writes instrument 0 on a venue fill it could not match: that is "does not say" as much as a missing one.
    return id === null ? [] : [{ id, openedAt: time(r['opened_at']), instrumentId: inst !== null && inst > 0 ? inst : null, quoter: str(r['quoter_id'], 40), coverMode: str(r['cover_mode'], 24), qty: int(r['qty']) ?? 0, price: inst === null || inst <= 0 ? null : num(r['price']), sessionDate: time(r['session_date']), reasonCode: str(r['reason_code'], 40), reason: words(r['reason_text'], 160), status: str(r['status'], 16) }];
  });
}

export function readAllocations(json: unknown): Allocation[] {
  return needList(json, 'allocations').slice(0, 5000).flatMap((r): Allocation[] => {
    if (!isObj(r)) return [];
    const id = int(r['instrument_id']);
    return id === null ? [] : [{ instrumentId: id, symbol: str(r['symbol'], 32), ownerSymbol: str(r['owner_symbol'], 32), seat: seat(r['seat_group']), net: int(r[`net`]) ?? 0 }];
  });
}

/** /risk/last-prices is a map of prices an operator pinned. Only how many there are is kept. */
export function readPinCount(json: unknown): number {
  return Object.keys(need(json, 'price pins')).length;
}

export function readBuild(json: unknown): Build {
  const o = need(json, 'build-info');
  const d = o['git_dirty'];
  return { sha: str(o['git_sha'], 40), dirty: typeof d === 'boolean' ? d : d === 'true' ? true : d === 'false' ? false : null, builtAt: str(o['build_time'], 40) };
}

export function readDealerweb(json: unknown): Dealerweb {
  const o = need(json, 'dealerweb');
  const h = isObj(o['health']) ? o['health'] : o;
  // Pulse answers 503 with {enabled:false, state, reason} when the feature is off, and with {health:{state, ...}} when it is on and not UP.
  return { enabled: bool(o['enabled']) ?? bool(h['enabled']), state: str(h['state'], 24), mdLoggedOn: bool(h['md_logged_on']), siLoggedOn: bool(h['si_logged_on']), lastError: words(h['last_error'], 160), reason: words(o['reason'], 160) };
}

export function readEco(json: unknown): Eco {
  const o = need(json, 'eco status');
  return { running: bool(o['running']), outcome: str(o['outcome'], 40), finishedAt: time(o['finished_at']), rows: int(o['row_count']), tzOk: bool(o['tz_sanity_ok']) };
}

/** A service's /health body, when it is a flat JSON object of words: {"db":"ok", ...}. Otherwise nothing. */
export function readHealthChecks(text: string): Record<string, string> {
  let j: unknown;
  try { j = JSON.parse(text); } catch { return {}; }
  if (!isObj(j)) return {};
  const src = isObj(j['checks']) ? j['checks'] : j;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(src).slice(0, 16)) {
    const key = str(k, 24);
    if (key === null || !/^[a-z0-9_]+$/i.test(key)) continue;
    if (typeof v === 'string') out[key] = (words(v.replace(/[^\x20-\x7e]/g, ' '), 40) ?? '');
    else if (typeof v === 'boolean' || typeof v === 'number') out[key] = String(v);
  }
  return out;
}

/** The dead-man part of Conduit's /health body. */
export function readDeadman(text: string): Deadman | null {
  let j: unknown;
  try { j = JSON.parse(text); } catch { return null; }
  const d = isObj(j) && isObj(j['checks']) ? j['checks']['gui_loss_deadman'] : null;
  if (!isObj(d)) return null;
  // Armed is `enabled`: the gateway is closed when the windows are lost (conduit sessionwatchdog). `disable_all_armed`
  // only says whether the second action, disabling every quoter through Sentinel, is configured as well.
  return { enabled: bool(d['enabled']), armed: bool(d['enabled']), disableAll: bool(d['disable_all_armed']), graceSec: num(d['grace_window_sec']), guardianDownSent: count(d['guardian_down_sent']), disableAllSent: count(d['disable_all_sent']), seatAware: bool(d['seat_aware']) };
}

export const CONDUIT_METRICS = new Set(['conduit_ws_sessions_active', 'conduit_ws_sessions_by_seat', 'conduit_ws_sessions_by_panel', 'conduit_sessionwatchdog_enabled', 'conduit_sessionwatchdog_fires_total']);
export function readConduit(text: string): ConduitState {
  const s = parseMetrics(text, CONDUIT_METRICS);
  const by = (name: string, label: string): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const x of s) { const k = x.labels[label]; if (x.name === name && k !== undefined && /^[A-Za-z0-9_]{1,32}$/.test(k)) out[k] = x.value; }
    return out;
  };
  const wd = one(s, 'conduit_sessionwatchdog_enabled');
  return {
    sessions: one(s, 'conduit_ws_sessions_active'), bySeat: by('conduit_ws_sessions_by_seat', 'seat'), byPanel: by('conduit_ws_sessions_by_panel', 'panel'),
    watchdogEnabled: wd === null ? null : wd === 1, watchdogFires: s.filter((x) => x.name === 'conduit_sessionwatchdog_fires_total').reduce((a, x) => a + x.value, 0),
  };
}

export const ENGINE_METRICS = new Set(['apex_gateway_open', 'apex_trader_enabled', 'apex_quoter_enabled', 'apex_order_submit_ready', 'apex_cover_halt_local_instruments', 'apex_tps_held_now', 'apex_outstanding_qty', 'apex_md_tick_age_seconds',
  // The relay of New York books to Chicago: how late it runs, in milliseconds. A time, never a price.
  'apex_relay_src_lag_p99_ms', 'apex_relay_transport_lag_p99_ms', 'apex_relay_clock_locked', 'apex_relay_src_lag_ms']);
/** A feed line with no tick for this long counts as stale in the summary. */
export const STALE_TICK_S = 60;
export function readEngine(text: string): EngineState {
  const s = parseMetrics(text, ENGINE_METRICS, 20_000);
  const flag = (name: string): boolean | null => { const v = one(s, name); return v === null ? null : v !== 0; };
  const resting = s.filter((x) => x.name === 'apex_outstanding_qty' && x.value > 0);
  const ages = s.filter((x) => x.name === 'apex_md_tick_age_seconds').map((x) => x.value);
  return {
    gatewayOpen: flag('apex_gateway_open'), traderEnabled: flag('apex_trader_enabled'), quoterEnabled: flag('apex_quoter_enabled'), submitReady: flag('apex_order_submit_ready'),
    coverHaltInstruments: one(s, 'apex_cover_halt_local_instruments'), tpsHeld: one(s, 'apex_tps_held_now'), resting: resting.length, restingQty: resting.reduce((a, x) => a + x.value, 0),
    staleFeeds: ages.filter((a) => a > STALE_TICK_S).length, worstTickAgeS: ages.length ? Math.max(...ages) : null,
    relay: (() => {
      const src = one(s, 'apex_relay_src_lag_p99_ms'); const locked = one(s, 'apex_relay_clock_locked');
      // The engine writes the three summary lines together, and none on a site that takes no relay.
      if (src === null || src < 0) return null;
      const wire = one(s, 'apex_relay_transport_lag_p99_ms');
      return { srcP99Ms: Math.round(src), transportP99Ms: wire === null || wire < 0 ? null : Math.round(wire), clockLocked: locked === null ? null : locked !== 0, fed: s.filter((x) => x.name === 'apex_relay_src_lag_ms').length };
    })(),
  };
}

export const SENTINEL_METRICS = new Set(['sentinel_active_quoters', 'sentinel_pending_pushes']);
export function readSentinel(text: string): SentinelState {
  const s = parseMetrics(text, SENTINEL_METRICS);
  return { activeQuoters: one(s, 'sentinel_active_quoters'), pendingPushes: one(s, 'sentinel_pending_pushes') };
}

// ------------------------------------------------------------------ the model itself

/** One piece of the model: the value, when it was read, and why the last read failed if it did. */
export interface Piece<T> { value: T | null; at: number | null; error: string | null; errorAt: number | null; /** The id of the read that fills it, noted when that read answers. */ task?: string }
const piece = <T>(): Piece<T> => ({ value: null, at: null, error: null, errorAt: null });

export interface HealthState { state: number | 'no answer' | 'timeout' | 'error'; ms: number | null; at: number; checks: Record<string, string> }

export interface SiteModel {
  host: Piece<{ host: string | null; uptime: string | null }>;
  engineProcs: Piece<{ running: boolean; processes: string[] }>;
  clock: Piece<{ summary: string; locked: boolean | null; offsetNs: number | null }>;
  session: Piece<string | null>;
  health: Partial<Record<Service, HealthState>>;
  builds: Partial<Record<Service, Piece<Build>>>;
  gateway: Piece<boolean>;
  groupGateway: Record<SeatGroup, Piece<GroupGateway>>;
  conduit: Piece<ConduitState>;
  deadman: Piece<Deadman>;
  engine: Piece<EngineState>;
  sentinel: Piece<SentinelState>;
  positions: Piece<Position[]>;
  pnl: Piece<Pnl>;
  fills: Piece<{ sessionDate: string | null; total: number | null }>;
  recentFills: Fill[];
  fillCursor: number;
  /** True when the box answers the fills read with the whole session every time (it has no cursor). */
  fillsWhole: boolean;
  working: Piece<Working>;
  outstanding: Piece<number>;
  instruments: Piece<Map<number, InstrumentInfo>>;
  unhedged: Piece<UnhedgedLot[]>;
  allocations: Piece<Allocation[]>;
  pins: Piece<number>;
  dealerweb: Piece<Dealerweb>;
  eco: Piece<Eco>;
}

export function emptySite(): SiteModel {
  return {
    host: piece(), engineProcs: piece(), clock: piece(), session: piece(), health: {}, builds: {}, gateway: piece(),
    groupGateway: Object.fromEntries(SEAT_GROUPS.map((g) => [g, piece<GroupGateway>()])) as Record<SeatGroup, Piece<GroupGateway>>,
    conduit: piece(), deadman: piece(), engine: piece(), sentinel: piece(), positions: piece(), pnl: piece(), fills: piece(), recentFills: [], fillCursor: 0, fillsWhole: false,
    working: piece(), outstanding: piece(), instruments: piece(), unhedged: piece(), allocations: piece(), pins: piece(), dealerweb: piece(), eco: piece(),
  };
}

export const MAX_RECENT_FILLS = 500;

/** Adds what a fills answer brought. Returns the fills that were not in the list before. */
export function mergeFills(m: SiteModel, a: FillsAnswer): Fill[] {
  const known = a.snapshot ? new Set<string>() : new Set(m.recentFills.map((f) => f.id));
  const fresh = a.fills.filter((f) => !known.has(f.id));
  const all = a.snapshot ? a.fills : [...m.recentFills, ...fresh];
  m.recentFills = all.sort((x, y) => x.ts - y.ts).slice(-MAX_RECENT_FILLS);
  if (a.cursor !== null && a.cursor >= 0) m.fillCursor = a.cursor;
  return fresh;
}
