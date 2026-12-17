/**
 * The Guard's route tables.
 *
 * ALLOW is the complete list of requests the application may send to a box. Anything that does not
 * match an entry exactly is refused locally and never leaves this PC.
 * NEVER is checked first and exists to give a precise reason for the known dangerous reads; removing
 * an entry from NEVER does not allow it (it would still have to be added to ALLOW).
 *
 * Every entry was taken from MarketMaking at 704fc7978 (design section 6).
 */
import type { Service } from '../sites.js';

export interface QueryRule {
  readonly re: RegExp;
  readonly required?: boolean;
  /** The value is a time in milliseconds and must lie within this long before now (a minute of the future is allowed). */
  readonly recentMs?: number;
}

export interface AllowRule {
  readonly service: Service;
  /** Exact path; a segment starting with ':' is a parameter validated by `params`. */
  readonly path: string;
  readonly params?: Readonly<Record<string, RegExp>>;
  /** Allowed query keys. A key that is not listed here is refused. */
  readonly query?: Readonly<Record<string, QueryRule>>;
  /** True for routes that need the read-only login (design 6.2). Refused until a token exists. */
  readonly needsToken?: boolean;
  /**
   * True for a health route whose 503 is an answer in the same shape as its 200 (which dependency is degraded, whether
   * a feature is off). Its body is then kept, scrubbed like any other. No other error body is ever kept.
   */
  readonly errorBody?: true;
  /**
   * Top-level fields of the answer that are lists of instrument keys (ids and symbols) and nothing else, as read in
   * the handler's source. The non-display scrub takes the crude keys out of such a list and keeps the rest of the
   * answer, where its general rule would drop the whole answer for one crude name in a list (`cleanKeyLists`).
   */
  readonly keyLists?: readonly string[];
  /** Smallest gap between two calls of this route on one site. */
  readonly minIntervalMs?: number;
  /** Name of the path parameter that carries an instrument id, for the non-display check. */
  readonly instrumentParam?: string;
  readonly body: 'json' | 'text';
  readonly gives: string;
}

export interface NeverRule {
  readonly re: RegExp;
  readonly reason: string;
}

const ID = /^\d{1,9}$/;
const GROUP = /^(?:MM|SP_SECTORS|CREDIT_FUTURES|ROLL|CRYPTO_CFE)$/;
/** The cursor of /fills/today: Meridian's own sequence number, a plain whole number. */
const SINCE = /^\d{1,15}$/;
/**
 * The books Meridian knows (meridian/internal/seatbook): the whole desk, or one seat. A caller that
 * names no book is given the MM seat's book, not the desk, so the collectors always name one.
 */
/** A time as Sentinel reads it: whole seconds, UTC. */
const RFC3339_Z = /^20\d\d-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\dZ$/;
const BOOK_NAME = /^(?:physical|MM|SP_SECTORS|CREDIT_FUTURES|ROLL|CRYPTO_CFE)$/;

export const NEVER: readonly NeverRule[] = [
  { re: /^\/api\/v1\/orders\/outstanding(\/[^/]*)?$/, reason: 'prunes Meridian\'s manual-order list' },
  { re: /^\/api\/v1\/dte\/probe$/, reason: 'sends a live Bloomberg request and holds the polling lock' },
  { re: /^\/api\/v1\/reports\/.*\/download$/, reason: 'makes further calls to Sentinel and Meridian' },
  { re: /^\/api\/v1\/quoters\/[^/]+\/templates$/, reason: 'can insert a template row' },
  { re: /(^|\/)ws(\/|$)/, reason: 'a socket counts as an operator session' },
  { re: /(^|\/)admin(\/|$)/, reason: 'admin routes are not for a monitor' },
  { re: /^\/api\/v1\/gateway\/auth-probe$/, reason: 'not a monitoring read' },
];

const m = (path: string, gives: string, extra: Partial<AllowRule> = {}): AllowRule => ({
  service: 'meridian', path: `/api/v1${path}`, body: 'json', gives, ...extra,
});
const s = (path: string, gives: string, extra: Partial<AllowRule> = {}): AllowRule => ({
  service: 'sentinel', path: `/api/v1${path}`, body: 'json', gives, needsToken: true, ...extra,
});
const mt = (path: string, gives: string, extra: Partial<AllowRule> = {}): AllowRule =>
  m(path, gives, { needsToken: true, ...extra });

const health = (service: Service): AllowRule => ({ service, path: '/health', body: 'text', gives: 'service health', errorBody: true });
const ready = (service: Service): AllowRule => ({ service, path: '/ready', body: 'text', gives: 'service readiness' });
const build = (service: Service): AllowRule => ({
  service, path: '/api/v1/build-info', body: 'json', gives: 'the exact build running',
});

export const ALLOW: readonly AllowRule[] = [
  // ---- every service: health; the three office Go services also readiness and build identity
  health('meridian'), health('sentinel'), health('pulse'), health('oracle'), health('prism'), health('conduitAdmin'),
  ready('meridian'), ready('sentinel'), ready('pulse'),
  build('meridian'), build('sentinel'), build('pulse'),

  // ---- metrics (plain text)
  { service: 'conduitAdmin', path: '/metrics', body: 'text', gives: 'logged-in windows per seat, dead-man state' },
  { service: 'engineMetrics', path: '/metrics', body: 'text', gives: 'engine state' },
  { service: 'sentinelMetrics', path: '/metrics', body: 'text', gives: 'Sentinel metrics' },

  // ---- Meridian, open routes (design 6.1)
  m('/positions', 'positions for the desk or one seat', { query: { book: { re: BOOK_NAME, required: true } } }),
  m('/positions/summary', 'position totals'),
  m('/positions/allocations', 'roll-book slices'),
  // The id is an instrument id, and the answer holds lot prices: a non-display instrument is never asked for.
  m('/positions/:instrument_id/lots', 'open lots of one position', { params: { instrument_id: ID }, instrumentParam: 'instrument_id' }),
  // Served from memory. `strategy_split` is not allowed: it adds two database scans.
  m('/pnl/summary', 'P&L for the desk or one seat', { query: { book: { re: BOOK_NAME, required: true } } }),
  // With `since` it answers only what is new after that cursor (one cheap count first).
  m('/fills/today', 'today\'s fills, incremental', { query: { since: { re: SINCE }, book: { re: BOOK_NAME, required: true } } }),
  m('/fills', 'fills'),
  m('/fills/sessions', 'fill sessions'),
  m('/market/quotes', 'top of book and physical position per instrument'),
  m('/market/book/:instrument_id', '16 levels per side, last trade, our orders', {
    params: { instrument_id: ID }, instrumentParam: 'instrument_id',
  }),
  m('/orders/working-top', 'our best bid and ask per instrument'),
  m('/orders/outstanding-count', 'count of outstanding orders'),
  m('/gateway', 'gateway open or closed, site'),
  m('/gateway/group/:group', 'gateway open or closed, one seat', { params: { group: GROUP } }),
  m('/unhedged-lots', 'naked lots'),
  m('/risk/last-prices', 'price pins'),
  // Meridian answers this as a CSV download unless JSON is asked for, so the format is required.
  m('/reports/eod', 'the end-of-day report', { query: { format: { re: /^json$/, required: true }, session: { re: /^(?:current|previous)$/ } } }),

  // ---- Pulse, open routes
  // Registered on Pulse's root router, not under /api/v1 (pulse/internal/handler/dealerweb_health.go).
  { service: 'pulse', path: '/health.dealerweb', body: 'json', gives: 'Dealerweb feed health', errorBody: true },
  { service: 'pulse', path: '/api/v1/eco/status', body: 'json', gives: 'economic calendar status' },

  // ---- Sentinel, read-only login (design 6.2). Each was read in the MarketMaking source: none writes for this role.
  // Any error status past Sentinel's token check writes an audit row there, so none of these takes a free
  // parameter, and the collection plan holds a route back after an error answer.
  s('/trader/state', 'TRADER state of the site and of each seat'),
  // Served from a body cache that Conduit and Meridian keep warm.
  s('/quoters/configs', 'every quoter configuration'),
  // `/quoters/:id` is deliberately not here: it answers 404 for a name with no active version, and a 404
  // writes an audit row on Sentinel. The same body is an element of /quoters/configs. `/quoters` (the names
  // alone) is not here either: Sentinel fetches every configuration to build it, and the names are in the same answer.
  s('/instruments', 'instrument table'),
  // `shared` is the list of keys of the instruments no seat owns (Sentinel's SharedKeys: decimal ids and symbols). At
  // AUR it names the crude reference contracts, and without the declaration the whole answer was dropped (found on
  // the first real login, 2026-12-16).
  s('/seat-groups', 'which seat owns which instrument', { keyLists: ['shared'] }),
  s('/blackout/seat-states', 'blackout switch per seat, and whether a window is on'),
  // Without a window it answers 40 days of events. An unreadable time is silently ignored by Sentinel, so the
  // shape is checked here: whole seconds, UTC.
  s('/blackout/calendar', 'blackout calendar', { query: { from: { re: RFC3339_Z, required: true }, to: { re: RFC3339_Z, required: true } } }),
  s('/carry', 'carry reference'),
  s('/carry/daily', 'the day\'s recorded carry references'),
  s('/carry/checks', 'carry checks of the day'),
  s('/hunters/auto-state', 'hunter auto thresholds'),
  s('/roll/pairs', 'roll pairs'),
  s('/roll/checks', 'roll checks of the day'),
  s('/ma-int/state', 'MA-INT state'),
  s('/guards/stock', 'stock guards'),

  // ---- Meridian, read-only login (design 6.2)
  mt('/hunter/state', 'hunter state'),
  mt('/quoter/auto-center/state', 'auto-centre state'),
  mt('/volbot/state', 'VolBot state'),
  mt('/roll-hunter/state', 'roll hunter state'),
  // Reads Sentinel's pair list through a 10 s cache of Meridian's own.
  mt('/roll-hedge/state', 'roll hedge state', { minIntervalMs: 10_000 }),
  mt('/positions/breakdown', 'net position of each seat\'s book, per instrument'),
  // These two call the other site's Meridian when a remote link is set: at most once a minute.
  mt('/credit-line', 'credit line', { minIntervalMs: 60_000 }),
  mt('/position-check/latest', 'latest position check', { minIntervalMs: 60_000 }),
  // With no book the read-only login is given the MM seat's entries: the book is always named.
  mt('/forward', 'forward bookings', { query: { book: { re: BOOK_NAME, required: true } } }),
  mt('/regulation/state', 'quoting-obligation state'),
  mt('/guardian/sessions', 'Guardian watchdog sessions'),
  // One session's bookings of one book. The plain form (no session) is not allowed.
  mt('/deals/otc', 'OTC deals of the current session', { query: { session: { re: /^current$/, required: true }, book: { re: BOOK_NAME, required: true } } }),
  // Without a recent `since` Meridian reads 30 days of its audit table: both keys are required.
  mt('/audit/messages', 'operator messages since a time', { query: { since: { re: /^1\d{12}$/, required: true, recentMs: 25 * 3_600_000 }, limit: { re: /^(?:[1-9]\d{0,2}|1000)$/, required: true } } }),
  mt('/hunter/hedge-auto/state', 'hedge-auto state'),
];
