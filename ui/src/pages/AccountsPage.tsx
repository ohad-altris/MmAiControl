import { useEffect, useState } from 'react';
import { ApiError, api, effective, type Account, type Accounts, type SessionRec, type UsageWindow } from '../api';
import { ago, pct, until } from '../format';
import { useRealNow } from '../hooks';
import { Term } from '../Term';

export function Gauge({ name, w, now, stop }: { name: string; w: UsageWindow; now: number; stop: number }): JSX.Element {
  const v = effective(w);
  const cls = w.usedPct === null ? 'none' : v >= 100 ? 'bad' : v >= stop ? 'warn' : '';
  return (
    <div className="gauge">
      <div className="lab"><span>{name} <b>{pct(w)}</b></span><span>{w.usedPct === null ? '' : until(w.resetsAt, now)}</span></div>
      <div className={`bar ${cls}`} role="meter" aria-label={`${name} usage`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v)}><i style={{ width: `${w.usedPct === null ? 0 : Math.max(2, v)}%` }} /></div>
    </div>
  );
}

function Row({ a, recommended, stop, now, onConnect, onRename, busy }: { a: Account; recommended: boolean; stop: number; now: number; onConnect: () => void; onRename: (label: string) => void; busy: boolean }): JSX.Element {
  const weekly = effective(a.usage.sevenDay);
  const state = !a.connected ? <span className="pill off">not connected</span>
    : weekly >= 100 ? <span className="pill bad">weekly limit reached</span>
    : effective(a.usage.fiveHour) >= 100 ? <span className="pill bad">5-hour limit reached</span>
    : recommended ? <span className="pill ok">recommended next</span>
    : weekly >= stop ? <span className="pill warn">near the weekly limit</span>
    : <span className="pill acc">connected</span>;
  return (
    <div className="acct" data-account={a.id}>
      <div>
        <div className="row"><span className="name">{a.label}</span>
          <button className="note" title="Rename" onClick={() => { const l = prompt('Label for this account', a.label); if (l && l.trim() && l.trim() !== a.label) onRename(l.trim()); }}>rename</button></div>
        <div className="row" style={{ marginTop: 5 }}>{state}
          {a.plan && <span className="pill">{a.plan}</span>}
          {a.inUse > 0 && <span className="pill acc">in use: {a.inUse}</span>}
          {a.connected && !a.shared && <span className="pill warn" title="This folder has its own history folder, so a session is copied to it when it moves here.">history not shared</span>}
        </div>
      </div>
      <Gauge name="7-day" w={a.usage.sevenDay} now={now} stop={stop} />
      <Gauge name="5-hour" w={a.usage.fiveHour} now={now} stop={100} />
      <div style={{ textAlign: 'right' }}>
        <button className={`tbtn ${a.connected ? '' : 'pri'}`} disabled={busy} onClick={onConnect}>{a.connected ? 'Open login terminal' : 'Connect'}</button>
        <div className="note" style={{ marginTop: 4 }}>{a.connected ? `usage read ${ago(a.usage.readAt, now)}` : ''}</div>
      </div>
    </div>
  );
}

export function AccountsPage({ data, error, reload }: { data: Accounts | null; error: string | null; reload: () => void }): JSX.Element {
  const now = useRealNow(5000);
  const [conn, setConn] = useState<SessionRec | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A login terminal that was left open (another page, a reload, a lock) is taken up again, so it can be used or closed.
  useEffect(() => { api.sessions().then((r) => { const open = r.sessions.find((s) => s.kind === 'connect' && s.state === 'running'); if (open) setConn((c) => c ?? open); }, () => { /* the list shows by itself */ }); }, []);
  const fail = (e: unknown): void => { setMsg(e instanceof ApiError ? e.message : 'That did not work.'); };
  const connect = (id: string): void => {
    setBusy(true); setMsg(null);
    api.connect(id).then(setConn, fail).finally(() => { setBusy(false); });
  };
  const close = (): void => {
    if (conn) api.action(conn.id, 'stop').catch(() => { /* already ended */ }).finally(() => { setConn(null); reload(); });
  };
  return (
    <>
      <h1>Accounts</h1>
      <p className="sub">The company's five Claude accounts on this PC. Each is connected once; after that a session starts or continues on any of them with one click. The application recommends the account with the most room this week. A person makes every switch.</p>
      {(error || msg) && <p className="err" role="alert">{msg ?? error}</p>}
      <div className="card">
        {(data?.accounts ?? []).map((a) => (
          <Row key={a.id} a={a} now={now} stop={data?.weeklyStop ?? 90} recommended={data?.recommended === a.id} busy={busy || conn !== null}
            onConnect={() => { connect(a.id); }} onRename={(label) => { api.setLabel(a.id, label).then(reload, fail); }} />
        ))}
        {!data && <div className="bd note">Loading…</div>}
      </div>
      {conn && (
        <div className="card" style={{ marginTop: 16 }}>
          <div className="hd"><h2>{conn.title}</h2><span className="sp" /><button className="tbtn" onClick={close}>Close terminal</button></div>
          <div className="bd note">This is Claude Code itself, started in this account's own folder. Log in once: choose the subscription login, open the link it prints in your browser, and paste the code back here. When it greets you, type <span className="mono">/exit</span> or press Close.</div>
          <div style={{ height: 'min(56dvh, 520px)', display: 'grid' }}><Term id={conn.id} onExit={() => { reload(); }} /></div>
        </div>
      )}
      <p className="note" style={{ marginTop: 16 }}>A usage figure appears after an account's first answer in a session started here, and shows its age. A figure from a window that has since reset counts as 0 %. The date a login ends is not shown: Claude Code does not expose it in a form this page can read.</p>
    </>
  );
}
