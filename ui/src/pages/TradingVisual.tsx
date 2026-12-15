// Two pictures of the desk for the Trading page: the P&L skyline (a bar per instrument, grouped by
// the seat that owns it) and the quote heat-map (the desk's own resting size per instrument over the
// last minutes). Both are drawn from views the Core already holds; neither shows a market price.
// Both follow the time scrubber, so pressing Play there shows the day moving.
import { useState } from 'react';
import { api, type PositionRow } from '../api';
import { useNow, usePoll } from '../hooks';
import { Money, SITE_NAME, Tabs, V, age, n0, seatName, time } from '../live';

const SITES = [['aur', 'AUR'], ['ny51', 'NY51'], ['ny5', 'NY5']] as const;
const BARS_PER_SEAT = 28;

interface Bar { label: string; total: number; title: string }
interface Group { seat: string; total: number; bars: Bar[] }

/** The positions as groups of bars: one group per owner seat, the largest P&L first, the rest of a seat as one bar. */
export function skyline(rows: readonly PositionRow[]): Group[] {
  const by = new Map<string, PositionRow[]>();
  for (const p of rows) { if (p.total === 0) continue; const k = p.seat ?? ''; by.set(k, [...(by.get(k) ?? []), p]); }
  return [...by.entries()].map(([seat, list]) => {
    const sorted = [...list].sort((a, b) => Math.abs(b.total) - Math.abs(a.total));
    const shown = sorted.slice(0, BARS_PER_SEAT); const rest = sorted.slice(BARS_PER_SEAT);
    const bars: Bar[] = shown.map((p) => ({ label: p.symbol, total: p.total, title: `${p.symbol}: ${Math.round(p.total).toLocaleString('en-US')} (realised ${Math.round(p.realised).toLocaleString('en-US')}, open ${Math.round(p.unrealised).toLocaleString('en-US')})` }));
    if (rest.length) { const t = rest.reduce((a, p) => a + p.total, 0); bars.push({ label: `+${rest.length}`, total: t, title: `${rest.length} smaller instruments together: ${Math.round(t).toLocaleString('en-US')}` }); }
    return { seat, total: list.reduce((a, p) => a + p.total, 0), bars };
  }).sort((a, b) => (a.seat === '' ? 1 : b.seat === '' ? -1 : a.seat.localeCompare(b.seat)));
}

export function SkylineView({ site }: { site: string }): JSX.Element {
  const now = useNow(1000);
  const r = usePoll(() => api.positions(site, 'physical'), 3000, true, `sky/${site}`);
  const d = r.data;
  const groups = skyline(d?.rows ?? []);
  const W = 1000; const H = 300; const top = 16; const bottom = 44; const mid = top + (H - top - bottom) / 2;
  const max = Math.max(1, ...groups.flatMap((g) => g.bars.map((b) => Math.abs(b.total))));
  const count = groups.reduce((a, g) => a + g.bars.length, 0);
  const gap = 18; const bw = Math.max(3, Math.min(22, (W - 20 - gap * Math.max(0, groups.length - 1)) / Math.max(1, count)));
  const half = (H - top - bottom) / 2 - 2;
  let x = 10;
  const old = d ? d.stamp.stale : false;
  const said = groups.map((g) => `${g.seat ? seatName(g.seat) : 'no owner seat'} ${Math.round(g.total).toLocaleString('en-US')}`).join('; ');
  return (
    <>
      <div className="row" style={{ marginBottom: 10 }}>
        <Tabs label="Site" value={site} options={SITES} onChange={(s) => { location.hash = `#/trading/skyline/${s}`; }} />
        <span className="sp" />
        {d ? <V stamp={d.stamp} now={now}><span className="note">read {age(d.stamp.at, now)}</span></V> : null}
      </div>
      {r.error && <p className="err" role="alert">{r.error}</p>}
      <section className="card" data-card="skyline">
        <div className="hd"><h2>{SITE_NAME[site]} · P&amp;L by instrument</h2><span className="sp" />{d ? <span>total <b><Money v={d.totals.total} /></b></span> : null}{old && d?.stamp.at !== null ? <span className="pill warn">old reading</span> : null}</div>
        <div className="bd">
          {!d ? <p className="note" style={{ margin: 0 }}>{r.error ? '' : 'Loading…'}</p> : d.stamp.at === null ? <p className="note" style={{ margin: 0 }}>Not read.</p> : groups.length === 0 ? <p className="note" style={{ margin: 0 }}>No instrument has a profit or a loss in this book.</p> : (
            <svg className="skyline" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`P&L by instrument at ${site.toUpperCase()}, grouped by owner seat. A bar above the line is a profit, below it a loss. ${said}. The figures are in the Positions tab.`}>
              <line className="axis" x1="0" x2={W} y1={mid} y2={mid} />
              <text x="4" y={top - 4}>+{n0(max)}</text><text x="4" y={H - bottom + 12}>−{n0(max)}</text>
              {groups.map((g) => {
                const x0 = x;
                const bars = g.bars.map((b) => {
                  const hgt = Math.max(1.5, (Math.abs(b.total) / max) * half);
                  const el = <rect key={`${g.seat}/${b.label}/${x}`} className={`bar ${b.total >= 0 ? 'pos' : 'neg'}${old ? ' old' : ''}`} x={x + 1} width={Math.max(1, bw - 2)} y={b.total >= 0 ? mid - hgt : mid} height={hgt}><title>{b.title}</title></rect>;
                  x += bw;
                  return el;
                });
                const cx = (x0 + x) / 2;
                x += gap;
                return (
                  <g key={g.seat || 'none'} data-seat={g.seat || 'none'}>{bars}
                    <text className="seat" x={cx} y={H - 22} textAnchor="middle">{g.seat ? seatName(g.seat) : 'No owner seat'}</text>
                    <text x={cx} y={H - 8} textAnchor="middle">{g.total >= 0 ? '+' : '−'}{n0(Math.abs(g.total))}</text>
                  </g>
                );
              })}
            </svg>
          )}
        </div>
      </section>
      <p className="note" style={{ marginTop: 10 }}>
        One bar per instrument, by the seat that owns it in the site's catalogue: above the line a profit, below it a loss, the largest first. Hover a bar for its figures; the same figures are the Positions tab.
        To see the day move, drag the time scrubber at the bottom back and press Play. No market price is drawn: P&amp;L is Meridian's own figure.
      </p>
    </>
  );
}

const MINUTES = [['30', '30 min'], ['60', '1 hour'], ['120', '2 hours']] as const;

export function HeatView({ site }: { site: string }): JSX.Element {
  const [minutes, setMinutes] = useState<string>('30');
  const r = usePoll(() => api.heat(site, Number(minutes)), 10_000, true, `heat/${site}/${minutes}`);
  const d = r.data;
  const max = Math.max(1, ...(d?.rows ?? []).map((x) => x.max));
  // One cell per column up to 120; beyond that, every second column, so a row stays on the page.
  const stride = d && d.columns.length > 120 ? 2 : 1;
  const cols = (d?.columns ?? []).map((t, i) => ({ t, i })).filter((c) => c.i % stride === stride - 1);
  const readCols = d ? d.read.filter(Boolean).length : 0;
  return (
    <>
      <div className="row" style={{ marginBottom: 10 }}>
        <Tabs label="Site" value={site} options={SITES} onChange={(s) => { location.hash = `#/trading/depth/${s}`; }} />
        <Tabs label="Window" value={minutes as '30' | '60' | '120'} options={MINUTES} onChange={setMinutes} />
        <span className="sp" />
        <span className="heatkey note"><i className="gapkey" style={{ background: 'repeating-linear-gradient(45deg,transparent 0 3px,rgba(255,255,255,.25) 3px 4px)' }} /> not read</span>
        <span className="heatkey note"><i style={{ background: 'rgba(255,255,255,.06)' }} /> nothing resting</span>
        <span className="heatkey note"><i style={{ background: 'rgba(56,189,248,.35)' }} /><i style={{ background: 'rgba(56,189,248,1)' }} /> less to more</span>
      </div>
      {r.error && <p className="err" role="alert">{r.error}</p>}
      <section className="card" data-card="heat">
        <div className="hd"><h2>{SITE_NAME[site]} · our resting size over time</h2><span className="sp" />{d ? <span className="note">{time(d.from)} to {time(d.to)} Israel · {readCols} of {d.columns.length} columns read</span> : null}</div>
        <div className="bd scroll">
          {!d ? <p className="note" style={{ margin: 0 }}>{r.error ? '' : 'Loading…'}</p> : readCols === 0 ? <p className="note" style={{ margin: 0 }}>The resting orders were not read in this window: there is nothing to draw. The picture fills in as the application reads.</p>
            : d.rows.length === 0 ? <p className="note" style={{ margin: 0 }}>No order of the desk rested at {site.toUpperCase()} in this window.</p> : (
              <table className="heat" data-table="heat" aria-label={`Our own resting size per instrument at ${site.toUpperCase()}, one column every ${(d.stepMs * stride) / 1000} seconds`}>
                <thead><tr><th>Instrument</th><th>Seat</th><th style={{ textAlign: 'right' }}>{d.replay ? 'Then' : 'Now'}</th><th style={{ textAlign: 'right' }}>Most</th><th colSpan={cols.length}>{time(d.from)} → {time(d.to)}</th></tr></thead>
                <tbody>
                  {d.rows.map((row) => {
                    const last = [...row.sizes].reverse().find((v) => v !== null);
                    return (
                      <tr key={row.id}>
                        <th scope="row"><b>{row.symbol}</b></th><th>{seatName(row.seat)}</th><th style={{ textAlign: 'right' }}>{d.read[d.read.length - 1] ? n0(row.sizes[row.sizes.length - 1]) : last === undefined ? 'not read' : `${n0(last)} (old)`}</th><th style={{ textAlign: 'right' }}>{n0(row.max)}</th>
                        {cols.map(({ t, i }) => {
                          // Two columns drawn as one: a gap in either is drawn as a gap, so that none is lost; otherwise the larger size.
                          const a = row.sizes[i] ?? null; const b = stride === 2 ? row.sizes[i - 1] ?? null : a;
                          const v = a === null || b === null ? null : Math.max(a, b);
                          return v === null ? <td key={t} className="gap" title={`${row.symbol} ${time(t)}: not read`} />
                            : v === 0 ? <td key={t} className="zero" title={`${row.symbol} ${time(t)}: nothing resting`} />
                            : <td key={t} style={{ background: `rgba(56,189,248,${(0.25 + 0.75 * Math.sqrt(v / max)).toFixed(2)})` }} title={`${row.symbol} ${time(t)}: ${n0(v)} resting`} />;
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
        </div>
        {d && d.leftOut > 0 ? <div className="bd note">{d.leftOut} more instruments rested less and are not drawn.</div> : null}
      </section>
      <p className="note" style={{ marginTop: 10 }}>
        The size is the desk's own: the quantity of our orders resting at the top of each side, read from Meridian's working orders, written down every ten seconds. A hatched cell was not read
        (collection paused, the link down, or the application not running): it is not a zero. The market's side of the book is not drawn: whether this application may display market data has not been decided by the desk.
      </p>
    </>
  );
}
