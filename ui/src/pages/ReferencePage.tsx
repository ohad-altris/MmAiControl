// Reference (iteration 4): what the desk configured, as Sentinel holds it. Read with the read-only login.
// No market or reference price is read: a configuration is shown as distances, sizes and switches.
import { useState } from 'react';
import { api, type Checks, type Estate } from '../api';
import { useNow, usePoll } from '../hooks';
import { LoginNote, NoSource, OnOff, PartHead, SITE_NAME, Tabs, n0, seatName, tri, when } from '../live';

const SITES = [['aur', 'AUR'], ['ny51', 'NY51'], ['ny5', 'NY5']] as const;
const VIEWS = [['quoters', 'Quoters'], ['carry', 'Carry'], ['blackout', 'TRADER and blackout'], ['instruments', 'Instruments']] as const;
type View = (typeof VIEWS)[number][0];
const none = (read: boolean, cols: number, text: string): JSX.Element => <tr><td colSpan={cols} className="note">{read ? text : 'Not read.'}</td></tr>;

function Check({ c }: { c: Checks | undefined }): JSX.Element {
  if (!c) return <span className="note">—</span>;
  return <>{c.overall === 'PASS' ? <span className="pill ok">● pass</span> : <span className="pill bad">✕ {c.overall ?? '—'}</span>}{c.failed.length ? <span className="note"> {c.failed.join(', ')}</span> : null}{c.blocked ? <span className="pill bad">blocked</span> : null}{c.released ? <span className="pill warn">released by {c.releasedBy ?? '—'}</span> : null}</>;
}

export function ReferencePage({ estate, parts }: { estate: Estate | null; parts: string[] }): JSX.Element {
  const now = useNow(1000);
  const view: View = VIEWS.some(([v]) => v === parts[0]) ? (parts[0] as View) : 'quoters';
  const site = ['aur', 'ny51', 'ny5'].includes(parts[1] ?? '') ? (parts[1] as string) : 'aur';
  const [find, setFind] = useState('');
  const [onlyOdd, setOnlyOdd] = useState(false);
  const r = usePoll(() => api.reference(site), 10_000, true, site);
  const d = r.data;
  const has = (t: string | null | undefined): boolean => find === '' || (t ?? '').toLowerCase().includes(find.toLowerCase());
  const cards = (d?.quoters.rows ?? []).filter((c) => has(c.id) && (!onlyOdd || !c.enabled || (c.pushStatus !== null && c.pushStatus !== 'ACKNOWLEDGED') || c.versionId !== c.latestVersionId));
  const ma = d?.maInt.value; const sg = d?.stockGuards.value; const cal = d?.calendar.value; const bl = d?.blackout.value; const tr = d?.trader.value;
  return (
    <>
      <h1>Reference</h1>
      <p className="sub">What the desk configured, as Sentinel holds it: quoter configurations and whether the engine took them, carry and its checks, TRADER, blackout and its calendar, the instrument table.</p>
      <NoSource source={estate?.source ?? 'live'} paused={estate?.paused ?? false} />
      <div className="row" style={{ marginBottom: 12 }}>
        <Tabs label="View" value={view} options={VIEWS} onChange={(v) => { location.hash = `#/reference/${v}/${site}`; }} />
        <Tabs label="Site" value={site} options={SITES} onChange={(s) => { location.hash = `#/reference/${view}/${s}`; }} />
      </div>
      {r.error && <p className="err" role="alert">{r.error}</p>}
      <LoginNote login={d?.login} site={site} needs="Everything on this page" />
      {!d ? (r.error ? null : <p className="note">Loading…</p>) : view === 'quoters' ? (
        <section className="card" data-view="quoters">
          <PartHead title={`${SITE_NAME[site]} · quoter configurations`} stamp={d.quoters.stamp} error={d.quoters.error} now={now}>
            {d.quoters.stamp.at !== null ? <span className="row" style={{ gap: 8, marginLeft: 12 }}><span className="pill ok">{d.quoters.enabled} enabled</span>{d.quoters.pending > 0 ? <span className="pill warn">{d.quoters.pending} not acknowledged by the engine</span> : null}</span> : null}</PartHead>
          <div className="bd row"><label className="row" style={{ gap: 8 }}>Find<input value={find} onChange={(e) => { setFind(e.target.value); }} placeholder="quoter name" /></label>
            <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={onlyOdd} onChange={(e) => { setOnlyOdd(e.target.checked); }} />only disabled or not acknowledged</label></div>
          <div className="scroll" style={{ maxHeight: '60vh' }}><table className="tbl" data-table="quoters">
            <thead><tr><th>Quoter</th><th>Seat</th><th>State</th><th>Version</th><th className="num" title="Distance of the bid and the ask, in the quoter's own unit">Distance</th><th className="num" title="Quoted size, bid / ask">Size</th><th title="The quoter's own limits">Guards</th><th>Hunter</th><th /></tr></thead>
            <tbody>
              {cards.map((c) => (
                <tr key={c.id}><td><b>{c.id}</b></td><td>{seatName(c.seat)}</td><td><OnOff on={c.enabled} yes="enabled" no="disabled" /></td>
                  <td>v{c.versionId ?? '—'}{' '}{' '}{c.latestVersionId !== null && c.latestVersionId !== c.versionId ? <span className="pill warn gap">v{c.latestVersionId} saved</span> : null}{c.pushStatus !== null && c.pushStatus !== 'ACKNOWLEDGED' ? <span className="pill warn">{c.pushStatus}</span> : null}</td>
                  <td className="num mono">{c.bidDistance ?? '—'} / {c.askDistance ?? '—'}</td><td className="num mono">{n0(c.bidQty ?? c.qty)} / {n0(c.askQty ?? c.qty)}</td>
                  <td className="note">{c.guards ? c.guards.enabled === false ? 'off' : `single ${n0(c.guards.maxSingle)} · out ${n0(c.guards.maxOutstanding)} · long ${n0(c.guards.maxLong)} · short ${n0(c.guards.maxShort)}` : '—'}</td>
                  <td className="note">{c.hunter ? `${tri(c.hunter.armed, 'armed', 'off')} · ${c.hunter.buySteps ?? '—'}/${c.hunter.sellSteps ?? '—'} · stack ${n0(c.hunter.stack)}` : '—'}</td>
                  <td>{c.autoCenter ? <span className="pill off">auto-centre</span> : null}{c.volbot ? <span className="pill off">VolBot</span> : null}{c.roll || c.rollHunter ? <span className="pill off">roll</span> : null}{c.regulation ? <span className="pill off">obligation</span> : null}</td></tr>
              ))}
              {cards.length === 0 ? none(d.quoters.stamp.at !== null, 9, 'No quoter matches.') : null}
            </tbody>
          </table></div>
        </section>
      ) : view === 'carry' ? (
        <>
          <section className="card" data-view="carry">
            <PartHead title={`${SITE_NAME[site]} · carry reference`} stamp={d.carry.stamp} error={d.carry.error} now={now}>{d.carryChecks.value ? <span className="note"> · checks of {d.carryChecks.value.sessionDay ?? '—'}, block {tri(d.carryChecks.value.blockEnforced, 'enforced', 'not enforced')}</span> : null}</PartHead>
            <div className="scroll"><table className="tbl" data-table="carry"><thead><tr><th>Index</th><th>ETF</th><th>Date</th><th>NAV date</th><th>Base date</th><th className="num">Days to expiry</th><th>Updated (Israel)</th><th>Check</th><th>Recorded today</th></tr></thead>
              <tbody>
                {(d.carry.value ?? []).map((x) => { const daily = (d.carryDaily.value?.rows ?? []).filter((y) => y.instrumentId === x.instrumentId); return (
                  <tr key={x.instrumentId}><td><b>{x.index ?? x.instrumentId}</b></td><td>{x.etf ?? '—'}</td><td className="mono">{x.date ?? '—'}</td><td className="mono">{x.navDate ?? '—'}</td><td className="mono">{x.baseDate ?? '—'}{' '}{x.dateMismatch ? <span className="pill bad">✕ date mismatch</span> : null}</td>
                    <td className="num mono">{n0(x.daysToExp)}{' '}{x.dteSuspect ? <span className="pill warn">suspect</span> : null}</td><td className="mono">{when(x.updatedAt)}</td><td><Check c={d.carryChecks.value?.checks.find((y) => y.instrumentId === x.instrumentId)} /></td>
                    <td className="note">{daily.map((y) => `${y.kind ?? ''} ${when(y.writtenAt)}`).join(' · ') || '—'}</td></tr>
                ); })}
                {(d.carry.value ?? []).length === 0 ? none(d.carry.stamp.at !== null, 9, 'No carry reference.') : null}
              </tbody></table></div>
          </section>
          <div className="grid2" style={{ marginTop: 16 }}>
            <section className="card">
              <PartHead title="MA-INT" stamp={d.maInt.stamp} error={d.maInt.error} now={now} />
              <div className="bd">{ma ? <dl className="kv"><dt>Saved</dt><dd>{n0(ma.saved)} instruments · window {n0(ma.windowMin)} min over {n0(ma.days)} days</dd><dt>Job</dt><dd>{ma.job ? `${tri(ma.job.enabled)} · fires ${ma.job.fireAt ?? '—'} · last fired ${ma.job.lastFired ?? '—'}` : '—'}</dd><dt>Schema</dt><dd>{ma.schemaOk === false ? <span className="pill bad">✕ not in order</span> : ma.schemaOk === true ? 'in order' : 'not read'}</dd></dl> : <p className="note" style={{ margin: 0 }}>Not read.</p>}</div>
            </section>
            <section className="card">
              <PartHead title="Stock guards" stamp={d.stockGuards.stamp} error={d.stockGuards.error} now={now} />
              <div className="bd">{sg ? <dl className="kv"><dt>Single</dt><dd>{n0(sg.singleCap)} · at most {n0(sg.maxSingle)} shares</dd><dt>Outstanding</dt><dd>{n0(sg.outstandingCap)}</dd><dt>Set by</dt><dd>{sg.by ?? '—'} · {when(sg.at)}</dd></dl> : <p className="note" style={{ margin: 0 }}>Not read.</p>}</div>
            </section>
          </div>
          <p className="note" style={{ marginTop: 12 }}>The carry figures themselves (base, NAV, dividends, rates) are reference prices and are not read. What is shown is whether the reference is of today, and whether its checks passed.</p>
        </>
      ) : view === 'blackout' ? (
        <div className="grid2" data-view="blackout">
          <section className="card">
            <PartHead title={`${SITE_NAME[site]} · TRADER`} stamp={d.trader.stamp} error={d.trader.error} now={now}>{tr ? <span style={{ marginLeft: 12 }}><OnOff on={tr.enabled} yes="site on" no="site OFF" /></span> : null}</PartHead>
            <table className="tbl" data-table="trader"><thead><tr><th>Seat</th><th>TRADER</th><th>Blackout switch</th><th>Set by</th></tr></thead>
              <tbody>
                {Object.entries(tr?.groups ?? {}).map(([g, x]) => { const b = bl?.seats.find((y) => y.group === g); return <tr key={g}><td><b>{seatName(g)}</b></td><td><OnOff on={x.enabled} /></td><td><OnOff on={b?.enabled} /></td><td className="note">{x.by ?? '—'} · {when(x.at)}{b?.by ? ` | blackout ${b.by} · ${when(b.at)}` : ''}</td></tr>; })}
                {Object.keys(tr?.groups ?? {}).length === 0 ? none(d.trader.stamp.at !== null, 4, 'No seat.') : null}
              </tbody></table>
            <div className="bd"><PartHead title="Blackout now" stamp={d.blackout.stamp} error={d.blackout.error} now={now}>{bl ? <span style={{ marginLeft: 12 }}>{bl.locked === true ? <span className="pill warn">‖ a window is on until {when(bl.lockedUntil)}</span> : bl.locked === false ? <span className="pill ok">● no window is on</span> : <span className="pill off" title="Sentinel did not say: it could not read its calendar">window not read</span>}</span> : null}</PartHead></div>
          </section>
          <section className="card">
            <PartHead title="Blackout calendar" stamp={d.calendar.stamp} error={d.calendar.error} now={now}>{cal?.settings ? <span className="note"> · master {cal.settings.masterEnabled === true ? 'on' : cal.settings.masterEnabled === false ? 'OFF' : 'not read'} · lead {n0(cal.settings.leadSec)} s · resume {n0(cal.settings.resumeSec)} s · relevance from {n0(cal.settings.threshold)}</span> : null}</PartHead>
            <div className="scroll" style={{ maxHeight: '50vh' }}><table className="tbl" data-table="calendar"><thead><tr><th>Time (Israel)</th><th>Country</th><th>Event</th><th className="num">Relevance</th><th /></tr></thead>
              <tbody>
                {(cal?.events ?? []).map((e) => <tr key={e.id} className={(e.at !== null && e.at < now) || e.override === false ? 'dim' : ''}><td className="mono">{e.noTime ? 'no time' : when(e.at)}</td><td>{e.country ?? '—'}</td><td>{e.name ?? '—'}</td><td className="num mono">{n0(e.relevance)}</td><td>{e.override === true ? <span className="pill warn">forced on</span> : e.override === false ? <span className="pill off">forced off</span> : null}</td></tr>)}
                {(cal?.events ?? []).length === 0 ? none(d.calendar.stamp.at !== null, 5, 'No event between two hours ago and two days ahead.') : null}
              </tbody></table></div>
            {cal?.lastImport ? <div className="bd note">Last import {when(cal.lastImport.at)}: {cal.lastImport.status ?? '—'}, {n0(cal.lastImport.rows)} rows.</div> : null}
          </section>
        </div>
      ) : (
        <section className="card" data-view="instruments">
          <PartHead title={`${SITE_NAME[site]} · instruments`} stamp={d.catalogue.stamp} error={d.catalogue.error} now={now}>{d.catalogue.count !== null ? <span className="note"> · {d.catalogue.count} in the table · {d.seatGroups.bySeat.filter((s) => s.instruments > 0).map((s) => `${seatName(s.group)} ${s.instruments}`).join(' · ')}</span> : null}</PartHead>
          <div className="bd"><label className="row" style={{ gap: 8 }}>Find<input value={find} onChange={(e) => { setFind(e.target.value); }} placeholder="symbol" /></label></div>
          <div className="scroll" style={{ maxHeight: '60vh' }}><table className="tbl" data-table="instruments"><thead><tr><th>Symbol</th><th>Type</th><th>Role</th><th>Exchange</th><th>Seat</th><th>Expiry</th><th className="num">Tick</th><th className="num">Multiplier</th><th /></tr></thead>
            <tbody>
              {d.catalogue.rows.filter((x) => has(x.symbol)).map((x) => <tr key={x.instrumentId} className={x.active === false ? 'dim' : ''}><td><b>{x.symbol ?? `#${x.instrumentId}`}</b></td><td>{x.type ?? '—'}</td><td>{x.role ?? '—'}</td><td>{x.exchange ?? '—'}</td><td>{seatName(x.seat)}</td><td className="mono">{x.expiry ?? '—'}</td><td className="num mono">{x.tickSize ?? '—'}</td><td className="num mono">{n0(x.multiplier)}</td><td>{x.active === false ? <span className="pill off">inactive</span> : null}{x.referenceOnly ? <span className="pill off">reference only</span> : null}{x.isSpread ? <span className="pill off">spread</span> : null}</td></tr>)}
              {d.catalogue.rows.length === 0 ? none(d.catalogue.stamp.at !== null, 9, 'No instrument.') : null}
            </tbody></table></div>
          <p className="bd note" style={{ margin: 0 }}>An instrument licensed non-display (NYMEX crude) is removed from this table before it is read.</p>
        </section>
      )}
    </>
  );
}
