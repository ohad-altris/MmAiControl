import { useState } from 'react';
import { api, type Estate, type PositionRow } from '../api';
import { useNow, usePoll, useReplay } from '../hooks';
import { BooksView, HuntersView, RollsView, VolBotView } from './TradingMore';
import { HeatView, RibbonView, SkylineView } from './TradingVisual';
import { Money, NoSource, SITE_NAME, Spark, Tabs, V, Verdict, age, n0, price, time } from '../live';

const VIEWS = [['positions', 'Positions'], ['pnl', 'P&L'], ['fills', 'Fills'], ['books', 'Books'], ['hunters', 'Hunters'], ['rolls', 'Rolls'], ['volbot', 'VolBot'], ['skyline', 'P&L skyline'], ['depth', 'Quote depth'], ['ribbon', 'Quote ribbon']] as const;
type View = (typeof VIEWS)[number][0];
const SITES = [['aur', 'AUR'], ['ny51', 'NY51'], ['ny5', 'NY5']] as const;
const BOOK_LABEL: Record<string, string> = { physical: 'Whole desk', MM: 'MM', SP_SECTORS: 'SP Sectors', CREDIT_FUTURES: 'Credit Futures', ROLL: 'Roll', CRYPTO_CFE: 'Crypto CFE' };

function net(p: PositionRow): string {
  const parts: string[] = [];
  if (p.netFutures) parts.push(`${n0(p.netFutures)} fut`);
  if (p.netEtf) parts.push(`${n0(p.netEtf)} ETF`);
  if (p.netRevcon) parts.push(`${n0(p.netRevcon)} revcon`);
  if (p.netRevconStock) parts.push(`${n0(p.netRevconStock)} revcon stock`);
  return parts.join(' · ') || 'flat';
}

const short = (text: string): string => (text.length > 120 ? `${text.slice(0, 120)}…` : text);

function PositionsView({ site, book }: { site: string; book: string }): JSX.Element {
  const now = useNow(1000);
  const [flat, setFlat] = useState(false);
  const r = usePoll(() => api.positions(site, book), 3000, true, `${site}/${book}`);
  const d = r.data;
  const rows = (d?.rows ?? []).filter((p) => flat || p.netFutures !== 0 || p.netEtf !== 0 || p.netRevcon !== 0 || p.netRevconStock !== 0);
  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}>
        <Tabs label="Site" value={site} options={SITES} onChange={(s) => { location.hash = `#/trading/positions/${s}/physical`; }} />
        <label className="row" style={{ gap: 8 }} title="Whole desk, or the instruments one seat owns in the site's catalogue. A seat's own book can differ: it is on the Books tab.">Instruments of
          <select value={book} onChange={(e) => { location.hash = `#/trading/positions/${site}/${e.target.value}`; }}>
            {[...new Set([...(d?.books ?? ['physical']), book])].map((b) => <option key={b} value={b}>{BOOK_LABEL[b] ?? b}</option>)}
          </select></label>
        <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={flat} onChange={(e) => { setFlat(e.target.checked); }} />show flat positions with P&amp;L</label>
        <span className="sp" />
        {d ? <V stamp={d.stamp} now={now}><span className="note">read {age(d.stamp.at, now)}</span></V> : null}
      </div>
      {r.error && <p className="err" role="alert">{r.error}</p>}
      {d?.error && d.stamp.stale ? <p className="banner2 warn">The last read failed: {d.error}.</p> : null}
      <section className="card">
        <div className="hd"><h2>{SITE_NAME[site]} · {BOOK_LABEL[book] ?? book}</h2><span className="sp" />
          {d ? <span className="row" style={{ gap: 16 }}><V stamp={d.stamp} now={now}>{d.stamp.at !== null ? <span className="row" style={{ gap: 16, display: 'inline-flex' }}><span>realised <Money v={d.totals.realised} /></span><span>open <Money v={d.totals.unrealised} /></span><span>total <b><Money v={d.totals.total} /></b></span></span> : null}</V>
            {d.unhedged === null ? <span className="pill off">unhedged lots not read</span> : d.unhedged > 0 ? <a className="pill warn" href={`#/sites/${site}`}>{d.unhedged} unhedged lots{d.unhedgedStamp?.stale ? ' (old reading)' : ''}</a> : null}</span> : null}</div>
        <div className="scroll"><table className="tbl" data-table="positions">
          <thead><tr><th>Instrument</th><th title="The seat that owns the instrument in the site's catalogue">Owner seat</th><th>Net</th><th className="num">Avg entry</th><th className="num">Realised</th><th className="num">Open</th><th className="num">Total</th><th /></tr></thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.instrumentId}>
                <td><b>{p.symbol}</b> <span className="note">{p.type ?? ''}</span></td><td>{p.seat ? BOOK_LABEL[p.seat] ?? p.seat : '—'}</td><td className="mono nw">{net(p)}</td>
                <td className="num mono">{price(p.avgEntry === 0 ? null : p.avgEntry)}</td>
                <td className="num"><Money v={p.realised} /></td><td className="num"><Money v={p.unrealised} /></td><td className="num"><Money v={p.total} /></td>
                <td>{p.markStale ? <span className="pill warn">mark stale</span> : null}{p.feedStale ? <span className="pill warn">feed stale</span> : null}</td>
              </tr>
            ))}
            {d && rows.length === 0 ? <tr><td colSpan={9} className="note">{d.stamp.at === null ? 'Not read.' : 'No open position in this book.'}</td></tr> : null}
          </tbody>
        </table></div>
      </section>
      <p className="note" style={{ marginTop: 12 }}>Market prices (bid, ask, last) are not shown or kept: whether this application may display them has not been decided by the desk. Average entry is the desk's own fill price.</p>
    </>
  );
}

function PnlView(): JSX.Element {
  const now = useNow(1000);
  const r = usePoll(api.pnl, 5000);
  return (
    <>
      {r.error && <p className="err" role="alert">{r.error}</p>}
      <div className="grid3 wide">
        {(r.data?.sites ?? []).map((s) => (
          <section className="card" key={s.site} data-pnl={s.site}>
            <div className="hd"><span className={`pill ${s.site}`}>{s.site.toUpperCase()}</span><h2>P&amp;L</h2><span className="sp" /><Verdict v={s.verdict} /></div>
            <div className="bd">
              {s.pnl === null ? <p className="note" style={{ margin: 0 }}>{s.error ? `Not read: ${s.error}.` : 'Not read.'}</p> : (
                <>
                  <div className="big"><V stamp={s.stamp} now={now}><Money v={s.pnl.total} /></V></div>
                  <div className="note">realised <Money v={s.pnl.realised} /> · open <Money v={s.pnl.unrealised} />{s.pnl.basis !== 0 ? <> · basis <Money v={s.pnl.basis} /></> : null}</div>
                  <div style={{ margin: '10px 0' }}><Spark points={s.series} fit width={300} height={72} label={`${s.site.toUpperCase()} total P&L since this application began reading, up to twelve hours`} zero /></div>
                  <table className="tbl">
                    <thead><tr><th title="By the seat that owns each instrument in the site's catalogue; not the seat's own book">Owner seat</th><th className="num">Positions</th><th className="num">Realised</th><th className="num">Open</th><th className="num">Total</th></tr></thead>
                    <tbody>{s.bySeat.map((b) => <tr key={b.group}><td>{b.label}</td><td className="num mono">{b.positions}</td><td className="num"><Money v={b.realised} /></td><td className="num"><Money v={b.unrealised} /></td><td className="num"><Money v={b.total} /></td></tr>)}</tbody>
                  </table>
                </>
              )}
            </div>
          </section>
        ))}
      </div>
      <p className="note" style={{ marginTop: 12 }}>The totals are Meridian's own for the whole desk. The chart is only as long as this application has been reading: the boxes remain the record.</p>
    </>
  );
}

function FillsView({ site, seat }: { site: string; seat: string }): JSX.Element {
  const now = useNow(1000);
  const [strategy, setStrategy] = useState('');
  const q: Record<string, string> = { limit: '300' };
  if (site !== 'all') q['site'] = site;
  if (seat !== 'all') q['seat'] = seat;
  if (strategy) q['strategy'] = strategy;
  const r = usePoll(() => api.fills(q), 3000, true, JSON.stringify(q));
  const d = r.data;
  const go = (s: string, g: string): void => { location.hash = `#/trading/fills/${s}/${g}`; };
  // A past moment is shown from the fills kept here; whether a site's read stood at that moment is not kept (H2), so nothing is said of it.
  const past = useReplay() !== null;
  // "No fill matches" is said only of fills that were read: of the sites asked for, at least one must have answered.
  const anyRead = past || (d?.sites ?? []).some((s) => (site === 'all' || s.site === site) && s.stamp.at !== null);
  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}>
        <label className="row" style={{ gap: 8 }}>Site<select value={site} onChange={(e) => { go(e.target.value, seat); }}><option value="all">All</option>{SITES.map(([s, l]) => <option key={s} value={s}>{l}</option>)}</select></label>
        <label className="row" style={{ gap: 8 }}>Seat<select value={seat} onChange={(e) => { go(site, e.target.value); }}><option value="all">All</option>{Object.entries(BOOK_LABEL).filter(([k]) => k !== 'physical').map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="row" style={{ gap: 8 }}>Strategy<select value={strategy} onChange={(e) => { setStrategy(e.target.value); }}><option value="">All</option>{[...new Set([...(d?.strategies ?? []), ...(strategy ? [strategy] : [])])].map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
        <span className="sp" />
        {past ? <span className="note">The fills kept here up to this moment; whether each site's read stood then is not kept.</span> : (d?.sites ?? []).map((s) => (
          <span key={s.site} className="note" data-fills-site={s.site} style={{ minWidth: 0, overflowWrap: 'anywhere' }}><span className={`pill ${s.site}`}>{s.site.toUpperCase()}</span>{' '}
            {s.total === null ? <><span className="pill off">not read</span>{s.error ? ` ${short(s.error)}` : ''}</>
              : <><V stamp={s.stamp} now={now}>{n0(s.total)} in session {s.sessionDate ?? ''}</V>{s.error ? ` · last read failed: ${short(s.error)}` : ''}</>}</span>
        ))}
      </div>
      {r.error && <p className="err" role="alert">{r.error}</p>}
      <section className="card">
        <div className="scroll" style={{ maxHeight: '64vh' }}><table className="tbl" data-table="fills">
          <thead><tr><th>Time (Israel)</th><th>Site</th><th>Seat</th><th>Instrument</th><th>Side</th><th className="num">Qty</th><th className="num">Price</th><th>Strategy</th><th>Venue</th></tr></thead>
          <tbody>
            {(d?.rows ?? []).map((f) => (
              <tr key={`${f.site}${f.id}`}>
                <td className="mono">{time(f.ts)}</td><td><span className={`pill ${f.site}`}>{f.site.toUpperCase()}</span></td><td>{f.seat ? BOOK_LABEL[f.seat] ?? f.seat : '—'}</td><td><b>{f.symbol}</b></td>
                <td><span className={f.side === 'BUY' ? 'pos' : f.side === 'SELL' ? 'neg' : ''}>{f.side === 'BUY' ? '▲ BUY' : f.side === 'SELL' ? '▼ SELL' : f.side}</span></td>
                <td className="num mono">{n0(f.qty)}</td><td className="num mono">{price(f.price)}</td><td>{f.strategy ?? '—'}</td><td className="note">{f.venue ?? ''}</td>
              </tr>
            ))}
            {d && d.rows.length === 0 ? <tr><td colSpan={9} className="note">{past ? 'No fill kept here matches up to this moment.' : anyRead ? 'No fill matches.' : 'Not read: the fills were not read from the box, and none that matches is kept here.'}</td></tr> : null}
          </tbody>
        </table></div>
        {d?.more ? <div className="bd note">Showing the newest 300 that match. Narrow the filters to see older ones.</div> : null}
      </section>
      <p className="note" style={{ marginTop: 12 }}>Fills are the desk's own executions, kept here for 90 days. Executed hunts are on the Hunters tab.</p>
    </>
  );
}

export function TradingPage({ estate, parts }: { estate: Estate | null; parts: string[] }): JSX.Element {
  const view: View = VIEWS.some(([v]) => v === parts[0]) ? (parts[0] as View) : 'positions';
  const site = parts[1] ?? (view === 'fills' ? 'all' : 'aur');
  const third = parts[2] ?? (view === 'fills' ? 'all' : 'physical');
  const one = ['aur', 'ny51', 'ny5'].includes(site) ? site : 'aur';
  return (
    <>
      <h1>Trading</h1>
      <p className="sub">Positions, P&amp;L and fills of the desk, each seat's own book, hunters, rolls and VolBot, as last read from each box.</p>
      <NoSource source={estate?.source ?? 'live'} paused={estate?.paused ?? false} />
      <div style={{ marginBottom: 12 }}><Tabs label="View" value={view} options={VIEWS} onChange={(v) => { location.hash = `#/trading/${v}`; }} /></div>
      {view === 'positions' ? <PositionsView site={one} book={third} /> : view === 'pnl' ? <PnlView /> : view === 'fills' ? <FillsView site={site} seat={third} />
        : view === 'books' ? <BooksView site={one} /> : view === 'hunters' ? <HuntersView site={one} /> : view === 'rolls' ? <RollsView site={one} /> : view === 'skyline' ? <SkylineView site={one} /> : view === 'depth' ? <HeatView site={one} /> : view === 'ribbon' ? <RibbonView site={one} instrument={parts[2] ?? null} /> : <VolBotView site={one} />}
    </>
  );
}
