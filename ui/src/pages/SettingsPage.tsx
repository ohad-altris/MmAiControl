import { Fragment, useEffect, useState } from 'react';
import { ApiError, api, type Settings } from '../api';
import { useNow, usePoll } from '../hooks';
import { age, loginPill, n0, when } from '../live';

const TIER_TEXT: Record<string, string> = {
  fast: 'Our orders, the site gateway, the count of orders', normal: 'Positions, P&L, new fills, instrument feed state', metrics: 'Engine and Conduit metrics',
  health: 'Health of each service, each seat\'s gateway', slow: 'Build identity, unhedged lots, Sentinel metrics, Dealerweb, calendar', box: 'The four fixed box commands (each is a new ssh login)',
};
const mb = (b: number): string => `${(b / 1048576).toFixed(b < 10_485_760 ? 1 : 0)} MB`;

export function SettingsPage(): JSX.Element {
  const now = useNow(5000);
  const r = usePoll(api.settings, 10_000);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const d: Settings | null = r.data;
  useEffect(() => { if (d && Object.keys(draft).length === 0) setDraft(Object.fromEntries(d.rates.map((x) => [x.tier, String(x.ms / 1000)]))); }, [d, draft]);
  const invalid = d ? d.rates.filter((x) => { const v = Number(draft[x.tier]); return !Number.isFinite(v) || v * 1000 < x.min || v * 1000 > x.max; }).map((x) => x.tier) : [];
  const changed = d ? d.rates.some((x) => Number(draft[x.tier]) * 1000 !== x.ms) : false;
  const save = (rates: Record<string, number>): void => {
    setBusy(true); setMsg(null);
    api.setRates(rates).then((s) => { setDraft(Object.fromEntries(s.rates.map((x) => [x.tier, String(x.ms / 1000)]))); setMsg('Saved. The new rates are in use.'); r.reload(); }, (e: unknown) => { setMsg(e instanceof ApiError ? e.message : 'Could not save.'); }).finally(() => { setBusy(false); });
  };
  return (
    <>
      <h1>Settings</h1>
      <p className="sub">How often the application reads the estate, what it never shows, and how much history it keeps on this PC.</p>
      {r.error && <p className="err" role="alert">{r.error}</p>}
      {d ? (
        <div className="grid2">
          <section className="card">
            <div className="hd"><h2>Collection rates</h2><span className="sp" /><span className="note">{d.source === 'off' ? 'nothing is read' : d.paused ? `paused${d.pausedBy ? ` by ${d.pausedBy}` : ''}` : `reading (${d.source})`}</span></div>
            <table className="tbl">
              <thead><tr><th>Tier</th><th>What it reads</th><th className="num">Every (seconds)</th><th className="num">Allowed</th></tr></thead>
              <tbody>{d.rates.map((x) => (
                <tr key={x.tier}><td><b>{x.tier}</b></td><td className="note">{TIER_TEXT[x.tier] ?? ''}</td>
                  <td className="num"><input aria-label={`${x.tier} rate in seconds`} aria-invalid={invalid.includes(x.tier)} className="numin" inputMode="decimal" value={draft[x.tier] ?? ''} onChange={(e) => { setDraft({ ...draft, [x.tier]: e.target.value }); setMsg(null); }} /></td>
                  <td className="num note mono">{x.min / 1000}–{x.max / 1000}, default {x.dflt / 1000}</td></tr>
              ))}</tbody>
            </table>
            <div className="bd row">
              <button className="tbtn pri" disabled={busy || !changed || invalid.length > 0} onClick={() => { save(Object.fromEntries(d.rates.map((x) => [x.tier, Math.round(Number(draft[x.tier]) * 1000)]))); }}>Save rates</button>
              <button className="tbtn" disabled={busy} onClick={() => { save(Object.fromEntries(d.rates.map((x) => [x.tier, x.dflt]))); }}>Back to defaults</button>
              {invalid.length > 0 ? <span className="err">Outside the allowed range: {invalid.join(', ')}.</span> : msg ? <span className="note" role="status">{msg}</span> : null}
            </div>
            <div className="bd note" style={{ paddingTop: 0 }}>A read that answers slower than a second or fails three times in a row halves its own rate, down to once a minute, and comes back by itself. A site where no service answers is asked for health only, every 30 seconds.</div>
          </section>
          <div style={{ display: 'grid', gap: 14, alignContent: 'start' }}>
            <section className="card">
              <div className="hd"><h2>Never shown</h2></div>
              <div className="bd"><dl className="kv">
                {d.nonDisplay.map((x) => <Fragment key={x.site}><dt>{x.site.toUpperCase()}</dt><dd>{x.ids.length ? `instrument ids ${x.ids.join(', ')} and anything that names crude` : 'anything that names crude'}</dd></Fragment>)}
              </dl><p className="note" style={{ marginBottom: 0 }}>NYMEX crude is licensed non-display. It is removed from every answer before the answer is read, kept or shown. The list is part of the source and cannot be emptied here.</p></div>
            </section>
            <section className="card">
              <div className="hd"><h2>History on this PC</h2><span className="sp" /><span className="note">{mb(d.store.bytes)} of {mb(d.store.capBytes)}</span></div>
              <div className="bd">
                <div className="bar" role="meter" aria-label="Database size" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((d.store.bytes / d.store.capBytes) * 100)}><i style={{ width: `${Math.max(1, (d.store.bytes / d.store.capBytes) * 100)}%` }} /></div>
                <dl className="kv" style={{ marginTop: 10 }}>
                  <dt>Single reads</dt><dd>{n0(d.store.rows['access_log'])} rows · kept 2 days, refusals and failures 90 days</dd>
                  <dt>Reads per minute</dt><dd>{n0(d.store.rows['access_minute'])} rows · kept 30 days</dd>
                  <dt>Link samples</dt><dd>{n0(d.store.rows['link_sample'])} rows · kept 30 days</dd>
                  <dt>Gauges</dt><dd>{n0((d.store.rows['metric_sample'] ?? 0) + (d.store.rows['metric_minute'] ?? 0))} rows · as read for a day, then per minute for 90 days</dd>
                  <dt>Fills</dt><dd>{n0(d.store.rows['fill_cache'])} rows · kept 90 days</dd>
                  <dt>Oldest read</dt><dd>{d.store.oldestMs === null ? '—' : age(d.store.oldestMs, now)}</dd>
                </dl>
                <p className="note" style={{ marginBottom: 0 }}>{d.source === 'live' ? 'Kept in var/app/control.db.' : 'With this source history is kept in memory only and is gone when the Core stops.'} When the cap is reached the oldest history is dropped first. The boxes remain the record.</p>
              </div>
            </section>
            <section className="card" data-card="logins">
              <div className="hd"><h2>Read-only login</h2><span className="sp" /><span className="note">user {d.sites[0]?.login.user ?? 'control.center'} · role readonly</span></div>
              <table className="tbl"><thead><tr><th>Site</th><th>Sentinel login</th><th>Token until</th><th>Database</th></tr></thead>
                <tbody>{d.sites.map((x) => <tr key={x.site}><td><b>{x.site.toUpperCase()}</b></td><td>{loginPill(x.login)}{x.login.state !== 'logged in' && x.login.detail ? <span className="note"> {x.login.detail}</span> : null}{x.login.state === 'logged in' && !x.login.meridian ? <span className="pill warn">Meridian does not accept it</span> : null}</td><td className="mono">{x.login.until === null ? '—' : when(x.login.until)}</td><td>{x.login.database}</td></tr>)}</tbody></table>
              <div className="bd">
                {d.sites[0]?.login.problem ? <p className="banner2 warn">{d.sites[0].login.problem}.</p> : null}
                <p className="note" style={{ margin: 0 }}>The login reads the states an operator sees (TRADER, blackout, hunters, rolls, VolBot, configurations) and can change nothing: Sentinel gives the role GET only. It is set by a person on this PC, typed and never shown: <span className="mono">npm run estate-login -- set &lt;site&gt;</span> for the login, <span className="mono">set-db &lt;site&gt;</span> for the database role. A password Sentinel refused is not sent again until it is set anew. A lane to a box's database is opened only for a site whose database password is set; it is on this PC's loopback, like every lane, where each Windows user of this PC can reach it.</p>
              </div>
            </section>
            <section className="card">
              <div className="hd"><h2>Links</h2></div>
              <div className="bd"><dl className="kv">
                {d.sites.map((x) => <Fragment key={x.site}><dt>{x.site.toUpperCase()}</dt><dd>{x.link.phase === 'up' ? `up${x.link.rttMs === null ? '' : ` · ${x.link.rttMs} ms`}` : x.link.detail}{x.link.retryInS !== null ? ` · trying again in ${x.link.retryInS} s` : ''} · {x.reads} reads planned</dd></Fragment>)}
              </dl></div>
            </section>
          </div>
        </div>
      ) : <p className="note">Loading…</p>}
    </>
  );
}
