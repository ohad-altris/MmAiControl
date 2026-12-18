import { Fragment, useEffect, useRef, useState } from 'react';
import { api, type Estate, type Incident, type SeatView, type SiteView } from '../api';
import { EstateMap, fillCount, relayWords, type MapMark, type Picked } from '../EstateMap';
import { IncidentState, SEVERITIES, Sev, noneOpen, pickOf, watchNote } from '../incidents';
import { Money, NoSource, OnOff, PageHead, SITE_NAME, V, VO, Verdict, age, n0 } from '../live';
import { useNow, usePoll, useRealNow, useReplay } from '../hooks';

function SiteCard({ s, now, master }: { s: SiteView; now: number; master: string | null }): JSX.Element {
  const read = s.verdict !== 'not read' && s.verdict !== 'link failed' && s.verdict !== 'not reachable' && s.verdict !== 'paused';
  const behind = master !== null && s.build !== null && !master.startsWith(s.build);
  return (
    <section className="card" data-site={s.site}>
      <div className="hd"><span className={`pill ${s.site}`}>{s.site.toUpperCase()}</span><h2><a href={`#/sites/${s.site}`}>{SITE_NAME[s.site]}</a></h2><span className="sp" /><Verdict v={s.verdict} /></div>
      <div className="bd">
        {s.verdict === 'not reachable' ? <p className="note" style={{ margin: 0 }}>Not read: this PC has not reached this box since the application started ({s.link.detail}).{s.link.retryInS !== null ? ` Trying again in ${s.link.retryInS} s.` : ''}</p>
          : s.verdict === 'link failed' ? <p className="note" style={{ margin: 0 }}>Not read: {s.link.detail}.{s.link.retryInS !== null ? ` Trying again in ${s.link.retryInS} s.` : ''}</p>
          : !read && s.host === null ? <p className="note" style={{ margin: 0 }}>{s.verdict === 'paused' ? 'Collection is paused.' : s.link.phase === 'opening' ? 'Opening the link…' : 'Not read.'}</p>
          : (
            <dl className="kv">
              <dt>Engine</dt><dd><V stamp={s.engineStamp} now={now}>{s.engine}</V></dd>
              <dt>Gateway</dt><dd><V stamp={s.gatewayStamp} now={now}>{s.gateway ?? '—'}</V></dd>
              <dt>Build</dt><dd>{s.build ?? 'no service answered'}{' '}{s.buildsDiffer ? <span className="pill warn">services differ</span> : null}{behind ? <span className="pill warn" title="Compared with origin/master in the local MarketMaking clone, as of its last fetch">not master</span> : null}</dd>
              <dt>Clock</dt><dd><V stamp={s.clockStamp} now={now}>{s.clock ?? 'no status file'}</V></dd>
              <dt>P&amp;L</dt><dd><V stamp={s.pnlStamp} now={now}><Money v={s.pnl?.total} /></V></dd>
              <dt>Positions</dt><dd><V stamp={s.positionsStamp} now={now}>{n0(s.openPositions)} open</V></dd>
              <dt title="Meridian's count for the trading session, which rolls at 17:00 New York time">Fills this session</dt><dd><V stamp={s.fillsStamp} now={now}>{n0(s.fillsToday)}</V></dd>
              <dt>Quoting</dt><dd><V stamp={s.quoting.stamp} now={now}>{s.quoting.both} both sides · {s.quoting.one} one side</V> · <V stamp={s.outstandingStamp} now={now}>{n0(s.outstanding)} orders</V></dd>
              <dt>Windows</dt><dd><V stamp={s.windowsStamp} now={now}>{s.windows === null ? '—' : `${s.windows} logged in`}</V> <V stamp={s.deadmanStamp} now={now}>{s.deadman === null ? <span className="pill off">dead-man not read</span> : s.deadman.enabled === true && s.deadman.armed === true ? <span className="pill ok"><span aria-hidden="true">● </span>dead-man armed</span> : s.deadman.enabled === false ? <span className="pill bad">✕ dead-man DISABLED</span> : s.deadman.armed === false ? <span className="pill bad">✕ dead-man NOT armed</span> : <span className="pill off">dead-man unknown</span>}</V></dd>
              <dt>Services</dt><dd className="row" style={{ gap: 8 }}>{s.health.map((h) => <span key={h.service} className={`pill ${h.stale ? 'off' : h.state === '200' ? 'ok' : h.state === 'not read' ? 'off' : 'bad'}`} title={h.stale ? `read ${age(h.at, now)}` : undefined}>{h.state === '200' ? '' : '✕ '}{h.label}{h.state === '200' ? '' : ` ${h.state}`}{h.stale ? ' (old)' : ''}</span>)}</dd>
              <dt>Link</dt><dd>{s.link.phase === 'up' ? `up${s.link.rttMs === null ? '' : ` · ${s.link.rttMs} ms`}` : s.link.detail}</dd>
              <dt>Reads</dt><dd>{s.collectors.ok} of {s.collectors.total - (s.collectors.notAsked ?? 0)} on time{s.collectors.notAsked ? <span className="note"> · {s.collectors.notAsked} need the login</span> : null}{' '}{s.collectors.backedOff + s.collectors.failing + s.collectors.slow > 0 ? <span className="pill warn">{s.collectors.backedOff + s.collectors.failing + s.collectors.slow} slow or failing</span> : null}{s.collectors.stopped > 0 ? <span className="pill bad">{s.collectors.stopped} stopped</span> : null}</dd>
            </dl>
          )}
      </div>
    </section>
  );
}

/** "Ask about this": the object goes to the desk chat as a question a person can change before sending. Nothing is sent by itself. */
function AskAbout({ what, read }: { what: string; read: string }): JSX.Element | null {
  // A chat reads the estate as it is now: a question about a moment shown again would be answered about another time.
  if (useReplay() !== null) return null;
  return <button className="tbtn" onClick={() => { sessionStorage.setItem('mmctl.askDraft', `What is the state of ${what} right now, and is anything about it unusual? Read ${read}, and say for each figure when it was read.`); location.hash = '#/ask'; }}>Ask about this</button>;
}

/** An object of the map as one word, for the list that selects without a mouse, and back. */
const pickKey = (p: Picked | null): string => (p === null ? '' : p.kind === 'relay' || p.kind === 'control' ? p.kind : p.kind === 'seat' ? `seat/${p.site}/${p.group}` : `${p.kind}/${p.site}`);
function pickFrom(key: string): Picked | null {
  const [kind, site, group] = key.split('/');
  if (kind === 'relay' || kind === 'control') return { kind };
  if ((kind === 'site' || kind === 'venue') && site) return { kind, site };
  if (kind === 'seat' && site && group) return { kind, site, group };
  return null;
}

function Side({ picked, estate, now }: { picked: Picked; estate: Estate; now: number }): JSX.Element {
  if (picked.kind === 'relay') {
    const aur = estate.sites.find((s) => s.site === 'aur');
    const rw = relayWords(aur);
    return (
      <>
        <div className="hd"><h2>Relay · New York books to Chicago</h2></div>
        <div className="bd"><dl className="kv">
          <dt>State</dt><dd>{aur?.relayStamp ? <V stamp={aur.relayStamp} now={now}>{rw.state === 'none' ? rw.text : rw.state === 'bad' ? <span className="pill bad">✕ very late</span> : rw.state === 'late' ? <span className="pill warn">▲ late</span> : <span className="pill ok">● on time</span>}</V> : 'not read'}</dd>
          <dt>Source lag</dt><dd>{aur?.relay ? `${aur.relay.srcP99Ms} ms (p99 of the last second)` : '—'}</dd>
          <dt>On the wire</dt><dd>{aur?.relay?.transportP99Ms === null || !aur?.relay ? '—' : `${aur.relay.transportP99Ms} ms (p99)`}</dd>
          <dt>Books</dt><dd>{aur?.relay ? `${aur.relay.fed} relay-fed` : '—'}</dd>
          <dt>Clock at AUR</dt><dd><OnOff on={aur?.relay?.clockLocked} yes="locked" no="not locked" /></dd>
        </dl><p className="note">Read with the metrics of the engine at AUR. Lag is a time, in milliseconds; no price is read. <a href="#/sites/aur">Open AUR</a></p><AskAbout what="the relay of New York books to Chicago" read="the site reading of aur (its engine and relay lines) and the open incidents" /></div>
      </>
    );
  }
  if (picked.kind === 'venue') {
    const s = estate.sites.find((x) => x.site === picked.site);
    if (!s) return <div className="bd">Not read.</div>;
    const f = fillCount(estate.pulses, s.site, null);
    return (
      <>
        <div className="hd"><span className={`pill ${s.site}`}>{s.site.toUpperCase()}</span><h2>Venues</h2></div>
        <div className="bd"><dl className="kv">
          <dt>Fills through</dt><dd>{s.venues?.length ? s.venues.join(', ') : 'no fill read'}</dd>
          <dt>Feeds</dt><dd>{s.staleFeeds === null || s.staleFeeds === undefined ? <span className="pill off">not read</span> : <V stamp={s.quoting.stamp} now={now}>{s.staleFeeds > 0 ? <span className="pill warn">▲ {s.staleFeeds} quoted with a stale feed</span> : <span className="pill ok">● every quoted instrument ticks</span>}</V>}{s.quietFeeds ? <span className="note"> · {s.quietFeeds} instruments quiet for a minute (closed or illiquid lines included)</span> : null}</dd>
          <dt>Last minute</dt><dd>{f.buys} buys · {f.sells} sells</dd>
          <dt>Order sessions</dt><dd className="note">not read by this application</dd>
        </dl><p className="note"><a href="#/trading/fills">Open the fills</a></p><AskAbout what={`the venues and market-data feeds at ${s.site.toUpperCase()}`} read={`the site reading of ${s.site} and the fills at ${s.site}`} /></div>
      </>
    );
  }
  if (picked.kind === 'control') {
    return (
      <>
        <div className="hd"><h2>Control center (this PC)</h2></div>
        <div className="bd"><dl className="kv">
          <dt>Source</dt><dd>{estate.source}</dd>
          <dt>Collection</dt><dd>{estate.paused ? `paused${estate.pausedBy ? ` by ${estate.pausedBy}` : ''}` : estate.source === 'off' ? 'off' : 'running'}</dd>
          {estate.sites.map((s) => { const m = estate.lastMinute?.[s.site]; return <Fragment key={s.site}><dt>{s.site.toUpperCase()}</dt><dd>{m ? `${m.sent} reads in the last minute · ${m.failed} failed · ${m.refused} refused` : <span className="pill off">not counted</span>}</dd></Fragment>; })}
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
          <dt title="P&amp;L of the instruments this seat owns in the site's catalogue, whoever traded them">Owned P&amp;L</dt><dd><V stamp={seat.positionsStamp} now={now}><Money v={seat.pnl?.total} /></V></dd>
          <dt>Positions</dt><dd><V stamp={seat.positionsStamp} now={now}>{seat.openPositions} open</V></dd>
          <dt>Quoting</dt><dd><V stamp={seat.quotingStamp ?? seat.positionsStamp} now={now}>{seat.quoting.both} both sides · {seat.quoting.one} one side</V></dd>
          <dt>Fills</dt><dd><VO stamp={site.fillsStamp} now={now}>{seat.fills} in the last day{seat.lastFillAt ? ` · last ${age(seat.lastFillAt, now)}` : ''}</VO></dd>
          <dt>Cards</dt><dd>{seat.cards == null ? <span className="pill off">not read</span> : `${seat.cards.filter((c) => c.state === 'both').length} both sides · ${seat.cards.filter((c) => c.state === 'one').length} one side${seat.cardsRead ? ` · ${seat.cards.filter((c) => c.state === 'held').length} held · ${seat.cards.filter((c) => c.state === 'off').length} off` : ''}`}</dd>
        </dl><p className="note"><a href="#/seats">Open the seats page</a></p><AskAbout what={`the ${seat.label} seat at ${site.site.toUpperCase()}`} read={`the seats reading, the books at ${site.site} and the open incidents`} /></div>
      </>
    );
  }
  return (
    <>
      <div className="hd"><span className={`pill ${site.site}`}>{site.site.toUpperCase()}</span><h2>{site.host ?? SITE_NAME[site.site]}</h2><span className="sp" /><Verdict v={site.verdict} /></div>
      <div className="bd"><dl className="kv">
        <dt>Engine</dt><dd><V stamp={site.engineStamp} now={now}>{site.engine}</V></dd><dt>Gateway</dt><dd><V stamp={site.gatewayStamp} now={now}>{site.gateway ?? '—'}</V></dd><dt>Build</dt><dd>{site.build ?? '—'}</dd><dt>Clock</dt><dd><V stamp={site.clockStamp} now={now}>{site.clock ?? 'no status file'}</V></dd>
        <dt>Session</dt><dd>{site.session ?? '—'}</dd><dt>Uptime</dt><dd>{site.uptime ?? '—'}</dd>
      </dl><p className="note"><a href={`#/sites/${site.site}`}>Open this site's page</a></p><AskAbout what={`the box at ${site.site.toUpperCase()}`} read={`the site reading of ${site.site}, the builds and the problems of this PC's reads`} /></div>
    </>
  );
}

export function EstatePage({ estate, error }: { estate: Estate | null; error: string | null }): JSX.Element {
  const now = useNow(1000);
  const real = useRealNow(5000);
  const replay = useReplay();
  const [picked, setPicked] = useState<Picked | null>(null);
  // The incidents open at the moment shown: marks on the map and a strip of text under it.
  const inc = usePoll(() => api.incidents({ open: 'true', limit: '200' }), 3000);
  const open: Incident[] = inc.data?.rows ?? [];
  // "Follow": the object of each incident that is new since the page last looked is selected. Off until a person switches it on.
  const [follow, setFollow] = useState(() => sessionStorage.getItem('mmctl.follow') === '1');
  const known = useRef<Set<number> | null>(null);
  // Follow is about what the Watcher opens now. While a past moment is shown nothing is new, and the first answer after coming back is where it starts again.
  useEffect(() => { known.current = null; }, [replay]);
  useEffect(() => {
    if (!inc.data || replay !== null || inc.data.replay) return;
    const ids = new Set(inc.data.rows.map((i) => i.id));
    const fresh = known.current === null ? [] : inc.data.rows.filter((i) => !known.current?.has(i.id));
    known.current = ids;
    // The newest first in the list: of several new ones the worst is selected.
    const worst = [...fresh].sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity))[0];
    if (follow && worst) setPicked(pickOf(worst));
  }, [inc.data, follow, replay]);
  const marks: MapMark[] = [];
  // Worst first, for the marks and for the strip: of more than twelve, the ones left to the Incidents page are the least severe.
  const worstFirst = [...open].sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || b.id - a.id);
  const note = inc.data?.replay ? null : watchNote(inc.data, real, inc.error);
  for (const i of worstFirst) {
    const pick = pickOf(i);
    const at = marks.find((m) => JSON.stringify(m.pick) === JSON.stringify(pick));
    if (at) at.count += 1; else marks.push({ pick, severity: i.severity, count: 1 });
  }
  // The list that selects without a mouse: every object of the map, the seats and this PC too.
  const choices: [string, string][] = !estate ? [] : [
    ['relay', 'Relay'],
    ...estate.sites.filter((s) => s.site !== 'ny5').map((s): [string, string] => [`venue/${s.site}`, `Venues ${s.site.toUpperCase()}`]),
    ...estate.sites.map((s): [string, string] => [`site/${s.site}`, s.site.toUpperCase()]),
    ...estate.sites.flatMap((s) => (s.seats ?? []).map((x): [string, string] => [`seat/${s.site}/${x.group}`, `${x.label} ${s.site.toUpperCase()}`])),
    ['control', 'This PC'],
  ];
  // An object an incident chose that is not in what was read is still named in the list.
  if (picked && !choices.some(([k]) => k === pickKey(picked))) choices.push([pickKey(picked), picked.kind === 'seat' ? `${picked.group} ${picked.site.toUpperCase()}` : picked.kind === 'venue' ? `Venues ${picked.site.toUpperCase()}` : picked.kind === 'site' ? picked.site.toUpperCase() : picked.kind]);
  if (!estate) return <><h1>Estate</h1><p className="sub">{error ?? 'Loading…'}</p></>;
  return (
    <>
      <PageHead title="Estate" about={<>
        <p>The three boxes, the seats, the venues and the relay, as last read through the Guard. Click an object for its values, double-click for its page. Every object can also be chosen from the list "Select on the map", without a mouse.</p>
        <p>In a site's card, "not master" compares its build with origin/master in the local MarketMaking clone, as of its last fetch; "Fills this session" is Meridian's count for the trading session, which rolls at 17:00 New York time. "Owned P&amp;L" of a seat is the P&amp;L of the instruments it owns in the site's catalogue, whoever traded them.</p>
        <p>What moves is traffic: reads on a link, books on the relay, a fill on its way to a seat. "Follow new incidents": when the Watcher opens an incident, its object is selected on the map.</p>
      </>} />
      <NoSource source={estate.source} paused={estate.paused} />
      {error && <p className="err" role="alert">{error}</p>}
      <div className="mapgrid">
        <div className="card"><EstateMap estate={estate} selected={picked} onSelect={setPicked} marks={marks} /></div>
        <div className="sidecol">
          <aside className="card side">{picked ? <Side picked={picked} estate={estate} now={now} /> : <div className="bd note">Nothing selected. Click a box, a seat, a venue gate, the relay or the control PC on the map, or choose it here.</div>}
            <div className="bd row sidepick">
              <label className="row" style={{ gap: 8 }}>Select
                <select aria-label="Select on the map" value={pickKey(picked)} onChange={(e) => { setPicked(pickFrom(e.target.value)); }}>
                  <option value="">nothing</option>
                  {choices.map(([k, text]) => <option key={k} value={k}>{text}</option>)}
                </select></label>
              <label className="row" style={{ gap: 8 }} title="When the Watcher opens an incident, its object is selected on the map"><input type="checkbox" checked={follow} onChange={(e) => { setFollow(e.target.checked); sessionStorage.setItem('mmctl.follow', e.target.checked ? '1' : '0'); }} />Follow new incidents</label>
            </div></aside>
          <section className="card incstrip" data-strip="incidents" aria-label="Open incidents">
            <div className="hd"><h2>Open incidents</h2><span className="sp" />{note !== null ? <span className="pill warn" title="What is listed is what was open when the Watcher last judged the estate">{note}</span> : null}<a href="#/incidents" className="note">all incidents</a></div>
            {!inc.data ? <div className={`bd ${inc.error ? 'err' : 'note'}`} role={inc.error ? 'alert' : undefined}>{inc.error ?? 'Reading…'}</div> : open.length === 0 ? <div className="bd note">{inc.data.replay ? `No incident was open at the moment shown${inc.data.replay.covered ? '' : ' (the application was not looking then: nothing was judged)'}.` : noneOpen(inc.data, note)}</div> : (
              <ul>{worstFirst.slice(0, 12).map((i) => (
                <li key={i.id}><Sev s={i.severity} /> <button className="linkbtn" title="Select its object on the map" onClick={() => { setPicked(pickOf(i)); }}>{i.title}</button> <IncidentState i={i} now={now} replay={replay !== null} /> <a href={`#/incidents/${i.id}`} className="note">details</a></li>
              ))}{open.length > 12 ? <li className="note">and {open.length - 12} more on the Incidents page</li> : null}</ul>
            )}
          </section>
        </div>
      </div>
      <div className="grid3 sitecards">{estate.sites.map((s) => <SiteCard key={s.site} s={s} now={now} master={estate.master?.sha ?? null} />)}</div>
    </>
  );
}
