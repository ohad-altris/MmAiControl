/**
 * The collector: reads the estate again and again, at fixed rates, and nothing else.
 *
 * It owns no way to reach a box. Every HTTP read is Guard.get, every box read is BoxReader.read and
 * every database read is DbReader.read, so what it can ask for is exactly what the Guard allows. What
 * it adds is a schedule:
 *
 *  - Each task has a tier and each tier a rate. One task never runs twice at once, and a site never
 *    has more than a few requests in flight.
 *  - A task that answers slower than a second, fails, or gets a server error three times in a row
 *    halves its rate, down to once a minute (a read that is already rarer than that keeps its own
 *    rate: back-off never makes a read more frequent). It comes back one step after twenty good answers.
 *  - A site where no service answers is asked for health only, every 30 seconds.
 *  - A site whose link is not ours is not read at all. The link is tried again with a growing wait.
 *  - A request the Guard refuses is a mistake in the plan, not something to retry: the task stops.
 *  - Paused means paused: nothing is sent, and the caller closes the links.
 */
import { BoxRefusal, type BoxReader, type BoxResult, type BoxTemplate } from '../guard/boxread.js';
import { DbRefusal, type DbQueryName, type DbReader, type DbRows } from '../guard/dbread.js';
import { PgError } from '../guard/pgwire.js';
import { GuardRefusal, type Guard, type GuardResponse } from '../guard/guard.js';
import { TransportError } from '../guard/transport.js';
import type { Service, Site } from '../sites.js';

export type Tier = 'fast' | 'normal' | 'metrics' | 'health' | 'slow' | 'box';

/** Rates a person may set, in milliseconds, with the bounds they must stay inside. */
export const RATE_BOUNDS: Readonly<Record<Tier, { readonly min: number; readonly max: number; readonly dflt: number }>> = {
  fast: { min: 1000, max: 5000, dflt: 2000 },
  normal: { min: 2000, max: 15_000, dflt: 5000 },
  // The engine's metrics port serves one caller at a time and Prometheus already asks it every 15 s.
  metrics: { min: 10_000, max: 120_000, dflt: 15_000 },
  health: { min: 5000, max: 60_000, dflt: 10_000 },
  slow: { min: 15_000, max: 300_000, dflt: 60_000 },
  box: { min: 60_000, max: 600_000, dflt: 120_000 },
};
export const TIERS = Object.keys(RATE_BOUNDS) as Tier[];
export type Rates = Readonly<Record<Tier, number>>;
export const DEFAULT_RATES: Rates = Object.fromEntries(TIERS.map((t) => [t, RATE_BOUNDS[t].dflt])) as Record<Tier, number>;

/** The rates to use: each value an integer inside its bounds, anything else replaced by the default. */
export function cleanRates(input: unknown): Rates {
  const o = (input !== null && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const out = {} as Record<Tier, number>;
  for (const t of TIERS) {
    const v = Object.hasOwn(o, t) ? o[t] : undefined;
    const b = RATE_BOUNDS[t];
    out[t] = typeof v === 'number' && Number.isFinite(v) ? Math.min(b.max, Math.max(b.min, Math.round(v))) : b.dflt;
  }
  return out;
}

/**
 * The rates after a person's change: the tiers named in `input` are set, the others stay as they
 * are. A value that is not a number, or a tier that does not exist, is an error, not a default.
 */
export function mergeRates(current: Rates, input: unknown): Rates {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new Error('give the rates as an object of tier and milliseconds');
  const out = { ...current } as Record<Tier, number>;
  for (const k of Object.keys(input)) {
    const v = (input as Record<string, unknown>)[k];
    if (!(TIERS as string[]).includes(k)) throw new Error(`there is no tier named ${k.slice(0, 20).replace(/[^\w-]/g, '?')}`);
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`the rate of ${k} must be a number of milliseconds`);
    const b = RATE_BOUNDS[k as Tier];
    out[k as Tier] = Math.min(b.max, Math.max(b.min, Math.round(v)));
  }
  return out;
}

export const SLOW_ANSWER_MS = 1000;
/** How long a database read waits after its plan was refused. */
export const PLAN_HOLD_MS = 600_000;
export const STRIKES = 3;
export const MAX_INTERVAL_MS = 60_000;
export const GOOD_TO_RECOVER = 20;
export const DOWN_SITE_INTERVAL_MS = 30_000;
export const MAX_IN_FLIGHT_PER_SITE = 4;
/** A step back of the clock larger than this restarts the schedule. */
export const CLOCK_BACK_MS = 5000;
const MAX_FLOOR_MS = 600_000;
const LINK_RETRY_MS = [5000, 15_000, 30_000, 60_000, 120_000, 300_000] as const;
/** A link counts as recovered when it stayed up this long; one that falls sooner keeps its growing waits. */
const LINK_STEADY_MS = 60_000;

interface TaskBase {
  /** Unique within a site. */
  readonly id: string;
  readonly tier: Tier;
  /** Still asked when no service of the site answers. */
  readonly whenDown?: boolean;
  /** Asked only while the caller says so (for example a seat that exists on this site). */
  readonly enabled?: () => boolean;
  /** Never asked more often than this, whatever the tier's rate (for a read that turned out to be heavy). */
  readonly atLeastMs?: () => number;
}
export interface HttpTask extends TaskBase {
  readonly kind: 'get';
  readonly service: Service;
  readonly path: string;
  readonly query?: () => Record<string, string> | undefined;
  /** An error status is an answer, not a fault: the route says "not available" that way. */
  readonly statusIsAnswer?: boolean;
  readonly done: (r: GuardResponse | null, failure: string | null) => void;
}
export interface BoxTask extends TaskBase {
  readonly kind: 'box';
  readonly template: BoxTemplate;
  readonly done: (r: BoxResult | null, failure: string | null) => void;
}
export interface DbTask extends TaskBase {
  readonly kind: 'db';
  readonly name: DbQueryName;
  /** The one parameter of the named read: a cursor. */
  readonly param: () => string;
  readonly done: (r: DbRows | null, failure: string | null) => void;
}
export type Task = HttpTask | BoxTask | DbTask;

/** `not asked`: the read is in the plan but its condition does not hold now (no login at the site, a seat the site does not carry). */
export type TaskState = 'waiting' | 'not asked' | 'ok' | 'slow' | 'failing' | 'backed off' | 'stopped';
export interface TaskView {
  readonly id: string; readonly tier: Tier; readonly what: string; readonly state: TaskState; readonly intervalMs: number; readonly baseMs: number;
  readonly lastAt: number | null; readonly lastMs: number | null; readonly lastResult: string | null; readonly runs: number; readonly failures: number;
}

interface Slot {
  readonly task: Task;
  interval: number;
  nextAt: number;
  running: boolean;
  strikes: number;
  good: number;
  stopped: string | null;
  lastAt: number | null;
  lastMs: number | null;
  lastResult: string | null;
  runs: number;
  failures: number;
  /** A hold that neither a new rate nor a clock set back may shorten: ten minutes after an error of Sentinel, after a refused plan, a read's own floor. 0: none. */
  holdUntil: number;
  /** Whether the last call counted against the read. */
  lastBad: boolean;
  /** Whether the last call was one the Guard would not send (paused, too soon, no login): not asked, neither good nor bad. */
  lastRefused: boolean;
  /** When the last call began. */
  startedAt: number | null;
}

export type LinkPhase = 'off' | 'opening' | 'up' | 'failed';
export interface SiteRuntime {
  readonly site: Site;
  readonly link: LinkPhase;
  readonly linkDetail: string;
  readonly linkRetryAt: number | null;
  /** False when the last round of health checks found no service answering. */
  readonly stackUp: boolean | null;
  readonly inFlight: number;
}

interface SiteSlot {
  readonly site: Site;
  readonly slots: Slot[];
  link: LinkPhase;
  linkDetail: string;
  linkRetryAt: number | null;
  linkFailures: number;
  /** When the link last came up; a link that fell again within a minute keeps its count of failures. */
  linkUpAt: number | null;
  /** Counts the link attempts, so the answer of an attempt that a pause overtook is ignored. */
  linkAttempt: number;
  linkOpening: boolean;
  stackUp: boolean | null;
  inFlight: number;
  inFlightKeep: number;
}

export interface CollectorOptions {
  readonly guard: Guard;
  readonly box: BoxReader;
  /** The named database reads. Absent: a plan with a database task is a mistake and the task stops. */
  readonly db?: DbReader;
  /** Opens a site's link; resolves with whether it is up and why not. Absent when no link is needed (replay). */
  readonly openLink?: (site: Site) => Promise<{ readonly up: boolean; readonly detail: string }>;
  /** Whether a site's link is still ours. Absent when no link is needed. */
  readonly linkAlive?: (site: Site) => boolean;
  readonly tasks: (site: Site) => readonly Task[];
  readonly sites: readonly Site[];
  readonly rates?: Rates;
  readonly now?: () => number;
  /** Called when a site's link changes, for the link samples. */
  readonly onLink?: (site: Site, phase: LinkPhase, detail: string) => void;
}

export class Collector {
  private readonly sites: SiteSlot[];
  private readonly now: () => number;
  private rates: Rates;
  private timer: NodeJS.Timeout | null = null;
  private paused = false;
  private stopped = false;
  private lastTick: number | null = null;

  constructor(private readonly o: CollectorOptions) {
    this.now = o.now ?? Date.now;
    this.rates = o.rates ?? DEFAULT_RATES;
    const t = this.now();
    this.sites = o.sites.map((site) => ({
      site, link: o.openLink ? 'off' : 'up', linkDetail: o.openLink ? 'not opened yet' : 'no link needed', linkRetryAt: null, linkFailures: 0, linkUpAt: null, linkAttempt: 0, linkOpening: false, stackUp: null, inFlight: 0, inFlightKeep: 0,
      // Spread the first calls of a tier over its interval, so they do not all leave in the same instant.
      slots: o.tasks(site).map((task, i, all) => ({
        task, interval: this.rates[task.tier], nextAt: t + Math.floor((i / Math.max(1, all.length)) * Math.min(this.rates[task.tier], 2000)),
        running: false, strikes: 0, good: 0, stopped: null, lastAt: null, lastMs: null, lastResult: null, runs: 0, failures: 0, lastBad: false, lastRefused: false, startedAt: null, holdUntil: 0,
      })),
    }));
    const ids = new Set<string>();
    for (const s of this.sites) for (const sl of s.slots) { const k = `${s.site} ${sl.task.id}`; if (ids.has(k)) throw new Error(`task ${k} is listed twice`); ids.add(k); }
  }

  /** Starts the schedule. The timer does not keep the process alive by itself. */
  start(tickMs = 250): void {
    if (this.timer || this.stopped) return;
    this.timer = setInterval(() => { this.tick(); }, tickMs);
    this.timer.unref();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  get isPaused(): boolean { return this.paused; }

  /** Nothing is started while paused. Links the caller closed are opened again on resume. */
  setPaused(paused: boolean): void {
    this.paused = paused;
    if (!this.o.openLink) return;
    for (const s of this.sites) {
      // Whatever a link attempt still in flight answers, it is no longer the link: the caller closed it.
      s.linkAttempt += 1; s.linkOpening = false;
      if (paused) { s.link = 'off'; s.linkDetail = 'collection is paused'; s.linkRetryAt = null; this.o.onLink?.(s.site, 'off', s.linkDetail); }
      else { s.linkFailures = 0; s.linkUpAt = null; s.linkRetryAt = null; if (s.link !== 'up') s.link = 'off'; }
    }
  }

  /** A tier whose rate changed starts from its new rate at once; the others keep their place and their back-off. */
  setRates(rates: Rates): void {
    const old = this.rates;
    this.rates = rates;
    const t = this.now();
    for (const s of this.sites) for (const sl of s.slots) {
      const tier = sl.task.tier;
      if (rates[tier] === old[tier]) continue;
      sl.interval = rates[tier]; sl.strikes = 0; sl.good = 0;
      // A hold is not a rate: a person who changes a rate does not send a held read at once (L4, R9).
      sl.nextAt = Math.max(sl.holdUntil, Math.min(sl.nextAt, Math.max(t, (sl.startedAt ?? t - rates[tier]) + rates[tier])));
    }
  }

  getRates(): Rates { return this.rates; }

  runtime(): SiteRuntime[] {
    return this.sites.map((s) => ({ site: s.site, link: s.link, linkDetail: s.linkDetail, linkRetryAt: s.linkRetryAt, stackUp: s.stackUp, inFlight: s.inFlight + s.inFlightKeep }));
  }

  /** Tells the collector whether any service of a site answered its last health round. */
  setStack(site: Site, up: boolean): void {
    const s = this.sites.find((x) => x.site === site);
    if (s) s.stackUp = up;
  }

  tasks(site: Site): TaskView[] {
    const s = this.sites.find((x) => x.site === site);
    if (!s) return [];
    return s.slots.map((sl) => {
      const base = this.rates[sl.task.tier];
      let off = false;
      try { off = sl.task.enabled !== undefined && !sl.task.enabled(); } catch { off = true; }
      // A read the Guard would not send last time (paused, too soon, no login) was not asked: it is not shown as answered.
      const state: TaskState = sl.stopped ? 'stopped' : off || sl.lastRefused ? 'not asked' : sl.lastAt === null ? 'waiting' : sl.interval > base ? 'backed off' : sl.lastBad ? (sl.lastResult === 'slow' ? 'slow' : 'failing') : 'ok';
      return {
        id: sl.task.id, tier: sl.task.tier, what: sl.task.kind === 'get' ? `${sl.task.service} ${sl.task.path}` : sl.task.kind === 'db' ? `database ${sl.task.name}` : `box ${sl.task.template}`, state,
        intervalMs: sl.interval, baseMs: base, lastAt: sl.lastAt, lastMs: sl.lastMs, lastResult: sl.stopped ?? sl.lastResult, runs: sl.runs, failures: sl.failures,
      };
    });
  }

  /** One pass of the schedule. Public so that tests can drive time themselves. */
  tick(): void {
    if (this.paused || this.stopped) return;
    const t = this.now();
    // The clock went back (WSL corrects it now and then): times kept from before would hold every
    // read until the old time comes round again. Start the schedule afresh instead.
    if (this.lastTick !== null && t < this.lastTick - CLOCK_BACK_MS) {
      for (const s of this.sites) {
        if (s.linkRetryAt !== null) s.linkRetryAt = t;
        // A hold keeps what was left of it: it moves back with the clock, and is not dropped.
        const back = this.lastTick - t;
        for (const sl of s.slots) { if (sl.holdUntil > 0) sl.holdUntil = Math.max(0, sl.holdUntil - back); if (sl.nextAt > t + sl.interval) sl.nextAt = Math.max(t, sl.holdUntil); }
      }
    }
    this.lastTick = t;
    for (const s of this.sites) {
      if (this.o.openLink) {
        if (s.link === 'up' && this.o.linkAlive && !this.o.linkAlive(s.site)) this.linkLost(s, 'the link closed');
        if (!s.linkOpening && (s.link === 'off' || (s.link === 'failed' && s.linkRetryAt !== null && t >= s.linkRetryAt))) this.openLink(s);
        if (s.link !== 'up') continue;
      }
      for (const sl of s.slots) {
        if (sl.running || sl.stopped || t < sl.nextAt) continue;
        // Health and the box reads have their own allowance, so a service that hangs cannot hold them back.
        if (sl.task.whenDown ? s.inFlightKeep >= MAX_IN_FLIGHT_PER_SITE * 2 : s.inFlight >= MAX_IN_FLIGHT_PER_SITE) continue;
        // A read whose condition does not hold is looked at again at every tick, which costs nothing, so that it goes
        // as soon as the condition holds (a login that was just accepted) and not a whole interval later.
        if (sl.task.enabled) { let on = false; try { on = sl.task.enabled(); } catch { on = false; } if (!on) continue; }
        // Health comes first: until a site is known to have a service answering, nothing else is asked of it.
        if (s.stackUp !== true && !sl.task.whenDown) continue;
        this.run(s, sl);
      }
    }
  }

  private linkLost(s: SiteSlot, detail: string): void {
    s.link = 'failed';
    s.linkDetail = detail;
    // A link that came up and fell again within a minute did not recover: the waits go on growing (C4).
    if (s.linkUpAt !== null && this.now() - s.linkUpAt >= LINK_STEADY_MS) s.linkFailures = 0;
    s.linkUpAt = null;
    s.linkFailures += 1;
    s.linkRetryAt = this.now() + (LINK_RETRY_MS[Math.min(s.linkFailures - 1, LINK_RETRY_MS.length - 1)] as number);
    this.o.onLink?.(s.site, 'failed', detail);
  }

  private openLink(s: SiteSlot): void {
    const open = this.o.openLink;
    if (!open) return;
    s.link = 'opening';
    s.linkDetail = 'opening';
    s.linkRetryAt = null;
    s.linkOpening = true;
    const attempt = ++s.linkAttempt;
    // An attempt that a pause, a resume or a stop overtook is not this collector's link any more:
    // the caller closed every link in the same call (the link manager stops an open in flight).
    const mine = (): boolean => { if (s.linkAttempt !== attempt) return false; s.linkOpening = false; return !this.paused && !this.stopped; };
    open(s.site).then(
      (r) => {
        if (!mine()) return;
        if (r.up) { s.link = 'up'; s.linkDetail = r.detail; s.linkUpAt = this.now(); this.o.onLink?.(s.site, 'up', r.detail); } else this.linkLost(s, r.detail);
      },
      (e: unknown) => { if (mine()) this.linkLost(s, e instanceof Error ? e.message.slice(0, 200) : 'the link could not be opened'); },
    );
  }

  private run(s: SiteSlot, sl: Slot): void {
    const t0 = this.now();
    sl.running = true;
    sl.startedAt = t0;
    const keep = sl.task.whenDown === true;
    if (keep) s.inFlightKeep += 1; else s.inFlight += 1;
    // `bad` null: nothing reached the box (paused, too soon, no login): neither a failure nor a good answer.
    const finish = (ms: number | null, result: string, bad: boolean | null, stop: string | null): void => {
      sl.running = false;
      if (keep) s.inFlightKeep -= 1; else s.inFlight -= 1;
      // The rate as it is now: a person may have changed it while this call was out.
      const base = this.rates[sl.task.tier];
      sl.runs += 1;
      sl.lastAt = this.now();
      sl.lastMs = ms;
      sl.lastResult = result;
      if (bad !== null) sl.lastBad = bad;
      sl.lastRefused = bad === null;
      if (stop) { sl.stopped = stop; return; }
      if (bad) {
        sl.failures += 1; sl.good = 0; sl.strikes += 1;
        // Never quicker than the read's own rate: a read asked every two minutes is not sped up to one.
        if (sl.strikes >= STRIKES) { sl.strikes = 0; sl.interval = Math.max(base, Math.min(MAX_INTERVAL_MS, sl.interval * 2)); }
      } else if (bad === false) {
        sl.strikes = 0; sl.good += 1;
        if (sl.interval > base && sl.good >= GOOD_TO_RECOVER) { sl.good = 0; sl.interval = Math.max(base, Math.floor(sl.interval / 2)); }
      }
      if (sl.interval < base) sl.interval = base;
      // From the start of the call, so a slow answer does not stretch the rate; never sooner than now.
      const floor = Math.max(sl.task.atLeastMs?.() ?? 0, s.stackUp === false && sl.task.whenDown ? DOWN_SITE_INTERVAL_MS : 0);
      const every = Math.max(sl.interval, Math.min(floor, MAX_FLOOR_MS));
      // If the clock went back during the call, count from now.
      const from = Math.min(t0, this.now());
      sl.holdUntil = floor > 0 ? from + Math.min(floor, MAX_FLOOR_MS) : 0;
      sl.nextAt = Math.max(this.now(), from + every);
    };
    const failed = (e: unknown): void => {
      if (e instanceof GuardRefusal || e instanceof BoxRefusal || e instanceof DbRefusal) {
        const code = e instanceof GuardRefusal ? e.code : e.reason;
        // Paused, too soon or a login that just ended is a matter of timing. Anything else will be refused every time.
        const again = code === 'paused' || code === 'too-soon' || code === 'needs-login' || code === 'closed';
        // A plan the database would not run cheaply can change with the table: it is a failure, asked again rarely.
        if (code.startsWith('plan-')) {
          try { (sl.task.done as (r: null, f: string) => void)(null, `refused: ${code}`); } catch { /* a reader must not stop the schedule */ }
          finish(null, `refused: ${code}`, true, null);
          sl.holdUntil = this.now() + PLAN_HOLD_MS;
          sl.nextAt = Math.max(sl.nextAt, sl.holdUntil);
          return;
        }
        try { (sl.task.done as (r: null, f: string) => void)(null, `refused: ${code}`); } catch { /* a reader must not stop the schedule */ }
        finish(null, `refused: ${code}`, again ? null : false, again ? null : `refused by the Guard: ${code}`);
        return;
      }
      const kind = e instanceof TransportError || e instanceof PgError ? e.kind : 'error';
      try { (sl.task.done as (r: null, f: string) => void)(null, kind); } catch { /* as above */ }
      finish(null, kind, true, null);
    };
    try {
      if (sl.task.kind === 'get') {
        const task = sl.task;
        const query = task.query?.();
        this.o.guard.get({ site: s.site, service: task.service, path: task.path, ...(query ? { query } : {}) }).then((r) => {
          let result = r.ok ? (r.ms > SLOW_ANSWER_MS ? 'slow' : 'ok') : `status ${r.status}`;
          try { task.done(r, r.ok ? null : `status ${r.status}`); } catch { result = 'unreadable answer'; }
          finish(r.ms, result, result !== 'ok' && !(task.statusIsAnswer && !r.ok && result !== 'unreadable answer'), null);
        }, failed);
      } else if (sl.task.kind === 'db') {
        const task = sl.task;
        if (!this.o.db) { finish(null, 'no database reader', false, 'there is no database reader'); return; }
        this.o.db.read(s.site, task.name, task.param()).then((r) => {
          let result = r.ms > SLOW_ANSWER_MS * 3 ? 'slow' : 'ok';
          try { task.done(r, null); } catch { result = 'unreadable answer'; }
          finish(r.ms, result, result !== 'ok', null);
        }, failed);
      } else {
        const task = sl.task;
        this.o.box.read(s.site, task.template).then((r) => {
          let result = r.code === 255 ? 'ssh failed' : 'ok';
          try { task.done(r, r.code === 255 ? 'ssh failed' : null); } catch { result = 'unreadable answer'; }
          finish(r.ms, result, result !== 'ok', null);
        }, failed);
      }
    } catch (e) { failed(e); }
  }
}
