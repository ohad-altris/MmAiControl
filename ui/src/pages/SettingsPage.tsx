import { Fragment, useEffect, useRef, useState } from 'react';
import { ApiError, api, type Settings, type Display, type Severity, type WatchRule, type WatchRules } from '../api';
import { SEVERITIES, Sev, watchNote } from '../incidents';
import { useRealNow, usePoll, useStored } from '../hooks';
import { PageHead, age, loginPill, n0, when } from '../live';

const TIER_TEXT: Record<string, string> = {
  fast: 'Our orders, the site gateway, the count of orders', normal: 'Positions, P&L, new fills, instrument feed state', metrics: 'Engine and Conduit metrics',
  health: 'Health of each service, each seat\'s gateway', slow: 'Build identity, unhedged lots, Sentinel metrics, Dealerweb, calendar', box: 'The four fixed box commands (each is a new ssh login)',
};
const mb = (b: number): string => `${(b / 1048576).toFixed(b < 10_485_760 ? 1 : 0)} MB`;

/** How the estate map moves. The drawing is 2D on this PC, whose windows are drawn in software; what can be chosen is how much moves and how often. */
function DisplayCard({ display, history, onSaved }: { display: Display; history: Settings['history']; onSaved: () => void }): JSX.Element {
  const [msg, setMsg] = useState<string | null>(null);
  // The choice shows at once and is put back if the Core refuses it.
  const [chosen, setChosen] = useState<Display | null>(null);
  const saved = display;
  display = chosen ?? saved;
  const asked = useRef(0);
  // Once the Core says what was chosen, the card shows what the Core holds again, not what this tab last saved.
  useEffect(() => { setChosen((c) => (c && c.motion === saved.motion && c.fps === saved.fps && c.density === saved.density ? null : c)); }, [saved.motion, saved.fps, saved.density]);
  const set = (next: Display): void => {
    const mine = ++asked.current;
    setMsg(null); setChosen(next);
    // An answer to an earlier choice does not put that choice back over a later one.
    api.setDisplay(next).then((s) => { if (mine !== asked.current) return; setChosen(s.display); setMsg('Saved.'); onSaved(); }, (e: unknown) => { if (mine !== asked.current) return; setChosen(null); setMsg(e instanceof ApiError ? e.message : 'Not saved.'); });
  };
  return (
    <section className="card" data-card="display" id="set-display">
      <div className="hd"><h2>Display</h2><span className="sp" /><span className="note">2D map</span></div>
      <div className="bd">
        <div className="row" style={{ gap: 16 }}>
          <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={display.motion} onChange={(e) => { set({ ...display, motion: e.target.checked }); }} />Show movement on the map</label>
          <label className="row" style={{ gap: 8 }}>Frames a second<select aria-label="Frames a second" value={display.fps} disabled={!display.motion} onChange={(e) => { set({ ...display, fps: Number(e.target.value) }); }}>{[10, 15, 20, 30].map((v) => <option key={v} value={v}>{v}</option>)}</select></label>
          <label className="row" style={{ gap: 8 }}>Traffic density<select aria-label="Traffic density" value={display.density} disabled={!display.motion} onChange={(e) => { set({ ...display, density: e.target.value as Display['density'] }); }}><option value="low">low</option><option value="normal">normal</option><option value="high">high</option></select></label>
          {msg ? <span className="note" role="status">{msg}</span> : null}
        </div>
        <p className="note" style={{ marginBottom: 0 }}>Movement is reads on a link, books on the relay and a fill on its way to a seat. Every fact it shows is also written on the map, so nothing is lost with movement off.
          It stops by itself while the page is hidden. The time scrubber keeps what the pages said every {history.every / 1000} seconds for up to {Math.round(history.keptMs / 86_400_000)} days: when the database reaches its cap, the oldest of it goes first, and the scrubber then reaches less far back.</p>
      </div>
    </section>
  );
}

/** One rule of the Watcher on one line: on or off, its limit, what the last round found. What it watches is text behind its own button. */
function RuleRow({ r, busy, judged, open, toggle, set }: { r: WatchRule; busy: boolean; judged: boolean; open: boolean; toggle: () => void; set: (id: string, setting: { on: boolean; limit?: number | null }) => void }): JSX.Element {
  const [text, setText] = useState(r.limit ? String(r.limit.value) : '');
  const held = useRef(r.limit?.value);
  // When the Core says another value (another tab saved one, or it was clamped), the box shows what the Core holds.
  useEffect(() => { if (r.limit && held.current !== r.limit.value) { held.current = r.limit.value; setText(String(r.limit.value)); } }, [r.limit]);
  const v = Number(text);
  const bad = r.limit !== null && (!/^\d+$/.test(text.trim()) || v < r.limit.min || v > r.limit.max);
  return (
    <>
      <tr data-rule={r.id} className={r.on ? '' : 'dim'}>
        <td><input type="checkbox" aria-label={`${r.name}: on`} checked={r.on} disabled={busy} onChange={(e) => { set(r.id, { on: e.target.checked, limit: r.limit ? r.limit.value : null }); }} /></td>
        <td className="rulename"><b>{r.name}</b> <Sev s={r.severity} />{r.needsLogin ? <span className="pill off">needs the login</span> : null}
          <button className="linkbtn note ruleopen" aria-expanded={open} aria-controls={`rule-${r.id}`} aria-label={`${r.name}: what it watches`} onClick={toggle}>{open ? 'hide' : 'what it watches'}</button></td>
        <td className="nw note">{r.holdS === 0 ? 'first reading' : `${r.holdS} s`}</td>
        <td className="num">{r.limit ? (
          <span className="row" style={{ gap: 4, justifyContent: 'flex-end', flexWrap: 'nowrap' }}><input className="numin" inputMode="numeric" aria-label={`${r.name}: ${r.limit.name} (${r.limit.unit || 'count'})`} aria-invalid={bad} value={text} onChange={(e) => { setText(e.target.value); }} />
            <span className="note">{r.limit.unit}</span><button className="tbtn" disabled={busy || bad || v === r.limit.value} onClick={() => { set(r.id, { on: r.on, limit: v }); }}>Set</button></span>
        ) : <span className="note">—</span>}{r.limit && bad ? <div className="note mono">{r.limit.min}–{r.limit.max}</div> : null}</td>
        <td>{!r.on ? <span className="pill off">off</span> : !judged ? <span className="pill off">not judged now</span> : r.firing > 0 ? <span className="pill bad">holds for {r.firing}</span> : null}
          {r.on && judged && r.notJudged > 0 ? <span className="pill warn">not judged for {r.notJudged}</span> : null}
          {r.on && judged && r.firing === 0 && (r.clear ?? 0) > 0 ? <span className="pill ok">● clear{r.notJudged > 0 ? ` for ${r.clear ?? 0}` : ''}</span> : null}
          {r.on && judged && r.firing === 0 && r.notJudged === 0 && (r.clear ?? 0) === 0 ? <span className="pill off">nothing judged</span> : null}</td>
      </tr>
      {open ? (
        <tr className="ruledesc" id={`rule-${r.id}`}>
          <td /><td colSpan={4} className="note">{r.when}. Opens after {r.holdS === 0 ? 'the first reading' : `${r.holdS} s`}.
            {r.limit ? <> The limit ({r.limit.name.toLowerCase()}{r.limit.unit ? `, ${r.limit.unit}` : ''}) can be set from {r.limit.min} to {r.limit.max}; its default is {r.limit.dflt}.</> : null}
            {r.needsLogin ? ' It rests on a reading that needs the read-only login: without the login it judges nothing.' : ''}
            {r.notSeen ? <div>Not seen: {r.notSeen}</div> : null}</td>
        </tr>
      ) : null}
    </>
  );
}

function WatcherCard(): JSX.Element {
  const real = useRealNow(5000);
  const r = usePoll(api.watchRules, 5000, true, '', false);
  const [mine, setMine] = useState<WatchRules | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  // Every description shown or hidden as a person last chose; a single row can differ until that choice is made again.
  const [all, setAll] = useStored('settings.ruletext', false);
  const [own, setOwn] = useState<Record<string, boolean>>({});
  const d = mine && r.data && mine.now > r.data.now ? mine : r.data;
  if (!d) return <section className="card" data-card="watcher" id="set-watcher"><div className="hd"><h2>Watcher</h2></div><div className={r.error ? 'bd err' : 'bd note'} role={r.error ? 'alert' : undefined}>{r.error ?? 'Reading…'}</div></section>;
  const act = (what: Promise<WatchRules>): void => {
    setBusy(true); setMsg(null);
    what.then((x) => { setMine(x); setMsg('Saved.'); setTimeout(() => { setMsg((m) => (m === 'Saved.' ? null : m)); }, 4000); r.reload(); }, (e: unknown) => { setMsg(e instanceof ApiError ? e.message : 'Not saved.'); r.reload(); }).finally(() => { setBusy(false); });
  };
  const note = watchNote(d, real, r.error);
  // While the estate is not judged, the two rules about this PC still are; when the Watcher has not run at all, none is.
  const judged = r.error === null && d.lastTick !== null && real - d.lastTick <= 30_000;
  const dia = d.diagnosis;
  const sev = (s: Severity, on: boolean): Severity[] => SEVERITIES.filter((x) => (x === s ? on : dia.severities.includes(x)));
  const shown = (id: string): boolean => own[id] ?? all;
  return (
    <div data-card="watcher" className="setwatch">
      <section className="card" id="set-watcher">
        <div className="hd"><h2>Watcher</h2><span className="note">{d.rules.length} rules</span><span className="sp" /><span className="note" role="status">{msg ? `${msg} ` : ''}{note ?? 'judging every five seconds'}</span>
          <button className="tbtn quiet" aria-pressed={all} onClick={() => { setAll(!all); setOwn({}); }}>{all ? 'Hide descriptions' : 'Show all descriptions'}</button></div>
        <div className="scroll"><table className="tbl rules" data-table="rules">
          <thead><tr><th>On</th><th>Rule</th><th>Opens after</th><th className="num">Limit</th><th>Now</th></tr></thead>
          <tbody>{d.rules.map((x) => <RuleRow key={x.id} r={x} busy={busy} judged={judged} open={shown(x.id)} toggle={() => { setOwn({ ...own, [x.id]: !shown(x.id) }); }} set={(id, setting) => { act(api.setWatchRule(id, setting)); }} />)}</tbody>
        </table></div>
        <div className="bd">
          <p className="note" style={{ margin: 0 }}>A rule is a fixed condition over what the Core read, not a judgement of the AI. It opens an incident when the condition has held for its time on fresh readings, and closes it after {d.clearS} clear seconds. An old reading, or a pause, opens and closes nothing about the estate; the two rules about this PC (collection that stopped itself, the Claude accounts) are judged all the same. Switching a rule off closes its open incidents.
            Under "Now": "holds for N" and "clear for N" count the subjects (a site, a seat, this PC) the last round found the condition holding or clear for; "not judged for N" counts those whose reading was not made or is old; "not judged now" means the Watcher has not judged in the last half minute; "nothing judged" means the last round had nothing to judge the rule on. "Needs the login": the rule rests on a reading that needs the read-only login, and judges nothing without it.</p>
        </div>
      </section>
      <div className="grid2 top">
        <section className="card" id="set-diagnosis">
          <div className="hd"><h2>First diagnosis by the AI</h2><span className="sp" />{dia.available ? <span className="note">{dia.auto ? 'asks by itself' : 'asks only when a person does'}</span> : <span className="pill off">no AI wired</span>}</div>
          <div className="bd">
            <div className="row" style={{ gap: 16 }} data-watch="diagnosis">
              <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={dia.auto} disabled={busy || !dia.available} onChange={(e) => { act(api.setWatchDiagnosis({ auto: e.target.checked, severities: dia.severities })); }} />Ask by itself when an incident opens</label>
              {SEVERITIES.map((s) => <label key={s} className="row" style={{ gap: 8 }}><input type="checkbox" checked={dia.severities.includes(s)} disabled={busy || !dia.auto} onChange={(e) => { act(api.setWatchDiagnosis({ auto: dia.auto, severities: sev(s, e.target.checked) })); }} />{s}</label>)}
            </div>
            <p className="note" style={{ marginBottom: 0 }}>{dia.available ? '' : 'No AI is wired to this Core. '}Off unless switched on here. A first diagnosis is one answer of the AI with no tool, from readings the Core gathers; it sends the incident's words and those readings to Anthropic through one of the connected accounts, and uses that account's limit. By itself the Watcher asks at most {dia.perHour} times an hour. A person can ask for one on the incident's page, when an account has room and no other question is running. Nothing an answer says is carried out.</p>
          </div>
        </section>
        <section className="card" id="set-notwatched">
          <div className="hd"><h2>Not watched</h2><span className="sp" /><span className="note">nothing the application reads could carry these</span></div>
          <div className="bd"><dl className="kv wide">{d.notWatched.map((n) => <Fragment key={n.name}><dt>{n.name}</dt><dd className="note">{n.why}</dd></Fragment>)}</dl></div>
        </section>
      </div>
    </div>
  );
}

const SECTIONS = [['set-collection', 'Collection'], ['set-display', 'Display'], ['set-history', 'History'], ['set-login', 'Login'], ['set-watcher', 'Watcher'], ['set-diagnosis', 'Diagnosis']] as const;

export function SettingsPage(): JSX.Element {
  const now = useRealNow(5000);
  const r = usePoll(api.settings, 10_000, true, '', false);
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
      <PageHead title="Settings" about={<p>How often the application reads the estate, what it never shows, how much history it keeps on this PC, and what the Watcher looks for. The names beside the title lead to the parts of this page.</p>}>
        <nav className="secnav" aria-label="Parts of this page">{SECTIONS.map(([id, l]) => <button key={id} className="tbtn quiet" onClick={() => { document.getElementById(id)?.scrollIntoView({ block: 'start', behavior: 'auto' }); }}>{l}</button>)}</nav>
      </PageHead>
      {r.error && <p className="err" role="alert">{r.error}</p>}
      {d ? (
        <div className="setcols">
          <section className="card" id="set-collection">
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
          <>
            <section className="card">
              <div className="hd"><h2>Never shown</h2></div>
              <div className="bd"><dl className="kv">
                {d.nonDisplay.map((x) => <Fragment key={x.site}><dt>{x.site.toUpperCase()}</dt><dd>{x.ids.length ? `instrument ids ${x.ids.join(', ')} and anything that names crude` : 'anything that names crude'}</dd></Fragment>)}
              </dl><p className="note" style={{ marginBottom: 0 }}>NYMEX crude is licensed non-display. It is removed from every answer before the answer is read, kept or shown. The list is part of the source and cannot be emptied here.</p></div>
            </section>
            <DisplayCard display={d.display} history={d.history} onSaved={r.reload} />
            <section className="card" id="set-history">
              <div className="hd"><h2>History on this PC</h2><span className="sp" /><span className="note">{mb(d.store.bytes)} of {mb(d.store.capBytes)}</span></div>
              <div className="bd">
                <div className="bar" role="meter" aria-label="Database size" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((d.store.bytes / d.store.capBytes) * 100)}><i style={{ width: `${Math.max(1, (d.store.bytes / d.store.capBytes) * 100)}%` }} /></div>
                <dl className="kv" style={{ marginTop: 12 }}>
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
            <section className="card" data-card="logins" id="set-login">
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
          </>
        </div>
      ) : r.error ? null : <p className="note">Loading…</p>}
      <WatcherCard />
    </>
  );
}
