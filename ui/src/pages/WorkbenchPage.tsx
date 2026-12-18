import { useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api, effective, type Account, type Accounts, type SessionRec } from '../api';
import { ago, pct } from '../format';
import { useRealNow, usePoll } from '../hooks';
import { DrawerButton, DrawerPin, useDrawer } from '../Chat';
import { Term } from '../Term';
import { Gauge } from './AccountsPage';

/** Connected accounts other than `current` that have room, most room first. */
function roomy(accounts: Accounts | null, current: string): Account[] {
  if (!accounts) return [];
  return accounts.accounts
    .filter((a) => a.connected && a.id !== current && effective(a.usage.sevenDay) < accounts.weeklyStop && effective(a.usage.fiveHour) < 100)
    .sort((a, b) => effective(a.usage.sevenDay) - effective(b.usage.sevenDay) || a.id.localeCompare(b.id));
}

function NewSession({ accounts, repos, disabled, onStarted, onError }: { accounts: Accounts | null; repos: string[]; disabled: boolean; onStarted: (s: SessionRec) => void; onError: (m: string) => void }): JSX.Element {
  const connected = (accounts?.accounts ?? []).filter((a) => a.connected);
  const [repo, setRepo] = useState('MmAiControl');
  const [account, setAccount] = useState<string>('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [remote, setRemote] = useState(true);
  const chosen = account || accounts?.recommended || connected[0]?.id || '';
  const submit = (e: React.FormEvent): void => {
    e.preventDefault();
    setBusy(true);
    api.start(repo, chosen, title, remote).then((s) => { setTitle(''); onStarted(s); }, (err: unknown) => { onError(err instanceof ApiError ? err.message : 'The session did not start.'); }).finally(() => { setBusy(false); });
  };
  if (connected.length === 0) return <p className="note" style={{ margin: 0 }}>No account is connected yet. Connect one on the <a href="#/accounts" style={{ color: 'var(--accent)' }}>Accounts</a> page first.</p>;
  return (
    <form onSubmit={submit}>
      <select aria-label="Repository" value={repo} onChange={(e) => { setRepo(e.target.value); }}>{repos.map((r) => <option key={r}>{r}</option>)}</select>
      <select aria-label="Account" value={chosen} onChange={(e) => { setAccount(e.target.value); }}>
        {connected.map((a) => <option key={a.id} value={a.id}>{a.label} · 7-day {pct(a.usage.sevenDay)}{a.id === accounts?.recommended ? ' · next' : ''}</option>)}
      </select>
      <input aria-label="Title" placeholder="Title (optional)" maxLength={80} value={title} onChange={(e) => { setTitle(e.target.value); }} />
      <label className="note" title="The session also appears in the Claude app of the same account, so it can be followed and driven from a phone. Claude Code connects outwards for it; nothing is opened on this PC."><input type="checkbox" checked={remote} onChange={(e) => { setRemote(e.target.checked); }} /> Remote Control (phone)</label>
      <button className="tbtn pri" type="submit" disabled={busy || disabled || !chosen}>{disabled ? 'Session limit reached' : busy ? 'Starting…' : 'New session'}</button>
    </form>
  );
}

export function WorkbenchPage({ accounts, reloadAccounts, selected }: { accounts: Accounts | null; reloadAccounts: () => void; selected: string | null }): JSX.Element {
  const now = useRealNow(5000);
  const { data, reload, error: listError } = usePoll(api.sessions, 4000, true, '', false);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState('');
  const work = useMemo(() => (data?.sessions ?? []).filter((s) => s.kind === 'work'), [data]);
  const cur = work.find((s) => s.id === selected) ?? null;
  const label = (id: string): string => accounts?.accounts.find((a) => a.id === id)?.label ?? id;
  const curAccount = cur ? accounts?.accounts.find((a) => a.id === cur.account) ?? null : null;
  const others = cur ? roomy(accounts, cur.account) : [];
  const allOthers = cur ? (accounts?.accounts ?? []).filter((a) => a.connected && a.id !== cur.account) : [];
  const atLimit = curAccount !== null && (effective(curAccount.usage.sevenDay) >= 100 || effective(curAccount.usage.fiveHour) >= 100);
  useEffect(() => { setTarget(''); setMsg(null); }, [selected]);

  const drawer = useDrawer('sessions.pinned', cur !== null);
  /** Once a session exists the form of a new one waits behind a button. */
  const [form, setForm] = useState(false);
  const toggle = useRef(drawer.toggle);
  toggle.current = drawer.toggle;
  // Alt+C opens and closes the list of sessions. The terminal takes every key: a key typed into it is its own.
  useEffect(() => {
    const on = (e: KeyboardEvent): void => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.code !== 'KeyC' || (e.target as HTMLElement | null)?.closest?.('.xterm')) return;
      e.preventDefault(); toggle.current();
    };
    addEventListener('keydown', on);
    return () => { removeEventListener('keydown', on); };
  }, []);
  const pick = (id: string | null): void => { drawer.close(); location.hash = id ? `#/workbench/${id}` : '#/workbench'; };
  const act = (action: string, extra: Record<string, unknown> = {}, then?: (r: unknown) => void): void => {
    if (!cur) return;
    setBusy(true); setMsg(null);
    api.action(cur.id, action, extra).then((r) => { then?.(r); }, (e: unknown) => { setMsg(e instanceof ApiError ? e.message : 'That did not work.'); }).finally(() => { setBusy(false); reload(); reloadAccounts(); });
  };
  const moveTo = (account: string): void => {
    act('continue', { account }, (r) => {
      const res = r as { session: SessionRec; mode: string; history: string };
      if (res.session.id !== cur?.id) pick(res.session.id);
      setMsg(res.mode === 'handover' ? `Started a new session on ${label(account)} that reads the earlier history.` : res.history === 'not found' ? `Nothing had been said in this session yet, so it starts empty on ${label(account)}.` : null);
    });
  };

  return (
    <div className={`wb sessions ${drawer.cls}`}>
      <aside className="list" id="drawerlist" aria-label="Sessions">
        <div className="top2">
          <div className="row"><h2>Sessions</h2><span className="sp" /><span className="note">{data ? `${data.running} of ${data.cap} running` : ''}</span><DrawerPin drawer={drawer} what="terminal" /></div>
          {drawer.focus && cur && !drawer.narrow && <p className="note" style={{ margin: 0 }}>Focus view: the list is not pinned beside the terminal.</p>}
          {work.length > 0 && <button type="button" className="tbtn quiet newtoggle" aria-expanded={form} aria-controls={form ? 'newsession' : undefined} onClick={() => { setForm(!form); }}>{form ? 'Close the form' : '+ New session'}</button>}
          {(work.length === 0 || form) && <div id="newsession"><NewSession accounts={accounts} repos={data?.repos ?? ['MmAiControl']} disabled={data !== null && data.running >= data.cap} onStarted={(s) => { setForm(false); reload(); pick(s.id); }} onError={setMsg} /></div>}
          {msg && !cur && <div className="err" role="alert">{msg}</div>}
        </div>
        {data === null && listError ? <div className="err" role="alert" style={{ padding: 12 }}>The list of sessions could not be read: {listError}</div> : work.length === 0 ? <div className="empty">{data === null ? 'Loading…' : 'No session yet.'}</div> : null}
        {work.map((s) => (
          <button key={s.id} className="sess" aria-current={s.id === selected} onClick={() => { pick(s.id); }}>
            <span className="t">{s.title}</span>
            <span className="sessline">
              <span className={`pill ${s.state === 'running' ? 'ok' : 'off'}`}>{s.state}</span><span className="pill">{s.repo}{s.repo && data?.branches?.[s.repo] ? ` · ${data.branches[s.repo]}` : ''}</span>{s.remote && <span className="pill" title="Started with Remote Control">phone</span>}
              <span className="note">{label(s.account)} · active {ago(Date.parse(s.lastActiveAt), now)}</span>
            </span>
          </button>
        ))}
      </aside>
      {!cur ? <div className="empty pane"><div><h1>Terminal</h1><p>Claude Code itself, in a terminal, under the account you choose. With Remote Control on, the same session is in the Claude app on your phone.<br />Start a session or pick one from the list.</p></div></div> : (
        <section className="pane">
          <div className="bar2">
            <button className="tbtn backbtn" onClick={() => { pick(null); }}>‹ Sessions</button>
            <DrawerButton drawer={drawer} label="Sessions" />
            <strong>{cur.title}</strong>
            <button className="tbtn" aria-label="Rename this session" title="Rename" disabled={busy} onClick={() => { const t = prompt('Title of this session', cur.title); if (t?.trim()) act('rename', { title: t.trim() }); }}>✎</button>
            <span className="pill" title="Repository and the branch it is on">{cur.repo}{cur.repo && data?.branches?.[cur.repo] ? ` · ${data.branches[cur.repo]}` : ''}</span><span className="pill acc">{label(cur.account)}</span>
            {cur.accounts.length > 1 && <span className="note" title="Accounts this session has run under">{cur.accounts.map(label).join(' → ')}</span>}
            {curAccount && <div className="g2"><Gauge name="7-day" w={curAccount.usage.sevenDay} now={now} stop={accounts?.weeklyStop ?? 90} /></div>}
            {curAccount && <div className="g2"><Gauge name="5-hour" w={curAccount.usage.fiveHour} now={now} stop={100} /></div>}
            <span className="sp" />
            {allOthers.length > 0 && (
              <span className="row" style={{ gap: 8 }}>
                <select aria-label="Continue on another account" value={target} onChange={(e) => { setTarget(e.target.value); }}>
                  <option value="">Continue on…</option>
                  {allOthers.map((a) => <option key={a.id} value={a.id}>{a.label} · 7-day {pct(a.usage.sevenDay)}</option>)}
                </select>
                <button className="tbtn pri" disabled={busy || !target} onClick={() => { moveTo(target); }}>Continue</button>
              </span>
            )}
            {cur.state === 'running' ? <button className="tbtn danger" disabled={busy} onClick={() => { act('stop'); }}>Stop</button>
              : <><button className="tbtn pri" disabled={busy} onClick={() => { act('resume'); }}>Resume</button>
                <button className="tbtn" disabled={busy} title="Removes it from this list. Its history file stays." onClick={() => { act('forget', {}, () => { pick(null); }); }}>Forget</button></>}
          </div>
          {(atLimit || msg) ? (
            <div className="banner" role="status">
              {msg && <span className={atLimit ? '' : 'err'}>{msg}</span>}
              {atLimit && <span>{label(cur.account)} has reached its limit.{others.length === 0 ? ' No other connected account has room.' : ' Continue this session on:'}</span>}
              {atLimit && others.map((a) => <button key={a.id} className="tbtn pri" disabled={busy} onClick={() => { moveTo(a.id); }}>{a.label} · 7-day {pct(a.usage.sevenDay)}</button>)}
            </div>
          ) : <div />}
          {cur.state === 'running' ? <Term key={`${cur.id}:${cur.account}`} id={cur.id} onExit={() => { reload(); reloadAccounts(); }} />
            : <div className="empty">Stopped{cur.exitCode !== null ? ` (exit code ${cur.exitCode})` : ''}. Resume reopens the same session with its history.</div>}
        </section>
      )}
    </div>
  );
}
