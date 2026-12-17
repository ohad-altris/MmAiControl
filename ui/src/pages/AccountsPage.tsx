import { useEffect, useRef, useState } from 'react';
import { ApiError, api, effective, type Account, type Accounts, type SessionRec, type UsageWindow } from '../api';
import { ago, pct, until } from '../format';
import { useRealNow } from '../hooks';
import { Term } from '../Term';

export function Gauge({ name, w, now, stop, none }: { name: string; w: UsageWindow; now: number; stop: number; none?: string }): JSX.Element {
  const v = effective(w);
  const cls = w.usedPct === null ? 'none' : v >= 100 ? 'bad' : v >= stop ? 'warn' : '';
  return (
    <div className="gauge">
      <div className="lab"><span>{name} <b>{w.usedPct === null && none ? none : pct(w)}</b></span><span>{w.usedPct === null ? '' : until(w.resetsAt, now)}</span></div>
      <div className={`bar ${cls}`} role="meter" aria-label={`${name} usage`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v)}><i style={{ width: `${w.usedPct === null ? 0 : Math.max(2, v)}%` }} /></div>
    </div>
  );
}

const DAY = 86_400_000;
const date = (ms: number): string => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(ms);

/** What Claude Code itself said about the login, in words: verified and until when, ended, or not asked yet and why. */
function LoginLine({ a, now }: { a: Account; now: number }): JSX.Element | null {
  if (!a.connected) return null;
  const l = a.login;
  const left = l.expiresAt === null ? null : Math.floor((l.expiresAt - now) / DAY);
  if (l.state === 'ended') return <div className="note acctline bad" role="status">Claude Code says this login has ended (asked {ago(l.checkedAt, now)}). Open the login terminal and log in again.</div>;
  if (l.state === 'unknown') return <div className="note acctline">{l.error ? `The login could not be checked: ${l.error}.` : 'The login file is there; Claude Code has not been asked about it yet.'}</div>;
  return (
    <div className={`note acctline${left !== null && left < 7 ? ' warn' : ''}`}>
      Login verified {ago(l.checkedAt, now)}
      {l.expiresAt !== null && <> · {left !== null && left < 0 ? 'its end date has passed' : `ends ${date(l.expiresAt)} (${left === 0 ? 'today' : `in ${left} day${left === 1 ? '' : 's'}`})`}{left !== null && left < 7 ? ': log in again before then' : ''}</>}
      {l.error && <> · the last check failed: {l.error}</>}
    </div>
  );
}

function Row({ a, recommended, forModel, stop, now, onConnect, onRename, busy }: { a: Account; recommended: boolean; forModel: string | null; stop: number; now: number; onConnect: () => void; onRename: (label: string) => void; busy: boolean }): JSX.Element {
  const weekly = effective(a.usage.sevenDay);
  const ended = a.connected && a.login.state === 'ended';
  const state = !a.connected ? <span className="pill off">not connected</span>
    : ended ? <span className="pill bad">login ended</span>
    : weekly >= 100 ? <span className="pill bad">weekly limit reached</span>
    : effective(a.usage.fiveHour) >= 100 ? <span className="pill bad">5-hour limit reached</span>
    : weekly >= stop ? <span className="pill warn">near the weekly limit</span>
    : <span className="pill acc">{a.login.state === 'ok' ? 'connected · verified' : 'connected'}</span>;
  const tier = a.login.tier ? a.login.tier.replace(/_/g, ' ') : a.plan;
  // A usage report was read and gives no 5-hour figure: that is what Claude Code says for this account, not a reading that is missing.
  const reported = a.reportAt !== null;
  return (
    <div className="acct" data-account={a.id}>
      <div>
        <div className="row"><span className="name">{a.label}</span>
          <button className="note" title="Rename" onClick={() => { const l = prompt('Label for this account', a.label); if (l && l.trim() && l.trim() !== a.label) onRename(l.trim()); }}>rename</button></div>
        <div className="row" style={{ marginTop: 5 }}>{state}
          {recommended && !ended && <span className="pill ok">recommended next</span>}
          {forModel && !ended && <span className="pill ok">next for {forModel}</span>}
          {tier && <span className="pill">{tier}</span>}
          {a.inUse > 0 && <span className="pill acc">in use: {a.inUse}</span>}
          {a.connected && !a.shared && <span className="pill warn" title="This folder has its own history folder, so a session is copied to it when it moves here.">history not shared</span>}
        </div>
        <LoginLine a={a} now={now} />
      </div>
      <div className="gauges">
        <Gauge name="7-day, all models" w={a.usage.sevenDay} now={now} stop={stop} none={reported ? 'not in the report' : undefined} />
        {a.models.map((m) => <Gauge key={m.name} name={`7-day, ${m.name}`} w={{ usedPct: m.usedPct, resetsAt: m.resetsAt, passed: m.resetsAt !== null && m.resetsAt <= now }} now={now} stop={stop} />)}
      </div>
      <Gauge name="5-hour" w={a.usage.fiveHour} now={now} stop={100} none={reported ? 'not reported' : undefined} />
      <div style={{ textAlign: 'right' }}>
        <button className={`tbtn ${a.connected && !ended ? '' : 'pri'}`} disabled={busy} onClick={onConnect}>{!a.connected ? 'Connect' : ended ? 'Log in again' : 'Open login terminal'}</button>
        <div className="note" style={{ marginTop: 4 }}>{a.connected ? `usage read ${ago(Math.max(a.usage.readAt ?? 0, a.reportAt ?? 0) || null, now)}` : ''}</div>
      </div>
    </div>
  );
}

/** A Core started before the account check answers without it: the page then says "not asked yet" instead of failing. */
const whole = (a: Account): Account => ({ ...a, login: (a as Partial<Account>).login ?? { state: 'unknown', checkedAt: null, expiresAt: null, tier: null, error: null }, models: (a as Partial<Account>).models ?? [], reportAt: (a as Partial<Account>).reportAt ?? null });

export function AccountsPage({ data, error, reload }: { data: Accounts | null; error: string | null; reload: () => void }): JSX.Element {
  const now = useRealNow(5000);
  const [conn, setConn] = useState<SessionRec | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [closeMsg, setCloseMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  // A login terminal that was left open (another page, a reload, a lock) is taken up again, so it can be used or closed.
  useEffect(() => { api.sessions().then((r) => { const open = r.sessions.find((s) => s.kind === 'connect' && s.state === 'running'); if (open) setConn((c) => c ?? open); }, () => { /* the list shows by itself */ }); }, []);
  // The login terminal opens under the list: it is brought into view at once (no animation), so a click on Connect is seen to do something.
  const termCard = useRef<HTMLDivElement>(null);
  const connId = conn?.id ?? null;
  useEffect(() => { if (connId) termCard.current?.scrollIntoView({ block: 'start', behavior: 'auto' }); }, [connId]);
  const fail = (e: unknown): void => { setMsg(e instanceof ApiError ? e.message : 'That did not work.'); };
  const connect = (id: string): void => {
    setBusy(true); setMsg(null);
    api.connect(id).then(setConn, fail).finally(() => { setBusy(false); });
  };
  const check = (): void => { setChecking(true); setMsg(null); api.checkAccounts().then(() => { reload(); }, fail).finally(() => { setChecking(false); }); };
  const close = (): void => {
    if (!conn) return;
    setCloseMsg(null);
    // A stop that did not reach the Core leaves the terminal running: its card stays, so it can be closed again. A session the Core no longer knows is gone.
    api.action(conn.id, 'stop').then(() => { setConn(null); setCloseMsg(null); }, (e: unknown) => {
      if (e instanceof ApiError && e.status === 404) { setConn(null); return; }
      setCloseMsg(`The login terminal was not closed: ${e instanceof ApiError ? e.message : 'the Core did not answer'}. It may still be running.`);
    }).finally(() => { reload(); });
  };
  return (
    <>
      <h1>Accounts</h1>
      <p className="sub">The company's five Claude accounts on this PC. Each is connected once; after that a session starts or continues on any of them with one click. The application recommends the account with the most room this week. A person makes every switch.</p>
      {(error || msg) && <p className="err" role="alert">{msg ?? error}</p>}
      <div className="card">
        <div className="hd"><h2>Logins and usage</h2><span className="sp" />
          <span className="note">Claude Code is asked about each connected account every {Math.round((data?.checkEveryMs ?? 900_000) / 60_000)} minutes</span>
          <button className="tbtn" disabled={checking || !data} onClick={check}>{checking ? 'Asking Claude Code…' : 'Check now'}</button></div>
        {(data?.accounts ?? []).map((a) => (
          <Row key={a.id} a={whole(a)} now={now} stop={data?.weeklyStop ?? 90} recommended={data?.recommended === a.id} busy={busy || conn !== null}
            forModel={data?.recommendedFor && data.recommendedFor.account === a.id && data.recommendedFor.account !== data.recommended ? data.recommendedFor.model : null}
            onConnect={() => { connect(a.id); }} onRename={(label) => { api.setLabel(a.id, label).then(reload, fail); }} />
        ))}
        {!data && !error && <div className="bd note">Loading…</div>}
      </div>
      {conn && (
        <div className="card" ref={termCard} style={{ marginTop: 16 }}>
          <div className="hd"><h2>{conn.title}</h2><span className="sp" /><button className="tbtn" onClick={close}>Close terminal</button></div>
          {closeMsg && <div className="bd err" role="alert">{closeMsg}</div>}
          <div className="bd note">This is Claude Code itself, started in this account's own folder. Log in once: choose the subscription login, open the link it prints in your browser, and paste the code back here. When it greets you, type <span className="mono">/exit</span> or press Close.</div>
          <div style={{ height: 'min(56dvh, 520px)', display: 'grid' }}><Term id={conn.id} onExit={() => { reload(); }} /></div>
        </div>
      )}
      <p className="note" style={{ marginTop: 16 }}>The login and the usage figures are what Claude Code itself reports for each account (its login status and its own usage report, which sends nothing to a model and uses none of the account's allowance), and what it tells a session or a chat while it runs; the newest counts, and its age is shown. "Not reported" means Claude Code's report gives no such figure for this account (seen for the 5-hour window on a Max plan that was in use): it is not a figure of zero. A model can have its own weekly limit: a chat on that model is given the account with the most room for it. A figure from a window that has since reset counts as 0 %. The mail address of an account is never read by this application.</p>
    </>
  );
}
