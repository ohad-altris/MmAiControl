/**
 * The Watcher's rules: fixed conditions over what the Core already read. Not AI judgement, so they can be
 * tested. A rule misses what was not read: then its finding is `unknown`, and the pages say "not judged".
 *
 * A rule is a function from the facts (`WatchFacts`, made by `collect/live.ts`) to findings. A finding says, for
 * one subject (a site, a seat, this PC), whether the condition holds now (`firing`), does not (`clear`), or cannot
 * be told (`unknown`: the reading it rests on was not made, or is old). Only a reading that is fresh now makes a
 * finding fire or clear: an old reading opens nothing and closes nothing.
 *
 * Nothing here reaches anything, keeps anything or acts on anything. The words of a finding are made of names,
 * counts and times that the views already show; no market price, and no price of a lot or a fill, is put in one.
 */
import type { SeatGroup, Site } from '../sites.js';

/** The name the Watcher signs with where a person's name would stand. No person can have it: a user name has no space and no capital. */
export const WATCHER = 'the Watcher';

export type Severity = 'critical' | 'high' | 'medium' | 'low';
export const SEVERITIES: readonly Severity[] = ['critical', 'high', 'medium', 'low'];

/** A reading with whether it was made on time. `value` is null when it was never made. */
export interface Read<T> { readonly value: T | null; readonly fresh: boolean }

export interface SeatFacts {
  readonly group: SeatGroup; readonly label: string;
  /** Whether the seat can send orders (the site gateway and its own), read just now; null when not. */
  readonly gatewayOpen: boolean | null;
  /** TRADER for the site and for the seat, read just now; null when not read (it needs the login). */
  readonly traderOn: boolean | null;
  /** A blackout window is on for this seat, read just now; null when not read. */
  readonly blackout: boolean | null;
  /** Enabled quoter cards of the seat that rest no order, by name; null when the cards or the orders were not read just now. */
  readonly held: readonly string[] | null;
  /** How many instruments the seat rests orders on; null when not read just now. */
  readonly resting: number | null;
  /** The seat's Guardian watchdog; null when the Guardian was not read just now or the seat has none. */
  /** `sees` is null when the watchdog did not say whether its heartbeat is fresh. */
  readonly guardian: { readonly sees: boolean | null; readonly killed: boolean; readonly quoteStop: boolean; readonly heartbeatAgeMs: number | null } | null;
}

export interface SiteFacts {
  readonly site: Site;
  /** A service of the box answered its health check at least once since the Core started. A box that never did is "not read": its absence is not news. */
  readonly reached: boolean;
  /** The ssh forward to the box. `failedSince`: since when it has failed without having been up again (a retry in between does not end that); null when it is up, was never tried, or was closed on purpose. */
  readonly link: { readonly phase: string; readonly detail: string; readonly failedSince: number | null };
  /** Each service's health, read on time or not. */
  readonly services: readonly { readonly service: string; readonly label: string; readonly state: string; readonly fresh: boolean }[];
  /** The build each service reports. */
  readonly builds: readonly { readonly service: string; readonly sha: string | null; readonly dirty: boolean | null; readonly fresh: boolean }[];
  readonly clockLocked: Read<boolean>;
  readonly engine: Read<{ readonly coverHalt: number | null; readonly tpsHeld: number | null; readonly relay: { readonly srcP99Ms: number; readonly clockLocked: boolean | null; readonly fed: number } | null }>;
  /** Instruments the desk rests orders on whose market-data feed has no tick, by name; null when either was not read just now. */
  readonly staleQuoted: readonly { readonly name: string; readonly ageS: number | null }[] | null;
  /** Open lots without their hedge: how many, since when the oldest, and when that was read; null when not read just now. Never a price. */
  /** The lots opened in the day before the reading (`count`, `oldestAt`), and how many older ones Meridian still lists open (`backlog`). */
  readonly unhedged: { readonly count: number; readonly oldestAt: number | null; readonly readAt: number; readonly backlog?: number } | null;
  /** Messages of severity CRITICAL in the last minutes, by type; null when the messages were not read just now (they need the login). */
  readonly critical: readonly { readonly type: string; readonly ts: number; readonly seat: SeatGroup | null }[] | null;
  /** The read-only login at this site: its state, and whether a password is set at all. */
  readonly login: { readonly state: string; readonly hasPassword: boolean };
  readonly collectors: { readonly total: number; readonly failing: number; readonly backedOff: number };
  readonly seats: readonly SeatFacts[];
}

export interface WatchFacts {
  readonly now: number;
  /** 'off' when the Core reads nothing: then nothing is watched. */
  readonly source: string;
  readonly paused: boolean;
  /** Why the Core paused collection by itself, when it did. */
  readonly fault: string | null;
  /** The commit master pointed at when the local clone was last fetched; null when not known. */
  readonly master: string | null;
  readonly sites: readonly SiteFacts[];
  /** The Claude accounts: how many are connected and how many have room; null when not told. */
  readonly accounts: {
    readonly connected: number; readonly usable: number;
    /** Of the connected accounts: how many Claude Code answered for, how many logins it calls ended, and when each standing login ends (epoch ms). Absent where the logins were not asked. */
    readonly checked?: number; readonly ended?: number; readonly ends?: readonly number[];
  } | null;
}

export type FindingState = 'firing' | 'clear' | 'unknown';
export interface Finding {
  readonly rule: RuleId; readonly subject: string; readonly site: Site | null; readonly seat: SeatGroup | null;
  readonly state: FindingState;
  /** One line that says what is wrong, for a list. Empty when not firing. */
  readonly title: string;
  /** What was read, line by line. Each line is a fact, never a guess. */
  readonly evidence: readonly string[];
}

export interface Limit { readonly name: string; readonly unit: string; readonly dflt: number; readonly min: number; readonly max: number }
export interface RuleDef {
  readonly id: string; readonly name: string;
  /** The condition in words, as the page shows it. */
  readonly when: string;
  readonly severity: Severity;
  /** The condition must hold this long before an incident opens. */
  readonly holdMs: number;
  /** On unless a person switched it off. A rule that would fire on an ordinary day is off until a person wants it. */
  readonly on: boolean;
  readonly limit?: Limit;
  /** True when the rule rests on a reading that needs the read-only login. */
  readonly needsLogin: boolean;
  /** What of the design's rule this one cannot see, in words; empty when nothing. */
  readonly notSeen: string;
}

export const RULES = [
  { id: 'service-down', name: 'Service down', when: 'A service of a box does not answer its health check, while the link to the box is up', severity: 'high', holdMs: 30_000, on: true, needsLogin: false, notSeen: 'A box that has not answered once since the Core started is "not read" and opens nothing: the Core cannot tell a box that went away from one it never reached.' },
  { id: 'build-drift', name: 'Build drift', when: 'Two services of a box run different builds, or one runs a build with uncommitted changes', severity: 'medium', holdMs: 60_000, on: true, needsLogin: false, notSeen: '' },
  { id: 'build-behind', name: 'Build is not master', when: 'A box runs a build that is not the commit master pointed at when the local clone was last fetched', severity: 'low', holdMs: 60_000, on: false, needsLogin: false,
    notSeen: 'Off by default: master moves several times a day and a box takes it only at a launch, so this would be open most of the time. Whether the box is behind or ahead is not known: git is not run.' },
  { id: 'quoter-dark', name: 'Quoter dark', when: 'A seat has enabled quoter cards that rest no order, while its TRADER is on, its gateway is open, no blackout window is on and its Guardian has not fired', severity: 'high', holdMs: 120_000, on: true, needsLogin: true,
    notSeen: 'A card that rests an order on one side only is not flagged: which sides it is meant to quote is not read. Whether a trading window is logged in at the seat is not part of the condition.' },
  { id: 'feed-stale', name: 'Feed stale', when: 'An instrument the desk rests orders on has had no market-data tick for the limit', severity: 'high', holdMs: 30_000, on: true, needsLogin: false, limit: { name: 'No tick for', unit: 's', dflt: 60, min: 10, max: 3600 },
    notSeen: 'An instrument with no order of ours is not flagged: whether its market is open is not read, and a closed market has no ticks.' },
  { id: 'relay', name: 'Relay', when: 'The relay of New York books into the engine at AUR is later than the limit (p99), or its clock is not locked', severity: 'high', holdMs: 30_000, on: true, needsLogin: false, limit: { name: 'Later than', unit: 'ms', dflt: 250, min: 20, max: 10_000 },
    notSeen: 'A RELAY SILENT line in the engine log and the relay units on ny51 are not read: a relay that stopped reporting shows as "not read", not as an incident.' },
  { id: 'presence', name: 'Presence', when: 'A seat\'s Guardian watchdog does not see the operator while the seat\'s gateway is open', severity: 'critical', holdMs: 20_000, on: true, needsLogin: true, notSeen: '' },
  { id: 'guardian-fired', name: 'Guardian fired', when: 'A seat\'s Guardian watchdog fired and was not re-armed, or a quote-stop was sent for the seat', severity: 'high', holdMs: 0, on: true, needsLogin: true, notSeen: '' },
  { id: 'cover-halt', name: 'Cover halt', when: 'The engine holds covering on at least one instrument', severity: 'critical', holdMs: 10_000, on: true, needsLogin: false, notSeen: '' },
  { id: 'naked-lot', name: 'Unhedged lot', when: 'A lot was read open without its hedge, longer than the limit after it was opened', severity: 'high', holdMs: 0, on: true, needsLogin: false, limit: { name: 'Open for', unit: 's', dflt: 60, min: 5, max: 3600 },
    notSeen: 'The lots are read once a minute: the age of a lot is its age when it was read, so a lot is flagged at the first reading that finds it older than the limit, up to a minute late.' },
  { id: 'tps-hold', name: 'Order-rate hold', when: 'The engine is holding orders back at its orders-per-second limit', severity: 'medium', holdMs: 30_000, on: true, needsLogin: false,
    notSeen: 'The CME message budget and the CFE fee budget are not read.' },
  { id: 'clock', name: 'Clock', when: 'A box\'s clock is not locked', severity: 'high', holdMs: 60_000, on: true, needsLogin: false, notSeen: '' },
  { id: 'critical-message', name: 'Critical message', when: 'A box sent a message of severity CRITICAL in the last ten minutes', severity: 'critical', holdMs: 0, on: true, needsLogin: true,
    notSeen: 'The engine log itself is not read: a CRITICAL line that Sentinel did not turn into a message is not seen.' },
  { id: 'link-down', name: 'Link down', when: 'The link from this PC to a box failed and has not been up since', severity: 'high', holdMs: 30_000, on: true, needsLogin: false, notSeen: 'A box that has not answered once since the Core started is "not read" and opens nothing: the Core cannot tell a box that went away from one it never reached.' },
  { id: 'collectors', name: 'Reads failing', when: 'At least the limit of this PC\'s reads of a box are failing or were slowed down', severity: 'medium', holdMs: 60_000, on: true, needsLogin: false, limit: { name: 'Reads', unit: '', dflt: 3, min: 1, max: 50 }, notSeen: 'A box that has not answered once since the Core started is "not read" and opens nothing: the Core cannot tell a box that went away from one it never reached.' },
  { id: 'core-fault', name: 'Collection stopped itself', when: 'The Core paused collection by itself (its database could not be written)', severity: 'critical', holdMs: 0, on: true, needsLogin: false, notSeen: '' },
  { id: 'login-refused', name: 'Read-only login refused', when: 'A password is set for a site and Sentinel refuses the read-only login', severity: 'medium', holdMs: 60_000, on: true, needsLogin: false, notSeen: '' },
  { id: 'accounts', name: 'No Claude account has room', when: 'An account is connected and none has room: chats and diagnoses cannot run', severity: 'low', holdMs: 300_000, on: true, needsLogin: false,
    notSeen: '' },
  { id: 'claude-login', name: 'Claude login ended or ending', when: 'Claude Code says the login of a connected account has ended, or that it ends within the limit', severity: 'medium', holdMs: 300_000, on: true, needsLogin: false,
    limit: { name: 'Ends within', unit: 'days', dflt: 7, min: 1, max: 30 }, notSeen: 'An account Claude Code has not answered for is not judged.' },
] as const satisfies readonly RuleDef[];

export type RuleId = (typeof RULES)[number]['id'];
export const isRuleId = (v: unknown): v is RuleId => typeof v === 'string' && RULES.some((r) => r.id === v);
export const ruleDef = (id: RuleId): RuleDef => RULES.find((r) => r.id === id) as RuleDef;

/** Rules of the design that are not built, and why: the application reads nothing they could rest on. */
export const NOT_WATCHED: readonly { readonly name: string; readonly why: string }[] = [
  { name: 'CME registration', why: 'Whether the weekly registration is stale is not read by this application.' },
  { name: 'CME message budget, CFE fee budget', why: 'Neither budget is on a route this application reads.' },
  { name: 'Relay units on ny51, RELAY SILENT', why: 'The state of a systemd unit and the engine log are not among the four box reads.' },
];

/** What a person set for a rule: on or off, and its limit. Anything else about a rule is fixed. */
export interface RuleSetting { readonly on: boolean; readonly limit: number | null }
export type RuleSettings = Readonly<Partial<Record<RuleId, RuleSetting>>>;

/** A setting as a person may give it: a rule of the list, on or off, a limit inside the rule's bounds. Null for anything else. */
export function cleanRuleSetting(id: unknown, raw: unknown): RuleSetting | null {
  if (!isRuleId(id) || typeof raw !== 'object' || raw === null) return null;
  const v = raw as Record<string, unknown>; const def = ruleDef(id);
  if (typeof v['on'] !== 'boolean') return null;
  if (v['limit'] === undefined || v['limit'] === null) return { on: v['on'], limit: null };
  if (!def.limit || typeof v['limit'] !== 'number' || !Number.isFinite(v['limit'])) return null;
  return { on: v['on'], limit: Math.min(def.limit.max, Math.max(def.limit.min, Math.round(v['limit']))) };
}

export function isOn(id: RuleId, s: RuleSettings): boolean { return s[id]?.on ?? ruleDef(id).on; }
export function limitOf(id: RuleId, s: RuleSettings): number {
  const def = ruleDef(id);
  const set = s[id]?.limit;
  if (!def.limit) return 0;
  return typeof set === 'number' && Number.isFinite(set) ? Math.min(def.limit.max, Math.max(def.limit.min, set)) : def.limit.dflt;
}

const CRITICAL_MS = 600_000;
const up = (s: SiteFacts): boolean => s.link.phase === 'up';
const short = (sha: string | null): string => (sha === null ? 'not read' : sha.slice(0, 9));
const seatName = (s: SeatFacts): string => s.label;
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

type Make = (f: WatchFacts, limit: number) => Finding[];
const finding = (rule: RuleId, site: Site | null, seat: SeatGroup | null, extra: string | null, state: FindingState, title = '', evidence: readonly string[] = []): Finding =>
  ({ rule, subject: [site ?? 'control', seat, extra].filter((x) => x !== null).join('/'), site, seat, state, title: state === 'firing' ? title : '', evidence: state === 'firing' ? evidence : [] });
/** One finding per site from a test of the site: true fires, false clears, null cannot be told. */
const perSite = (rule: RuleId, test: (s: SiteFacts, f: WatchFacts, limit: number) => { state: FindingState; title?: string; evidence?: readonly string[] }): Make =>
  (f, limit) => f.sites.map((s) => { const r = test(s, f, limit); return finding(rule, s.site, null, null, r.state, r.title, r.evidence); });
const perSeat = (rule: RuleId, test: (seat: SeatFacts, s: SiteFacts) => { state: FindingState; title?: string; evidence?: readonly string[] }): Make =>
  (f) => f.sites.flatMap((s) => s.seats.map((seat) => { const r = test(seat, s); return finding(rule, s.site, seat.group, null, r.state, r.title, r.evidence); }));
const UNKNOWN = { state: 'unknown' as const };
const CLEAR = { state: 'clear' as const };

const MAKERS: Record<RuleId, Make> = {
  'service-down': perSite('service-down', (s) => {
    // Without the link nothing answers: that is the link's incident, not six of these.
    if (!s.reached || !up(s) || s.services.length === 0 || s.services.some((x) => !x.fresh)) return UNKNOWN;
    const down = s.services.filter((x) => x.state !== '200');
    if (down.length === 0) return CLEAR;
    return { state: 'firing', title: `${s.site.toUpperCase()}: ${down.length === s.services.length ? 'no service answers' : `${down.map((x) => x.label).join(', ')} ${down.length === 1 ? 'does' : 'do'} not answer`}`,
      evidence: s.services.map((x) => `${x.label}: ${x.state === '200' ? 'answers' : `health says ${x.state}`}`) };
  }),
  'build-drift': perSite('build-drift', (s) => {
    const read = s.builds.filter((b) => b.sha !== null && b.fresh);
    if (!up(s) || read.length < 2) return UNKNOWN;
    const shas = [...new Set(read.map((b) => b.sha))]; const dirty = read.filter((b) => b.dirty === true);
    // The builds that were read agree: that says nothing about one that was not read.
    if (shas.length === 1 && dirty.length === 0) return read.length === s.builds.length ? CLEAR : UNKNOWN;
    return { state: 'firing', title: `${s.site.toUpperCase()}: ${shas.length > 1 ? `services run ${shas.length} different builds` : `${plural(dirty.length, 'service')} run a build with uncommitted changes`}`,
      evidence: read.map((b) => `${b.service}: ${short(b.sha)}${b.dirty ? ' with uncommitted changes' : ''}`) };
  }),
  'build-behind': perSite('build-behind', (s, f) => {
    const read = s.builds.filter((b) => b.sha !== null && b.fresh);
    if (!up(s) || read.length === 0 || f.master === null) return UNKNOWN;
    const off = read.filter((b) => b.sha !== f.master && !(f.master ?? '').startsWith(b.sha ?? '-') && !(b.sha ?? '').startsWith(f.master ?? '-'));
    if (off.length === 0) return CLEAR;
    return { state: 'firing', title: `${s.site.toUpperCase()}: ${plural(off.length, 'service')} not on master`, evidence: [`master at the last fetch: ${short(f.master)}`, ...off.map((b) => `${b.service}: ${short(b.sha)}`)] };
  }),
  'quoter-dark': perSeat('quoter-dark', (seat, s) => {
    if (!up(s) || seat.held === null || seat.gatewayOpen === null || seat.traderOn === null || seat.blackout === null) return UNKNOWN;
    // A seat that is switched off, closed or in a blackout is dark on purpose.
    if (!seat.traderOn || !seat.gatewayOpen || seat.blackout || seat.held.length === 0) return CLEAR;
    // A seat whose Guardian fired is dark because of that: it is the Guardian's incident, not a second one.
    if (seat.guardian?.killed === true || seat.guardian?.quoteStop === true) return CLEAR;
    return { state: 'firing', title: `${seatName(seat)} at ${s.site.toUpperCase()}: ${plural(seat.held.length, 'enabled card')} rest${seat.held.length === 1 ? 's' : ''} no order`,
      evidence: [`TRADER is on, the gateway is open, no blackout window is on`, `enabled and resting nothing: ${seat.held.slice(0, 12).join(', ')}${seat.held.length > 12 ? ` and ${seat.held.length - 12} more` : ''}`,
        `the seat rests orders on ${plural(seat.resting ?? 0, 'instrument')}`] };
  }),
  'feed-stale': perSite('feed-stale', (s, _f, limit) => {
    if (!up(s) || s.staleQuoted === null) return UNKNOWN;
    const late = s.staleQuoted.filter((x) => x.ageS === null || x.ageS >= limit);
    if (late.length === 0) return CLEAR;
    return { state: 'firing', title: `${s.site.toUpperCase()}: ${plural(late.length, 'quoted instrument')} without a market-data tick`,
      evidence: late.slice(0, 12).map((x) => `${x.name}: ${x.ageS === null ? 'no tick time' : `no tick for ${Math.round(x.ageS)} s`}, and our orders rest on it`) };
  }),
  relay: perSite('relay', (s, _f, limit) => {
    if (s.site !== 'aur') return CLEAR;
    if (!up(s) || !s.engine.fresh || s.engine.value === null) return UNKNOWN;
    const r = s.engine.value.relay;
    // The engine reports no relay: it takes none, or the relay stopped reporting. That cannot be told apart here.
    if (r === null) return UNKNOWN;
    const late = r.srcP99Ms >= limit; const unlocked = r.clockLocked === false;
    // On time, but whether the relay's clock is locked was not told: the lag cannot be trusted either way.
    if (!late && !unlocked) return r.clockLocked === null ? UNKNOWN : CLEAR;
    return { state: 'firing', title: `AUR: the relay of New York books ${late ? `runs ${r.srcP99Ms} ms late` : 'has no locked clock'}`,
      evidence: [`lag at the source ${r.srcP99Ms} ms (p99), limit ${limit} ms`, `clock ${r.clockLocked === null ? 'not read' : r.clockLocked ? 'locked' : 'not locked: the lag cannot be measured across hosts'}`, `${plural(r.fed, 'book')} fed`] };
  }),
  presence: perSeat('presence', (seat, s) => {
    if (!up(s) || seat.guardian === null || seat.gatewayOpen === null) return UNKNOWN;
    if (!seat.gatewayOpen || seat.guardian.sees === true) return CLEAR;
    if (seat.guardian.sees === null) return UNKNOWN;
    return { state: 'firing', title: `${seatName(seat)} at ${s.site.toUpperCase()}: the Guardian does not see the seat, and its gateway is open`,
      evidence: [`gateway open`, `the watchdog's last heartbeat: ${seat.guardian.heartbeatAgeMs === null ? 'not told' : `${Math.round(seat.guardian.heartbeatAgeMs / 1000)} s ago`}`] };
  }),
  'guardian-fired': perSeat('guardian-fired', (seat, s) => {
    if (!up(s) || seat.guardian === null) return UNKNOWN;
    if (!seat.guardian.killed && !seat.guardian.quoteStop) return CLEAR;
    return { state: 'firing', title: `${seatName(seat)} at ${s.site.toUpperCase()}: ${seat.guardian.killed ? 'its Guardian watchdog fired and was not re-armed' : 'a quote-stop was sent for the seat'}`,
      evidence: [seat.guardian.killed ? 'watchdog state: killed' : 'watchdog state: not killed', seat.guardian.quoteStop ? 'a quote-stop was sent' : 'no quote-stop was sent',
        `gateway ${seat.gatewayOpen === null ? 'not read' : seat.gatewayOpen ? 'open' : 'closed'}`] };
  }),
  'cover-halt': perSite('cover-halt', (s) => {
    if (!up(s) || !s.engine.fresh || s.engine.value === null || s.engine.value.coverHalt === null) return UNKNOWN;
    const n = s.engine.value.coverHalt;
    return n > 0 ? { state: 'firing', title: `${s.site.toUpperCase()}: covering is held on ${plural(n, 'instrument')}`, evidence: [`the engine reports a cover halt on ${plural(n, 'instrument')}`] } : CLEAR;
  }),
  'naked-lot': perSite('naked-lot', (s, f, limit) => {
    if (!up(s) || s.unhedged === null) return UNKNOWN;
    const u = s.unhedged;
    if (u.count === 0) return CLEAR;
    // Meridian lists a lot as open until a cover fill, an operator or a bulk resolve closes it: lots of months ago stay on the
    // list. Those are a backlog a person works through, counted on the Sites page; news is a lot opened in the last day.
    // A lot is hedged within moments on an ordinary day: one that was younger than the limit when it was read is not yet a
    // fault. Its age is the age at the reading: a reading that only got older says nothing new about the lot.
    const ageS = u.oldestAt === null ? null : Math.round((u.readAt - u.oldestAt) / 1000);
    if (ageS !== null && ageS < limit) return CLEAR;
    return { state: 'firing', title: `${s.site.toUpperCase()}: ${plural(u.count, 'lot')} open without ${u.count === 1 ? 'its' : 'their'} hedge`,
      evidence: [`${plural(u.count, 'unhedged lot')}${u.backlog ? ` opened in the last day, beside ${plural(u.backlog, 'older lot')} still listed open` : ''}`, ageS === null ? 'when the oldest was opened is not told' : `the oldest had been open ${ageS} s when it was read, limit ${limit} s`, `read ${Math.max(0, Math.round((f.now - u.readAt) / 1000))} s ago`] };
  }),
  'tps-hold': perSite('tps-hold', (s) => {
    if (!up(s) || !s.engine.fresh || s.engine.value === null || s.engine.value.tpsHeld === null) return UNKNOWN;
    const n = s.engine.value.tpsHeld;
    return n > 0 ? { state: 'firing', title: `${s.site.toUpperCase()}: the engine is holding orders at its rate limit`, evidence: [`${plural(n, 'order')} held now`] } : CLEAR;
  }),
  clock: perSite('clock', (s) => {
    if (!up(s) || !s.clockLocked.fresh || s.clockLocked.value === null) return UNKNOWN;
    return s.clockLocked.value ? CLEAR : { state: 'firing', title: `${s.site.toUpperCase()}: the clock is not locked`, evidence: ['the box\'s clock status says it is not locked'] };
  }),
  'critical-message': perSite('critical-message', (s, f) => {
    if (!up(s) || s.critical === null) return UNKNOWN;
    const recent = s.critical.filter((m) => f.now - m.ts <= CRITICAL_MS && m.ts <= f.now + 5000);
    if (recent.length === 0) return CLEAR;
    const types = [...new Set(recent.map((m) => m.type))];
    return { state: 'firing', title: `${s.site.toUpperCase()}: ${plural(recent.length, 'CRITICAL message')} (${types.slice(0, 3).join(', ')}${types.length > 3 ? ', …' : ''})`,
      evidence: recent.slice(0, 10).map((m) => `${m.type}${m.seat ? ` · ${m.seat}` : ''} · ${Math.max(0, Math.round((f.now - m.ts) / 1000))} s ago`) };
  }),
  'link-down': perSite('link-down', (s) => {
    if (s.link.phase === 'up') return CLEAR;
    // A retry in between ("opening") does not end a failure: only the link being up does.
    if (s.link.failedSince === null || !s.reached) return UNKNOWN;
    return { state: 'firing', title: `${s.site.toUpperCase()}: the link from this PC is down`, evidence: [`the link says: ${s.link.detail || 'failed'}`, 'nothing of this box is read while it is down'] };
  }),
  collectors: perSite('collectors', (s, _f, limit) => {
    if (!s.reached || !up(s) || s.collectors.total === 0) return UNKNOWN;
    const n = s.collectors.failing + s.collectors.backedOff;
    return n >= limit ? { state: 'firing', title: `${s.site.toUpperCase()}: ${n} of this PC's ${s.collectors.total} reads are failing or slowed down`, evidence: [`${s.collectors.failing} failing, ${s.collectors.backedOff} slowed down, of ${s.collectors.total}`] } : CLEAR;
  }),
  'core-fault': (f) => [f.fault === null ? finding('core-fault', null, null, null, 'clear')
    : finding('core-fault', null, null, null, 'firing', 'The Core paused collection by itself', [`the Core says: ${f.fault}`, 'nothing is read until a person resumes collection'])],
  'login-refused': perSite('login-refused', (s) => {
    if (!s.login.hasPassword) return CLEAR;
    if (s.login.state === 'logged in') return CLEAR;
    if (s.login.state !== 'refused') return UNKNOWN;
    return { state: 'firing', title: `${s.site.toUpperCase()}: Sentinel refuses the read-only login`, evidence: ['the password set on this PC was refused', 'it is not tried again until it is set anew', 'what the login opens is not read at this site'] };
  }),
  accounts: (f) => {
    if (f.accounts === null || f.accounts.connected === 0) return [finding('accounts', null, null, null, f.accounts === null ? 'unknown' : 'clear')];
    return [f.accounts.usable > 0 ? finding('accounts', null, null, null, 'clear')
      : finding('accounts', null, null, null, 'firing', 'No connected Claude account has room', [`${plural(f.accounts.connected, 'account')} connected, none with room`, 'chats and first diagnoses cannot run until a limit resets'])];
  },
  // The logins of the connected accounts, as Claude Code itself answers for them. Counts and days: no name of an account, no address.
  'claude-login': (f, limit) => {
    const a = f.accounts;
    if (a === null || a.checked === undefined || (a.connected > 0 && a.checked === 0)) return [finding('claude-login', null, null, null, 'unknown')];
    if (a.connected === 0) return [finding('claude-login', null, null, null, 'clear')];
    const ended = a.ended ?? 0;
    const soon = (a.ends ?? []).filter((t) => t - f.now < limit * 86_400_000);
    if (ended === 0 && soon.length === 0) return [finding('claude-login', null, null, null, 'clear')];
    const days = Math.max(0, Math.floor((Math.min(...soon) - f.now) / 86_400_000));
    const title = ended > 0 ? `${plural(ended, 'Claude login')} ended: log in again on the Accounts page` : `${plural(soon.length, 'Claude login')} ${soon.length === 1 ? 'ends' : 'end'} within ${limit} days`;
    return [finding('claude-login', null, null, null, 'firing', title, [
      `${plural(a.connected, 'account')} connected, Claude Code answered for ${a.checked}`,
      ...(ended > 0 ? [`${ended} ended: chats and sessions on ${ended === 1 ? 'it' : 'them'} will be refused`] : []),
      ...(soon.length > 0 ? [`${soon.length} ending within ${limit} days; the first in ${days === 0 ? 'less than a day' : plural(days, 'day')}`] : []),
    ])];
  },
};

/** Rules that say something about this PC and so are judged even while collection is paused. */
const ALWAYS: ReadonlySet<RuleId> = new Set(['core-fault', 'accounts', 'claude-login']);

/**
 * Every finding of every rule that is on. While nothing is read (no source, or collection paused) the estate
 * cannot be judged: every finding about it is unknown, so nothing opens and nothing closes.
 */
export function evaluate(f: WatchFacts, settings: RuleSettings = {}): Finding[] {
  const out: Finding[] = [];
  const blind = f.source === 'off' || f.paused;
  for (const def of RULES) {
    if (!isOn(def.id, settings)) continue;
    const made = MAKERS[def.id](f, limitOf(def.id, settings));
    for (const x of made) out.push(blind && !ALWAYS.has(def.id) ? { ...x, state: 'unknown', title: '', evidence: [] } : x);
  }
  return out;
}
