// Timeline (iteration 4): one stream of events from every site. Operator messages come from Meridian with the
// read-only login; executed hunts and configuration versions come from each box's database by two named reads.
import { useState } from 'react';
import { api, setReplay, type Estate, type Timeline, type TimelineEvent } from '../api';
import { useNow, usePoll, useReplay, useStored, useWidth } from '../hooks';
import { Find, NoSource, PageHead, SEAT_LABEL, V, Verdict, loginPill, seatName, when } from '../live';

/** The scrubber keeps seven days; a time older than that is not a way into it. A little less, so that the moment is still kept when the click arrives. */
const KEPT_MS = 7 * 86_400_000 - 60_000;

const KINDS = [['', 'Everything'], ['message', 'Messages'], ['hunt', 'Hunts'], ['config', 'Configuration']] as const;
const SPANS = [['1', '1 hour'], ['6', '6 hours'], ['24', '24 hours'], ['72', '3 days'], ['168', '7 days'], ['720', '30 days']] as const;
const SEV: Record<string, string> = { CRITICAL: 'bad', ERROR: 'bad', WARNING: 'warn', WARN: 'warn' };
const KIND_LABEL: Record<string, string> = { message: 'message', hunt: 'hunt', config: 'configuration' };
const SEVERITIES = [['CRITICAL', 'Critical'], ['WARNING', 'Warning'], ['INFO', 'Info']] as const;
const SITES = ['aur', 'ny51', 'ny5'] as const;
/** A remembered choice is used only when it is still one of the choices offered. */
const oneOf = (v: string, list: readonly string[], or: string): string => (list.includes(v) ? v : or);

type SiteLine = Timeline['sites'][number];
/** What the timeline of a site rests on, in one word each: the login, the messages, the two database reads. */
function siteState(s: SiteLine): { cls: string; mark: string; word: string; whole: boolean } {
  const parts = [s.messages, s.hunts, s.configs];
  const read = parts.filter((p) => p.stamp.at !== null).length;
  const failed = parts.some((p) => p.error !== null);
  const stale = parts.some((p) => p.stamp.at !== null && p.stamp.stale);
  // A site that is not being read now (paused, its link down, never reached) is not "reading", whatever its last readings were.
  if (s.verdict !== 'up' && s.verdict !== 'degraded') return { cls: s.verdict === 'paused' ? 'warn' : 'off', mark: s.verdict === 'paused' ? '‖' : '○', word: read === 0 ? 'not read' : `${s.verdict}: as last read`, whole: false };
  if (s.login.state === 'logged in' && s.login.database === 'reading' && read === 3 && !failed && !stale) return { cls: 'ok', mark: '●', word: 'reading', whole: true };
  if (read === 0) return { cls: 'off', mark: '○', word: 'not read', whole: false };
  if (read < 3) return { cls: 'warn', mark: '▲', word: `${read} of 3 parts read`, whole: false };
  if (failed) return { cls: 'warn', mark: '▲', word: 'last read failed', whole: false };
  if (stale) return { cls: 'warn', mark: '▲', word: 'stale', whole: false };
  return { cls: 'warn', mark: '▲', word: s.login.state !== 'logged in' ? `login ${s.login.state}` : `database ${s.login.database}`, whole: false };
}

/** How many events fell in each ten minutes of the span, the bad ones marked. Drawn once per reading; nothing moves. */
function Density({ counts, from, to }: { counts: { ts: number; n: number; bad: number }[]; from: number; to: number }): JSX.Element {
  // Drawn at the width of its box, one unit for one pixel, every bar on whole pixels.
  const [box, boxW] = useWidth<HTMLDivElement>();
  const width = Math.max(240, boxW || 900); const height = 40;
  if (counts.length === 0) return <div ref={box} className="spark none" style={{ height }} role="img" aria-label="No event in this span">no event in this span</div>;
  const max = Math.max(...counts.map((c) => c.n));
  const x = (t: number): number => Math.round(((t - from) / Math.max(1, to - from)) * width);
  const w = Math.max(2, Math.floor((600_000 / Math.max(1, to - from)) * width) - 1);
  return (
    <div ref={box}><svg className="density" width={width} height={height} viewBox={`0 0 ${width} ${height}`} shapeRendering="crispEdges" role="img" aria-label={`${counts.reduce((a, c) => a + c.n, 0)} events in this span, ${counts.reduce((a, c) => a + c.bad, 0)} of them warnings or errors`}>
      {counts.map((c) => { const h = Math.max(2, Math.round((c.n / max) * (height - 4))); return <rect key={c.ts} x={x(c.ts)} y={height - h} width={w} height={h} className={c.bad > 0 ? 'bad' : ''} />; })}
    </svg></div>
  );
}

export function TimelinePage({ estate }: { estate: Estate | null }): JSX.Element {
  const now = useNow(1000);
  const [siteS, setSite] = useStored<string>('timeline.site', ''); const [kindS, setKind] = useStored<string>('timeline.kind', ''); const [seatS, setSeat] = useStored<string>('timeline.seat', '');
  const [severityS, setSeverity] = useStored<string>('timeline.severity', ''); const [hoursS, setHours] = useStored<string>('timeline.hours', '24');
  const [allSites, setAllSites] = useStored('timeline.sites', false);
  const [find, setFind] = useState('');
  const site = oneOf(siteS, SITES, ''); const kind = oneOf(kindS, KINDS.map(([v]) => v), ''); const seat = oneOf(seatS, Object.keys(SEAT_LABEL).filter((k) => k !== 'physical'), '');
  const severity = oneOf(severityS, SEVERITIES.map(([v]) => v), ''); const hours = oneOf(hoursS, SPANS.map(([v]) => v), '24');
  const [older, setOlder] = useState<TimelineEvent[]>([]);
  const [moreOlder, setMoreOlder] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);
  const q: Record<string, string> = { hours, limit: '200' };
  if (site) q['site'] = site;
  if (kind) q['kind'] = kind;
  if (seat) q['seat'] = seat;
  if (severity) q['severity'] = severity;
  // The moment the scrubber shows is part of what is listed: the older pages of another moment are dropped with it.
  const replay = useReplay();
  const key = `${JSON.stringify(q)}@${replay ?? 'now'}`;
  const [shownFor, setShownFor] = useState(key);
  if (shownFor !== key) { setShownFor(key); setOlder([]); setMoreOlder(null); }
  const r = usePoll(() => api.timeline(q), 5000, true, JSON.stringify(q));
  const d = r.data;
  const rows = [...(d?.rows ?? []), ...older.filter((o) => !(d?.rows ?? []).some((x) => x.site === o.site && x.kind === o.kind && x.id === o.id))];
  const more = moreOlder ?? d?.more ?? false;
  // The find box looks through the rows that were received, and says so: it asks the Core nothing.
  const needle = find.trim().toLowerCase();
  const shown = needle ? rows.filter((e) => `${e.site} ${KIND_LABEL[e.kind] ?? e.kind} ${seatName(e.seat)} ${e.severity ?? ''} ${e.type} ${e.instrument ?? ''} ${e.text ?? ''} ${e.by ?? e.source ?? ''}`.toLowerCase().includes(needle)) : rows;
  // "No event matches" is said only of what was read: of the sites asked for, at least one of the three reads must have answered.
  const anyRead = replay !== null || (d?.sites ?? []).some((s) => (site === '' || s.site === site) && (s.messages.stamp.at !== null || s.hunts.stamp.at !== null || s.configs.stamp.at !== null));
  const loadOlder = (): void => {
    const last = rows[rows.length - 1];
    if (!last || busy) return;
    setBusy(true);
    setOlderError(null);
    api.timeline({ ...q, before: String(last.ts), beforeId: last.id, beforeSite: last.site, beforeKind: last.kind }).then((p) => { setOlder((o) => [...o, ...p.rows]); setMoreOlder(p.more); }, (e: unknown) => { setOlderError(e instanceof Error ? e.message : 'the older events could not be read'); }).finally(() => { setBusy(false); });
  };
  const sites = d?.sites ?? [];
  // The full line of a site is shown without a click whenever something it rests on is not read, failed or old.
  const lines = sites.filter((s) => allSites || !siteState(s).whole);
  return (
    <div className="fillpage">
      <PageHead title="Timeline" about={(
        <>
          <p>One stream of events from every site, newest first: what the services told the operators, the hunts that were executed, and who saved which configuration.</p>
          <p>The pill of a site says "reading" only when the read-only login works there, the operators' messages were read on time, and the two fixed statements that read executed hunts and configuration versions from the box's database both answered on time. Anything less is said in words, and the full line of that site is then shown under the head without a click.</p>
          <p>Click the time of an event to see every estate page as it was at that moment; the scrubber at the bottom brings you back to now. A time that is not a link is older than the seven days the scrubber keeps.
            An event is kept on this PC until it is 90 days old, or less when the local database reaches its size cap; the boxes remain the record. A number inside a message is masked, so that no price can pass in a sentence.
            The messages are the ones Meridian gives the operators' own screen (warnings, errors, and what a service announced); the audit rows of every order are not read. Meridian shows an error as "critical".</p>
          <p>One severity is asked for at a time: press a chip to see only that severity, press it again for all. The find box looks only through the events received (the newest 200 that match the filters, and the older ones you asked for).</p>
        </>
      )}>
        {sites.map((s) => { const st = siteState(s); return <span key={s.site} className={`pill ${st.cls}`} data-timeline-site={s.site} data-timeline-state={st.whole ? 'reading' : 'not-whole'}><span aria-hidden="true">{st.mark} </span>{s.site.toUpperCase()} · {st.word}</span>; })}
        {sites.length > 0 ? <button className="tbtn quiet" aria-expanded={allSites} aria-controls="timeline-sites" onClick={() => { setAllSites(!allSites); }}>{allSites ? 'Hide what each site rests on' : 'What each site rests on'}</button> : null}
      </PageHead>
      <NoSource source={estate?.source ?? 'live'} paused={estate?.paused ?? false} />
      <div id="timeline-sites" className="tl-sites">
        {lines.map((s) => (
          <div key={s.site} className="row tl-site" data-timeline-detail={s.site}><span className={`pill ${s.site}`}>{s.site.toUpperCase()}</span><Verdict v={s.verdict} />
            <span className="note">login</span>{loginPill(s.login)}
            {s.login.state === 'logged in' ? <V stamp={s.messages.stamp} now={now}><span className="note">messages read</span></V> : <span className="note">messages not read</span>}
            <span className="note">database: {s.login.database}</span>
            {([['hunts', s.hunts], ['configuration', s.configs]] as const).map(([what, p]) => (p.error ? null : p.stamp.at === null ? <span key={what} className="note">{what} not read</span> : p.stamp.stale ? <span key={what} className="pill warn">{what} stale</span> : <span key={what} className="note">{what} read</span>))}
            {([['messages', s.messages], ['hunts', s.hunts], ['configuration', s.configs]] as const).map(([what, p]) => (p.error ? <span key={`${what}!`} className="note" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{what} {p.stamp.at === null ? 'not read' : 'last read failed'}: {p.error.length > 120 ? `${p.error.slice(0, 120)}…` : p.error}</span> : null))}
          </div>
        ))}
      </div>
      <div className="toolbar">
        <label className="tlab">Span<select aria-label="Span" value={hours} onChange={(e) => { setHours(e.target.value); }}>{SPANS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label className="tlab">Site<select aria-label="Site" value={site} onChange={(e) => { setSite(e.target.value); }}><option value="">All</option><option value="aur">AUR</option><option value="ny51">NY51</option><option value="ny5">NY5</option></select></label>
        <label className="tlab">Kind<select aria-label="Kind" value={kind} onChange={(e) => { setKind(e.target.value); }}>{KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label className="tlab">Seat<select aria-label="Seat" value={seat} onChange={(e) => { setSeat(e.target.value); }}><option value="">All</option>{Object.entries(SEAT_LABEL).filter(([k]) => k !== 'physical').map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <div className="tabs" role="group" aria-label="Severity: one at a time, press again for all">{SEVERITIES.map(([v, l]) => <button key={v} aria-pressed={severity === v} className={severity === v ? 'on' : ''} onClick={() => { setSeverity(severity === v ? '' : v); }}>{l}</button>)}</div>
        <Find value={find} onChange={setFind} label="Find in the events received" width={240} />
        {needle ? <span className="note" role="status">{shown.length} of the {rows.length} received</span> : null}
      </div>
      {r.error && <p className="err" role="alert">{r.error}</p>}
      <section className="card fillcard">
        <div className="bd tl-density">
          <span className="note nw">{d ? when(d.now - d.hours * 3_600_000) : ''}</span>
          <div className="tl-chart">{d ? <Density counts={d.counts} from={d.now - d.hours * 3_600_000} to={d.now} /> : null}</div>
          <span className="note nw">{replay === null ? 'now' : 'the moment shown'}</span>
          <span className="note tl-cap">events per ten minutes; a bar with a warning or an error is marked</span>
        </div>
        <div className="scroll"><table className="tbl" data-table="timeline">
          <thead><tr><th>Time (Israel)</th><th>Site</th><th>Kind</th><th>Seat</th><th>Event</th><th>What</th><th>By</th></tr></thead>
          <tbody>
            {shown.map((e) => (
              <tr key={`${e.site} ${e.kind} ${e.id}`}>
                <td className="mono nw">{e.ts > Date.now() - KEPT_MS && e.ts <= Date.now()
                  ? <button className="linkbtn" title="Show every estate page as it was at this moment" aria-label={`Go to ${when(e.ts)} with the time scrubber`} onClick={() => { setReplay(e.ts); }}>{when(e.ts)}</button>
                  : <span title="Older than the seven days the time scrubber keeps">{when(e.ts)}</span>}</td><td><span className={`pill ${e.site}`}>{e.site.toUpperCase()}</span></td><td>{KIND_LABEL[e.kind] ?? e.kind}</td><td>{seatName(e.seat)}</td>
                <td>{e.severity && SEV[e.severity] ? <span className={`pill ${SEV[e.severity]}`}>{SEV[e.severity] === 'bad' ? '✕' : '▲'} {e.severity.toLowerCase()}</span> : null} <span className="mono">{e.type}</span>{e.instrument ? <b> {e.instrument}</b> : null}</td>
                <td>{e.text ?? ''}</td><td className="note">{e.by ?? e.source ?? ''}</td>
              </tr>
            ))}
            {d && rows.length > 0 && shown.length === 0 ? <tr><td colSpan={7} className="note">None of the {rows.length} events received holds "{find.trim()}". Events older than these were not looked through.</td></tr> : null}
            {d && rows.length === 0 ? <tr><td colSpan={7} className="note">{replay !== null ? 'No event kept here matches in this span, up to this moment.' : anyRead ? 'No event matches in this span.' : 'Not read: no event was read from the boxes, and none that matches is kept here for this span.'}</td></tr> : null}
          </tbody>
        </table></div>
        {more ? <div className="bd row"><button className="tbtn" onClick={loadOlder} disabled={busy}>{busy ? 'Reading…' : 'Show older'}</button>{olderError ? <span className="err" role="alert">{olderError}</span> : null}</div> : null}
      </section>
    </div>
  );
}
