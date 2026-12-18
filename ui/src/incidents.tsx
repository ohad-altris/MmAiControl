// What every page says about an incident in the same way: its severity as a shape and a colour, its state in
// words, and which object of the map it is about.
import type { Incident, Severity } from './api';
import { setReplay } from './api';
import type { Picked } from './EstateMap';
import { age, when } from './live';

/** The name the Core gives the Watcher where a person's name would stand. No person can have it: a user name has no space and no capital. */
export const WATCHER = 'the Watcher';

/**
 * Why what the Watcher says may not be the state of now, in words; null when it judged the estate in the last half minute.
 * "No incident is open" is only said beside this.
 */
export function watchNote(s: { blind: string | null; lastTick: number | null } | null, realNow: number, failed: string | null = null): string | null {
  if (failed !== null) return `the Core did not answer (${failed}): what is shown is what it last said`;
  if (!s) return null;
  if (s.blind !== null) return `the Watcher is not judging the estate: ${s.blind}`;
  if (s.lastTick === null) return 'the Watcher has not judged yet';
  if (realNow - s.lastTick > 30_000) return `the Watcher last judged ${age(s.lastTick, realNow)}`;
  return null;
}

/** What of the last round was not judged: the conditions whose reading was not made or is old, and the sites this PC never reached. */
interface Judged { notJudged?: number; judged?: number; notReached?: string[] }

/** The sites never reached since the Core started, in words: "NY5 not read". Empty when there is none, or the Core does not say. */
export function notReachedWords(s: Judged | null): string {
  const sites = (s?.notReached ?? []).filter((x) => typeof x === 'string' && /^[a-z0-9]{1,12}$/i.test(x));
  return sites.length === 0 ? '' : `${sites.map((x) => x.toUpperCase()).join(', ')} not read`;
}

/** "3 of 41 conditions not judged", or "3 not judged" when the Core does not say how many were. Empty when all were. */
export function notJudgedWords(s: Judged | null): string {
  const n = s?.notJudged ?? 0;
  if (n <= 0) return '';
  return typeof s?.judged === 'number' ? `${n} of ${s.judged + n} conditions not judged` : `${n} not judged`;
}

/** The short line of the top bar when nothing is open: never more than was judged. */
export function noneOpenShort(s: Judged | null): string {
  // The bar has one row: the count alone here; which conditions and which sites is said on the Incidents page, one click away.
  const n = s?.notJudged ?? 0;
  return n > 0 ? `no open incident · ${n} not judged` : ['no open incident', notReachedWords(s)].filter(Boolean).join(' · ');
}

/** What is said when no incident is open: never more than was judged. */
export function noneOpen(s: Judged | null, note: string | null): string {
  if (note !== null) return `No incident is open, but ${note}, so this says nothing about the estate now.`;
  const n = s?.notJudged ?? 0;
  const sites = notReachedWords(s);
  const never = sites ? ` ${sites}: this PC has not reached ${(s?.notReached ?? []).length === 1 ? 'that box' : 'those boxes'} since the application started, so nothing is judged there.` : '';
  const of = typeof s?.judged === 'number' ? ` of ${s.judged + n}` : '';
  return `${n > 0 ? `No incident is open. ${n}${of} condition${of || n !== 1 ? 's' : ''} ${n === 1 ? 'was' : 'were'} not judged in the last round, because the reading they rest on was not made or is old (Settings shows which).` : 'No incident is open.'}${never}`;
}

const KEPT_MS = 7 * 86_400_000 - 60_000;
/** A time that leads to that moment on the scrubber, when the scrubber is there and may still keep it. A time of the last seconds is now. */
export function Moment({ ts, source }: { ts: number; source: string }): JSX.Element {
  const t = Date.now();
  return source !== 'off' && ts > t - KEPT_MS && ts <= t - 15_000
    ? <button className="linkbtn mono" title="Show every estate page as it was at this moment" aria-label={`Go to ${when(ts)} with the time scrubber`} onClick={() => { setReplay(Math.ceil(ts / 1000) * 1000); }}>{when(ts)}</button>
    : <span className="mono">{when(ts)}</span>;
}

export const SEVERITIES: readonly Severity[] = ['critical', 'high', 'medium', 'low'];
/** The shape says the same as the colour, for those who cannot tell the colours apart. */
export const SEV_MARK: Record<Severity, string> = { critical: '◆', high: '▲', medium: '●', low: '○' };

export function Sev({ s, count }: { s: Severity; count?: number }): JSX.Element {
  return <span className={`pill sev-${s}`}><span aria-hidden="true">{SEV_MARK[s]} </span>{count === undefined ? s : `${count} ${s}`}</span>;
}

/** The object of the map an incident is about. */
export function pickOf(i: Pick<Incident, 'rule' | 'site' | 'seat'>): Picked {
  if (i.site === null) return { kind: 'control' };
  if (i.seat !== null) return { kind: 'seat', site: i.site, group: i.seat };
  if (i.rule === 'relay') return { kind: 'relay' };
  if (i.rule === 'feed-stale') return { kind: 'venue', site: i.site };
  return { kind: 'site', site: i.site };
}

/** Open, closed, or open but not checked since a time: "open" is never said of an incident nobody can check now. */
export function IncidentState({ i, now, replay = false }: { i: Incident; now: number; replay?: boolean }): JSX.Element {
  if (i.closed !== null) return <span className="pill off">closed {age(i.closed, now)}{i.closedBy && i.closedBy !== WATCHER ? ` · ${i.closedBy}` : ''}</span>;
  // At a moment shown again: that it was open then is kept; whether it was being checked at that very moment is not.
  if (replay && i.unknownSince === null) return <span className="pill bad" title="It had been opened and was not closed at the moment shown. Whether its condition was being checked at that very moment is not kept.">open at that moment</span>;
  if (i.unknownSince !== null) return <span className="pill warn" title="The reading this incident rests on is old, or collection is paused: whether its condition still holds is not known">open when last checked · not checked for {age(i.unknownSince, now).replace(' ago', '')}</span>;
  return <span className="pill bad">open</span>;
}
