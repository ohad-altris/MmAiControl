import { api, type Estate, type SeatView } from '../api';
import { useNow, usePoll } from '../hooks';
import { Money, NoSource, OnOff, V, Verdict, age } from '../live';
import { curfewIn } from '../format';

function Seat({ s, now }: { s: SeatView; now: number }): JSX.Element {
  const present = s.windows !== null && s.windows > 0;
  return (
    <section className="card seat" data-seat={`${s.site}:${s.group}`}>
      <div className="hd"><span className={`pill ${s.site}`}>{s.site.toUpperCase()}</span><h2>{s.label}</h2><span className="sp" />
        <V stamp={s.windowsStamp} now={now}>{s.windows === null ? <span className="pill off">not read</span> : present ? <span className="pill ok">● {s.windows} window{s.windows === 1 ? '' : 's'}</span> : <span className="pill warn">○ no window</span>}</V></div>
      <div className="bd"><dl className="kv">
        <dt>Gateway</dt><dd><V stamp={s.gatewayStamp} now={now}><OnOff on={s.gateway?.open} yes="open" no="closed" />{s.gateway?.siteDisabled ? <span className="note" title="This site has no gateway per seat: the site gateway is the only one"> · site gateway only</span> : s.gateway?.siteOpen === false ? <span className="pill warn">site gateway closed</span> : null}</V></dd>
        <dt>Quoting</dt><dd><V stamp={s.positionsStamp} now={now}>{s.quoting.both + s.quoting.one === 0 ? <span className="pill off">no order resting</span> : <>{s.quoting.both} both sides{s.quoting.one > 0 ? <span className="pill warn">{s.quoting.one} one side only</span> : null}</>}</V></dd>
        <dt title="P&amp;L of the instruments this seat owns in the site's catalogue. It is not the seat's own book, which needs a read per seat.">P&amp;L (owned instruments)</dt><dd><V stamp={s.positionsStamp} now={now}><Money v={s.pnl?.total} />{s.pnl ? <span className="note"> · realised <Money v={s.pnl.realised} /> · open <Money v={s.pnl.unrealised} /></span> : null}</V></dd>
        <dt>Positions</dt><dd><a href={`#/trading/positions/${s.site}/${s.group}`}>{s.openPositions} open</a></dd>
        <dt>Fills</dt><dd><a href={`#/trading/fills/${s.site}/${s.group}`}>{s.fills} in the last day</a>{s.lastFillAt ? <span className="note"> · last {age(s.lastFillAt, now)}</span> : null}</dd>
      </dl></div>
    </section>
  );
}

export function SeatsPage({ estate }: { estate: Estate | null }): JSX.Element {
  const now = useNow(1000);
  const seats = usePoll(api.seats, 3000);
  const d = seats.data;
  return (
    <>
      <h1>Seats</h1>
      <p className="sub">Each seat as the boxes see it: the windows it has logged in, its gateway, what it quotes, its P&amp;L and its fills. A seat PC is never read; this is the box's own account of the seat.</p>
      <NoSource source={estate?.source ?? 'live'} paused={estate?.paused ?? false} />
      {seats.error && <p className="err" role="alert">{seats.error}</p>}
      <div className="row" style={{ marginBottom: 12 }}>
        {d?.sites.map((s) => (
          <span key={s.site} className="row" style={{ gap: 6 }}><span className={`pill ${s.site}`}>{s.site.toUpperCase()}</span><Verdict v={s.verdict} />
            {s.windows !== null ? <V stamp={s.windowsStamp} now={now}><span className="note">{s.windows} windows{(s.unlabeledWindows ?? 0) > 0 ? `, ${s.unlabeledWindows} without a seat label` : ''}</span></V> : null}
            <V stamp={s.deadmanStamp} now={now}>{s.deadman === null ? <span className="pill off">dead-man not read</span> : s.deadman.enabled === true && s.deadman.armed === true ? <span className="pill ok"><span aria-hidden="true">● </span>dead-man armed</span> : s.deadman.enabled === false ? <span className="pill bad">✕ dead-man DISABLED</span> : s.deadman.armed === false ? <span className="pill bad">✕ dead-man NOT armed</span> : <span className="pill off">dead-man unknown</span>}</V></span>
        ))}
        <span className="sp" /><span className="note" title="The New York quoter curfew is 22:49 Israel time (record QUOTECURFEW-0917). A clock, not a reading.">NY curfew in {curfewIn(now)}</span>
      </div>
      {d && d.seats.length === 0 ? <p className="note">No seat is in what has been read so far.</p> : null}
      <div className="grid3">{d?.seats.map((s) => <Seat key={`${s.site}:${s.group}`} s={s} now={now} />)}</div>
      <p className="note" style={{ marginTop: 14 }}>
        "Windows" counts the trading windows a seat has logged in to the box. It is not the Guardian's presence check, and TRADER state, blackout and hunters are not here either: those need the read-only login, which arrives in iteration 4.
        A seat is matched to an instrument by the seat label on its positions and fills, so an instrument a seat has never traded is not counted under "Quoting".
      </p>
    </>
  );
}
