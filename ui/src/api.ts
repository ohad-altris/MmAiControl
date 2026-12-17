// The interface's only way to talk to the Core. The session token is kept for this tab only and is
// sent in a header; nothing is stored in a cookie.

const KEY = 'mmctl.token';
let token: string | null = sessionStorage.getItem(KEY);
const lockListeners = new Set<() => void>();

export function onLocked(fn: () => void): () => void {
  lockListeners.add(fn);
  return () => { lockListeners.delete(fn); };
}

export function getToken(): string | null {
  return token;
}

function setToken(t: string | null): void {
  token = t;
  if (t) sessionStorage.setItem(KEY, t); else { sessionStorage.removeItem(KEY); sessionStorage.removeItem('mmctl.askDraft'); sessionStorage.removeItem('mmctl.devDraft'); }
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function call<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (body !== undefined) { headers['Content-Type'] = 'application/json'; headers['X-MMCTL'] = '1'; }
  let res: Response;
  try {
    res = await fetch(path, body === undefined ? { headers, cache: 'no-store', ...(signal ? { signal } : {}) } : { method: 'POST', headers, body: JSON.stringify(body), cache: 'no-store' });
  } catch {
    throw new ApiError(0, 'The Core does not answer.');
  }
  let json: unknown = null;
  try { json = await res.json(); } catch { /* no body */ }
  if (!res.ok) {
    const message = json && typeof json === 'object' && 'error' in json ? String((json).error) : `request failed (${res.status})`;
    if (res.status === 401 && path !== '/api/login') { setToken(null); for (const fn of lockListeners) fn(); }
    throw new ApiError(res.status, message);
  }
  return json as T;
}

// ---- the time scrubber: the moment every estate page shows. Null is now. Kept for this tab only, never sent anywhere but the Core.
let replayAt: number | null = null;
const replayListeners = new Set<() => void>();
export function getReplay(): number | null { return replayAt; }
export function setReplay(at: number | null): void {
  const next = at === null ? null : Math.round(at);
  if (next === replayAt) return;
  replayAt = next;
  for (const fn of replayListeners) fn();
}
export function onReplay(fn: () => void): () => void {
  replayListeners.add(fn);
  return () => { replayListeners.delete(fn); };
}
/** A view of the estate: as it is now, or as it was at the moment the scrubber shows. */
function view<T>(path: string): Promise<T> {
  return call<T>(replayAt === null ? path : `${path}${path.includes('?') ? '&' : '?'}at=${replayAt}`);
}
/** On a view that shows a moment: which moment, whether the application was looking then, and when it last looked before it. */
export interface ReplayNote { at: number; covered: boolean; lookedAt: number | null; keptAt?: number | null }
/** With a window that ends at a moment shown again: the moment, whether the application was looking then, and its last look. */
export interface WindowNote { at: number; covered: boolean; beat: number | null }
export interface Display { motion: boolean; fps: number; density: 'low' | 'normal' | 'high' }
export interface Pulse { id: string; site: SiteId; seat: string | null; side: string; qty: number; venue: string | null; ts: number }
export interface SeatCard { name: string; state: 'both' | 'one' | 'held' | 'off'; size: number }
export interface History { now: number; from: number; every: number; source: string; runs: { from: number; to: number }[] }
export interface Heat {
  site: SiteId; now: number; from: number; to: number; stepMs: number; columns: number[]; read: boolean[]; leftOut: number; replay?: WindowNote;
  rows: { id: number; symbol: string; seat: string | null; max: number; sizes: (number | null)[] }[];
}

/** The quote ribbon of one instrument: our own quantity on each side every ten seconds, and our fills. No price. */
export interface Ribbon {
  site: SiteId; instrument: number; symbol: string; known: boolean;
  /** An instrument the Guard takes out of every answer: nothing of it is known, which is not "nothing rested". */
  withheld: boolean; now: number; from: number; to: number; stepMs: number; columns: number[];
  /** Null: the orders were not read then. `sides` false: written down before each side was kept by itself. */
  cols: ({ bidQty: number | null; askQty: number | null; sides: boolean } | null)[];
  fills: { ts: number; side: string; qty: number; strategy: string | null; seat: string | null }[];
  /** Found and not sent (the newest 300 are); the search stopped before the window's start; fills whose side is neither BUY nor SELL. */
  fillsLeftOut: number; fillsCut: boolean; fillsOtherSide: number; replay?: WindowNote;
}

// ---- the Watcher (iteration 6): fixed rules over what the Core read, incidents, a first diagnosis by the one-shot answer
export type Severity = 'critical' | 'high' | 'medium' | 'low';
export interface Diagnosis {
  state: 'asked' | 'done' | 'failed' | 'waiting' | 'not asked'; by: string; at: number; doneAt: number | null;
  answer: string | null; warnings: string[]; cards: { id: string; title: string }[]; error: string | null; model: string | null; account: string | null;
}
export interface Incident {
  id: number; rule: string; ruleName: string; subject: string; site: SiteId | null; seat: string | null; severity: Severity; title: string;
  opened: number; closed: number | null; closedBy: string | null; acked: number | null; ackedBy: string | null; lastSeen: number;
  /** Not judged since: the reading it rests on is old, or collection is paused. */
  unknownSince: number | null;
  evidence: string[]; wordsAt: number; notes: number; diagnosis: Diagnosis | null;
}
interface WatchState { now: number; watching: boolean; lastTick: number | null; blind: string | null; source: string;
  /** Findings of the last round that could not be told: the reading they rest on was not made or is old. */
  notJudged: number;
  /** Findings that were judged in the last round. Not sent by a Core before 2026-12-16. */
  judged?: number;
  /** Sites this PC never reached since the Core started: their findings are "not read" and are not counted in `notJudged`. */
  notReached?: string[] }
export interface Incidents extends WatchState { rows: Incident[]; more: boolean; replay?: { at: number; covered: boolean } }
export interface IncidentItem extends Incident { now: number; noteList: { id: number; ts: number; by: string; text: string }[]; when: string | null; notSeen: string; canDiagnose: boolean; replay?: { at: number } }
export interface IncidentSummary extends WatchState { open: number; unacked: number; bySeverity: Record<Severity, number>; worst: Severity | null; top: Incident[] }
export interface IncidentMarks { now: number; rows: { id: number; opened: number; closed: number | null; severity: Severity; title: string }[] }
export interface WatchRule {
  /** Subjects the last round found the condition clear for. */
  clear?: number;
  id: string; name: string; when: string; severity: Severity; holdS: number; needsLogin: boolean; notSeen: string; on: boolean;
  limit: { name: string; unit: string; dflt: number; min: number; max: number; value: number } | null; firing: number; notJudged: number;
}
export interface WatchRules extends WatchState {
  rules: WatchRule[]; notWatched: { name: string; why: string }[]; clearS: number;
  diagnosis: { auto: boolean; severities: Severity[]; available: boolean; perHour: number };
}
// ---- the Development page: the two clones as their files say, the builds the boxes report, the records
export interface RepoState {
  name: string; present: boolean; problem: string | null; branch: string | null; head: string | null; master: string | null; headAtMaster: boolean | null; fetchedAt: number | null;
  branches: { name: string; sha: string; atMaster: boolean }[]; branchesLeftOut: number;
}
export interface Development {
  now: number; repos: RepoState[];
  builds: { now: number; source: string; paused: boolean; master: { sha: string; asOf: number } | null;
    sites: { site: SiteId; verdict: string; services: { service: string; label: string; sha: string | null; dirty: boolean | null; builtAt: string | null; stamp: Stamp; error: string | null }[] }[] };
  migrations: { present: boolean; count: number; newest: { n: number; name: string }[]; highest: number | null };
  records: { id: number; source: string; path: string; title: string; lines: number; mtime: number }[];
  index: KnowledgeStatus; notRead: { what: string; why: string }[];
}

export interface Me { user: string; mode: string; idleLeftMs: number }
export type SiteId = 'aur' | 'ny51' | 'ny5';
/** When a value was read, and whether that is longer ago than its rate allows. */
export interface Stamp { at: number | null; stale: boolean }
export interface Link { phase: 'off' | 'opening' | 'up' | 'failed'; detail: string; rttMs: number | null; retryInS: number | null }
export interface Pnl { realised: number; unrealised: number; basis: number; total: number }
export interface SeatView {
  site: SiteId; group: string; label: string; windows: number | null; windowsStamp: Stamp; gateway: { open: boolean | null; siteDisabled: boolean; siteOpen?: boolean | null } | null; gatewayStamp: Stamp;
  pnl: { realised: number; unrealised: number; total: number } | null; openPositions: number; positionsStamp: Stamp; quoting: { both: number; one: number };
  /** The reading of the resting orders the quoting is counted from. Not in what was written down before 2026-12-15. */
  quotingStamp?: Stamp; fills: number; lastFillAt: number | null;
  // With the read-only login (iteration 4). Null where it was not read.
  trader: { site: boolean | null; seat: boolean | null; by: string | null; at: number | null } | null; traderStamp: Stamp;
  blackout: { enabled: boolean | null; locked: boolean | null; lockedUntil: number | null; by: string | null; at: number | null } | null; blackoutStamp: Stamp;
  guardian: { present: boolean | null; sessions: { state: string | null; killOnly: boolean; fresh: boolean | null; presence: string | null; heartbeatAgeMs: number | null; quoteStopFired: boolean }[] } | null; guardianStamp: Stamp;
  hedgeAuto: boolean | null; book: (Pnl & { open: number }) | null; bookStamp: Stamp; bookError: string | null; reasons: string[];
  /** One entry per instrument the seat rests orders on and, with the login, per card that rests nothing. Null when the orders were not read just now. */
  cards?: SeatCard[] | null; cardsRead: boolean; cardsLeftOut: number;
}
/** The state of this application's read-only login at a site. Never a password or a token. */
export interface LoginView { user: string; state: 'no password' | 'not tried' | 'logged in' | 'refused' | 'waiting' | 'failed'; detail: string; since: number | null; until: number | null; meridian: boolean; database: 'no password' | 'not tried' | 'reading' | 'refused' | 'failing'; problem: string | null }
export interface Logins { now: number; source: string; sites: (LoginView & { site: SiteId; verdict: string })[] }
/** A part of a view: its value, when it was read, and why the last read failed. */
export interface Part<T> { value: T | null; stamp: Stamp; error: string | null }
export interface Listed<T> { stamp: Stamp; error: string | null; rows: T[] }
export interface Nets { futures: number; etf: number; revcon: number }
export interface Books {
  site: SiteId; now: number; login: LoginView;
  seats: { group: string; label: string; stamp: Stamp; error: string | null; pnl: Pnl | null; open: number; staleMarks: number; rows: PositionRow[] }[];
  breakdown: Listed<{ instrumentId: number; symbol: string; physical: Nets; books: Record<string, Nets>; drift: boolean }> & { drift: number };
  credit: Part<{ enabled: boolean | null; available: boolean | null; reason: string | null; ageSeconds: number | null; remote: boolean | null; state: string | null; level: string | null; utilPct: number | null; limitUsd: number | null; long: number | null; short: number | null; total: number | null; fileDate: string | null; fileStale: boolean | null; groups: { name: string; total: number | null; limitUsd: number | null; utilPct: number | null; level: string | null }[] }>;
  posCheck: Part<{ enabled: boolean | null; available: boolean | null; reason: string | null; ok: boolean | null; ageSeconds: number | null; lastRun: { pressedAt: number | null; pressedBy: string | null; businessDate: string | null; stale: boolean | null; result: string | null; failure: string | null } | null; rowsTotal: number | null; rowsNotMatch: number | null; rows: { instrument: string | null; type: string | null; abnNet: number | null; oursNet: number | null; diff: number | null; status: string | null; explanation: string | null }[] }>;
  forward: Listed<{ instrumentId: number; symbol: string; lots: number | null; openEntries: number | null; entries: { id: number; seat: string | null; type: string | null; strike: number | null; expiry: string | null; lots: number | null; status: string | null; bookedBy: string | null; bookedAt: number | null }[] }> & { gateMode: string | null };
  otc: Part<{ id: number; symbol: string | null; etfPrice: number | null; etfQty: number | null; futuresPrice: number | null; futuresQty: number | null; kind: string | null; bookedBy: string | null; bookedAt: number | null; seat: string | null; voided: boolean; engineAck: string | null; countsInPnl: boolean | null }[]>;
}
export interface TimelineEvent { site: SiteId; kind: 'message' | 'hunt' | 'config'; id: string; ts: number; type: string; severity: string | null; source: string | null; seat: string | null; instrument: string | null; text: string | null; by: string | null }
export interface Hunters {
  site: SiteId; now: number; login: LoginView;
  hunter: Listed<{ frame?: boolean; enabled?: boolean | null; profitValid?: boolean | null; at?: number | null; instrumentId: number; symbol: string; seat: string | null; armed: boolean | null; engineArmed: boolean | null; orderAmount: number | null; stackMax: number | null; sellStackMax: number | null; usedBuy: number | null; usedSell: number | null; availBuy: number | null; availSell: number | null; uncoveredNow: number | null; uncoveredTotal: number | null; misses: number | null; halted: boolean | null; haltReason: number | null; set: { armed: boolean | null; buySteps: number | null; sellSteps: number | null; stack: number | null; sellStack: number | null; orderAmount: number | null ; alarmBuy?: number | null; alarmSell?: number | null; alarmBuyArmed?: boolean; alarmSellArmed?: boolean } | null }> & { armed: number; halted: number; uncovered: number; noFrame?: number };
  auto: Listed<{ quoter: string; seat: string | null; buySource: string | null; sellSource: string | null; buyWritten: number | null; sellWritten: number | null; sessions: number | null; positionLots: number | null; flags: string[]; rule: string | null; writtenAt: number | null }> & { enabled: boolean | null; studyDate: string | null };
  hedgeAuto: Part<{ available: boolean | null; known: boolean | null; ageMs: number | null; groups: Record<string, boolean> }>;
  hunts: Listed<TimelineEvent> & { database: LoginView['database'] }; series: Point[];
}
export interface Checks { overall: string | null; failed: string[]; blocked: boolean; released: boolean; releasedBy: string | null; checkedAt: number | null; symbol?: string | null; pairId?: string | null; instrumentId?: string | null }
export interface Rolls {
  site: SiteId; now: number; login: LoginView;
  pairs: Listed<{ pairId: string; roll: string | null; near: string | null; far: string | null; etf: string | null; nearSettlement: string | null; farSettlement: string | null; version: number | null; appliedVersion: number | null; updatedBy: string | null; updatedAt: number | null; appliedBy: string | null; appliedAt: number | null; etfPerFuture: number | null; rollDays: number | null; pending: boolean }>;
  checks: Part<{ sessionDay: string | null; enabled: boolean | null; blockEnforced: boolean | null; checks: Checks[] }>;
  hunter: Part<{ symbol: string | null; instrumentId: number; state: string | null; ratesValid: boolean | null; twoSided: boolean | null; stale: boolean | null; buyAvail: number | null; sellAvail: number | null; buyCap: number | null; sellCap: number | null; appliedVersion: number | null; frame?: boolean; seat?: string | null; ownAtTouch?: boolean | null; unbound?: boolean | null; at?: number | null; pairId?: string | null; savedVersion?: number | null; set?: { armed: boolean; buyRate: number | null; sellRate: number | null; orderAmount: number | null; buyStack: number | null; sellStack: number | null; alarmBuyRate: number | null; alarmSellRate: number | null; alarmBuyArmed: boolean; alarmSellArmed: boolean } | null }[]>;
  hedge: Part<{ pairId: string | null; etfSymbol: string | null; etfPerFuture: number | null; state: string | null; rdState: string | null; ageMs: number | null; flag: string | null; savedVersion: number | null; etfPerRoll?: number | null; rollDays?: number | null }[]>;
}
export interface VolbotParams { minVolume: number | null; minDirectionChanges: number | null; timeWindowSec: number | null; sizePerIteration: number | null; maxVolume: number | null; eventTimeoutSec: number | null; maxNetPosition: number | null; startingSideMode: string | null; ladderMode: string | null; tieBreakSide?: string | null }
export interface VolBot {
  site: SiteId; now: number; login: LoginView;
  volbot: Listed<{ symbol: string | null; instrumentId: number; seat: string | null; state: string | null; active: boolean | null; netPosition: number | null; totalVolume: number | null; sessionVolume: number | null; iterations: number | null; timeouts: number | null; participation: number | null; restingSide: string | null; restingQty: number | null; killSwitch: boolean | null; sessionLimit: boolean | null; hasOrphan: boolean | null; degradedTape: boolean | null; lastAbort: string | null; frame?: boolean; at?: number | null; ladderMode?: string | null; startingSideMode?: string | null; flags?: string[]; orphanRemaining?: number | null; cancelAttempts?: number | null; configVersion?: number | null; savedVersion?: number | null; applied?: VolbotParams | null; set?: (VolbotParams & { active: boolean; sessionMaxVolume: number | null }) | null }>;
  autoCenter: Listed<{ symbol: string | null; instrumentId: number; seat: string | null; state: string | null; autoOn: boolean | null; quoting: boolean | null; saturated: boolean | null; warn: boolean | null; frozen: boolean | null; appliedTicks: number | null; capTicks: number | null; sampleAgeMs: number | null }>;
  regulation: Part<{ enabled: boolean | null; available: boolean | null; reason: string | null; cards: { id: string; symbol: string | null; seat: string | null; state: string | null; enabled: boolean | null; inSession: boolean | null; compliantNow: boolean | null; spread: string | null; amount: string | null; outSeconds: number | null; blocked: string | null }[]; events: { event: string | null; severity: string | null; at: number | null; symbol: string | null; seat: string | null }[] }>;
}
export interface QuoterCard {
  id: string; seat: string | null; versionId: number | null; latestVersionId: number | null; pushStatus: string | null; enabled: boolean; pricing: number | null; quoteSide: number | null; instrumentId: number | null; etfInstrumentId: number | null;
  bidDistance: number | null; askDistance: number | null; qty: number | null; bidQty: number | null; askQty: number | null; autoCenter: boolean | null;
  guards: { enabled: boolean | null; maxSingle: number | null; maxOutstanding: number | null; maxLong: number | null; maxShort: number | null } | null; cover: { mode: number | null; etfQty: number | null } | null;
  hunter: { armed: boolean | null; buySteps: number | null; sellSteps: number | null; stack: number | null } | null; volbot: unknown; rollHunter: unknown; roll: unknown; regulation: unknown;
}
export interface Reference {
  site: SiteId; now: number; login: LoginView;
  quoters: Listed<QuoterCard> & { enabled: number; pending: number };
  catalogue: Listed<{ instrumentId: number; symbol: string | null; type: string | null; role: string | null; exchange: string | null; active: boolean | null; seat: string | null; tickSize: number | null; multiplier: number | null; expiry: string | null; referenceOnly: boolean; isSpread: boolean }> & { count: number | null };
  seatGroups: { stamp: Stamp; error: string | null; instruments: number | null; shared: number | null; bySeat: { group: string; instruments: number }[] };
  carry: Part<{ instrumentId: string; index: string | null; etf: string | null; date: string | null; navDate: string | null; baseDate: string | null; dateMismatch: boolean | null; daysToExp: number | null; etfQty: number | null; updatedAt: number | null; dteSuspect: boolean | null }[]>;
  carryChecks: Part<{ enabled: boolean | null; announce: boolean | null; blockEnforced: boolean | null; recorded: boolean | null; sessionDay: string | null; checks: Checks[] }>;
  carryDaily: Part<{ enabled: boolean | null; recorded: boolean | null; sessionDay: string | null; rows: { instrumentId: string; symbol: string | null; kind: string | null; writtenAt: number | null; writtenBy: string | null; daysToExp: number | null }[] }>;
  maInt: Part<{ serverDate: string | null; schemaOk: boolean | null; days: number | null; windowMin: number | null; saved: number | null; rows: { instrumentId: string; tradeDate: string | null; validSamples: number | null; savedAt: number | null; savedBy: string | null }[]; job: { enabled: boolean | null; fireAt: string | null; lastFired: string | null } | null }>;
  stockGuards: Part<{ singleCap: number | null; outstandingCap: number | null; diffPct: number | null; maxSingle: number | null; by: string | null; at: number | null }>;
  calendar: Part<{ settings: { masterEnabled: boolean | null; leadSec: number | null; resumeSec: number | null; threshold: number | null; by: string | null; at: number | null } | null; events: { id: number; at: number | null; country: string | null; name: string | null; relevance: number | null; source: string | null; override: boolean | null; noTime: boolean | null }[]; lastImport: { at: number | null; status: string | null; rows: number | null } | null }>;
  blackout: Part<{ seats: { group: string; enabled: boolean | null; by: string | null; at: number | null }[]; locked: boolean | null; lockedUntil: number | null; leadSec: number | null }>;
  trader: Part<{ enabled: boolean | null; groups: Record<string, { enabled: boolean | null; by: string | null; at: number | null }> }>;
}
export interface Timeline {
  now: number; hours: number; rows: TimelineEvent[]; more: boolean; counts: { ts: number; n: number; bad: number }[];
  sites: { site: SiteId; verdict: string; login: LoginView; messages: { stamp: Stamp; error: string | null }; hunts: { stamp: Stamp; error: string | null }; configs: { stamp: Stamp; error: string | null } }[];
}
export interface Health { service: string; label: string; state: string; ms: number | null; at: number | null; stale?: boolean }
export interface SiteView {
  site: SiteId; verdict: string; link: Link; host: string | null; uptime: string | null; engine: string; engineStamp: Stamp; session: string | null;
  clock: string | null; clockLocked: boolean | null; clockStamp: Stamp; gateway: string | null; gatewayStamp: Stamp; build: string | null; buildsDiffer: boolean; builtAt: string | null;
  health: Health[]; pnl: Pnl | null; pnlStamp: Stamp; openPositions: number; positionsStamp: Stamp; fillsToday: number | null; fillsStamp: Stamp;
  outstanding: number | null; outstandingStamp: Stamp; quoting: { both: number; one: number; orders: number; stamp: Stamp; feedAlive: boolean | null };
  flags: { trader: boolean | null; quoter: boolean | null; submitReady: boolean | null; coverHaltInstruments: number | null } | null; staleFeeds: number | null; quietFeeds?: number | null;
  windows: number | null; windowsStamp: Stamp; deadman: { enabled: boolean | null; armed: boolean | null; disableAll?: boolean | null } | null; deadmanStamp: Stamp; unhedged: number | null; seats: SeatView[];
  collectors: { total: number; ok: number; slow: number; failing: number; backedOff: number; stopped: number; waiting: number; notAsked: number }; login: LoginView;
  /** How late the relay of New York books runs into this site's engine, in milliseconds. Null where the engine reports none. */
  relay: { srcP99Ms: number; transportP99Ms: number | null; clockLocked: boolean | null; fed: number } | null;
  /** Not in what was written down by an earlier version: a page must not fail on a moment shown again. */
  relayStamp?: Stamp; venues?: string[];
}
export interface Master { sha: string; asOf: number }
export interface Estate {
  source: 'off' | 'replay' | 'live'; paused: boolean; pausedBy: string | null; pausedAt: number | null; startedAt: number | null; now: number; fault: string | null; pauseSaved: boolean; sites: SiteView[];
  lastMinute?: Partial<Record<SiteId, { sent: number; failed: number; refused: number }>>; master: Master | null;
  pulses: Pulse[]; display: Display; replay?: ReplayNote;
}
export interface Point { ts: number; value: number }
export interface TaskView { id: string; tier: string; what: string; state: string; intervalMs: number; baseMs: number; lastAt: number | null; lastMs: number | null; lastResult: string | null; runs: number; failures: number }
export interface SiteDetail extends SiteView {
  /** Not in what was written down before 2026-12-15. */
  unhedgedStamp?: Stamp; sentinelStamp?: Stamp;
  /** Not in what was written down before 2026-12-16. */
  dealerwebStamp?: Stamp; ecoStamp?: Stamp; pinsStamp?: Stamp; hostStamp?: Stamp; sessionStamp?: Stamp;
  now: number; master: Master | null; replay?: ReplayNote;
  services: (Health & { checks: Record<string, string>; build: { sha: string | null; dirty: boolean | null; builtAt: string | null } | null; latency: Point[] })[];
  processes: string[];
  engineState: { gatewayOpen: boolean | null; traderEnabled: boolean | null; quoterEnabled: boolean | null; submitReady: boolean | null; coverHaltInstruments: number | null; tpsHeld: number | null; resting: number; restingQty: number; staleFeeds: number; worstTickAgeS: number | null } | null;
  engineStateStamp: Stamp; sentinelState: { activeQuoters: number | null; pendingPushes: number | null } | null;
  conduit: { sessions: number | null; bySeat: Record<string, number>; byPanel: Record<string, number>; watchdogEnabled: boolean | null; watchdogFires: number } | null; conduitStamp: Stamp;
  deadmanStamp: Stamp;
  deadmanState: { enabled: boolean | null; armed: boolean | null; disableAll?: boolean | null; graceSec: number | null; guardianDownSent: number | null; disableAllSent: number | null; seatAware: boolean | null } | null;
  dealerweb: { enabled: boolean | null; state: string | null; mdLoggedOn: boolean | null; siLoggedOn: boolean | null; lastError: string | null; reason?: string | null } | null;
  eco: { running: boolean | null; outcome: string | null; finishedAt: number | null; rows: number | null; tzOk: boolean | null } | null;
  pins: number | null; unhedgedLots: { id: number; openedAt: number | null; symbol: string | null; quoter: string | null; coverMode: string | null; qty: number; price: number | null; reason: string | null }[];
  linkSeries: { ts: number; up: boolean; rttMs: number | null }[]; tasks: TaskView[];
}
export interface Seats { now: number; paused: boolean; source: string; seats: SeatView[]; sites: { site: SiteId; verdict: string; unlabeledWindows: number | null; windows: number | null; windowsStamp: Stamp; deadman: SiteDetail['deadmanState']; deadmanStamp: Stamp }[] }
export interface PositionRow {
  instrumentId: number; symbol: string; type: string | null; seat: string | null; netFutures: number; netEtf: number; netRevcon: number; netRevconStock: number;
  avgEntry: number | null; realised: number; unrealised: number; basis: number; total: number; markStale: boolean; feedStale: boolean | null;
}
export interface Positions { site: SiteId; book: string; now: number; stamp: Stamp; error: string | null; rows: PositionRow[]; totals: Pnl; books: string[];
  /** Null: the unhedged lots were not read. */
  unhedged: number | null; unhedgedStamp?: Stamp }
export interface PnlView { now: number; sites: { site: SiteId; verdict: string; pnl: Pnl | null; stamp: Stamp; error: string | null; bySeat: { group: string; label: string; positions: number; realised: number; unrealised: number; total: number }[]; series: Point[] }[] }
export interface FillRow { site: SiteId; id: string; instrumentId: number; symbol: string; side: string; qty: number; price: number | null; ts: number; strategy: string | null; venue: string | null; seat: string | null }
export interface Fills { now: number; rows: FillRow[]; more: boolean; strategies: string[]; sites: { site: SiteId; sessionDate: string | null; total: number | null; stamp: Stamp; error: string | null }[] }
export interface AccessRow { id: number; ts: number; site: string; service: string; path: string; decision: 'sent' | 'refused'; code: string | null; status: number | null; ms: number | null; bytes: number | null; dropped: number | null; error: string | null }
export interface Access {
  now: number; rows: AccessRow[]; totals: { minute: number; site: string; sent: number; failed: number; refused: number }[];
  routes: { site: string; service: string; path: string; sent: number; failed: number; refused: number; msAvg: number; msMax: number }[];
}
export interface Settings {
  source: string; paused: boolean; pausedBy: string | null; rates: { tier: string; ms: number; min: number; max: number; dflt: number }[]; nonDisplay: { site: SiteId; ids: number[] }[];
  fault: string | null; pauseSaved: boolean;
  store: { bytes: number; capBytes: number; rows: Record<string, number>; oldestMs: number | null; faults: number; lastFault: string | null }; sites: { site: SiteId; link: Link; reads: number; login: LoginView }[];
  display: Display; history: { every: number; keptMs: number };
}
export interface UsageWindow { usedPct: number | null; resetsAt: number | null; passed: boolean }
export interface Account {
  id: string; label: string; connected: boolean; plan: string | null; shared: boolean; inUse: number;
  usage: { fiveHour: UsageWindow; sevenDay: UsageWindow; readAt: number | null };
  /** What Claude Code itself says about the login: asked when the Core starts, every fifteen minutes and on a click. */
  login: { state: 'ok' | 'ended' | 'unknown'; checkedAt: number | null; expiresAt: number | null; tier: string | null; error: string | null };
  /** The weekly limits of single models, from Claude Code's own usage report. */
  models: { name: string; usedPct: number; resetsAt: number | null }[];
  reportAt: number | null;
}
export interface Accounts { accounts: Account[]; recommended: string | null; recommendedFor?: { model: string; account: string | null }; weeklyStop: number; checkEveryMs?: number }
export interface SessionRec {
  id: string; kind: 'work' | 'connect'; repo: string | null; title: string; account: string; accounts: string[]; createdAt: string; lastActiveAt: string;
  state: 'running' | 'stopped'; exitCode: number | null; remote?: boolean;
}
export interface Sessions { sessions: SessionRec[]; cap: number; running: number; repos: string[]; branches?: Record<string, string | null> }

export interface AskCard {
  id: string; tool: string; site: SiteId | null; query: string | null; title: string; at: number | null; stale: boolean; lines: string[];
  page: 'estate' | 'sites' | 'seats' | 'trading' | 'reference' | 'timeline' | 'access' | 'settings' | 'knowledge' | 'incidents'; doc: { id: number; from: number; path: string } | null; cut: boolean;
}
export interface AskCall { at: number; round: number; by: 'core' | 'ai'; tool: string; site: string | null; query: string | null; ok: boolean; card: string | null; note: string; ms: number }
export interface AskAction { title: string; steps: string[]; why: string; cautions: string[] }
export interface AskItem {
  id: string; question: string; by: string; askedAt: number; state: 'gathering' | 'thinking' | 'done' | 'failed' | 'cancelled'; finishedAt: number | null;
  account: string; accountLabel: string; model: string; paused: boolean; source: string; cards: AskCard[]; calls: AskCall[]; rounds: number;
  answer: string | null; cited: string[]; action: AskAction | null; warnings: string[]; error: string | null;
  usage: { ms: number; costUsd: number | null; inputTokens: number | null; outputTokens: number | null } | null; sentChars: number;
}
export interface AskList {
  busy: boolean; current: string | null; account: { account: string; label: string } | null; unavailable: string | null; model: string; perHour: number; usedThisHour: number;
  tools: string[]; collectionPaused: boolean; source: string;
  items: { id: string; question: string; by: string; askedAt: number; state: AskItem['state']; finishedAt: number | null; cards: number; warnings: number; hasAction: boolean }[];
}
export type KnowledgeKind = 'record' | 'runbook' | 'registry' | 'doc' | 'reference';
export interface KnowledgeStatus {
  ready: boolean; building: boolean; builtAt: number | null; docs: number; passages: number; byKind: Record<KnowledgeKind, number>; bySource?: { source: string; docs: number }[]; withheldLines: number; leftOut: number;
  roots: { name: string; present: boolean }[]; error: string | null; lastBuild: { files: number; changed: number; removed: number; leftOut: { path: string; why: string }[]; ms: number } | null;
}
export interface KnowledgeHit { doc: number; source: string; path: string; kind: KnowledgeKind; title: string; heading: string; from: number; to: number; snippet: string; matched: number }
export interface KnowledgeFound { terms: string[]; mode: 'all' | 'any' | 'none'; hits: KnowledgeHit[]; status: KnowledgeStatus; used?: { doc: number; path: string; title: string; uses: number; lastAt: string }[] }
export interface KnowledgeDoc { id: number; source: string; path: string; kind: KnowledgeKind; title: string; lines: number; withheld: number; from: number; text: string[] }

export const api = {
  ask: () => call<AskList>('/api/ask'),
  askItem: (id: string) => call<AskItem>(`/api/ask/item?id=${encodeURIComponent(id)}`),
  askQuestion: (question: string) => call<AskItem>('/api/ask', { question }),
  askCancel: (id: string) => call<{ ok: boolean }>('/api/ask/cancel', { id }),
  knowledge: (q: string, kind: string) => call<KnowledgeFound>(`/api/knowledge?${new URLSearchParams(kind === 'all' ? { q, limit: '30' } : { q, kind, limit: '30' }).toString()}`),
  knowledgeDoc: (id: number, from: number) => call<KnowledgeDoc>(`/api/knowledge/doc?id=${id}&from=${from}`),
  knowledgeRebuild: () => call<{ status: KnowledgeStatus }>('/api/knowledge/rebuild', {}),
  hello: () => call<{ name: string; version: string; users: boolean }>('/api/hello'),
  me: () => call<Me>('/api/me'),
  async login(name: string, password: string): Promise<Me> {
    const r = await call<Me & { token: string }>('/api/login', { name, password });
    setToken(r.token);
    return r;
  },
  async logout(): Promise<void> {
    try { await call('/api/logout', {}); } finally { setToken(null); }
  },
  activity: () => call('/api/activity', {}),
  /** The estate at the moment the scrubber shows. */
  estate: () => view<Estate>('/api/estate'),
  /** The estate now, whatever the scrubber shows: the top bar and the pause button are about now. */
  estateNow: () => call<Estate>('/api/estate'),
  history: () => call<History>('/api/live/history'),
  heat: (site: string, minutes: number) => view<Heat>(`/api/live/heat?site=${encodeURIComponent(site)}&minutes=${minutes}`),
  ribbon: (site: string, instrument: number, minutes: number) => view<Ribbon>(`/api/live/ribbon?site=${encodeURIComponent(site)}&instrument=${instrument}&minutes=${minutes}`),
  setDisplay: (display: Display) => call<Settings>('/api/settings/display', { display }),
  setPaused: (paused: boolean) => call<Estate>('/api/collection', { paused }),
  site: (site: string) => view<SiteDetail>(`/api/live/site?site=${encodeURIComponent(site)}`),
  seats: () => view<Seats>('/api/live/seats'),
  positions: (site: string, book: string) => view<Positions>(`/api/live/positions?site=${encodeURIComponent(site)}&book=${encodeURIComponent(book)}`),
  pnl: () => view<PnlView>('/api/live/pnl'),
  fills: (q: Record<string, string>) => view<Fills>(`/api/live/fills?${new URLSearchParams(q).toString()}`),
  books: (site: string) => view<Books>(`/api/live/books?site=${encodeURIComponent(site)}`),
  hunters: (site: string) => view<Hunters>(`/api/live/hunters?site=${encodeURIComponent(site)}`),
  rolls: (site: string) => view<Rolls>(`/api/live/rolls?site=${encodeURIComponent(site)}`),
  volbot: (site: string) => view<VolBot>(`/api/live/volbot?site=${encodeURIComponent(site)}`),
  reference: (site: string) => view<Reference>(`/api/live/reference?site=${encodeURIComponent(site)}`),
  timeline: (q: Record<string, string>) => view<Timeline>(`/api/live/timeline?${new URLSearchParams(q).toString()}`),
  logins: () => call<Logins>('/api/live/logins'),
  access: (q: Record<string, string>) => view<Access>(`/api/access?${new URLSearchParams(q).toString()}`),
  incidents: (q: Record<string, string>) => view<Incidents>(`/api/incidents?${new URLSearchParams(q).toString()}`),
  incident: (id: number) => view<IncidentItem>(`/api/incidents/item?id=${id}`),
  /** Always about now: the top bar, the rail and the marks on the scrubber. */
  incidentSummary: () => call<IncidentSummary>('/api/incidents/summary'),
  incidentMarks: () => call<IncidentMarks>('/api/incidents/marks'),
  incidentAck: (id: number) => call<IncidentItem>('/api/incidents/ack', { id }),
  incidentNote: (id: number, text: string) => call<IncidentItem>('/api/incidents/note', { id, text }),
  incidentClose: (id: number) => call<IncidentItem>('/api/incidents/close', { id }),
  incidentDiagnose: (id: number) => call<IncidentItem>('/api/incidents/diagnose', { id }),
  watchRules: () => call<WatchRules>('/api/watch/rules'),
  setWatchRule: (id: string, setting: { on: boolean; limit?: number | null }) => call<WatchRules>('/api/watch/rule', { id, setting }),
  setWatchDiagnosis: (diagnosis: { auto: boolean; severities: Severity[] }) => call<WatchRules>('/api/watch/diagnosis', { diagnosis }),
  development: () => call<Development>('/api/development'),
  settings: () => call<Settings>('/api/settings'),
  setRates: (rates: Record<string, number>) => call<Settings>('/api/settings/rates', { rates }),
  accounts: () => call<Accounts>('/api/accounts'),
  setLabel: (id: string, label: string) => call<Accounts>('/api/accounts/label', { id, label }),
  connect: (id: string) => call<SessionRec>('/api/accounts/connect', { id }),
  /** Asks Claude Code about every connected account now: its login and its usage report. Nothing is sent to a model. */
  checkAccounts: () => call<Accounts>('/api/accounts/check', {}),
  sessions: () => call<Sessions>('/api/sessions'),
  start: (repo: string, account: string, title: string, remote = false) => call<SessionRec>('/api/sessions', { repo, account, title, remote }),
  chats: () => call<Chats>('/api/chats'),
  chatNew: (o: { mode: ChatMode; repo?: string; title?: string; model?: string; account?: string; permission?: string }) => call<ChatSummary>('/api/chats', o),
  chatPoll: (id: string, after: number, signal: AbortSignal) => call<ChatView>(`/api/chat?id=${encodeURIComponent(id)}&after=${after}`, undefined, signal),
  chatSearch: (q: string, mode: ChatMode) => call<{ hits: ChatHit[] }>(`/api/chats/search?mode=${mode}&q=${encodeURIComponent(q)}`),
  deskMemory: () => call<{ items: { name: string; at: number; text: string }[] }>('/api/desk/memory'),
  deskMemoryForget: (name: string) => call<{ ok: boolean }>('/api/desk/memory/forget', { name }),
  chatSend: (id: string, text: string) => call<ChatSummary>('/api/chat/send', { id, text }),
  chatPermit: (id: string, o: { requestId: string; allow: boolean; always?: boolean; answers?: Record<string, string>; message?: string }) => call<ChatSummary>('/api/chat/permit', { id, ...o }),
  chatAction: (id: string, action: string, value?: string) => call<ChatSummary>('/api/chat/action', { id, action, value }),
  action: <T = unknown>(id: string, action: string, extra: Record<string, unknown> = {}) => call<T>('/api/sessions/action', { id, action, ...extra }),
};

/** The percentage that counts now: a reading from a window that has since reset counts as 0. */
export function effective(w: UsageWindow): number {
  return w.usedPct === null || w.passed ? 0 : w.usedPct;
}

export type ChatMode = 'trading' | 'dev';
export interface ChatSummary {
  id: string; mode: ChatMode; repo: string | null; title: string; account: string; accountLabel: string; accounts: string[]; auto: boolean; model: string; effort: string; efforts: string[]; permission: string;
  by: string; createdAt: string; lastActiveAt: string; state: 'idle' | 'ready' | 'working' | 'asking'; status: string; costUsd: number; asking: number; permissions: string[];
  info: { model?: string; permissionMode?: string; version?: string; tools?: number; commands?: string[]; agents?: string[]; skills?: number; mcp?: { name: string; status: string }[]; context?: number; contextWindow?: number };
}
export interface ChatTool {
  id: string; name: string; input: unknown; partial: string; state: 'writing' | 'asking' | 'running' | 'done' | 'error' | 'refused'; result: string | null; cut: boolean;
  ask: { requestId: string; kind: 'tool' | 'question' | 'plan'; always: string | null } | null;
  agent: { type: string; about: string; uses: number; tokens: number; status: string } | null;
}
export interface ChatItem {
  id: string; v: number; kind: 'user' | 'text' | 'thinking' | 'tool' | 'note' | 'result'; parent: string | null; at: number; text: string; done: boolean; by?: string; tone?: 'info' | 'warn' | 'error';
  tool?: ChatTool; result?: { ok: boolean; ms: number; costUsd: number | null; inTokens: number | null; outTokens: number | null; turns: number | null; reason: string; sources?: ChatSource[] };
}
export interface ChatSource { tool: string; site: string | null; title: string; read: string | null; state: 'fresh' | 'old' | 'past' | 'file'; doc: number | null; from: number | null; path: string | null }
export interface ChatHit { id: string; mode: ChatMode; title: string; lastActiveAt: string; by: string; snippet: string }
export interface ChatView { chat: ChatSummary; v: number; reset: boolean; items: ChatItem[] }
export interface Chats { chats: ChatSummary[]; cap: number; running: number; models: string[]; repos: string[]; defaultModel: string }
