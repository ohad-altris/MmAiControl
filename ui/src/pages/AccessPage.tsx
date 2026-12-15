import { useState } from 'react';
import { api, type Access, type Estate } from '../api';
import { useNow, usePoll, useWidth } from '../hooks';
import { Tabs, age, n0, time } from '../live';

const KINDS = [['all', 'Everything'], ['problem', 'Refused or failed'], ['refused', 'Refused'], ['sent', 'Sent']] as const;
const SITES = [['all', 'All sites'], ['aur', 'AUR'], ['ny51', 'NY51'], ['ny5', 'NY5']] as const;

/** Requests per minute for the last hour, one row of bars per site. Drawn once per poll. */
function PerMinute({ d }: { d: Access }): JSX.Element {
  const end = Math.floor(d.now / 60_000); const start = end - 59;
  const max = Math.max(1, ...d.totals.map((t) => t.sent + t.refused));
  // Three charts side by side (one under the other on a narrow page), each bar a whole number of pixels.
  const [box, boxW] = useWidth<HTMLDivElement>();
  const each = (boxW || 900) < 700 ? (boxW || 900) : Math.floor(((boxW || 900) - 48) / 3);
  const step = Math.max(3, Math.min(8, Math.floor(each / 60)));
  const W = step * 60; const H = 56;
  return (
    <div ref={box} className="row" style={{ gap: 24, alignItems: 'flex-end' }}>
      {(['aur', 'ny51', 'ny5'] as const).map((site) => {
        const rows = d.totals.filter((t) => t.site === site);
        const sum = (k: 'sent' | 'failed' | 'refused'): number => rows.reduce((a, t) => a + t[k], 0);
        return (
          <div key={site}>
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
  const [kind, setKind] = useState<(typeof KINDS)[number][0]>('all');
  const [site, setSite] = useState<(typeof SITES)[number][0]>('all');
  const [routes, setRoutes] = useState(false);
  const q: Record<string, string> = { kind, limit: '200' };
  if (site !== 'all') q['site'] = site;
  const r = usePoll(() => api.access(q), 3000, true, JSON.stringify(q));
  const d = r.data;
  return (
    <>
      <h1>Access log</h1>
      <p className="sub">Every read the application tried to make to the estate: sent or refused, an HTTP GET or one of the four fixed box commands. No answer is ever kept here, only that it was asked.</p>
      {estate?.source === 'replay' ? <p className="banner2">These are reads of a recorded fixture: nothing left this PC.</p> : null}
      {r.error && <p className="err" role="alert">{r.error}</p>}
      {d ? <section className="card" style={{ marginBottom: 16 }}><div className="hd"><h2>Reads per minute, last hour</h2><span className="sp" /><span className="note">a red bar is a minute with a refusal, an amber one a minute with a failure</span></div><div className="bd"><PerMinute d={d} /></div></section> : null}
      <div className="row" style={{ marginBottom: 12 }}>
        <Tabs label="Kind" value={kind} options={KINDS} onChange={setKind} />
        <Tabs label="Site" value={site} options={SITES} onChange={setSite} />
        <span className="sp" />
        <button className="tbtn" aria-pressed={routes} onClick={() => { setRoutes(!routes); }}>{routes ? 'Show single reads' : 'Show totals by route'}</button>
      </div>
      <section className="card">
        <div className="scroll" style={{ maxHeight: '58vh' }}>
          {routes ? (
            <table className="tbl" data-table="routes">
              <thead><tr><th>Site</th><th>Service</th><th>Route or box command</th><th className="num">Sent, last hour</th><th className="num">Failed</th><th className="num">Refused</th><th className="num">Average</th><th className="num">Slowest</th></tr></thead>
              <tbody>{(d?.routes ?? []).filter((x) => site === 'all' || x.site === site).map((x) => (
                <tr key={`${x.site}${x.service}${x.path}`}><td><span className={`pill ${x.site}`}>{x.site.toUpperCase()}</span></td><td>{x.service}</td><td className="mono">{x.path}</td>
                  <td className="num mono">{n0(x.sent)}</td><td className="num mono">{x.failed ? <span className="neg">{n0(x.failed)}</span> : '0'}</td><td className="num mono">{x.refused ? <span className="neg">{n0(x.refused)}</span> : '0'}</td><td className="num mono">{x.msAvg} ms</td><td className="num mono">{x.msMax} ms</td></tr>
              ))}</tbody>
            </table>
          ) : (
            <table className="tbl" data-table="access">
              <thead><tr><th>Time (Israel)</th><th>Site</th><th>Service</th><th>Route or box command</th><th>Decision</th><th className="num">Status</th><th className="num">Took</th><th className="num">Bytes</th><th className="num" title="Lines or rows the non-display scrub removed from the answer">Scrubbed</th></tr></thead>
              <tbody>
                {(d?.rows ?? []).map((x) => {
                  const bad = x.error !== null || (x.status !== null && x.service !== 'box' && (x.status < 200 || x.status >= 400));
                  return (
                    <tr key={x.id}>
                      <td className="mono" title={age(x.ts, now)}>{time(x.ts)}</td><td><span className={`pill ${x.site}`}>{x.site.toUpperCase().slice(0, 8)}</span></td><td>{x.service}</td><td className="mono">{x.path}</td>
                      <td>{x.decision === 'refused' ? <span className="pill bad">✕ refused: {x.code}</span> : bad ? <span className="pill warn">▲ sent, {x.error ?? 'error status'}</span> : <span className="pill ok">● sent</span>}</td>
                      <td className="num mono">{x.status ?? '—'}</td><td className="num mono">{x.ms === null ? '—' : `${x.ms} ms`}</td><td className="num mono">{n0(x.bytes)}</td><td className="num mono">{x.dropped ? <span className="pill warn">{x.dropped}</span> : '0'}</td>
                    </tr>
                  );
                })}
                {d && d.rows.length === 0 ? <tr><td colSpan={9} className="note">Nothing matches.</td></tr> : null}
              </tbody>
            </table>
          )}
        </div>
        <div className="bd note">The newest 200 that match. Single reads are kept for two days, refusals and failures for 90 days, totals per minute for 30 days.</div>
      </section>
    </>
  );
}
