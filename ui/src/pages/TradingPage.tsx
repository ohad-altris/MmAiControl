import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, type Estate, type FillRow, type PositionRow } from '../api';
import { useNow, usePoll, useReplay, useStored } from '../hooks';
import { BooksView, HuntersView, RollsView, VolBotView, type TradingFrame } from './TradingMore';
import { HeatView, RibbonView, SkylineView } from './TradingVisual';
import { Find, Money, NoSource, PageHead, SITE_NAME, Spark, Tabs, V, Verdict, age, n0, price, time, useSort } from '../live';

const VIEWS = [['positions', 'Positions'], ['pnl', 'P&L'], ['fills', 'Fills'], ['books', 'Books'], ['hunters', 'Hunters'], ['rolls', 'Rolls'], ['volbot', 'VolBot'], ['skyline', 'P&L skyline'], ['depth', 'Quote depth'], ['ribbon', 'Quote ribbon']] as const;
type View = (typeof VIEWS)[number][0];
const SITES = [['aur', 'AUR'], ['ny51', 'NY51'], ['ny5', 'NY5']] as const;
const BOOK_LABEL: Record<string, string> = { physical: 'Whole desk', MM: 'MM', SP_SECTORS: 'SP Sectors', CREDIT_FUTURES: 'Credit Futures', ROLL: 'Roll', CRYPTO_CFE: 'Crypto CFE' };
const isSite = (s: string | null | undefined): s is string => SITES.some(([x]) => x === s);

function net(p: PositionRow): string {
  const parts: string[] = [];
  if (p.netFutures) parts.push(`${n0(p.netFutures)} fut`);
  if (p.netEtf) parts.push(`${n0(p.netEtf)} ETF`);
  if (p.netRevcon) parts.push(`${n0(p.netRevcon)} revcon`);
  if (p.netRevconStock) parts.push(`${n0(p.netRevconStock)} revcon stock`);
  return parts.join(' · ') || 'flat';
}

const short = (text: string): string => (text.length > 120 ? `${text.slice(0, 120)}…` : text);

function PositionsView({ site, book, frame }: { site: string; book: string; frame: TradingFrame }): JSX.Element {
  const now = useNow(1000);
  const [flat, setFlat] = useStored('trading.flat', false);
  const [find, setFind] = useStored<string>('trading.positions.find', '');
  const r = usePoll(() => api.positions(site, book), 3000, true, `${site}/${book}`);
  const d = r.data;
  const word = find.trim().toLowerCase();
  const held = useMemo(() => (d?.rows ?? []).filter((p) => flat || p.netFutures !== 0 || p.netEtf !== 0 || p.netRevcon !== 0 || p.netRevconStock !== 0), [d, flat]);
  const wanted = useMemo(() => (word === '' ? held : held.filter((p) => p.symbol.toLowerCase().includes(word))), [held, word]);
  const sort = useSort<PositionRow>(wanted, { symbol: (p) => p.symbol, seat: (p) => (p.seat ? BOOK_LABEL[p.seat] ?? p.seat : null), open: (p) => p.unrealised, total: (p) => p.total }, { key: 'total', desc: true });
  return (
    <div className="fillpage">
      {frame.head(<>
        <p>"Instruments of": the whole desk, or the instruments one seat owns in the site's catalogue. A seat's own book can differ: it is on the Books tab. "Owner seat" is the seat that owns the instrument in the site's catalogue.</p>
        <p>Market prices (bid, ask, last) are not shown or kept: whether this application may display them has not been decided by the desk. Average entry is the desk's own fill price.</p>
        <p>The table is in the order of its headings: Instrument, Owner seat, Open and Total sort it; at first the largest total is on top.</p>
      </>)}
      <div className="toolbar stick">
        {frame.nav}
        <label className="row" style={{ gap: 8 }} title="Whole desk, or the instruments one seat owns in the site's catalogue. A seat's own book can differ: it is on the Books tab.">Instruments of
          <select value={book} onChange={(e) => { location.hash = `#/trading/positions/${site}/${e.target.value}`; }}>
            {[...new Set([...(d?.books ?? ['physical']), book])].map((b) => <option key={b} value={b}>{BOOK_LABEL[b] ?? b}</option>)}
          </select></label>
        <Find value={find} onChange={setFind} label="Find a symbol" width={170} />
        <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={flat} onChange={(e) => { setFlat(e.target.checked); }} />show flat positions with P&amp;L</label>
        <span className="sp" />
        {d ? <V stamp={d.stamp} now={now}><span className="note">read {age(d.stamp.at, now)}</span></V> : null}
      </div>
      {r.error && <p className="err" role="alert">{r.error}</p>}
      {d?.error && d.stamp.stale ? <p className="banner2 warn">The last read failed: {d.error}.</p> : null}
      <section className="card fillcard">
        <div className="hd"><h2>{SITE_NAME[site]} · {BOOK_LABEL[book] ?? book}</h2>{d && word !== '' ? <span className="note">{wanted.length} of {held.length} match "{find.trim()}"</span> : null}<span className="sp" />
          {d ? <span className="row" style={{ gap: 16 }}><V stamp={d.stamp} now={now}>{d.stamp.at !== null ? <span className="row" style={{ gap: 16, display: 'inline-flex' }}><span>realised <Money v={d.totals.realised} /></span><span>open <Money v={d.totals.unrealised} /></span><span>total <b><Money v={d.totals.total} /></b></span></span> : null}</V>
            {d.unhedged === null ? <span className="pill off">unhedged lots not read</span> : d.unhedged > 0 ? <a className="pill warn" href={`#/sites/${site}`}>{d.unhedged} unhedged lots{d.unhedgedStamp?.stale ? ' (old reading)' : ''}</a> : null}</span> : null}</div>
        <div className="scroll"><table className="tbl" data-table="positions">
          <thead><tr>{sort.th('symbol', 'Instrument')}{sort.th('seat', 'Owner seat')}<th>Net</th><th className="num">Avg entry</th><th className="num">Realised</th>{sort.th('open', 'Open', 'num')}{sort.th('total', 'Total', 'num')}<th>Marks</th></tr></thead>
          <tbody>
            {sort.rows.map((p) => (
              <tr key={p.instrumentId}>
                <td><b>{p.symbol}</b> <span className="note">{p.type ?? ''}</span></td><td>{p.seat ? BOOK_LABEL[p.seat] ?? p.seat : '—'}</td><td className="mono nw">{net(p)}</td>
                <td className="num mono">{price(p.avgEntry === 0 ? null : p.avgEntry)}</td>
                <td className="num"><Money v={p.realised} /></td><td className="num"><Money v={p.unrealised} /></td><td className="num"><Money v={p.total} /></td>
                <td>{p.markStale ? <span className="pill warn">mark stale</span> : null}{p.feedStale ? <span className="pill warn">feed stale</span> : null}</td>
              </tr>
            ))}
            {d && wanted.length === 0 ? <tr><td colSpan={8} className="note">{d.stamp.at === null ? 'Not read.' : held.length > 0 ? `None of the ${held.length} positions matches "${find.trim()}".` : 'No open position in this book.'}</td></tr> : null}
          </tbody>
        </table></div>
      </section>
    </div>
  );
}

function PnlView({ frame }: { frame: TradingFrame }): JSX.Element {
  const now = useNow(1000);
  const r = usePoll(api.pnl, 5000);
  const sites = r.data?.sites ?? [];
  // The desk total is the sum of the sites whose P&L was read and is not old. What is left out is named, with the reason.
  const fresh = sites.filter((s) => s.pnl !== null && s.stamp.at !== null && !s.stamp.stale);
  const out = sites.filter((s) => !fresh.includes(s));
  const sum = (get: (s: (typeof sites)[number]) => number): number => fresh.reduce((a, s) => a + get(s), 0);
  return (
    <>
      {frame.head(<>
        <p>The totals are Meridian's own for the whole desk at each site. The desk total adds up only the sites whose P&amp;L was read and is not old; a site that was not read, or whose reading is stale, is left out and named.</p>
        <p>"Owner seat" is by the seat that owns each instrument in the site's catalogue; it is not the seat's own book. The chart is only as long as this application has been reading: the boxes remain the record.</p>
      </>)}
      <div className="toolbar stick">{frame.nav}</div>
      {r.error && <p className="err" role="alert">{r.error}</p>}
      {r.data ? (
        <section className="card pnltotal" data-pnl-total>
          <div className="bd">
            <div className="tile">
              <span className="tlabel">Desk total{fresh.length > 0 ? ` · ${fresh.map((s) => s.site.toUpperCase()).join(' + ')}` : ''}</span>
              {fresh.length === 0 ? <span>{sites.some((s) => s.pnl !== null && s.stamp.at !== null) ? <span className="pill warn">no fresh reading</span> : <span className="pill off">not read</span>}</span> : <span className="big"><Money v={sum((s) => s.pnl?.total ?? 0)} /></span>}
            </div>
            {fresh.length > 0 ? <div className="tile"><span className="tlabel">Realised</span><span className="tval"><Money v={sum((s) => s.pnl?.realised ?? 0)} /></span></div> : null}
            {fresh.length > 0 ? <div className="tile"><span className="tlabel">Open</span><span className="tval"><Money v={sum((s) => s.pnl?.unrealised ?? 0)} /></span></div> : null}
            <div className="tile grow">
              <span className="tlabel">Left out</span>
              <span className="note">{out.length === 0 ? (sites.length === 0 ? 'No site is in the answer.' : 'No site: every site was read on time.') : out.map((s) => `${s.site.toUpperCase()} (${s.pnl === null || s.stamp.at === null ? 'not read' : `stale: read ${age(s.stamp.at, now)}`})`).join(' · ')}{fresh.length === 0 && sites.length > 0 ? ' No site was read on time, so there is no total.' : ''}</span>
            </div>
          </div>
        </section>
      ) : null}
      {sites.filter((s) => s.pnl === null).map((s) => (
        <div className="card pnlstrip" key={s.site} data-pnl={s.site}>
          <span className={`pill ${s.site}`}>{s.site.toUpperCase()}</span><b>P&amp;L</b><span className="pill off">not read</span>{s.error ? <span className="note" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{short(s.error)}.</span> : null}<span className="sp" /><Verdict v={s.verdict} />
        </div>
      ))}
      <div className="grid3 wide">
        {sites.filter((s) => s.pnl !== null).map((s) => (
          <section className="card" key={s.site} data-pnl={s.site}>
            <div className="hd"><span className={`pill ${s.site}`}>{s.site.toUpperCase()}</span><h2>P&amp;L</h2><span className="sp" /><Verdict v={s.verdict} /></div>
            <div className="bd">
              {s.pnl === null ? null : (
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
    </>
  );
}

const SIDES = [['', 'All'], ['BUY', 'Buy'], ['SELL', 'Sell']] as const;
const fillKey = (f: FillRow): string => `${f.site}${f.id}`;

function FillsView({ site, seat, go, frame }: { site: string; seat: string; go: (site: string, seat: string) => void; frame: TradingFrame }): JSX.Element {
  const now = useNow(1000);
  const [strategy, setStrategy] = useStored<string>('trading.fills.strategy', '');
  const [side, setSide] = useStored<string>('trading.fills.side', '');
  const [find, setFind] = useStored<string>('trading.fills.find', '');
  const q: Record<string, string> = { limit: '300' };
  if (site !== 'all') q['site'] = site;
  if (seat !== 'all') q['seat'] = seat;
  if (strategy) q['strategy'] = strategy;
  const asked = JSON.stringify(q);
  const r = usePoll(() => api.fills(q), 3000, true, asked);
  const d = r.data;
  // A past moment is shown from the fills kept here; whether a site's read stood at that moment is not kept (H2), so nothing is said of it.
  const moment = useReplay();
  const past = moment !== null;
  // "No fill matches" is said only of fills that were read: of the sites asked for, at least one must have answered.
  const anyRead = past || (d?.sites ?? []).some((s) => (site === 'all' || s.site === site) && s.stamp.at !== null);
  // The find and the side work on the rows received: they ask the Core for nothing.
  const word = find.trim().toLowerCase();
  const match = (f: FillRow): boolean => (side === '' || f.side === side) && (word === '' || f.symbol.toLowerCase().includes(word));
  // While a person has scrolled away from the top, the list is held as it was: a row being read does not move. New fills are counted.
  const box = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState(false);
  const kept = useRef<{ key: string; rows: FillRow[] } | null>(null);
  const key = `${asked}@${moment ?? 'now'}`;
  const live = d?.rows ?? [];
  const holding = away && !past && kept.current !== null && kept.current.key === key;
  if (!holding) kept.current = d ? { key, rows: live } : null;
  const base = holding && kept.current ? kept.current.rows : live;
  const rows = base.filter(match);
  const have = holding ? new Set(base.map(fillKey)) : null;
  const fresh = have ? live.filter((f) => !have.has(fillKey(f)) && match(f)).length : 0;
  const toTop = (): void => { if (box.current) box.current.scrollTop = 0; setAway(false); };
  // Another filter or another moment is another list: it starts at its top.
  useEffect(() => { if (box.current) box.current.scrollTop = 0; setAway(false); }, [key]);
  const narrowed = side !== '' || word !== '';
  return (
    <div className="fillpage">
      {frame.head(<>
        <p>Fills are the desk's own executions, kept here for 90 days; the price is the desk's own fill price. Executed hunts are on the Hunters tab.</p>
        <p>Site, seat and strategy are asked of the Core, which answers with the newest 300 that match. The instrument find and the side work on those rows only.</p>
        <p>While the list is scrolled away from its top it is held as it was, so that a row being read does not move; a button says how many new fills came and brings them. A past moment is shown from the fills kept here, and nothing is new there.</p>
      </>)}
      <div className="toolbar stick">
        {frame.nav}
        <label className="row" style={{ gap: 8 }}>Site<select value={site} onChange={(e) => { go(e.target.value, seat); }}><option value="all">All</option>{SITES.map(([s, l]) => <option key={s} value={s}>{l}</option>)}</select></label>
        <label className="row" style={{ gap: 8 }}>Seat<select value={seat} onChange={(e) => { go(site, e.target.value); }}><option value="all">All</option>{Object.entries(BOOK_LABEL).filter(([k]) => k !== 'physical').map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="row" style={{ gap: 8 }}>Strategy<select value={strategy} onChange={(e) => { setStrategy(e.target.value); }}><option value="">All</option>{[...new Set([...(d?.strategies ?? []), ...(strategy ? [strategy] : [])])].map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
        <label className="row" style={{ gap: 8 }}>Side<select value={side} onChange={(e) => { setSide(e.target.value); }}>{SIDES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}{side !== '' && !SIDES.some(([v]) => v === side) ? <option value={side}>{side}</option> : null}</select></label>
        <Find value={find} onChange={setFind} label="Find an instrument" width={190} />
      </div>
      {r.error && <p className="err" role="alert">{r.error}</p>}
      <section className="card fillcard">
        <div className="hd">
          {past ? <span className="note">The fills kept here up to this moment; whether each site's read stood then is not kept.</span> : (d?.sites ?? []).map((s) => (
            <span key={s.site} className="note" data-fills-site={s.site} style={{ minWidth: 0, overflowWrap: 'anywhere' }}><span className={`pill ${s.site}`}>{s.site.toUpperCase()}</span>{' '}
              {s.total === null ? <><span className="pill off">not read</span>{s.error ? ` ${short(s.error)}` : ''}</>
                : <><V stamp={s.stamp} now={now}>{n0(s.total)} in session {s.sessionDate ?? ''}</V>{s.error ? ` · last read failed: ${short(s.error)}` : ''}</>}</span>
          ))}
          <span className="sp" />
          {d && narrowed ? <span className="note">{rows.length} of {base.length} listed match</span> : null}
          {holding ? <span className="note" role="status">held while you read{fresh === 0 ? ' · nothing new' : ''}</span> : null}
          {holding && fresh > 0 ? <button className="tbtn pri" data-new-fills onClick={toTop}>{fresh} new fill{fresh === 1 ? '' : 's'}</button> : null}
        </div>
        <div className="scroll" ref={box} onScroll={(e) => { const far = e.currentTarget.scrollTop > 8; if (far !== away) setAway(far); }}><table className="tbl" data-table="fills">
          <thead><tr><th>Time (Israel)</th><th>Site</th><th>Seat</th><th>Instrument</th><th>Side</th><th className="num">Qty</th><th className="num">Price</th><th>Strategy</th><th>Venue</th></tr></thead>
          <tbody>
            {rows.map((f) => (
              <tr key={fillKey(f)}>
                <td className="mono">{time(f.ts)}</td><td><span className={`pill ${f.site}`}>{f.site.toUpperCase()}</span></td><td>{f.seat ? BOOK_LABEL[f.seat] ?? f.seat : '—'}</td><td><b>{f.symbol}</b></td>
                <td><span className={f.side === 'BUY' ? 'pos' : f.side === 'SELL' ? 'neg' : ''}>{f.side === 'BUY' ? '▲ BUY' : f.side === 'SELL' ? '▼ SELL' : f.side}</span></td>
                <td className="num mono">{n0(f.qty)}</td><td className="num mono">{price(f.price)}</td><td>{f.strategy ?? '—'}</td><td className="note">{f.venue ?? ''}</td>
              </tr>
            ))}
            {d && rows.length === 0 ? <tr><td colSpan={9} className="note">{base.length > 0 ? `None of the ${base.length} fills listed matches the find or the side.` : past ? 'No fill kept here matches up to this moment.' : anyRead ? 'No fill matches.' : 'Not read: the fills were not read from the box, and none that matches is kept here.'}</td></tr> : null}
          </tbody>
        </table></div>
        {d?.more ? <div className="bd note">Showing the newest 300 that match the site, the seat and the strategy. Narrow those to see older ones.{narrowed ? ' The find and the side are applied to these 300 only.' : ''}</div> : null}
      </section>
    </div>
  );
}

export function TradingPage({ estate, parts }: { estate: Estate | null; parts: string[] }): JSX.Element {
  const view: View = VIEWS.some(([v]) => v === parts[0]) ? (parts[0] as View) : 'positions';
  // The site of the address; when it names none, the site a person last chose, on this page or another.
  const [last, setLast] = useStored<string>('site', 'aur');
  const sited = view !== 'pnl' && view !== 'fills';
  const named = sited && isSite(parts[1]) ? parts[1] : null;
  const one = named ?? (isSite(last) ? last : 'aur');
  useEffect(() => { if (named !== null && named !== last) setLast(named); }, [named, last, setLast]);
  // The fills are filtered by a site or by none, and by a seat: remembered when a person sets them here, and used when the address names none.
  const [fillSite, setFillSite] = useStored<string>('trading.fills.site', 'all');
  const [fillSeat, setFillSeat] = useStored<string>('trading.fills.seat', 'all');
  const third = parts[2] ?? 'physical';
  const frame: TradingFrame = {
    nav: (
      <>
        <Tabs label="View" value={view} options={VIEWS} onChange={(v) => { location.hash = v === 'pnl' || v === 'fills' ? `#/trading/${v}` : `#/trading/${v}/${one}`; }} />
        {sited ? <Tabs label="Site" value={one} options={SITES} onChange={(s) => { location.hash = `#/trading/${view}/${s}`; }} /> : null}
      </>
    ),
    head: (notes: ReactNode) => (
      <>
        <PageHead title="Trading" about={<><p>Positions, P&amp;L and fills of the desk, each seat's own book, hunters, rolls and VolBot, as last read from each box. A change of view keeps the site.</p>{notes}</>} />
        <NoSource source={estate?.source ?? 'live'} paused={estate?.paused ?? false} />
      </>
    ),
  };
  return view === 'positions' ? <PositionsView site={one} book={third} frame={frame} /> : view === 'pnl' ? <PnlView frame={frame} />
    : view === 'fills' ? <FillsView site={parts[1] ?? fillSite} seat={parts[2] ?? fillSeat} go={(s, g) => { setFillSite(s); setFillSeat(g); location.hash = `#/trading/fills/${s}/${g}`; }} frame={frame} />
    : view === 'books' ? <BooksView site={one} frame={frame} /> : view === 'hunters' ? <HuntersView site={one} frame={frame} /> : view === 'rolls' ? <RollsView site={one} frame={frame} /> : view === 'skyline' ? <SkylineView site={one} frame={frame} />
    : view === 'depth' ? <HeatView site={one} frame={frame} /> : view === 'ribbon' ? <RibbonView site={one} instrument={parts[2] ?? null} frame={frame} /> : <VolBotView site={one} frame={frame} />;
}
