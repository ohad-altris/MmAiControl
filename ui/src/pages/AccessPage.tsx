import { useEffect, useRef, useState } from 'react';
import { api, type Access, type AccessRow, type Estate } from '../api';
import { useNow, usePoll, useReplay, useStored, useWidth } from '../hooks';
import { Find, PageHead, Tabs, age, n0, time } from '../live';

const KINDS = [['all', 'Everything'], ['problem', 'Refused or failed'], ['refused', 'Refused'], ['sent', 'Sent']] as const;
const SITES = [['all', 'All sites'], ['aur', 'AUR'], ['ny51', 'NY51'], ['ny5', 'NY5']] as const;

/** Requests per minute for the last hour, one row of bars per site. Drawn once per poll. */
function PerMinute({ d }: { d: Access }): JSX.Element {
  const end = Math.floor(d.now / 60_000); const start = end - 59;
  const max = Math.max(1, ...d.totals.map((t) => t.sent + t.refused));
  // Three charts share the width of the card (one under the other on a narrow page). A bar is a whole number of pixels,
  // as wide as the box allows: sixty of them fill a chart.
  const [box, boxW] = useWidth<HTMLDivElement>();
  const full = boxW || 900;
  const each = full < 700 ? full : Math.floor((full - 48) / 3);
  const step = Math.max(3, Math.floor(each / 60));
  const W = step * 60; const H = 40;
  return (
    <div ref={box} className="acc-charts">
      {(['aur', 'ny51', 'ny5'] as const).map((site) => {
        const rows = d.totals.filter((t) => t.site === site);
        const sum = (k: 'sent' | 'failed' | 'refused'): number => rows.reduce((a, t) => a + t[k], 0);
        return (
          <div key={site} style={{ width: each }}>
            <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} shapeRendering="crispEdges" role="img" aria-label={`${site.toUpperCase()}: ${sum('sent')} reads sent in the last hour, ${sum('failed')} failed, ${sum('refused')} refused`}>
              {rows.filter((t) => t.minute >= start).map((t) => {
                const h = Math.max(2, Math.round(((t.sent + t.refused) / max) * (H - 2)));
                return <rect key={t.minute} x={(t.minute - start) * step} y={H - h} width={step - 1} height={h} className={t.refused > 0 ? 'b-bad' : t.failed > 0 ? 'b-warn' : `b-${site}`} />;
              })}
            </svg>
            <div className="note"><span className={`pill ${site}`}>{site.toUpperCase()}</span> {n0(sum('sent'))} sent · {n0(sum('failed'))} failed · {n0(sum('refused'))} refused</div>
          </div>
        );
      })}
    </div>
  );
}

export function AccessPage({ estate }: { estate: Estate | null }): JSX.Element {
  const now = useNow(1000);
  const replay = useReplay();
  const [kindS, setKind] = useStored<string>('access.kind', 'all');
  const [siteS, setSite] = useStored<string>('access.site', 'all');
  // Which of the two tables is shown is not remembered: the page opens on the single reads, which is what it is for.
  const [routes, setRoutes] = useState(false);
  const [find, setFind] = useState('');
  // A remembered choice is used only while it is still one of the choices offered.
  const kind: (typeof KINDS)[number][0] = KINDS.find(([v]) => v === kindS)?.[0] ?? 'all';
  const site: (typeof SITES)[number][0] = SITES.find(([v]) => v === siteS)?.[0] ?? 'all';
  const q: Record<string, string> = { kind, limit: '200' };
  if (site !== 'all') q['site'] = site;
  const r = usePoll(() => api.access(q), 3000, true, JSON.stringify(q));
  const d = r.data;
  // While a person has scrolled away from the top of the single reads, the list is held: rows do not move under the
  // eye. The reads that came meanwhile are counted on a button, which goes back to the top and shows them. Never in a
  // moment shown again: that list does not change.
  const listKey = `${JSON.stringify(q)}@${replay ?? 'now'}@${routes ? 'routes' : 'reads'}`;
  const scroller = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState<{ key: string; rows: AccessRow[] } | null>(null);
  const fresh = d?.rows ?? [];
  const hold = held !== null && held.key === listKey && replay === null && !routes ? held : null;
  const base = hold ? hold.rows : fresh;
  const newest = hold ? hold.rows.reduce((a, x) => Math.max(a, x.id), 0) : 0;
  // Another list (a kind, a site, a moment): it starts at its top, and nothing is held from the one before.
  useEffect(() => { if (scroller.current) scroller.current.scrollTop = 0; setHeld(null); }, [listKey]);
  const onScroll = (): void => {
    const far = (scroller.current?.scrollTop ?? 0) > 8;
    if (far && hold === null && replay === null && !routes && fresh.length > 0) setHeld({ key: listKey, rows: fresh });
    else if (!far && held !== null) setHeld(null);
  };
  const toTop = (): void => { if (scroller.current) scroller.current.scrollTop = 0; setHeld(null); };
  // The find box looks through the rows received: it asks the Core nothing.
  const needle = find.trim().toLowerCase();
  const hit = (x: { service: string; path: string }): boolean => !needle || `${x.service} ${x.path}`.toLowerCase().includes(needle);
  const rows = base.filter(hit);
  const news = hold ? fresh.filter((x) => x.id > newest && hit(x)).length : 0;
  const totals = (d?.routes ?? []).filter((x) => (site === 'all' || x.site === site) && hit(x));
  const route = (path: string): JSX.Element => <button className="linkbtn mono" aria-label={`Find the reads of ${path}`} onClick={() => { setFind(path); }}>{path}</button>;
  return (
    <div className="fillpage">
      <PageHead title="Access log" about={(
        <>
          <p>Every read the application tried to make to the estate: sent or refused, an HTTP GET or one of the four fixed box commands. No answer is ever kept here, only that it was asked.</p>
          <p>The list is the newest 200 reads that match the filters. Single reads are kept for two days, refusals and failures for 90 days, totals per minute for 30 days. "Scrubbed" is the number of lines or rows the non-display scrub removed from the answer.</p>
          <p>The find box looks only through the rows received, by service and route; a click on a route puts it into the box. While you have scrolled down the single reads the list is held so that rows do not move while they are read: a button then counts the reads that came since and goes back to the top.</p>
        </>
      )} />
      {r.error && <p className="err" role="alert">{r.error}</p>}
      {d ? <section className="card" style={{ marginBottom: 16 }}><div className="hd"><h2>Reads per minute, last hour</h2><span className="sp" /><span className="note">a red bar is a minute with a refusal, an amber one a minute with a failure{estate?.source === 'replay' ? ' · reads of a recorded fixture: nothing left this PC' : ''}</span></div><div className="bd"><PerMinute d={d} /></div></section> : null}
      <div className="toolbar">
        <Tabs label="Kind" value={kind} options={KINDS} onChange={setKind} />
        <Tabs label="Site" value={site} options={SITES} onChange={setSite} />
        <Find value={find} onChange={setFind} label="Find a route" width={220} />
        {needle ? <span className="note" role="status">{routes ? totals.length : rows.length} of the {routes ? (d?.routes ?? []).filter((x) => site === 'all' || x.site === site).length : base.length} received</span> : null}
        <span className="sp" />
        {hold ? (news > 0 ? <button className="tbtn pri" data-access-new onClick={toTop}>{news >= 200 ? '200 or more' : news} new read{news === 1 ? '' : 's'}</button> : <span className="note" role="status">The list is held while you read; new reads are counted here.</span>) : null}
        <button className="tbtn" aria-pressed={routes} onClick={() => { setRoutes(!routes); }}>{routes ? 'Show single reads' : 'Show totals by route'}</button>
      </div>
      <section className="card fillcard">
        <div className="scroll" ref={scroller} onScroll={onScroll}>
          {routes ? (
            <table className="tbl" data-table="routes">
              <thead><tr><th>Site</th><th>Service</th><th>Route or box command</th><th className="num">Sent, last hour</th><th className="num">Failed</th><th className="num">Refused</th><th className="num">Average</th><th className="num">Slowest</th></tr></thead>
              <tbody>{totals.map((x) => (
                <tr key={`${x.site}${x.service}${x.path}`}><td><span className={`pill ${x.site}`}>{x.site.toUpperCase()}</span></td><td>{x.service}</td><td>{route(x.path)}</td>
                  <td className="num mono">{n0(x.sent)}</td><td className="num mono">{x.failed ? <span className="neg">{n0(x.failed)}</span> : '0'}</td><td className="num mono">{x.refused ? <span className="neg">{n0(x.refused)}</span> : '0'}</td><td className="num mono">{x.msAvg} ms</td><td className="num mono">{x.msMax} ms</td></tr>
              ))}
                {d && totals.length === 0 ? <tr><td colSpan={8} className="note">{needle ? `No route among those received holds "${find.trim()}".` : 'No read in the last hour.'}</td></tr> : null}</tbody>
            </table>
          ) : (
            <table className="tbl" data-table="access">
              <thead><tr><th>Time (Israel)</th><th>Age</th><th>Site</th><th>Service</th><th>Route or box command</th><th>Decision</th><th className="num">Status</th><th className="num">Took</th><th className="num">Bytes</th><th className="num">Scrubbed</th></tr></thead>
              <tbody>
                {rows.map((x) => {
                  const bad = x.error !== null || (x.status !== null && x.service !== 'box' && (x.status < 200 || x.status >= 400));
                  return (
                    <tr key={x.id}>
                      <td className="mono nw">{time(x.ts)}</td><td className="note nw">{age(x.ts, now)}</td><td><span className={`pill ${x.site}`}>{x.site.toUpperCase().slice(0, 8)}</span></td><td>{x.service}</td><td>{route(x.path)}</td>
                      <td>{x.decision === 'refused' ? <span className="pill bad">✕ refused: {x.code}</span> : bad ? <span className="pill warn">▲ sent, {x.error ?? 'error status'}</span> : <span className="pill ok">● sent</span>}</td>
                      <td className="num mono">{x.status ?? '—'}</td><td className="num mono">{x.ms === null ? '—' : `${x.ms} ms`}</td><td className="num mono">{n0(x.bytes)}</td><td className="num mono">{x.dropped ? <span className="pill warn">{x.dropped}</span> : '0'}</td>
                    </tr>
                  );
                })}
                {d && rows.length === 0 ? <tr><td colSpan={10} className="note">{needle && base.length > 0 ? `None of the ${base.length} reads received holds "${find.trim()}".` : 'Nothing matches.'}</td></tr> : null}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
}
