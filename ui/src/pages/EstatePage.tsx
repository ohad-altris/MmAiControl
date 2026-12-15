import { Fragment, useState } from 'react';
import type { Estate, SeatView, SiteView } from '../api';
import { EstateMap, type Picked } from '../EstateMap';
import { Money, NoSource, OnOff, SITE_NAME, V, Verdict, age, n0 } from '../live';
import { useNow } from '../hooks';

function SiteCard({ s, now, master }: { s: SiteView; now: number; master: string | null }): JSX.Element {
  const read = s.verdict !== 'not read' && s.verdict !== 'link failed' && s.verdict !== 'paused';
  const behind = master !== null && s.build !== null && !master.startsWith(s.build);
  return (
    <section className="card" data-site={s.site}>
      <div className="hd"><span className={`pill ${s.site}`}>{s.site.toUpperCase()}</span><h2><a href={`#/sites/${s.site}`}>{SITE_NAME[s.site]}</a></h2><span className="sp" /><Verdict v={s.verdict} /></div>
      <div className="bd">
        {s.verdict === 'link failed' ? <p className="note" style={{ margin: 0 }}>Not read: {s.link.detail}.{s.link.retryInS !== null ? ` Trying again in ${s.link.retryInS} s.` : ''}</p>
          : !read && s.host === null ? <p className="note" style={{ margin: 0 }}>{s.verdict === 'paused' ? 'Collection is paused.' : s.link.phase === 'opening' ? 'Opening the link…' : 'Not read.'}</p>
          : (
            <dl className="kv">
              <dt>Engine</dt><dd><V stamp={s.engineStamp} now={now}>{s.engine}</V></dd>
              <dt>Gateway</dt><dd><V stamp={s.gatewayStamp} now={now}>{s.gateway ?? '—'}</V></dd>
              <dt>Build</dt><dd>{s.build ?? 'no service answered'}{s.buildsDiffer ? <span className="pill warn">services differ</span> : null}{behind ? <span className="pill warn" title="Compared with origin/master in the local MarketMaking clone, as of its last fetch">not master</span> : null}</dd>
              <dt>Clock</dt><dd><V stamp={s.clockStamp} now={now}>{s.clock ?? 'no status file'}</V></dd>
              <dt>P&amp;L</dt><dd><V stamp={s.pnlStamp} now={now}><Money v={s.pnl?.total} /></V></dd>
              <dt>Positions</dt><dd><V stamp={s.positionsStamp} now={now}>{n0(s.openPositions)} open</V></dd>
              <dt>Fills today</dt><dd><V stamp={s.fillsStamp} now={now}>{n0(s.fillsToday)}</V></dd>
              <dt>Quoting</dt><dd><V stamp={s.quoting.stamp} now={now}>{s.quoting.both} both sides · {s.quoting.one} one side · {n0(s.outstanding)} orders</V></dd>
              <dt>Windows</dt><dd><V stamp={s.windowsStamp} now={now}>{s.windows === null ? '—' : `${s.windows} logged in`}</V> <V stamp={s.deadmanStamp} now={now}>{s.deadman === null ? <span className="pill off">dead-man not read</span> : s.deadman.enabled === true && s.deadman.armed === true ? <span className="pill ok"><span aria-hidden="true">● </span>dead-man armed</span> : s.deadman.enabled === false ? <span className="pill bad">✕ dead-man DISABLED</span> : s.deadman.armed === false ? <span className="pill bad">✕ dead-man NOT armed</span> : <span className="pill off">dead-man unknown</span>}</V></dd>
              <dt>Services</dt><dd className="row" style={{ gap: 5 }}>{s.health.map((h) => <span key={h.service} className={`pill ${h.state === '200' ? 'ok' : h.state === 'not read' ? 'off' : 'bad'}`}>{h.state === '200' ? '' : '✕ '}{h.label}{h.state === '200' ? '' : ` ${h.state}`}</span>)}</dd>
              <dt>Link</dt><dd>{s.link.phase === 'up' ? `up${s.link.rttMs === null ? '' : ` · ${s.link.rttMs} ms`}` : s.link.detail}</dd>
              <dt>Reads</dt><dd>{s.collectors.ok} of {s.collectors.total} on time{s.collectors.backedOff + s.collectors.failing + s.collectors.slow > 0 ? <span className="pill warn">{s.collectors.backedOff + s.collectors.failing + s.collectors.slow} slow or failing</span> : null}{s.collectors.stopped > 0 ? <span className="pill bad">{s.collectors.stopped} stopped</span> : null}</dd>
            </dl>
          )}
      </div>
    </section>
  );
}

function Side({ picked, estate, now }: { picked: Picked; estate: Estate; now: number }): JSX.Element {
  if (picked.kind === 'control') {
    return (
      <>
        <div className="hd"><h2>Control center (this PC)</h2></div>
        <div className="bd"><dl className="kv">
          <dt>Source</dt><dd>{estate.source}</dd>
          <dt>Collection</dt><dd>{estate.paused ? `paused${estate.pausedBy ? ` by ${estate.pausedBy}` : ''}` : estate.source === 'off' ? 'off' : 'running'}</dd>
          {estate.sites.map((s) => <Fragment key={s.site}><dt>{s.site.toUpperCase()}</dt><dd>{estate.lastMinute[s.site].sent} reads in the last minute · {estate.lastMinute[s.site].failed} failed · {estate.lastMinute[s.site].refused} refused</dd></Fragment>)}
        </dl><p className="note"><a href="#/access">Open the access log</a></p></div>
      </>
    );
  }
  const site = estate.sites.find((s) => s.site === picked.site);
  if (!site) return <div className="bd">Not read.</div>;
  if (picked.kind === 'seat') {
    const seat: SeatView | undefined = site.seats.find((x) => x.group === picked.group);
    if (!seat) return <div className="bd">This seat is not in what was read.</div>;
    return (
      <>
        <div className="hd"><span className={`pill ${site.site}`}>{site.site.toUpperCase()}</span><h2>Seat {seat.label}</h2></div>
        <div className="bd"><dl className="kv">
          <dt>Windows</dt><dd><V stamp={seat.windowsStamp} now={now}>{seat.windows === null ? '—' : `${seat.windows} logged in`}</V></dd>
          <dt>Gateway</dt><dd><V stamp={seat.gatewayStamp} now={now}><OnOff on={seat.gateway?.open} yes="open" no="closed" /></V></dd>
          <dt>P&amp;L</dt><dd><Money v={seat.pnl?.total} /></dd>
          <dt>Positions</dt><dd>{seat.openPositions} open</dd>
          <dt>Quoting</dt><dd>{seat.quoting.both} both sides · {seat.quoting.one} one side</dd>
          <dt>Fills</dt><dd>{seat.fills} in the last day{seat.lastFillAt ? ` · last ${age(seat.lastFillAt, now)}` : ''}</dd>
        </dl><p className="note"><a href="#/seats">Open the seats page</a></p></div>
      </>
    );
  }
  return (
    <>
      <div className="hd"><span className={`pill ${site.site}`}>{site.site.toUpperCase()}</span><h2>{site.host ?? SITE_NAME[site.site]}</h2><span className="sp" /><Verdict v={site.verdict} /></div>
      <div className="bd"><dl className="kv">
        <dt>Engine</dt><dd>{site.engine}</dd><dt>Gateway</dt><dd>{site.gateway ?? '—'}</dd><dt>Build</dt><dd>{site.build ?? '—'}</dd><dt>Clock</dt><dd>{site.clock ?? '—'}</dd>
        <dt>Session</dt><dd>{site.session ?? '—'}</dd><dt>Uptime</dt><dd>{site.uptime ?? '—'}</dd>
      </dl><p className="note"><a href={`#/sites/${site.site}`}>Open this site's page</a></p></div>
    </>
  );
}

export function EstatePage({ estate, error }: { estate: Estate | null; error: string | null }): JSX.Element {
  const now = useNow(1000);
  const [picked, setPicked] = useState<Picked | null>(null);
  if (!estate) return <><h1>Estate</h1><p className="sub">{error ?? 'Loading…'}</p></>;
  return (
    <>
      <h1>Estate</h1>
      <p className="sub">The three boxes and the seats, as last read through the Guard. Click an object for its values, double-click for its page.</p>
      <NoSource source={estate.source} paused={estate.paused} />
      {error && <p className="err" role="alert">{error}</p>}
      <div className="mapgrid">
        <div className="card"><EstateMap estate={estate} selected={picked} onSelect={setPicked} /></div>
        <aside className="card side" aria-live="polite">{picked ? <Side picked={picked} estate={estate} now={now} /> : <div className="bd note">Nothing selected. Click a box, a seat or the control PC on the map.</div>}</aside>
      </div>
      <div className="grid3" style={{ marginTop: 14 }}>{estate.sites.map((s) => <SiteCard key={s.site} s={s} now={now} master={estate.master?.sha ?? null} />)}</div>
    </>
  );
}
