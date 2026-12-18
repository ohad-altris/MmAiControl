import { Fragment, useEffect } from 'react';
import { api, type Estate, type SiteDetail, type TaskView } from '../api';
import { usePoll, useNow, useStored } from '../hooks';
import { Find, NoSource, OnOff, PageHead, SITE_NAME, Spark, Tabs, V, VO, Verdict, age, n0, price, seatName, time, useSort } from '../live';

const SITES = [['aur', 'AUR'], ['ny51', 'NY51'], ['ny5', 'NY5']] as const;
const LOTS_SHOWN = 60;

function taskClass(state: string): string {
  // A read that is not asked (it needs the login nobody set) is not a read that fails: grey, like one that waits its turn.
  return state === 'ok' ? 'ok' : state === 'waiting' || state === 'not asked' ? 'off' : state === 'stopped' ? 'bad' : 'warn';
}

function Detail({ d, now }: { d: SiteDetail; now: number }): JSX.Element {
  const master = d.master;
  const rtt = d.linkSeries.filter((p) => p.rttMs !== null).map((p) => ({ ts: p.ts, value: p.rttMs as number }));
  const drops = d.linkSeries.filter((p) => !p.up).length;
  // The count is the box's own; the table holds the lots the Core sent, and shows the first of them.
  const lots = d.unhedgedLots ?? [];
  const notRead = lots.length === 0 && (d.unhedged === null || d.unhedgedStamp?.at === null);
  const lotCount = Math.max(d.unhedged ?? 0, lots.length);
  const shownLots = Math.min(lots.length, LOTS_SHOWN);
  return (
    <>
      {d.verdict === 'not reachable' && <p className="banner2">This PC has not reached this box since the application started, so nothing below was read: {d.link.detail}.</p>}
      {d.verdict === 'link failed' && <p className="banner2 warn">The link to this box could not be opened, so nothing below is current: {d.link.detail}.{d.link.retryInS !== null ? ` Trying again in ${d.link.retryInS} s.` : ''}</p>}
      <section className="card">
          <div className="hd"><h2>Services</h2></div>
          <table className="tbl">
            <thead><tr><th>Service</th><th>Health</th><th className="num">Answer</th><th>Build</th><th>Checks</th><th>Latency, last hour</th></tr></thead>
            <tbody>{d.services.map((s) => {
              const sha = s.build?.sha ?? null;
              return (
                <tr key={s.service}>
                  <td>{s.label}</td>
                  <td><span className={`pill ${s.state === '200' ? 'ok' : s.state === 'not read' ? 'off' : 'bad'}`}>{s.state === '200' ? '● 200' : s.state === 'not read' ? '○ not read' : `✕ ${s.state}`}</span>{s.at !== null && s.stale ? <span className="pill warn">stale · {age(s.at, now)}</span> : null}</td>
                  <td className="num mono">{s.ms === null ? '—' : `${s.ms} ms`}</td>
                  <td className="mono">{sha ? sha.slice(0, 9) : '—'}{' '}{s.build?.dirty ? <span className="pill bad">dirty</span> : null}{sha && master && sha !== master.sha ? <span className="pill warn">not master</span> : null}</td>
                  <td className="checks">{Object.entries(s.checks).filter(([k, v]) => v.length < 14 && k !== 'service' && k !== 'status').slice(0, 7)
                    .map(([k, v]) => ({ k, v, bad: /^(down|error|fail|false|unhealthy|disconnected|not_|degraded|stale)/i.test(v) })).sort((a, b) => Number(b.bad) - Number(a.bad))
                    .map(({ k, v, bad }) => <span key={k} className={`pill ${bad ? 'bad' : 'off'}`}>{bad ? '✕ ' : ''}{k} {v}</span>)}</td>
                  <td><Spark points={s.latency} width={150} height={30} unit=" ms" label={`${s.label} answer time`} /></td>
                </tr>
              );
            })}</tbody>
          </table>
          <div className="bd note">
            {master ? <>Master is <span className="mono">{master.sha.slice(0, 9)}</span> in the local MarketMaking clone, as of its last fetch {age(master.asOf, now)}. The application never fetches it.</> : 'Master is not known: the local MarketMaking clone was not found.'}
            {d.buildsDiffer ? <span className="pill warn">services on this box run different builds</span> : null}
          </div>
      </section>
      <div className="grid2 top" style={{ marginTop: 16 }}>
        <section className="card">
          <div className="hd"><h2>Box</h2></div>
          <div className="bd"><dl className="kv">
            <dt>Engine</dt><dd><V stamp={d.engineStamp} now={now}>{d.engine}</V>{d.processes.length ? <span className="note"> · {d.processes.join(', ')}</span> : null}</dd>
            <dt>Session</dt><dd><VO stamp={d.sessionStamp} now={now}>{d.session ?? 'none found'}</VO></dd>
            <dt>Clock</dt><dd><V stamp={d.clockStamp} now={now}>{d.clock ?? 'no status file'}</V></dd>
            <dt title="How late the relay of New York books runs into this engine. A time in milliseconds, read with the engine's metrics.">Relay</dt><dd>{!d.relayStamp || d.relayStamp.at === null ? <span className="pill off">not read</span> : <V stamp={d.relayStamp} now={now}>{d.relay === null ? 'this engine reports none' : `${d.relay.srcP99Ms} ms late (p99) · ${d.relay.transportP99Ms ?? '?'} ms on the wire · ${d.relay.fed} books${d.relay.clockLocked === false ? ' · clock not locked' : ''}`}</V>}</dd>
            <dt>Built</dt><dd>{d.builtAt ?? '—'}</dd>
            <dt>Gateway</dt><dd><V stamp={d.gatewayStamp} now={now}>{d.gateway ?? '—'}</V></dd>
            <dt>Engine flags</dt><dd><V stamp={d.engineStateStamp} now={now}>
              <span className="row" style={{ gap: 8 }}><OnOff on={d.engineState?.traderEnabled} yes="trader on" no="trader off" /><OnOff on={d.engineState?.submitReady} yes="can submit" no="cannot submit" /><OnOff on={d.engineState?.gatewayOpen} yes="gateway open" no="gateway closed" />
                <span className="pill" title="apex_quoter_enabled, as the engine reports it">quoter flag {d.engineState?.quoterEnabled === null || d.engineState?.quoterEnabled === undefined ? '?' : d.engineState.quoterEnabled ? '1' : '0'}</span></span></V></dd>
            <dt>Orders resting</dt><dd><V stamp={d.engineStateStamp} now={now}>{n0(d.engineState?.resting)} instruments · {n0(d.engineState?.restingQty)} lots{' '}{(d.engineState?.tpsHeld ?? 0) > 0 ? <span className="pill warn">{d.engineState?.tpsHeld} held by the rate limit</span> : null}</V></dd>
            <dt>Market data</dt><dd><V stamp={d.engineStateStamp} now={now}>{d.engineState ? (d.engineState.staleFeeds === 0 ? 'every instrument ticked in the last minute' : <>{d.staleFeeds === null ? null : d.staleFeeds > 0 ? <span className="pill warn">▲ {d.staleFeeds} quoted with a stale feed</span> : <span className="pill ok">● every quoted instrument ticks</span>}<span className="note"> {d.engineState.staleFeeds} instruments quiet for a minute: closed and illiquid lines count, so this is not a fault by itself</span></>) : '—'}</V></dd>
            <dt>Quoters</dt><dd><VO stamp={d.sentinelStamp} now={now}>{d.sentinelState?.activeQuoters === null || d.sentinelState?.activeQuoters === undefined ? <span className="pill off">not read</span> : `${d.sentinelState.activeQuoters} active configurations`}{' '}{(d.sentinelState?.pendingPushes ?? 0) > 0 ? <span className="pill warn">{d.sentinelState?.pendingPushes} pushes pending</span> : null}</VO></dd>
            <dt>Windows</dt><dd><V stamp={d.conduitStamp} now={now}>{d.conduit ? `${n0(d.conduit.sessions)} logged in` : '—'}{d.conduit ? <span className="note"> · {Object.entries(d.conduit.bySeat).map(([k, v]) => `${k} ${v}`).join(' · ')}</span> : null}</V></dd>
            <dt>Dead-man</dt><dd>{d.deadmanState ? <V stamp={d.deadmanStamp} now={now}><OnOff on={d.deadmanState.enabled} yes="enabled" no="DISABLED" /> <OnOff on={d.deadmanState.armed} yes="armed: closes the gateway" no="not armed" />{d.deadmanState.disableAll === false ? <span className="note"> · disabling every quoter is not configured</span> : d.deadmanState.disableAll === true ? <span className="note"> · also disables every quoter</span> : null}{d.deadmanState.graceSec !== null ? <span className="note"> · grace {d.deadmanState.graceSec} s</span> : null}{(d.deadmanState.disableAllSent ?? 0) + (d.deadmanState.guardianDownSent ?? 0) > 0 ? <span className="pill bad">it has fired</span> : null}</V> : '—'}</dd>
            <dt>Dealerweb</dt><dd><VO stamp={d.dealerwebStamp} now={now}>{!d.dealerweb ? <span className="pill off">not read</span> : d.dealerweb.enabled === false ? <><span className="pill off">○ switched off on this box</span>{d.dealerweb.reason ? <span className="note"> {d.dealerweb.reason}</span> : null}</>
              : <><span className={`pill ${d.dealerweb.state === 'UP' ? 'ok' : d.dealerweb.state === 'DOWN' ? 'bad' : d.dealerweb.state === 'SYNCING' || d.dealerweb.state === 'RESYNC' ? 'warn' : 'off'}`}>{d.dealerweb.state ?? 'unknown'}</span>{d.dealerweb.mdLoggedOn === false ? <span className="note"> market data not logged on</span> : null}{d.dealerweb.lastError ? <span className="note"> {d.dealerweb.lastError}</span> : null}</>}</VO></dd>
            <dt>Calendar</dt><dd><VO stamp={d.ecoStamp} now={now}>{d.eco ? `${d.eco.outcome ?? 'no run'}${d.eco.finishedAt ? ` · ${age(d.eco.finishedAt, now)}` : ''}${d.eco.rows !== null ? ` · ${d.eco.rows} rows` : ''}` : <span className="pill off">not read</span>}{' '}{d.eco?.tzOk === false ? <span className="pill bad">time zone check failed</span> : null}</VO></dd>
            <dt>Price pins</dt><dd><VO stamp={d.pinsStamp} now={now}>{d.pins === null || d.pins === undefined ? <span className="pill off">not read</span> : `${d.pins} set by operators`}</VO></dd>
          </dl></div>
        </section>
        <div className="stackcol">
        <section className="card">
          <div className="hd"><h2>Link from this PC</h2><span className="sp" /><span className="note">{d.link.phase === 'up' ? `up · ${d.link.rttMs ?? '?'} ms now` : d.link.detail}</span></div>
          <div className="bd">
            <Spark points={rtt} fit width={520} height={96} unit=" ms" label="Round trip to the box, last six hours" zero />
            <p className="note" style={{ margin: '6px 0 0' }}>Round trip of Meridian's health call through the link, last six hours.{drops > 0 ? ` The link was down at ${drops} of the samples.` : ''}</p>
          </div>
        </section>
        <section className="card">
          <div className="hd"><h2>Unhedged lots</h2><span className="sp" /><span className="note">{notRead ? <span className="pill off">not read</span> : <>{lotCount} open{lotCount > shownLots ? ` · showing ${shownLots} of ${lotCount}` : ''}{d.unhedgedStamp?.stale ? <> <span className="pill warn">stale · {age(d.unhedgedStamp.at, now)}</span></> : null}</>}</span></div>
          {lots.length === 0 ? <div className="bd note">{notRead ? 'Not read.' : lotCount > 0 ? `${lotCount} open; the lots themselves were not sent.` : d.unhedgedStamp || d.unhedged === 0 ? 'None open when it was last read.' : 'None open, or not read.'}</div> : (
            <div className="scroll" style={{ maxHeight: 320 }}><table className="tbl">
              <thead><tr><th>Opened</th><th>Quoter</th><th className="num">Qty</th><th className="num">Price</th><th>Reason</th></tr></thead>
              <tbody>{lots.slice(0, LOTS_SHOWN).map((u) => <tr key={u.id}><td className="mono">{u.openedAt ? new Date(u.openedAt).toISOString().slice(0, 10) : '—'}</td><td>{u.quoter ?? u.symbol ?? '—'}</td><td className="num mono">{u.qty}</td><td className="num mono">{price(u.price)}</td><td className="note">{u.reason ?? ''}</td></tr>)}</tbody>
            </table></div>
          )}
        </section>
        </div>
      </div>
      <Reads d={d} now={now} />
    </>
  );
}

/** A read that is late, failing, slowed down or stopped. One that waits for its first answer, or is not asked, is neither a problem nor a good answer. */
const isProblem = (t: TaskView, now: number): boolean => (t.state !== 'ok' && t.state !== 'not asked' && t.state !== 'waiting') || isLate(t, now);
/** A read whose last answer is older than three of its periods: its state is that of the last time it was asked, and that was long ago. */
const isLate = (t: TaskView, now: number): boolean => t.state === 'ok' && t.lastAt !== null && now - t.lastAt > 3 * t.intervalMs + 5000;

function Reads({ d, now }: { d: SiteDetail; now: number }): JSX.Element {
  const [all, setAll] = useStored('sites.reads.all', false);
  const [find, setFind] = useStored<string>('sites.reads.find', '');
  const total = d.tasks.length;
  // While the site is not being read (paused, the link down, never reached), a state is that of the last time a read was asked: nothing is said of problems then.
  const asking = d.verdict === 'up' || d.verdict === 'degraded' || d.verdict === 'no stack';
  const shownAll = all || !asking;
  const problems = d.tasks.filter((t) => isProblem(t, now)).length;
  const waiting = d.tasks.filter((t) => t.state === 'waiting').length;
  const notAsked = d.tasks.filter((t) => t.state === 'not asked').length;
  const word = find.trim().toLowerCase();
  const wanted = d.tasks.filter((t) => (shownAll || isProblem(t, now)) && (word === '' || t.what.toLowerCase().includes(word) || t.id.toLowerCase().includes(word)));
  const sort = useSort<TaskView>(wanted, { read: (t) => t.what, state: (t) => t.state, every: (t) => t.intervalMs, ms: (t) => t.lastMs, when: (t) => t.lastAt, runs: (t) => t.runs, failed: (t) => t.failures });
  // By tier, in the order the tiers come in the list; inside a tier, the order a person chose by a heading.
  const tiers = [...new Set(d.tasks.map((t) => t.tier))];
  return (
    <section className="card" style={{ marginTop: 16 }} data-card="reads">
      <div className="hd"><h2>What is read here, and how often</h2>
        <Find value={find} onChange={setFind} label="Find a read" width={180} />
        <button className="tbtn" aria-pressed={shownAll} disabled={!asking} onClick={() => { setAll(!all); }}>{shownAll ? 'Problems only' : `All ${total} reads`}</button>
        <span className="sp" /><span className="note">{d.collectors.ok} of {d.collectors.total - (d.collectors.notAsked ?? 0)} asked reads on time{d.collectors.notAsked ? ` · ${d.collectors.notAsked} not asked: they need the read-only login or the database password` : ''}</span></div>
      {d.replay ? <div className="bd note">The list of reads is about now and is not kept for a moment in the past. Return to now with the scrubber to see it.</div> : total === 0 ? <div className="bd note">No read is listed for this site.</div> : (
        <>
          <div className="bd note" data-reads-count>
            {!asking ? `The reads of this site are not being asked now (${d.verdict}): each state below is that of the last time the read was asked` : problems === 0 ? `None of the ${total} reads has a problem` : `${problems} of ${total} reads ${problems === 1 ? 'has' : 'have'} a problem (failing, slow, slowed down, stopped, or not answered for three of its periods)`}{waiting > 0 ? ` · ${waiting} wait${waiting === 1 ? 's' : ''} for a first answer` : ''}{notAsked > 0 ? ` · ${notAsked} not asked` : ''}.
            {shownAll ? ' Every read is listed.' : problems === 0 ? ` No row is listed: "All ${total} reads" shows every read with its rate.` : ` Only those are listed: "All ${total} reads" shows the others.`}
            {word !== '' ? ` Find "${find.trim()}" leaves ${wanted.length}.` : ''}
          </div>
          {sort.rows.length > 0 ? (
            <div className="scroll"><table className="tbl" data-table="reads">
              <thead><tr>{sort.th('read', 'Read')}{sort.th('state', 'State')}{sort.th('every', 'Every', 'num')}{sort.th('ms', 'Last answer', 'num')}{sort.th('when', 'When')}{sort.th('runs', 'Runs', 'num')}{sort.th('failed', 'Failed', 'num')}</tr></thead>
              <tbody>{tiers.map((tier) => {
                const rows = sort.rows.filter((t) => t.tier === tier);
                if (rows.length === 0) return null;
                return (
                  <Fragment key={tier}>
                    <tr className="grouprow"><th colSpan={7} scope="colgroup">{tier} <span className="note">· {rows.length} of {d.tasks.filter((t) => t.tier === tier).length} reads of this tier</span></th></tr>
                    {rows.map((t) => (
                      <tr key={t.id}>
                        <td className="mono">{t.what}{t.id.startsWith('book:') ? <span className="note"> · book {seatName(t.id.slice(5))}</span> : null}</td>
                        <td><span className={`pill ${taskClass(t.state)}`}>{t.state}</span>{t.lastResult && t.lastResult !== 'ok' ? <span className="note"> {t.lastResult}</span> : null}</td>
                        <td className="num mono">{t.intervalMs / 1000} s{t.intervalMs > t.baseMs ? <span className="note"> (set {t.baseMs / 1000} s)</span> : null}</td>
                        <td className="num mono">{t.lastMs === null ? '—' : `${t.lastMs} ms`}</td><td className="note">{t.lastAt === null ? 'not yet' : `${time(t.lastAt)} · ${age(t.lastAt, now)}`}</td><td className="num mono">{t.runs}</td><td className="num mono">{t.failures}</td>
                      </tr>
                    ))}
                  </Fragment>
                );
              })}</tbody>
            </table></div>
          ) : null}
        </>
      )}
    </section>
  );
}

const isSite = (s: string | null): s is string => SITES.some(([x]) => x === s);

export function SitesPage({ estate, selected }: { estate: Estate | null; selected: string | null }): JSX.Element {
  // The site of the address; when it names none, the site a person last chose on any page.
  const [last, setLast] = useStored<string>('site', 'aur');
  const site = isSite(selected) ? selected : isSite(last) ? last : 'aur';
  useEffect(() => { if (isSite(selected) && selected !== last) setLast(selected); }, [selected, last, setLast]);
  const now = useNow(1000);
  const detail = usePoll(() => api.site(site), 3000, true, site);
  const d = detail.data && detail.data.site === site ? detail.data : null;
  return (
    <>
      <PageHead title="Sites" about={<p>One box at a time: its services, its build against master, its clock, the link from this PC, and every read the application makes there. The reads are listed by tier; at first only those with a problem (late, failing, slowed down or stopped). A seat's own book is named beside its read; for the other reads the list does not carry which book is asked.</p>}>
        <Tabs label="Site" value={site} options={SITES} onChange={(s) => { location.hash = `#/sites/${s}`; }} />
        <span className="note">{SITE_NAME[site]}</span>
        {d ? <><Verdict v={d.verdict} /><span className="note"><VO stamp={d.hostStamp} now={now}>{d.host ?? 'host not read'}{d.uptime ? ` · ${d.uptime}` : ''}</VO></span></> : null}
      </PageHead>
      <NoSource source={estate?.source ?? 'live'} paused={estate?.paused ?? false} />
      {detail.error && <p className="err" role="alert">{detail.error}</p>}
      {d ? <Detail d={d} now={now} /> : detail.error ? null : <p className="note">Loading…</p>}
    </>
  );
}
