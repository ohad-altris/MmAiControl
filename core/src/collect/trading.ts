/**
 * Readers for the routes that need the read-only login (iteration 4), and the named database reads.
 *
 * The same rule as `model.ts`: each reader copies the fields named here and nothing else, checks every
 * type and caps every list. What is left out on purpose, everywhere:
 *
 *  - every market or reference price: NAV, base and index levels, spot, fair values, BTIC mids, the
 *    roll's bid/ask/mid and the rates implied by them, a VolBot event price, the mark of a position;
 *  - what is computed from live prices (hunt profit in ticks, drift in ticks, roll delta, MA-INT values,
 *    dividend and interest amounts of a carry row);
 *  - the desk's own resting quote in the regulation cards (bid, ask, spread): it sits at the market;
 *  - account identifiers, a writer's `user@host`, site labels of a box.
 *
 * What is kept: switches, states, counts, sizes, limits, thresholds the desk typed (steps, stacks,
 * distances), verdicts of checks, dates, who changed something and when, and the prices of the desk's
 * own deals (an OTC booking, a forward's strike), as its fill prices already are.
 */
import { SEAT_GROUPS, type SeatGroup } from '../sites.js';
import { Unreadable, bool, int, isObj, list, need, needList, num, readPnl, readPositions, seat, str, time, words, type Obj, type Piece, type Pnl, type Position } from './model.js';

const obj = (v: unknown): Obj => (isObj(v) ? v : {});
const strs = (v: unknown, max: number, len = 40): string[] => list(v, max).flatMap((x) => { const s = str(x, len); return s === null ? [] : [s]; });
/** An id given as a number or as a decimal string. */
const idOf = (v: unknown): number | null => (typeof v === 'string' && /^\d{1,9}$/.test(v) ? Number(v) : int(v));
const nsToMs = (v: unknown): number | null => { const n = num(v); return n === null || n <= 0 ? null : Math.round(n / 1e6); };

// ------------------------------------------------------------------ Sentinel

export interface TraderState { readonly enabled: boolean | null; readonly groups: Readonly<Partial<Record<SeatGroup, { enabled: boolean; by: string | null; at: number | null }>>> }
export function readTrader(json: unknown): TraderState {
  const o = need(json, 'trader state');
  const groups: Partial<Record<SeatGroup, { enabled: boolean; by: string | null; at: number | null }>> = {};
  for (const [k, v] of Object.entries(obj(o['groups'])).slice(0, 16)) {
    const g = seat(k); const e = isObj(v) ? bool(v['enabled']) : null;
    if (g !== null && e !== null && isObj(v)) groups[g] = { enabled: e, by: str(v['updated_by'], 40), at: time(v['updated_at']) };
  }
  return { enabled: bool(o['enabled']), groups };
}

export interface QuoterCard {
  readonly id: string; readonly versionId: number | null; readonly latestVersionId: number | null; readonly pushStatus: string | null;
  readonly enabled: boolean; readonly pricing: number | null; readonly quoteSide: number | null; readonly reference: number | null;
  readonly instrumentId: number | null; readonly etfInstrumentId: number | null;
  readonly bidDistance: number | null; readonly askDistance: number | null; readonly qty: number | null; readonly bidQty: number | null; readonly askQty: number | null;
  readonly autoCenter: boolean;
  readonly guards: { enabled: boolean | null; maxSingle: number | null; maxOutstanding: number | null; maxLong: number | null; maxShort: number | null };
  readonly cover: { mode: number | null; etfQty: number | null };
  readonly hunter: { armed: boolean; buySteps: number | null; sellSteps: number | null; stack: number | null; sellStack: number | null; orderAmount: number | null; alarmBuy: number | null; alarmSell: number | null; alarmBuyArmed: boolean; alarmSellArmed: boolean } | null;
  readonly volbot: { active: boolean; sizePerIteration: number | null; maxVolume: number | null; maxNetPosition: number | null; sessionMaxVolume: number | null; minVolume: number | null; minDirectionChanges: number | null; timeWindowSec: number | null; eventTimeoutSec: number | null; startingSideMode: string | null; ladderMode: string | null } | null;
  readonly rollHunter: { armed: boolean; buyRate: number | null; sellRate: number | null; orderAmount: number | null; buyStack: number | null; sellStack: number | null; alarmBuyRate: number | null; alarmSellRate: number | null; alarmBuyArmed: boolean; alarmSellArmed: boolean } | null;
  readonly roll: { pairId: string | null; hedgeMode: number | null } | null;
  readonly regulation: { enforce: boolean | null; maxSpread: number | null; minQuantity: number | null } | null;
}
/** A mode as the source names it: a word, or the number of an enum. Never free text. */
const modeWord = (v: unknown): string | null => (typeof v === 'number' && Number.isInteger(v) ? String(v) : (() => { const s = str(v, 16); return s !== null && /^[A-Za-z][A-Za-z_]*$/.test(s) ? s : null; })());

export function readQuoterConfigs(json: unknown): QuoterCard[] {
  const o = need(json, 'quoter configs');
  return needList(o['configs'], 'quoter configs').slice(0, 2000).flatMap((r): QuoterCard[] => {
    if (!isObj(r)) return [];
    const id = str(r['quoter_id'], 48);
    if (id === null) return [];
    const g = obj(r['risk_guards']); const c = obj(r['cover_order']);
    const h = isObj(r['hunter']) ? r['hunter'] : null; const v = isObj(r['volbot']) ? r['volbot'] : null;
    const rh = isObj(r['roll_hunter']) ? r['roll_hunter'] : null; const ro = isObj(r['roll']) ? r['roll'] : null; const rg = isObj(r['regulation']) ? r['regulation'] : null;
    return [{
      id, versionId: int(r['version_id']), latestVersionId: int(r['latest_version_id']), pushStatus: str(r['latest_push_status'], 16),
      enabled: r['enabled'] === true, pricing: int(r['method']), quoteSide: int(r['quote_side']), reference: int(r['quote_reference']),
      instrumentId: int(r['trading_instrument_id']), etfInstrumentId: int(r['etf_instrument_id']),
      bidDistance: num(r['bid_distance']), askDistance: num(r['ask_distance']), qty: int(r['qty']), bidQty: int(r['bid_qty']), askQty: int(r['ask_qty']),
      autoCenter: r['auto_center_enabled'] === true,
      guards: { enabled: bool(g['guards_enabled']), maxSingle: int(g['max_single_order']), maxOutstanding: int(g['max_outstanding']), maxLong: int(g['max_position_long']), maxShort: int(g['max_position_short']) },
      cover: { mode: int(c['cover_mode']), etfQty: int(c['etf_qty']) },
      hunter: h ? { armed: h['hunter_armed'] === true, buySteps: num(h['buy_steps']), sellSteps: num(h['sell_steps']), stack: int(h['stack']), sellStack: int(h['sell_stack']), orderAmount: int(h['order_amount']), alarmBuy: num(h['alarm_buy_threshold']), alarmSell: num(h['alarm_sell_threshold']), alarmBuyArmed: h['alarm_buy_armed'] === true, alarmSellArmed: h['alarm_sell_armed'] === true } : null,
      volbot: v ? { active: v['active'] === true, sizePerIteration: int(v['size_per_iteration']), maxVolume: int(v['max_volume']), maxNetPosition: int(v['max_net_position']), sessionMaxVolume: int(v['session_max_volume']), minVolume: int(v['min_volume']), minDirectionChanges: int(v['min_direction_changes']), timeWindowSec: int(v['time_window_sec']), eventTimeoutSec: int(v['event_timeout_sec']), startingSideMode: modeWord(v['starting_side_mode']), ladderMode: modeWord(v['ladder_mode']) } : null,
      rollHunter: rh ? { armed: rh['armed'] === true, buyRate: num(rh['buy_rate_threshold']), sellRate: num(rh['sell_rate_threshold']), orderAmount: int(rh['order_amount']), buyStack: int(rh['buy_stack']), sellStack: int(rh['sell_stack']), alarmBuyRate: num(rh['alarm_buy_rate']), alarmSellRate: num(rh['alarm_sell_rate']), alarmBuyArmed: rh['alarm_buy_armed'] === true, alarmSellArmed: rh['alarm_sell_armed'] === true } : null,
      roll: ro ? { pairId: str(ro['pair_id'], 48), hedgeMode: int(ro['hedge_mode']) } : null,
      regulation: rg ? { enforce: bool(rg['enforce']), maxSpread: num(rg['max_spread']), minQuantity: int(rg['min_quantity']) } : null,
    }];
  });
}

export interface CatalogueRow {
  readonly instrumentId: number; readonly symbol: string | null; readonly type: string | null; readonly role: string | null; readonly exchange: string | null;
  readonly active: boolean | null; readonly seat: SeatGroup | null; readonly tickSize: number | null; readonly multiplier: number | null; readonly expiry: string | null;
  readonly referenceOnly: boolean; readonly isSpread: boolean; readonly coverId: number | null; readonly referenceId: number | null; readonly etfSymbol: string | null;
}
export function readCatalogue(json: unknown): CatalogueRow[] {
  return needList(json, 'instruments').slice(0, 5000).flatMap((r): CatalogueRow[] => {
    if (!isObj(r)) return [];
    const id = int(r['instrument_id']);
    return id === null ? [] : [{
      instrumentId: id, symbol: str(r['symbol'], 32), type: str(r['instrument_type'], 24), role: str(r['instrument_role'], 24), exchange: str(r['exchange'], 16),
      active: bool(r['active']), seat: seat(r['seat_group']), tickSize: num(r['tick_size']), multiplier: num(r['multiplier']), expiry: str(r['expiry_date'], 12),
      referenceOnly: r['reference_only'] === true, isSpread: r['is_spread'] === true, coverId: int(r['cover_instrument_id']), referenceId: int(r['reference_instrument_id']), etfSymbol: str(r['etf_symbol'], 32),
    }];
  });
}

export interface SeatGroupsMap { readonly version: number | null; readonly byId: Readonly<Record<string, SeatGroup>>; readonly bySymbol: Readonly<Record<string, SeatGroup>>; readonly shared: number }
export function readSeatGroups(json: unknown): SeatGroupsMap {
  const o = need(json, 'seat groups');
  const map = (v: unknown, key: RegExp): Record<string, SeatGroup> => {
    const out: Record<string, SeatGroup> = {};
    for (const [k, g] of Object.entries(obj(v)).slice(0, 10_000)) { const s = seat(g); if (s !== null && key.test(k)) out[k] = s; }
    return out;
  };
  return { version: int(o['version']), byId: map(o['groups'], /^\d{1,9}$/), bySymbol: map(o['symbols'], /^[A-Za-z0-9._ -]{1,40}$/), shared: list(o['shared'], 10_000).length };
}

export interface BlackoutSeats {
  readonly seats: { group: SeatGroup; enabled: boolean; by: string | null; seat: string | null; at: number | null }[];
  readonly locked: boolean | null; readonly lockedUntil: number | null; readonly leadSec: number | null;
}
function blackoutSeatRows(v: unknown): BlackoutSeats['seats'] {
  return list(v, 16).flatMap((r) => {
    if (!isObj(r)) return [];
    const g = seat(r['seat_group']); const e = bool(r['enabled']);
    return g === null || e === null ? [] : [{ group: g, enabled: e, by: str(r['updated_by'], 40), seat: str(r['seat'], 40), at: time(r['updated_at']) }];
  });
}
export function readBlackoutSeats(json: unknown): BlackoutSeats {
  const o = need(json, 'blackout seat states');
  if (!Array.isArray(o['seat_states'])) throw new Unreadable('blackout has no seat states');
  return { seats: blackoutSeatRows(o['seat_states']), locked: bool(o['locked']), lockedUntil: time(o['locked_until_utc']), leadSec: int(o['lock_lead_sec']) };
}

export interface BlackoutEvent { readonly id: number; readonly at: number; readonly country: string | null; readonly name: string | null; readonly relevance: number | null; readonly source: string | null; readonly override: boolean | null; readonly noTime: boolean }
export interface BlackoutCalendar {
  readonly settings: { masterEnabled: boolean | null; leadSec: number | null; resumeSec: number | null; threshold: number | null; by: string | null; at: number | null };
  readonly events: BlackoutEvent[]; readonly lastImport: { at: number | null; status: string | null; rows: number | null } | null;
}
export function readCalendar(json: unknown): BlackoutCalendar {
  const o = need(json, 'blackout calendar');
  const s = obj(o['settings']); const li = isObj(o['last_import']) ? o['last_import'] : null;
  return {
    settings: { masterEnabled: bool(s['master_enabled']), leadSec: int(s['lead_sec']), resumeSec: int(s['resume_sec']), threshold: num(s['relevance_threshold']), by: str(s['updated_by'], 40), at: time(s['updated_at']) },
    // An event's name is a release ("Initial Jobless Claims"); its figures (survey, actual, prior) are not kept.
    events: list(o['events'], 400).flatMap((r): BlackoutEvent[] => {
      if (!isObj(r)) return [];
      const id = int(r['event_id']); const at = time(r['event_time_utc']);
      return id === null || at === null ? [] : [{ id, at, country: str(r['country'], 8), name: words(r['event_name'], 80), relevance: num(r['relevance']), source: str(r['source'], 12), override: bool(r['enabled_override']), noTime: r['no_scheduled_time'] === true }];
    }),
    lastImport: li ? { at: time(li['finished_at']), status: str(li['status'], 24), rows: int(li['row_count']) } : null,
  };
}

export interface CheckSummary { readonly overall: string | null; readonly failed: string[]; readonly blocked: boolean; readonly released: boolean; readonly releasedBy: string | null; readonly checkedAt: number | null }
function checkSummary(v: unknown): CheckSummary | null {
  if (!isObj(v)) return null;
  return { overall: str(v['overall'], 16), failed: strs(v['failed'], 12, 24), blocked: v['blocked'] === true, released: v['released'] === true, releasedBy: str(v['released_by'], 40), checkedAt: time(v['checked_at']) };
}

export interface CarryRow {
  readonly instrumentId: string; readonly index: string | null; readonly etf: string | null; readonly date: string | null; readonly navDate: string | null; readonly baseDate: string | null;
  readonly dateMismatch: boolean; readonly daysToExp: number | null; readonly etfQty: number | null; readonly updatedAt: number | null; readonly dteSuspect: boolean; readonly check: CheckSummary | null;
}
export function readCarry(json: unknown): CarryRow[] {
  return needList(json, 'carry').slice(0, 1000).flatMap((r): CarryRow[] => {
    if (!isObj(r)) return [];
    const id = str(r['instrument_id'], 40);
    return id === null ? [] : [{
      instrumentId: id, index: str(r['index'], 24), etf: str(r['etf'], 24), date: str(r['date'], 12), navDate: str(r['nav_date'], 12), baseDate: str(r['base_date'], 12),
      dateMismatch: r['date_mismatch'] === true, daysToExp: num(r['days_to_exp']), etfQty: num(r['etf_qty']), updatedAt: time(r['updated_at']), dteSuspect: r['dte_settle_suspect'] === true, check: checkSummary(r['checks']),
    }];
  });
}

export interface CarryChecks { readonly enabled: boolean | null; readonly announce: boolean | null; readonly blockEnforced: boolean | null; readonly recorded: boolean | null; readonly sessionDay: string | null; readonly checks: (CheckSummary & { instrumentId: string; symbol: string | null })[] }
export function readCarryChecks(json: unknown): CarryChecks {
  const o = need(json, 'carry checks');
  return {
    enabled: bool(o['enabled']), announce: bool(o['announce']), blockEnforced: bool(o['block_enforced']), recorded: bool(o['recorded']), sessionDay: str(o['session_day'], 12),
    checks: list(o['checks'], 1000).flatMap((r) => { const c = checkSummary(r); const id = isObj(r) ? str(r['instrument_id'], 40) : null; return c === null || id === null || !isObj(r) ? [] : [{ ...c, instrumentId: id, symbol: str(r['symbol'], 32) }]; }),
  };
}

export interface CarryDaily { readonly enabled: boolean | null; readonly recorded: boolean | null; readonly sessionDay: string | null; readonly rows: { instrumentId: string; symbol: string | null; kind: string | null; writtenAt: number | null; writtenBy: string | null; daysToExp: number | null }[] }
export function readCarryDaily(json: unknown): CarryDaily {
  const o = need(json, 'carry daily');
  return {
    enabled: bool(o['enabled']), recorded: bool(o['recorded']), sessionDay: str(o['session_day'], 12),
    rows: list(o['rows'], 2000).flatMap((r) => { const id = isObj(r) ? str(r['instrument_id'], 40) : null; return id === null || !isObj(r) ? [] : [{ instrumentId: id, symbol: str(r['symbol'], 32), kind: str(r['kind'], 16), writtenAt: time(r['written_at']), writtenBy: str(r['written_by'], 40), daysToExp: num(r['days_to_exp']) }]; }),
  };
}

export interface HunterAutoRow { readonly quoter: string; readonly buySource: string | null; readonly sellSource: string | null; readonly buyWritten: number | null; readonly sellWritten: number | null; readonly sessions: number | null; readonly positionLots: number | null; readonly flags: string[]; readonly rule: string | null; readonly writtenAt: number | null }
export interface HunterAuto { readonly enabled: boolean | null; readonly studyDate: string | null; readonly rows: HunterAutoRow[] }
export function readHunterAuto(json: unknown): HunterAuto {
  const o = need(json, 'hunter auto state');
  return {
    enabled: bool(o['enabled']), studyDate: str(o['study_date'], 12),
    rows: list(o['rows'], 2000).flatMap((r): HunterAutoRow[] => {
      const q = isObj(r) ? str(r['quoter_id'], 48) : null;
      return q === null || !isObj(r) ? [] : [{ quoter: q, buySource: str(r['buy_source'], 12), sellSource: str(r['sell_source'], 12), buyWritten: num(r['buy_written']), sellWritten: num(r['sell_written']), sessions: int(r['sessions']), positionLots: int(r['position_lots']), flags: strs(r['flags'], 12, 32), rule: str(r['rule'], 12), writtenAt: time(r['written_at']) }];
    }),
  };
}

export interface RollPair {
  readonly pairId: string; readonly order: number | null; readonly rollId: number | null; readonly nearId: number | null; readonly farId: number | null; readonly etfId: number | null;
  readonly nearSettlement: string | null; readonly farSettlement: string | null; readonly version: number | null; readonly appliedVersion: number | null;
  readonly updatedBy: string | null; readonly updatedAt: number | null; readonly appliedBy: string | null; readonly appliedAt: number | null; readonly etfPerFuture: number | null; readonly rollDays: number | null;
}
export function readRollPairs(json: unknown): RollPair[] {
  return needList(need(json, 'roll pairs')['pairs'], 'roll pairs').slice(0, 200).flatMap((r): RollPair[] => {
    if (!isObj(r)) return [];
    const d = obj(r['definition']); const id = str(d['pair_id'], 48);
    return id === null ? [] : [{
      pairId: id, order: int(d['display_order']), rollId: int(d['roll_instrument_id']), nearId: int(d['near_instrument_id']), farId: int(d['far_instrument_id']), etfId: int(d['etf_instrument_id']),
      nearSettlement: str(d['near_settlement'], 12), farSettlement: str(d['far_settlement'], 12), version: int(r['version']), appliedVersion: int(r['applied_version']),
      updatedBy: str(r['updated_by'], 40), updatedAt: time(r['updated_at']), appliedBy: str(r['applied_by'], 40), appliedAt: time(r['applied_at']), etfPerFuture: num(r['etf_per_future']), rollDays: num(obj(r['calculation'])['roll_days']),
    }];
  });
}

export interface RollChecks { readonly sessionDay: string | null; readonly enabled: boolean | null; readonly blockEnforced: boolean | null; readonly checks: (CheckSummary & { pairId: string; symbol: string | null })[] }
export function readRollChecks(json: unknown): RollChecks {
  const o = need(json, 'roll checks');
  return {
    sessionDay: str(o['session_day'], 12), enabled: bool(o['enabled']), blockEnforced: bool(o['block_enforced']),
    checks: Object.entries(obj(o['checks'])).slice(0, 200).flatMap(([k, r]) => { const c = checkSummary(r); const id = str(k, 48); return c === null || id === null || !isObj(r) ? [] : [{ ...c, pairId: id, symbol: str(r['symbol'], 32) }]; }),
  };
}

export interface MaInt {
  readonly serverDate: string | null; readonly schemaOk: boolean | null; readonly days: number | null; readonly windowMin: number | null;
  readonly saved: number; readonly rows: { instrumentId: string; tradeDate: string | null; validSamples: number | null; savedAt: number | null; savedBy: string | null }[];
  readonly job: { enabled: boolean | null; fireAt: string | null; lastFired: string | null }; readonly reportingSeats: { seat: string; at: number | null }[];
}
export function readMaInt(json: unknown): MaInt {
  const o = need(json, 'ma-int state');
  const s = obj(o['settings']); const j = obj(o['job']);
  // The saved values themselves are averages of a measured market interval: only that a row was saved, when and by whom, is kept.
  const rows = Object.entries(obj(o['saved_today'])).slice(0, 1000).flatMap(([k, r]) => (isObj(r) && /^[\w.-]{1,40}$/.test(k) ? [{ instrumentId: k, tradeDate: str(r['trade_date'], 12), validSamples: int(r['valid_samples']), savedAt: time(r['saved_at']), savedBy: str(r['saved_by'], 40) }] : []));
  return {
    serverDate: str(o['server_date_et'], 12), schemaOk: bool(o['schema_ok']), days: int(s['days']), windowMin: int(s['window_min']),
    saved: Object.keys(obj(o['saved'])).length, rows,
    job: { enabled: bool(j['enabled']), fireAt: str(j['fire_at_et'], 8), lastFired: str(j['last_fired_date'], 12) },
    reportingSeats: Object.entries(obj(o['reporting_seats'])).slice(0, 32).flatMap(([k, v]) => (/^[\w .-]{1,40}$/.test(k) ? [{ seat: k, at: time(v) }] : [])),
  };
}

export interface StockGuards { readonly singleCap: number | null; readonly outstandingCap: number | null; readonly diffPct: number | null; readonly maxSingle: number | null; readonly by: string | null; readonly at: number | null }
export function readStockGuards(json: unknown): StockGuards {
  const o = need(json, 'stock guards');
  return { singleCap: num(o['stock_notional_single_order_cap']), outstandingCap: num(o['stock_notional_outstanding_cap']), diffPct: num(o['nyse_diff_from_mid_pct']), maxSingle: int(o['nyse_max_single_order']), by: str(o['updated_by'], 40), at: time(o['updated_at']) };
}

// ------------------------------------------------------------------ Meridian

const instruments = (json: unknown, what: string): [string, Obj][] => Object.entries(obj(need(json, what)['instruments'])).slice(0, 5000).flatMap(([k, v]): [string, Obj][] => (isObj(v) ? [[k, v]] : []));

export interface HunterRow {
  readonly instrumentId: number; readonly armed: boolean; readonly engineArmed: boolean | null; readonly orderAmount: number | null; readonly stackMax: number | null; readonly sellStackMax: number | null;
  readonly usedBuy: number; readonly usedSell: number; readonly availBuy: number | null; readonly availSell: number | null; readonly uncoveredNow: number; readonly uncoveredTotal: number; readonly misses: number;
  readonly halted: boolean; readonly haltReason: number | null; readonly profitValid: boolean | null; readonly at: number | null;
}
export function readHunterState(json: unknown): HunterRow[] {
  return instruments(json, 'hunter state').flatMap(([k, r]): HunterRow[] => {
    const id = idOf(r['instrument_id']) ?? idOf(k);
    return id === null ? [] : [{
      instrumentId: id, armed: r['armed'] === true, engineArmed: bool(r['engine_armed']), orderAmount: int(r['ord_am']), stackMax: int(r['stack_max']), sellStackMax: int(r['sell_stack_max']),
      usedBuy: int(r['stack_used_buy']) ?? 0, usedSell: int(r['stack_used_sell']) ?? 0, availBuy: int(r['stack_avail_buy']), availSell: int(r['stack_avail_sell']),
      uncoveredNow: int(r['uncovered_now']) ?? 0, uncoveredTotal: int(r['uncovered_total']) ?? 0, misses: int(r['misses']) ?? 0,
      halted: r['halted'] === true, haltReason: int(r['halt_reason']), profitValid: bool(r['profit_valid']), at: nsToMs(r['engine_ts_ns']),
    }];
  });
}

export interface AutoCenterRow { readonly symbol: string; readonly instrumentId: number | null; readonly state: string | null; readonly autoOn: boolean; readonly quoting: boolean; readonly saturated: boolean; readonly warn: boolean; readonly frozen: boolean; readonly appliedTicks: number | null; readonly capTicks: number | null; readonly sampleAgeMs: number | null }
export function readAutoCenter(json: unknown): AutoCenterRow[] {
  return instruments(json, 'auto-centre state').flatMap(([k, r]): AutoCenterRow[] => {
    const symbol = str(r['symbol'], 32) ?? str(k, 32);
    return symbol === null ? [] : [{ symbol, instrumentId: idOf(r['instrument_id']), state: str(r['state'], 16), autoOn: r['auto_on'] === true, quoting: r['quoting'] === true, saturated: r['saturated'] === true, warn: r['warn'] === true, frozen: r['frozen'] === true, appliedTicks: int(r['applied_ticks']), capTicks: int(r['effective_cap_ticks']), sampleAgeMs: num(r['sample_age_ms']) }];
  });
}

export interface VolbotRow {
  readonly symbol: string; readonly instrumentId: number | null; readonly state: string | null; readonly active: boolean; readonly netPosition: number | null; readonly totalVolume: number | null; readonly sessionVolume: number | null;
  readonly iterations: number | null; readonly timeouts: number | null; readonly participation: number | null; readonly restingSide: string | null; readonly restingQty: number | null;
  readonly killSwitch: boolean; readonly sessionLimit: boolean; readonly hasOrphan: boolean; readonly degradedTape: boolean; readonly lastAbort: string | null; readonly at: number | null;
  /** What the engine says of itself beyond the counts: its modes, the flags of a cancel or a gate, the version and the parameters it applied. No price: the event, resting and manual prices of the frame are not taken. */
  readonly ladderMode: string | null; readonly startingSideMode: string | null; readonly flags: string[]; readonly orphanRemaining: number | null; readonly cancelAttempts: number | null; readonly configVersion: number | null;
  readonly applied: { minVolume: number | null; minDirectionChanges: number | null; timeWindowSec: number | null; sizePerIteration: number | null; maxVolume: number | null; eventTimeoutSec: number | null; maxNetPosition: number | null; startingSideMode: string | null; tieBreakSide: string | null; ladderMode: string | null } | null;
}
/** The yes/no marks of a VolBot frame that an operator reads, by the frame's own key, in words. */
const VOLBOT_FLAGS: readonly (readonly [string, string])[] = [['cancel_pending', 'cancel pending'], ['cancel_unconfirmed', 'cancel unconfirmed'], ['exec_gate_blocked', 'execution gate blocked'], ['tape_dormant', 'tape dormant'], ['closing', 'closing'], ['params_forced_off', 'parameters forced off'], ['session_count_discrepancy', 'session count discrepancy'], ['manual_fv_set', 'manual fair value set'], ['manual_side_set', 'manual side set'], ['resting_order', 'order resting']];

export function readVolbot(json: unknown): VolbotRow[] {
  return instruments(json, 'volbot state').flatMap(([k, r]): VolbotRow[] => {
    const symbol = str(r['symbol'], 32) ?? str(k, 32);
    return symbol === null ? [] : [{
      symbol, instrumentId: idOf(r['instrument_id']), state: str(r['state'], 20), active: r['active'] === true, netPosition: int(r['net_position']), totalVolume: int(r['total_volume']), sessionVolume: int(r['session_volume']),
      iterations: int(r['iterations']), timeouts: int(r['timeout_count']), participation: int(r['participation_count']), restingSide: str(r['resting_side'], 4), restingQty: int(r['resting_qty']),
      killSwitch: r['kill_switch'] === true, sessionLimit: r['session_limit_reached'] === true, hasOrphan: r['has_orphan'] === true, degradedTape: r['degraded_tape'] === true, lastAbort: str(r['last_abort_reason'], 32), at: nsToMs(r['timestamp_ns']),
      ladderMode: modeWord(r['ladder_mode']), startingSideMode: modeWord(r['starting_side_mode']), flags: VOLBOT_FLAGS.filter(([k]) => r[k] === true).map(([, w]) => w),
      orphanRemaining: int(r['orphan_remaining']), cancelAttempts: int(r['cancel_attempts']), configVersion: int(r['config_version']),
      applied: isObj(r['applied']) ? ((a) => ({ minVolume: int(a['min_volume']), minDirectionChanges: int(a['min_direction_changes']), timeWindowSec: int(a['time_window_sec']), sizePerIteration: int(a['size_per_iteration']), maxVolume: int(a['max_volume']), eventTimeoutSec: int(a['event_timeout_sec']), maxNetPosition: int(a['max_net_position']), startingSideMode: modeWord(a['starting_side_mode']), tieBreakSide: modeWord(a['fv_tie_break_side']), ladderMode: modeWord(a['ladder_mode']) }))(r['applied']) : null,
    }];
  });
}

export interface RollHunterRow { readonly symbol: string; readonly instrumentId: number | null; readonly state: string | null; readonly ratesValid: boolean; readonly twoSided: boolean; readonly stale: boolean; readonly buyAvail: number | null; readonly sellAvail: number | null; readonly buyCap: number | null; readonly sellCap: number | null; readonly appliedVersion: number | null; readonly ownAtTouch: boolean | null; readonly unbound: boolean | null; readonly at: number | null }
export function readRollHunter(json: unknown): RollHunterRow[] {
  return instruments(json, 'roll hunter state').flatMap(([k, r]): RollHunterRow[] => {
    const symbol = str(r['symbol'], 32) ?? str(k, 32);
    return symbol === null ? [] : [{ symbol, instrumentId: idOf(r['instrument_id']), state: str(r['state'], 16), ratesValid: r['rates_valid'] === true, twoSided: r['two_sided'] === true, stale: r['stale'] === true, buyAvail: int(r['buy_avail']), sellAvail: int(r['sell_avail']), buyCap: int(r['buy_cap']), sellCap: int(r['sell_cap']), appliedVersion: int(r['applied_version']), ownAtTouch: bool(r['own_at_touch']), unbound: bool(r['unbound']), at: nsToMs(r['timestamp_ns']) }];
  });
}

export interface RollHedgeRow { readonly pairId: string; readonly rollId: number | null; readonly etfId: number | null; readonly etfSymbol: string | null; readonly etfPerFuture: number | null; readonly state: string | null; readonly rdState: string | null; readonly ageMs: number | null; readonly flag: string | null; readonly savedVersion: number | null; readonly etfPerRoll: number | null; readonly rollDays: number | null }
export function readRollHedge(json: unknown): RollHedgeRow[] {
  return needList(need(json, 'roll hedge state')['pairs'], 'roll hedge pairs').slice(0, 200).flatMap((r): RollHedgeRow[] => {
    const id = isObj(r) ? str(r['pair_id'], 48) : null;
    return id === null || !isObj(r) ? [] : [{ pairId: id, rollId: int(r['roll_instrument_id']), etfId: int(r['etf_instrument_id']), etfSymbol: str(r['etf_symbol'], 32), etfPerFuture: num(r['etf_per_future']), state: str(r['state'], 12), rdState: str(r['rd_state'], 12), ageMs: num(r['age_ms']), flag: str(r['flag'], 16), savedVersion: int(r['saved_version']), etfPerRoll: num(r['etf_per_roll']), rollDays: num(r['roll_days']) }];
  });
}

export interface Nets { readonly futures: number; readonly etf: number; readonly revcon: number }
const nets = (v: unknown): Nets => { const o = obj(v); return { futures: int(o['net_futures']) ?? 0, etf: int(o['net_etf']) ?? 0, revcon: int(o['net_revcon']) ?? 0 }; };
export interface BreakdownRow { readonly instrumentId: number; readonly symbol: string | null; readonly physical: Nets; readonly books: Readonly<Partial<Record<SeatGroup, Nets>>>; readonly drift: boolean }
export function readBreakdown(json: unknown): BreakdownRow[] {
  return needList(json, 'position breakdown').slice(0, 5000).flatMap((r): BreakdownRow[] => {
    if (!isObj(r)) return [];
    const id = int(r['instrument_id']);
    if (id === null) return [];
    const books: Partial<Record<SeatGroup, Nets>> = {};
    for (const [k, v] of Object.entries(obj(r['books'])).slice(0, 16)) { const g = seat(k); if (g !== null) books[g] = nets(v); }
    return [{ instrumentId: id, symbol: str(r['symbol'], 32), physical: nets(r['physical']), books, drift: r['drift'] === true }];
  });
}

export interface CreditLine {
  readonly enabled: boolean | null; readonly available: boolean | null; readonly reason: string | null; readonly ageSeconds: number | null; readonly maxAgeSeconds: number | null; readonly remote: boolean;
  readonly state: string | null; readonly level: string | null; readonly utilPct: number | null; readonly limitUsd: number | null; readonly long: number | null; readonly short: number | null; readonly total: number | null;
  readonly fileDate: string | null; readonly fileStale: boolean | null; readonly groups: { name: string; total: number | null; limitUsd: number | null; utilPct: number | null; level: string | null }[];
}
export function readCreditLine(json: unknown): CreditLine {
  const o = need(json, 'credit line'); const r = obj(o['result']); const f = obj(r['firm']);
  return {
    enabled: bool(o['enabled']), available: bool(o['available']), reason: words(o['reason'], 120), ageSeconds: num(o['age_seconds']), maxAgeSeconds: num(o['max_age_seconds']), remote: o['remote'] === true,
    state: str(r['state'], 16), level: str(r['level'], 8), utilPct: num(r['util_pct']), limitUsd: num(r['limit_usd']), long: num(f['long']), short: num(f['short']), total: num(f['total']),
    fileDate: str(r['file_business_date'], 12), fileStale: bool(r['file_stale']),
    groups: list(r['groups'], 40).flatMap((g) => { const n = isObj(g) ? str(g['name'], 40) : null; return n === null || !isObj(g) ? [] : [(() => {
      // A group's total is quantity x the clearer's price. Over one symbol that is a price for whoever knows the position,
      // so the figures of a group are kept only when it holds at least two symbols; its level is kept always.
      const many = (int(g['symbols']) ?? 0) >= 2;
      return { name: n, total: many ? num(g['total']) : null, limitUsd: num(g['limit_usd']), utilPct: many ? num(g['util_pct']) : null, level: str(g['level'], 8) };
    })()]; }),
  };
}

export interface ForwardEntry { readonly id: number; readonly seat: SeatGroup | null; readonly type: string | null; readonly strike: number | null; readonly expiry: string | null; readonly lots: number | null; readonly status: string | null; readonly bookedBy: string | null; readonly bookedAt: number | null }
export interface ForwardRow { readonly instrumentId: number; readonly symbol: string | null; readonly lots: number | null; readonly openEntries: number | null; readonly entries: ForwardEntry[] }
export interface ForwardBook { readonly gateMode: string | null; readonly rows: ForwardRow[] }
export function readForward(json: unknown): ForwardBook {
  const o = need(json, 'forward book');
  return {
    gateMode: str(o['gate_mode'], 12),
    rows: list(o['forwards'], 1000).flatMap((r): ForwardRow[] => {
      if (!isObj(r)) return [];
      const id = int(r['instrument_id']);
      return id === null ? [] : [{
        instrumentId: id, symbol: str(r['symbol'], 32), lots: int(r['forward_lots']), openEntries: int(r['open_entries']),
        entries: list(r['entries'], 200).flatMap((e): ForwardEntry[] => { const eid = isObj(e) ? int(e['entry_id']) : null; return eid === null || !isObj(e) ? [] : [{ id: eid, seat: seat(e['seat_group']), type: str(e['type'], 12), strike: num(e['strike']), expiry: str(e['expiry'], 12), lots: int(e['lots']), status: str(e['status'], 10), bookedBy: str(e['booked_by'], 40), bookedAt: time(e['booked_at']) }]; }),
      }];
    }),
  };
}

export interface RegCard { readonly id: string; readonly symbol: string | null; readonly instrumentId: number | null; readonly seat: SeatGroup | null; readonly state: string | null; readonly enabled: boolean | null; readonly inSession: boolean | null; readonly compliantNow: boolean | null; readonly spread: string | null; readonly amount: string | null; readonly outSeconds: number | null; readonly restingKnown: boolean | null; readonly blocked: string | null }
export interface Regulation { readonly enabled: boolean | null; readonly available: boolean | null; readonly reason: string | null; readonly sampleAgeMs: number | null; readonly cards: RegCard[]; readonly events: { event: string | null; severity: string | null; at: number | null; symbol: string | null; seat: SeatGroup | null; backReason: string | null }[] }
function regCard(r: unknown): RegCard | null {
  if (!isObj(r)) return null;
  const id = str(r['id'], 48);
  // The card's bid, ask and spread are the desk's resting quote: they are prices at the market and are not kept.
  return id === null ? null : { id, symbol: str(r['symbol'], 32), instrumentId: int(r['instrument_id']), seat: seat(r['seat']), state: str(r['state'], 12), enabled: bool(r['enabled']), inSession: bool(r['in_session']), compliantNow: bool(r['compliant_now']), spread: str(r['spd_state'], 8), amount: str(r['amt_state'], 8), outSeconds: num(r['out_seconds']), restingKnown: bool(r['resting_known']), blocked: str(r['blocked_reason_name'], 40) };
}
export function readRegulation(json: unknown): Regulation {
  const o = need(json, 'regulation state');
  return {
    enabled: bool(o['enabled']), available: bool(o['available']), reason: words(o['reason'], 120), sampleAgeMs: num(o['sample_age_ms']),
    cards: list(o['cards'], 2000).flatMap((r) => { const c = regCard(r); return c ? [c] : []; }),
    events: list(o['recent_events'], 200).flatMap((e) => { if (!isObj(e)) return []; const c = regCard(e['card']); return [{ event: str(e['event'], 12), severity: str(e['severity'], 10), at: nsToMs(e['timestamp_ns']), symbol: c?.symbol ?? null, seat: c?.seat ?? null, backReason: str(e['back_reason'], 16) }]; }),
  };
}

export interface PosCheck {
  readonly enabled: boolean | null; readonly available: boolean | null; readonly reason: string | null; readonly ok: boolean | null; readonly ageSeconds: number | null; readonly remote: boolean;
  readonly lastRun: { id: number | null; pressedAt: number | null; pressedBy: string | null; businessDate: string | null; expectedDate: string | null; stale: boolean | null; result: string | null; failure: string | null } | null;
  readonly rowsTotal: number | null; readonly rowsNotMatch: number | null;
  readonly rows: { instrument: string; type: string | null; abnNet: number | null; oursNet: number | null; diff: number | null; status: string | null; explanation: string | null }[];
}
export function readPosCheck(json: unknown): PosCheck {
  const o = need(json, 'position check'); const r = isObj(o['run']) ? o['run'] : null;
  return {
    enabled: bool(o['enabled']), available: bool(o['available']), reason: words(o['reason'], 120), ok: bool(o['ok']), ageSeconds: num(o['age_seconds']), remote: o['remote'] === true,
    // The accounts used and the per-account lines are not kept.
    lastRun: r ? { id: int(r['run_id']), pressedAt: time(r['pressed_at']), pressedBy: str(r['pressed_by'], 40), businessDate: str(r['business_date'], 12), expectedDate: str(r['expected_date'], 12), stale: bool(r['stale']), result: str(r['result'], 16), failure: words(r['failure_reason'], 120) } : null,
    rowsTotal: int(o['rows_total']), rowsNotMatch: int(o['rows_not_match']),
    rows: list(o['rows'], 200).flatMap((x) => { const i = isObj(x) ? str(x['instrument'], 40) : null; return i === null || !isObj(x) ? [] : [{ instrument: i, type: str(x['instrument_type'], 16), abnNet: int(x['abn_net']), oursNet: int(x['ours_net']), diff: int(x['diff']), status: str(x['status'], 12), explanation: words(x['explanation'], 120) }]; }),
  };
}

export interface GuardianSession { readonly id: string; readonly state: string | null; readonly seat: SeatGroup | null; readonly killOnly: boolean; readonly controller: string | null; readonly version: string | null; readonly heartbeatAgeMs: number | null; readonly fresh: boolean | null; readonly presence: string | null; readonly quoteStopFired: boolean; readonly lastKillAt: number | null; readonly lastKillReason: string | null; readonly rearmAllowed: boolean | null }
export interface Guardian { readonly deadManTimeoutMs: number | null; readonly gate: { ok: boolean | null; reason: string | null; hbAgeMs: number | null; enforced: boolean | null }; readonly sessions: GuardianSession[] }
export function readGuardian(json: unknown): Guardian {
  const o = need(json, 'guardian sessions'); const g = obj(o['gate']);
  if (!Array.isArray(o['sessions'])) throw new Unreadable('guardian has no sessions list');
  return {
    deadManTimeoutMs: int(o['dead_man_timeout_ms']), gate: { ok: bool(g['ok']), reason: str(g['reason'], 40), hbAgeMs: num(g['hb_age_ms']), enforced: bool(g['enforced']) },
    sessions: list(o['sessions'], 64).flatMap((r): GuardianSession[] => {
      const id = isObj(r) ? str(r['guardian_id'], 48) : null;
      const kill = isObj(r) ? num(r['last_kill_request_ms']) : null;
      // A seat label that is no seat of ours is another desk's session: it is left out, never taken for the site's own.
      if (isObj(r) && typeof r['seat'] === 'string' && r['seat'].trim() !== '' && seat(r['seat']) === null) return [];
      return id === null || !isObj(r) ? [] : [{ id, state: str(r['state'], 12), seat: seat(r['seat']), killOnly: r['kill_only'] === true, controller: str(r['controller_name'], 40), version: str(r['client_version'], 24), heartbeatAgeMs: ((v) => (v !== null && v < 0 ? null : v))(num(r['heartbeat_age_ms'])), fresh: bool(r['heartbeat_fresh']), presence: str(r['last_presence'], 10), quoteStopFired: r['quote_stop_fired'] === true, lastKillAt: kill !== null && kill > 0 ? kill : null, lastKillReason: words(r['last_kill_reason'], 80), rearmAllowed: bool(r['rearm_allowed']) }];
    }),
  };
}

export interface OtcDeal { readonly id: number; readonly symbol: string | null; readonly etfPrice: number | null; readonly etfQty: number | null; readonly futuresPrice: number | null; readonly futuresQty: number | null; readonly kind: string | null; readonly bookedBy: string | null; readonly bookedAt: number | null; readonly seat: SeatGroup | null; readonly sessionDate: string | null; readonly voided: boolean; readonly engineAck: string | null; readonly countsInPnl: boolean | null }
export function readOtc(json: unknown): OtcDeal[] {
  return needList(json, 'otc deals').slice(0, 1000).flatMap((r): OtcDeal[] => {
    if (!isObj(r)) return [];
    const id = int(r['booking_id']);
    // The fair-value anchors captured at booking (nav, base_future) are reference prices and are not kept; the deal's own prices are.
    // The realised P&L of each leg is not kept either: it is (anchor - the deal's price) x quantity, so the anchor could be worked out of it.
    return id === null ? [] : [{ id, symbol: str(r['instrument_id'], 40), etfPrice: num(r['etf_price']), etfQty: num(r['etf_qty']), futuresPrice: num(r['futures_price']), futuresQty: num(r['futures_qty']), kind: str(r['kind'], 12), bookedBy: str(r['booked_by'], 40), bookedAt: time(r['booked_at']), seat: seat(r['seat_group']), sessionDate: str(r['session_date'], 12), voided: r['voided'] === true, engineAck: str(r['engine_ack'], 12), countsInPnl: bool(r['counts_in_pnl']) }];
  });
}

/** One event of the timeline, whatever its source. `text` has its numbers masked: a message is free text and can state a price. */
export interface TimelineEvent { readonly kind: 'message' | 'hunt' | 'config'; readonly id: string; readonly ts: number; readonly type: string; readonly severity: string | null; readonly source: string | null; readonly seat: SeatGroup | null; readonly instrument: string | null; readonly text: string | null; readonly by: string | null }
/** The name of a kind, a severity or a source: letters, digits and underscores. Anything else is not a name, and a
 *  field that is shown as one must not be a way for a number to pass. */
const label = (v: unknown, max: number): string | null => { const s = str(v, max); return s !== null && /^[A-Za-z][A-Za-z0-9_-]*$/.test(s) ? s : null; };
/** A symbol: it holds a letter and no decimal point. */
const symbol = (v: unknown, max: number): string | null => { const s = str(v, max); return s !== null && /^[A-Za-z0-9][A-Za-z0-9 _:/-]*$/.test(s) && /[A-Za-z]/.test(s) ? s : null; };

export function readMessages(json: unknown): TimelineEvent[] {
  return needList(need(json, 'audit messages')['messages'], 'audit messages').slice(0, 1000).flatMap((r): TimelineEvent[] => {
    if (!isObj(r)) return [];
    // An id is taken whole or not at all: a shortened id is another event's id. Forty characters is what the page can
    // send back to ask for the next page.
    const id = typeof r['id'] === 'string' && /^[\w.:-]{1,40}$/.test(r['id']) ? r['id'] : null;
    const ts = time(r['timestamp']); const type = label(r['type'], 64);
    if (id === null || ts === null || type === null) return [];
    const text = words(r['message'], 240);
    const inSeat = text === null ? null : /\(seat ([A-Z_]{2,20})\)/.exec(text);
    return [{ kind: 'message', id, ts, type, severity: label(r['severity'], 10), source: label(r['source'], 10), seat: inSeat ? seat(inSeat[1]) : null, instrument: symbol(r['instrument'], 32), text, by: null }];
  });
}

export interface HedgeAuto { readonly available: boolean | null; readonly known: boolean | null; readonly ageMs: number | null; readonly groups: Readonly<Partial<Record<SeatGroup, boolean>>> }
export function readHedgeAuto(json: unknown): HedgeAuto {
  const o = need(json, 'hedge-auto state');
  const groups: Partial<Record<SeatGroup, boolean>> = {};
  for (const [k, v] of Object.entries(obj(o['groups'])).slice(0, 16)) { const g = seat(k); if (g !== null && typeof v === 'boolean') groups[g] = v; }
  return { available: bool(o['available']), known: bool(o['known']), ageMs: num(o['age_ms']), groups };
}

/** A seat's own book: the answer of the P&L summary asked with `book=<seat>`. */
export interface SeatBook { readonly pnl: Pnl; readonly positions: Position[]; readonly served: SeatGroup | null }
export function readSeatBook(json: unknown): SeatBook {
  const o = need(json, 'seat book');
  return { pnl: readPnl(o), positions: Array.isArray(o['positions']) ? readPositions(o['positions']) : [], served: seat(o['seat_group']) };
}

// ------------------------------------------------------------------ the named database reads

type DbRow = Readonly<Record<string, string | null>>;
const dint = (v: string | null | undefined): number | null => (typeof v === 'string' && /^-?\d{1,15}$/.test(v) ? Number(v) : null);

export function readHuntRows(rows: readonly DbRow[]): TimelineEvent[] {
  return rows.slice(0, 1000).flatMap((r): TimelineEvent[] => {
    const ns = r['hunt_ts_ns']; const inst = dint(r['instrument_id']);
    if (typeof ns !== 'string' || !/^\d{16,19}$/.test(ns) || inst === null) return [];
    const lots = dint(r['lots']); const side = r['side'] === '0' ? 'buy' : r['side'] === '1' ? 'sell' : '?';
    return [{ kind: 'hunt', id: `${inst}-${ns}`, ts: Math.round(Number(ns) / 1e6), type: 'HUNT_EXECUTED', severity: 'INFO', source: 'APEX', seat: seat(r['seat_group']), instrument: str(r['quoter_id'], 32), text: `hunt ${side} ${lots ?? '?'} lots`, by: null }];
  });
}

export function readConfigRows(rows: readonly DbRow[]): TimelineEvent[] {
  return rows.slice(0, 1000).flatMap((r): TimelineEvent[] => {
    const v = dint(r['version_id']); const ts = time(typeof r['created_at'] === 'string' ? r['created_at'].replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00') : null); const q = str(r['quoter_id'], 48);
    if (v === null || ts === null || q === null) return [];
    const status = str(r['push_status'], 16);
    return [{ kind: 'config', id: String(v), ts, type: r['is_rollback'] === 't' ? 'CONFIG_ROLLBACK' : 'CONFIG_VERSION', severity: status === 'PUSH_FAILED' ? 'WARNING' : 'INFO', source: 'SENTINEL', seat: null, instrument: q, text: `version ${v} ${status ?? ''}${r['change_comment'] ? `: ${words(r['change_comment'], 120) ?? ''}` : ''}`.trim(), by: str(r['user_id'], 40) }];
  });
}

// ------------------------------------------------------------------ the model of one site


const piece = <T>(): Piece<T> => ({ value: null, at: null, error: null, errorAt: null });

export interface TradingModel {
  trader: Piece<TraderState>; quoters: Piece<QuoterCard[]>; catalogue: Piece<CatalogueRow[]>; seatGroups: Piece<SeatGroupsMap>;
  blackout: Piece<BlackoutSeats>; calendar: Piece<BlackoutCalendar>; carry: Piece<CarryRow[]>; carryChecks: Piece<CarryChecks>; carryDaily: Piece<CarryDaily>;
  hunterAuto: Piece<HunterAuto>; rollPairs: Piece<RollPair[]>; rollChecks: Piece<RollChecks>; maInt: Piece<MaInt>; stockGuards: Piece<StockGuards>;
  hunter: Piece<HunterRow[]>; autoCenter: Piece<AutoCenterRow[]>; volbot: Piece<VolbotRow[]>; rollHunter: Piece<RollHunterRow[]>; rollHedge: Piece<RollHedgeRow[]>;
  breakdown: Piece<BreakdownRow[]>; credit: Piece<CreditLine>; forward: Piece<ForwardBook>; regulation: Piece<Regulation>; posCheck: Piece<PosCheck>;
  guardian: Piece<Guardian>; otc: Piece<OtcDeal[]>; hedgeAuto: Piece<HedgeAuto>;
  /** How many events the last answer brought. The events themselves are in the store. */
  messages: Piece<number>; hunts: Piece<number>; configs: Piece<number>;
  books: Record<SeatGroup, Piece<SeatBook>>;
  /** Newest message time seen (ms), newest hunt (ns, as text), newest configuration version. */
  messageCursor: number; huntCursor: string; versionCursor: number;
}

export function emptyTrading(): TradingModel {
  return {
    trader: piece(), quoters: piece(), catalogue: piece(), seatGroups: piece(), blackout: piece(), calendar: piece(), carry: piece(), carryChecks: piece(), carryDaily: piece(),
    hunterAuto: piece(), rollPairs: piece(), rollChecks: piece(), maInt: piece(), stockGuards: piece(), hunter: piece(), autoCenter: piece(), volbot: piece(), rollHunter: piece(), rollHedge: piece(),
    breakdown: piece(), credit: piece(), forward: piece(), regulation: piece(), posCheck: piece(), guardian: piece(), otc: piece(), hedgeAuto: piece(), messages: piece(), hunts: piece(), configs: piece(),
    books: Object.fromEntries(SEAT_GROUPS.map((g) => [g, piece<SeatBook>()])) as Record<SeatGroup, Piece<SeatBook>>,
    messageCursor: 0, huntCursor: '', versionCursor: 0,
  };
}
