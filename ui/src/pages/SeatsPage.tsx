import { api, type Estate, type SeatView } from '../api';
import { useNow, usePoll } from '../hooks';
import { Money, NoSource, OnOff, PageHead, V, Verdict, age } from '../live';
import { curfewIn } from '../format';

// One value of a seat, said the same way in the matrix and in the seat's card: not read where it was not read, stale where it is old.
interface CellProps { s: SeatView; now: number }
function Windows({ s, now }: CellProps): JSX.Element {
  const present = s.windows !== null && s.windows > 0;
  return <V stamp={s.windowsStamp} now={now}>{s.windows === null ? <span className="pill off">not read</span> : present ? <span className="pill ok">● {s.windows} window{s.windows === 1 ? '' : 's'}</span> : <span className="pill warn">○ no window</span>}</V>;
}
function Gateway({ s, now }: CellProps): JSX.Element {
  return <V stamp={s.gatewayStamp} now={now}><OnOff on={s.gateway?.open} yes="open" no="closed" />{s.gateway?.siteDisabled ? <span className="note" title="This site has no gateway per seat: the site gateway is the only one"> · site gateway only</span> : s.gateway?.siteOpen === false ? <span className="pill warn">site gateway closed</span> : null}</V>;
}
function Quoting({ s, now }: CellProps): JSX.Element {
  return <V stamp={s.quotingStamp ?? s.positionsStamp} now={now}>{s.quoting.both + s.quoting.one === 0 ? <span className="pill off">no order resting</span> : <>{s.quoting.both} both sides{' '}{s.quoting.one > 0 ? <span className="pill warn">{s.quoting.one} one side only</span> : null}</>}</V>;
}
function Trader({ s, now }: CellProps): JSX.Element {
  return s.trader === null ? <span className="pill off">not read</span> : <V stamp={s.traderStamp} now={now}><OnOff on={s.trader.seat} />{s.trader.site === false ? <span className="pill bad">✕ site TRADER off</span> : null}{s.trader.by ? <span className="note"> · {s.trader.by}</span> : null}</V>;
}
function Blackout({ s, now }: CellProps): JSX.Element {
  return s.blackout === null ? <span className="pill off">not read</span> : <V stamp={s.blackoutStamp} now={now}><OnOff on={s.blackout.enabled} yes="switch on" no="switch off" />{s.blackout.locked ? <span className="pill warn">‖ window on</span> : null}</V>;
}
function Guardian({ s, now }: CellProps): JSX.Element {
  return s.guardian === null ? <span className="pill off">not read</span> : <V stamp={s.guardianStamp} now={now}>{s.guardian.present === null ? <span className="pill off">no watchdog session</span> : <OnOff on={s.guardian.present} yes="sees the seat" no="does NOT see the seat" />}{' '}{s.guardian.sessions.some((g) => g.state === 'killed') ? <span className="pill bad">✕ fired</span> : null}{s.guardian.sessions.some((g) => g.quoteStopFired) ? <span className="pill bad">✕ quote-stop sent</span> : null}</V>;
}

const cardId = (s: SeatView): string => `seat-${s.site}-${s.group}`;
/** From a row of the matrix to the seat's card below. Nothing glides: the page is there at once. */
function toCard(s: SeatView): void {
  const el = document.getElementById(cardId(s));
  if (!el) return;
  el.scrollIntoView({ block: 'start' });
  el.focus({ preventScroll: true });
}

function Matrix({ seats, now }: { seats: SeatView[]; now: number }): JSX.Element {
  return (
    <section className="card" data-card="seat-matrix" style={{ marginBottom: 16 }}>
      <div className="scroll"><table className="tbl seatmatrix" data-table="seats">
        <thead><tr><th>Seat</th><th>Windows</th><th>Gateway</th><th>Quoting</th><th>TRADER</th><th>Blackout</th><th>Guardian</th><th className="num">Own book</th><th>Not quoting</th></tr></thead>
        <tbody>{seats.map((s) => (
          <tr key={`${s.site}:${s.group}`} data-seat-row={`${s.site}:${s.group}`} onClick={(e) => { if (!(e.target as HTMLElement).closest('a,button')) toCard(s); }}>
            <td className="nw"><span className={`pill ${s.site}`}>{s.site.toUpperCase()}</span> <button className="linkbtn" onClick={() => { toCard(s); }} aria-label={`${s.label} at ${s.site.toUpperCase()}: show its card`}><b>{s.label}</b></button></td>
            <td className="nw"><Windows s={s} now={now} /></td>
            <td className="nw"><Gateway s={s} now={now} /></td>
            <td className="nw"><Quoting s={s} now={now} /></td>
            <td className="nw"><Trader s={s} now={now} /></td>
            <td className="nw"><Blackout s={s} now={now} /></td>
            <td className="nw"><Guardian s={s} now={now} /></td>
            <td className="num">{s.book === null ? <span className="pill off">not read</span> : <V stamp={s.bookStamp} now={now}><Money v={s.book.total} /></V>}</td>
            <td className="nw">{s.reasons.length > 0 ? <span className="pill warn">▲ {s.reasons.length} reason{s.reasons.length === 1 ? '' : 's'} read</span> : null}</td>
          </tr>
        ))}</tbody>
      </table></div>
    </section>
  );
}

function Seat({ s, now }: { s: SeatView; now: number }): JSX.Element {
  return (
    <section className="card seat" id={cardId(s)} tabIndex={-1} data-seat={`${s.site}:${s.group}`}>
      <div className="hd"><span className={`pill ${s.site}`}>{s.site.toUpperCase()}</span><h2>{s.label}</h2><span className="sp" />
        <Windows s={s} now={now} /></div>
      <div className="bd">
      {s.reasons.length > 0 ? <div className="why" data-why={`${s.site}:${s.group}`}><b>Not quoting.</b> What was read that explains it:<ul>{s.reasons.map((x) => <li key={x}>{x}</li>)}</ul></div> : null}
      <dl className="kv wide">
        <dt>Gateway</dt><dd><Gateway s={s} now={now} /></dd>
        <dt>Quoting</dt><dd><Quoting s={s} now={now} /></dd>
        <dt title="P&amp;L of the instruments this seat owns in the site's catalogue, whoever traded them. It is not the seat's own book, which needs a read per seat.">Owned P&amp;L</dt><dd><V stamp={s.positionsStamp} now={now}><Money v={s.pnl?.total} />{s.pnl ? <span className="note"> · realised <Money v={s.pnl.realised} /> · open <Money v={s.pnl.unrealised} /></span> : null}</V></dd>
        <dt>Positions</dt><dd><V stamp={s.positionsStamp} now={now}><a href={`#/trading/positions/${s.site}/${s.group}`}>{s.openPositions} open</a></V></dd>
        <dt>Fills</dt><dd><a href={`#/trading/fills/${s.site}/${s.group}`}>{s.fills} in the last 24 hours</a>{s.lastFillAt ? <span className="note"> · last {age(s.lastFillAt, now)}</span> : null}</dd>
        <dt title="The seat's own book, as Meridian keeps it">Own book</dt><dd>{s.book === null ? <><span className="pill off">not read</span>{s.bookError ? <span className="note" style={{ overflowWrap: 'anywhere' }}> {s.bookError.length > 160 ? `${s.bookError.slice(0, 160)}…` : s.bookError}</span> : null}</> : <V stamp={s.bookStamp} now={now}><a href={`#/trading/books/${s.site}`}><Money v={s.book.total} /></a><span className="note"> · {s.book.open} open</span></V>}</dd>
        {s.trader === null && s.blackout === null && s.guardian === null
          ? <><dt>With the login</dt><dd><span className="pill off">not read</span><span className="note"> TRADER, blackout and Guardian need the read-only login</span></dd></>
          : <>
        <dt>TRADER</dt><dd><Trader s={s} now={now} /></dd>
        <dt>Blackout</dt><dd><Blackout s={s} now={now} /></dd>
        <dt title="Whether the seat's Guardian watchdog reports the seat as present">Guardian</dt><dd><Guardian s={s} now={now} /></dd>
          </>}
        {s.hedgeAuto !== null ? <><dt>Hedge-auto</dt><dd><OnOff on={s.hedgeAuto} /></dd></> : null}
      </dl>
      </div>
    </section>
  );
}

export function SeatsPage({ estate }: { estate: Estate | null }): JSX.Element {
  const now = useNow(1000);
  const seats = usePoll(api.seats, 3000);
  const d = seats.data;
  return (
    <>
      <PageHead title="Seats" about={<>
        <p>Each seat as the boxes see it: the windows it has logged in, its gateway, what it quotes, its P&amp;L and its fills. A seat PC is never read; this is the box's own account of the seat. The table on top is one row a seat; a click on a row goes to the seat's card below.</p>
        <p>"Windows" counts the trading windows a seat has logged in to the box. TRADER, blackout and the Guardian's presence check are read with the read-only login; where a site has none they say "not read". "Guardian" is whether the seat's Guardian watchdog reports the seat as present.</p>
        <p>"Owned P&amp;L" is the P&amp;L of the instruments the seat owns in the site's catalogue, whoever traded them; the seat's own trading is "Own book", the book Meridian keeps for the seat.</p>
        <p>A reason given for a seat that is not quoting is a fact that was read, never a guess: when nothing that was read explains it, no reason is shown. A seat is matched to an instrument by the seat label on its positions and fills, so an instrument a seat has never traded is not counted under "Quoting".</p>
        <p>The New York quoter curfew is 22:49 Israel time (record QUOTECURFEW-0917). It is a clock, not a reading. Where a site has no gateway per seat, the site gateway is the only one ("site gateway only").</p>
      </>} />
      <NoSource source={estate?.source ?? 'live'} paused={estate?.paused ?? false} />
      {seats.error && <p className="err" role="alert">{seats.error}</p>}
      <div className="toolbar">
        {d?.sites.map((s) => (
          <span key={s.site} className="row" style={{ gap: 8 }}><span className={`pill ${s.site}`}>{s.site.toUpperCase()}</span><Verdict v={s.verdict} />
            {s.windows !== null ? <V stamp={s.windowsStamp} now={now}><span className="note">{s.windows} windows{(s.unlabeledWindows ?? 0) > 0 ? `, ${s.unlabeledWindows} without a seat label` : ''}</span></V> : null}
            <V stamp={s.deadmanStamp} now={now}>{s.deadman === null ? <span className="pill off">dead-man not read</span> : s.deadman.enabled === true && s.deadman.armed === true ? <span className="pill ok"><span aria-hidden="true">● </span>dead-man armed</span> : s.deadman.enabled === false ? <span className="pill bad">✕ dead-man DISABLED</span> : s.deadman.armed === false ? <span className="pill bad">✕ dead-man NOT armed</span> : <span className="pill off">dead-man unknown</span>}</V></span>
        ))}
        <span className="sp" /><span className="note" title="The New York quoter curfew is 22:49 Israel time (record QUOTECURFEW-0917). A clock, not a reading.">NY curfew in {curfewIn(now)}</span>
      </div>
      {d && d.seats.length === 0 ? <p className="note">No seat is in what has been read so far.</p> : null}
      {d && d.seats.length > 0 ? <Matrix seats={d.seats} now={now} /> : null}
      <div className="grid3 seatcards">{d?.seats.map((s) => <Seat key={`${s.site}:${s.group}`} s={s} now={now} />)}</div>
    </>
  );
}
