// Three pictures of the desk for the Trading page: the P&L skyline (a bar per instrument, grouped by
// the seat that owns it), the quote heat-map (the desk's own resting size per instrument over the last
// minutes) and the quote ribbon (one instrument: our size on each side and our fills over time). All are
// drawn from views the Core already holds; none shows a market price, and the ribbon shows no price at all.
// All follow the time scrubber, so pressing Play there shows the day moving.
import { useState } from 'react';
import { api, type PositionRow } from '../api';
import { useNow, usePoll, useWidth } from '../hooks';
import { Money, SITE_NAME, Tabs, V, age, n0, seatName, time } from '../live';

const SITES = [['aur', 'AUR'], ['ny51', 'NY51'], ['ny5', 'NY5']] as const;
const BARS_PER_SEAT = 28;
/** Room for one character of a line under a group of the skyline: 13 px text of the page, 12 px mono. A little more than either needs. */
const LABEL_CH = 8;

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
  // Drawn at the card's own width, one unit for one pixel: the text is then 12 px text and a bar has whole-pixel edges.
  const [box, boxW] = useWidth<HTMLDivElement>();
  const base = Math.max(640, boxW || 1000); const H = 320; const top = 18; const bottom = 52; const mid = Math.round(top + (H - top - bottom) / 2);
  const max = Math.max(1, ...groups.flatMap((g) => g.bars.map((b) => Math.abs(b.total))));
  const count = groups.reduce((a, g) => a + g.bars.length, 0);
  const gap = 24; const bw = Math.floor(Math.max(4, Math.min(44, (base - 84 - gap * Math.max(0, groups.length - 1)) / Math.max(1, count))));
  const half = (H - top - bottom) / 2 - 2;
  // A group is as wide as its bars and never narrower than the two lines under it, so two names do not run into each other.
  // When the groups need more than the card has, the drawing grows and its box scrolls: no group is cut at the right edge.
  let right = 72;
  const laid = groups.map((g) => {
    const name = g.seat ? seatName(g.seat) : 'No owner seat';
    const sum = `${g.total >= 0 ? '+' : '−'}${n0(Math.abs(g.total))}`;
    const barsW = g.bars.length * bw;
    const gw = Math.max(barsW, Math.max(name.length, sum.length) * LABEL_CH + 8);
    const at = { g, name, sum, x0: right + Math.floor((gw - barsW) / 2), cx: Math.round(right + gw / 2) };
    right += gw + gap;
    return at;
  });
  const W = Math.max(base, right - gap + 12);
  const old = d ? d.stamp.stale : false;
  const said = groups.map((g) => `${g.seat ? seatName(g.seat) : 'no owner seat'} ${Math.round(g.total).toLocaleString('en-US')}`).join('; ');
  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}>
        <Tabs label="Site" value={site} options={SITES} onChange={(s) => { location.hash = `#/trading/skyline/${s}`; }} />
        <span className="sp" />
        {d ? <V stamp={d.stamp} now={now}><span className="note">read {age(d.stamp.at, now)}</span></V> : null}
      </div>
      {r.error && <p className="err" role="alert">{r.error}</p>}
      <section className="card" data-card="skyline">
        <div className="hd"><h2>{SITE_NAME[site]} · P&amp;L by instrument</h2><span className="sp" />{d && d.stamp.at !== null ? <span>total <b><Money key={site} v={d.totals.total} /></b></span> : d ? <span className="pill off">not read</span> : null}{old && d?.stamp.at !== null ? <span className="pill warn">old reading</span> : null}</div>
        <div className="bd">
          {!d ? <p className="note" style={{ margin: 0 }}>{r.error ? '' : 'Loading…'}</p> : d.stamp.at === null ? <p className="note" style={{ margin: 0 }}>Not read.</p> : groups.length === 0 ? <p className="note" style={{ margin: 0 }}>No instrument has a profit or a loss in this book.</p> : (
            <div ref={box} style={{ overflowX: 'auto' }}><svg className="skyline" width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`P&L by instrument at ${site.toUpperCase()}, grouped by owner seat. A bar above the line is a profit, below it a loss. ${said}. The figures are in the Positions tab.`}>
              <line className="axis" x1="0" x2={W} y1={mid} y2={mid} />
              <text x="4" y={top + 10}>+{n0(max)}</text><text x="4" y={H - bottom - 4}>−{n0(max)}</text>
              {laid.map(({ g, name, sum, x0, cx }) => (
                <g key={g.seat || 'none'} data-seat={g.seat || 'none'}>
                  {g.bars.map((b, i) => {
                    const hgt = Math.max(2, Math.round((Math.abs(b.total) / max) * half));
                    return <rect key={`${b.label}/${i}`} className={`bar ${b.total >= 0 ? 'pos' : 'neg'}${old ? ' old' : ''}`} x={x0 + i * bw + 1} width={Math.max(1, bw - 2)} y={b.total >= 0 ? mid - hgt : mid} height={hgt}><title>{b.title}</title></rect>;
                  })}
                  <text className="seat" x={cx} y={H - 26} textAnchor="middle">{name}</text>
                  <text x={cx} y={H - 8} textAnchor="middle">{sum}</text>
                </g>
              ))}
            </svg></div>
          )}
        </div>
      </section>
      <p className="note" style={{ marginTop: 12 }}>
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
      <div className="row" style={{ marginBottom: 12 }}>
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
                        <th scope="row"><a href={`#/trading/ribbon/${site}/${row.id}`} title="Its quote ribbon: each side by itself, and our fills"><b>{row.symbol}</b></a></th><th>{seatName(row.seat)}</th><th style={{ textAlign: 'right' }}>{d.read[d.read.length - 1] ? n0(row.sizes[row.sizes.length - 1]) : last === undefined ? 'not read' : `${n0(last)} (old)`}</th><th style={{ textAlign: 'right' }}>{n0(row.max)}</th>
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
      <p className="note" style={{ marginTop: 12 }}>
        The size is the desk's own: the quantity of our orders resting at the best level of each side (orders resting deeper are not in it), read from Meridian's working orders, written down every ten seconds. A hatched cell was not read
        (collection paused, the link down, or the application not running): it is not a zero. The market's side of the book is not drawn: whether this application may display market data has not been decided by the desk.
      </p>
    </>
  );
}

const RIBBON_MINUTES = [['15', '15 min'], ['30', '30 min'], ['60', '1 hour']] as const;
const RH = 220; const MID = RH / 2; const BAND = 84;

/**
 * The quote ribbon of one instrument. Time runs across. Above the line: the quantity we rest on the bid; below it: on
 * the ask. A fill is a triangle at its time, pointing up for a buy and down for a sell. A hatched stretch was not
 * read. There is no price axis: the ribbon says whether and how much we quoted and when we traded, not where.
 */
export function RibbonView({ site, instrument }: { site: string; instrument: string | null }): JSX.Element {
  const [minutes, setMinutes] = useState<string>('15');
  const list = usePoll(() => api.heat(site, 30), 15_000, true, `ribbonlist/${site}`);
  const chosen = instrument !== null && /^\d{1,9}$/.test(instrument) ? Number(instrument) : null;
  const id = chosen ?? list.data?.rows[0]?.id ?? null;
  const r = usePoll(() => (id === null ? Promise.resolve(null) : api.ribbon(site, id, Number(minutes))), 10_000, true, `ribbon/${site}/${id ?? '-'}/${minutes}`);
  const d = r.data;
  const options = list.data?.rows ?? [];
  const top = Math.max(0, ...(d?.cols ?? []).flatMap((c) => (c ? [c.bidQty ?? 0, c.askQty ?? 0] : [])));
  const max = Math.max(1, top);
  // At the card's own width: a column is a whole number of pixels where there is room, and nothing is stretched.
  const [box, boxW] = useWidth<HTMLDivElement>();
  const RW = Math.max(320, (boxW || 932) - 32);
  const listRead = list.data ? list.data.read.some(Boolean) : false;
  const n = d?.cols.length ?? 0;
  // A look stands on whole pixels: no column lies half over its neighbour. When the looks need more than the card has
  // (a pixel each), the drawing is wider than the card and its box scrolls.
  // When the card is wider than a pixel a look, the looks share its whole width: each starts on a whole pixel and is one pixel
  // wider than its neighbour at most.
  const SW = n > 0 ? Math.max(RW, n) : RW;
  const edge = (i: number): number => (n > 0 ? Math.floor((i * SW) / n) : 0);
  const x = (t: number): number => (d ? Math.round(Math.max(0, Math.min(SW, ((t - d.from) / Math.max(1, d.to - d.from)) * SW))) : 0);
  const readCols = d ? d.cols.filter((c) => c !== null).length : 0;
  const both = d ? d.cols.filter((c) => c !== null && c.sides && (c.bidQty ?? 0) > 0 && (c.askQty ?? 0) > 0).length : 0;
  const one = d ? d.cols.filter((c) => c !== null && c.sides && ((c.bidQty ?? 0) > 0) !== ((c.askQty ?? 0) > 0)).length : 0;
  const none = d ? d.cols.filter((c) => c !== null && c.sides && (c.bidQty ?? 0) === 0 && (c.askQty ?? 0) === 0).length : 0;
  const unsplit = d ? d.cols.filter((c) => c !== null && !c.sides).length : 0;
  const secs = (count: number): string => { const s = count * ((d?.stepMs ?? 10_000) / 1000); return s >= 120 ? `${Math.round(s / 60)} min` : `${s} s`; };
  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}>
        <Tabs label="Site" value={site} options={SITES} onChange={(s) => { location.hash = `#/trading/ribbon/${s}`; }} />
        <label className="row" style={{ gap: 8 }}>Instrument
          <select aria-label="Instrument" value={id ?? ''} onChange={(e) => { location.hash = `#/trading/ribbon/${site}/${e.target.value}`; }}>
            {id !== null && !options.some((o) => o.id === id) ? <option value={id}>{d?.symbol ?? `#${id}`}</option> : null}
            {options.map((o) => <option key={o.id} value={o.id}>{o.symbol}{o.seat ? ` · ${seatName(o.seat)}` : ''}</option>)}
          </select></label>
        <Tabs label="Window" value={minutes as '15' | '30' | '60'} options={RIBBON_MINUTES} onChange={setMinutes} />
        <span className="sp" />
        <span className="heatkey note"><i style={{ background: 'rgba(52,211,153,.8)' }} /> our bid</span>
        <span className="heatkey note"><i style={{ background: 'rgba(56,189,248,.8)' }} /> our ask</span>
        <span className="heatkey note"><i style={{ background: 'repeating-linear-gradient(45deg,transparent 0 3px,rgba(255,255,255,.25) 3px 4px)' }} /> not read</span>
        <span className="heatkey note">▲ we bought · ▼ we sold</span>
      </div>
      {(r.error ?? list.error) && <p className="err" role="alert">{r.error ?? list.error}</p>}
      <section className="card" data-card="ribbon">
        <div className="hd"><h2>{SITE_NAME[site]} · {d ? d.symbol : 'quote ribbon'}</h2><span className="sp" />{d ? <span className="note">{time(d.from)} to {time(d.to)} Israel · {readCols} of {n} looks read</span> : null}</div>
        <div className="bd" ref={box}>
          {id === null ? <p className="note" style={{ margin: 0 }}>{!list.data ? (list.error ? '' : 'Loading…') : !listRead ? `The resting orders at ${site.toUpperCase()} were not read in the last half hour: which instruments the desk quotes is not known.` : `No order of the desk rested at ${site.toUpperCase()} in the last half hour that was read: there is no instrument to draw.`}</p>
            : !d ? <p className="note" style={{ margin: 0 }}>{r.error ? '' : 'Loading…'}</p>
            : d.withheld ? <p className="note" style={{ margin: 0 }} data-ribbon-withheld>This instrument is withheld: the application removes it from every answer of a box before anything is kept, so nothing about it is known here. That is not “nothing rested”.</p>
            : readCols === 0 ? <p className="note" style={{ margin: 0 }}>The resting orders were not read in this window: there is nothing to draw. The ribbon fills in as the application reads.</p> : (
              <>
                <div style={{ overflowX: 'auto' }}><div style={{ width: SW + 2 }}>
                <svg className="ribbon" style={{ maxWidth: 'none', boxSizing: 'content-box' }} width={SW} height={RH} viewBox={`0 0 ${SW} ${RH}`} role="img" data-ribbon={d.instrument}
                  aria-label={`${d.symbol} at ${site.toUpperCase()}, ${time(d.from)} to ${time(d.to)}: both sides quoted for ${secs(both)}, one side for ${secs(one)}, nothing resting for ${secs(none)}, ${unsplit > 0 ? `orders resting with the sides not written down for ${secs(unsplit)}, ` : ''}not read for ${secs(n - readCols)}; ${d.fills.length} fill${d.fills.length === 1 ? '' : 's'}`}>
                  <defs><pattern id="ribgap" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="transparent" /><rect width="1.5" height="6" fill="rgba(255,255,255,.25)" /></pattern></defs>
                  {d.cols.map((c, i) => {
                    const left = edge(i); const w = edge(i + 1) - left;
                    if (c === null) return <rect key={i} x={left} y={MID - BAND} width={w} height={BAND * 2} fill="url(#ribgap)"><title>{`${time(d.columns[i] ?? d.from)}: not read`}</title></rect>;
                    if (!c.sides) return <rect key={i} x={left} y={MID - 5} width={w} height={10} fill="rgba(255,255,255,.22)"><title>{`${time(d.columns[i] ?? d.from)}: orders rested, but which side was not written down then`}</title></rect>;
                    const b = c.bidQty ?? 0; const a = c.askQty ?? 0;
                    const hb = b > 0 ? Math.max(3, Math.round((b / max) * BAND)) : 0; const ha = a > 0 ? Math.max(3, Math.round((a / max) * BAND)) : 0;
                    return (
                      <g key={i}><title>{`${time(d.columns[i] ?? d.from)}: bid ${n0(b)}, ask ${n0(a)}`}</title>
                        {hb > 0 ? <rect x={left} y={MID - 1 - hb} width={w} height={hb} fill="rgba(52,211,153,.8)" /> : null}
                        {ha > 0 ? <rect x={left} y={MID + 1} width={w} height={ha} fill="rgba(56,189,248,.8)" /> : null}
                        {hb === 0 && ha === 0 ? <rect x={left} y={MID - 1} width={w} height={2} fill="rgba(255,255,255,.10)" /> : null}
                      </g>
                    );
                  })}
                  <rect x="0" y={MID - 1} width={SW} height="2" fill="rgba(255,255,255,.28)" />
                  {d.fills.map((f, i) => {
                    const fx = x(f.ts); const buy = f.side === 'BUY';
                    const y = buy ? MID - BAND - 4 : MID + BAND + 4; const k = 7;
                    return <path key={i} d={buy ? `M${fx - k} ${y} L${fx + k} ${y} L${fx} ${y - 12} Z` : `M${fx - k} ${y} L${fx + k} ${y} L${fx} ${y + 12} Z`} fill={buy ? '#34d399' : '#f87171'} stroke="#0b0f17" strokeWidth="1" vectorEffect="non-scaling-stroke"><title>{`${time(f.ts)}: we ${buy ? 'bought' : 'sold'} ${n0(f.qty)}${f.strategy ? ` (${f.strategy})` : ''}`}</title></path>;
                  })}
                </svg>
                <div className="row note" style={{ justifyContent: 'space-between', marginTop: 4 }}><span className="mono">{time(d.from)}</span><span className="mono">{d.replay ? time(d.to) : 'now'}</span></div>
                </div></div>
                <div className="note" style={{ marginTop: 4 }}>Bid above the line, ask below{top > 0 ? `; the tallest bar is ${n0(top)}` : ''}.</div>
                <dl className="kv" style={{ marginTop: 12 }} data-ribbon-summary>
                  <dt>Both sides</dt><dd>{secs(both)}</dd>
                  <dt>One side only</dt><dd>{secs(one)}</dd>
                  <dt>Nothing resting</dt><dd>{secs(none)}{!d.known ? ` · the desk rested no order on this instrument and had no fill in the window${d.symbol.startsWith('#') ? '; the application knows no instrument by this number' : ''}` : ''}</dd>
                  <dt>Not read</dt><dd>{secs(n - readCols)}{unsplit > 0 ? ` · ${secs(unsplit)} written down before each side was kept by itself` : ''}</dd>
                  <dt>{d.replay ? 'Then' : 'Now'}</dt><dd>{(() => { const last = d.cols[n - 1]; return last === null || last === undefined ? 'not read' : !last.sides ? 'orders rested; the sides were not written down' : `bid ${n0(last.bidQty ?? 0)} · ask ${n0(last.askQty ?? 0)}`; })()}</dd>
                </dl>
              </>
            )}
        </div>
        {d && d.fills.length > 0 ? (
          <div className="scroll" style={{ maxHeight: 260 }}><table className="tbl" data-table="ribbon-fills">
            <thead><tr><th>Time (Israel)</th><th>Side</th><th className="num">Quantity</th><th>Seat</th><th>Strategy</th></tr></thead>
            <tbody>{[...d.fills].reverse().map((f, i) => <tr key={i}><td className="mono">{time(f.ts)}</td><td>{f.side === 'BUY' ? '▲ bought' : f.side === 'SELL' ? '▼ sold' : f.side}</td><td className="num">{n0(f.qty)}</td><td>{seatName(f.seat)}</td><td className="note">{f.strategy ?? '—'}</td></tr>)}</tbody>
          </table></div>
        ) : d && !d.withheld && readCols > 0 && d.fillsOtherSide === 0 ? <div className="bd note">No fill of the desk on this instrument in the window, among the fills this application keeps.</div> : null}
        {d && d.fillsLeftOut > 0 ? <div className="bd note">{n0(d.fillsLeftOut)} older fills of the window are not drawn: the newest 300 are shown. The Fills tab lists them all.</div> : null}
        {d?.fillsCut ? <div className="bd note">The site had more fills in this window than are searched here (5,000): older fills of this instrument may be missing. The Fills tab lists them all.</div> : null}
        {d && d.fillsOtherSide > 0 ? <div className="bd note">{n0(d.fillsOtherSide)} fill{d.fillsOtherSide === 1 ? '' : 's'} of this instrument in the window did not say buy or sell and {d.fillsOtherSide === 1 ? 'is' : 'are'} not drawn. The Fills tab shows {d.fillsOtherSide === 1 ? 'it' : 'them'}.</div> : null}
      </section>
      <p className="note" style={{ marginTop: 12 }}>
        The ribbon is the desk's own: the quantity of our orders at the top of each side, written down every ten seconds, and our own fills. It has no price on it: not the market's, not a reference price, and not
        the price of an order or a fill (a fill's price is on the Fills tab). The design drew our quotes against the reference price; whether this application may display market data has not been decided by the desk, so that line is not drawn.
      </p>
    </>
  );
}
