import { useMemo, useState } from 'react';
import { ApiError, api, effective, type Accounts, type ChatMode } from '../api';
import { ChatWindow } from '../Chat';
import { ago } from '../format';
import { useRealNow, usePoll } from '../hooks';

/** The chats of one kind (trading questions, or development) and the one that is open. */
export function ChatPage({ mode, accounts, selected }: { mode: ChatMode; accounts: Accounts | null; selected: string | null }): JSX.Element {
  const base = mode === 'trading' ? 'ask' : 'code';
  const now = useRealNow(5000);
  const { data, reload, error: listError } = usePoll(api.chats, 3000, true, '', false);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [repo, setRepo] = useState('MmAiControl');
  const [model, setModel] = useState('');
  const [account, setAccount] = useState('auto');
  const [title, setTitle] = useState('');
  const chats = useMemo(() => (data?.chats ?? []).filter((c) => c.mode === mode), [data, mode]);
  const connected = (accounts?.accounts ?? []).filter((a) => a.connected);
  const pick = (id: string | null): void => { location.hash = id ? `#/${base}/${id}` : `#/${base}`; };
  const create = (e?: React.FormEvent): void => {
    e?.preventDefault();
    setBusy(true); setMsg(null);
    api.chatNew({ mode, ...(mode === 'dev' ? { repo } : {}), ...(title.trim() ? { title: title.trim() } : {}), ...(model ? { model } : {}), account })
      .then((c) => { setTitle(''); reload(); pick(c.id); }, (err: unknown) => { setMsg(err instanceof ApiError ? err.message : 'The chat was not created.'); })
      .finally(() => { setBusy(false); });
  };
  const open = selected && chats.some((c) => c.id === selected) ? selected : null;
  return (
    <div className={`wb chats ${open ? 'picked' : ''}`}>
      <aside className="list">
        <div className="top2">
          <div className="row"><h2>{mode === 'trading' ? 'Desk chats' : 'Development chats'}</h2><span className="sp" /><span className="note">{data ? `${data.running} of ${data.cap} running` : ''}</span></div>
          <form onSubmit={create}>
            {mode === 'dev' && <select aria-label="Repository" value={repo} onChange={(e) => { setRepo(e.target.value); }}>{(data?.repos ?? ['MmAiControl']).map((r) => <option key={r}>{r}</option>)}</select>}
            <div className="row two">
              <select aria-label="Model for the new chat" value={model || data?.defaultModel || 'fable'} onChange={(e) => { setModel(e.target.value); }}>{(data?.models ?? ['fable']).map((m) => <option key={m} value={m}>{m}</option>)}</select>
              <select aria-label="Account for the new chat" value={account} onChange={(e) => { setAccount(e.target.value); }}>
                <option value="auto">Automatic account</option>
                {connected.map((a) => <option key={a.id} value={a.id}>{a.label} · {Math.round(effective(a.usage.sevenDay))} %</option>)}
              </select>
            </div>
            <input aria-label="Title" placeholder="Title (optional)" maxLength={80} value={title} onChange={(e) => { setTitle(e.target.value); }} />
            <button className="tbtn pri" type="submit" disabled={busy}>{busy ? 'Creating…' : 'New chat'}</button>
          </form>
          {accounts !== null && connected.length === 0 && <p className="note" style={{ margin: 0 }}>No account is connected yet. Connect one on the <a href="#/accounts" style={{ color: 'var(--accent)' }}>Accounts</a> page; a chat needs it to answer.</p>}
          {msg && <div className="err" role="alert">{msg}</div>}
        </div>
        {data === null && listError ? <div className="err" role="alert" style={{ padding: 12 }}>The list of chats could not be read: {listError}</div> : chats.length === 0 ? <div className="empty">{data === null ? 'Loading…' : 'No chat yet.'}</div> : null}
        {chats.map((c) => (
          <button key={c.id} className="sess" aria-current={c.id === open} onClick={() => { pick(c.id); }}>
            <span className="t">{c.title}</span>
            <span className="row" style={{ gap: 5 }}>
              <span className={`pill ${c.state === 'working' ? 'ok' : c.state === 'asking' ? 'warn' : c.state === 'ready' ? 'acc' : 'off'}`}>{c.state === 'asking' ? 'waiting for you' : c.state === 'idle' ? 'asleep' : c.state}</span>
              {c.repo && <span className="pill">{c.repo}</span>}<span className="pill">{c.model}</span><span className="pill acc">{c.accountLabel}{c.auto ? ' · auto' : ''}</span>
            </span>
            <span className="note">active {ago(Date.parse(c.lastActiveAt), now)}</span>
          </button>
        ))}
      </aside>
      {open ? <ChatWindow key={open} id={open} accounts={accounts} onGone={() => { reload(); pick(null); }} back={() => { pick(null); }} /> : (
        <div className="empty pane"><div>
          <h1>{mode === 'trading' ? 'Ask' : 'Workbench'}</h1>
          <p>{mode === 'trading' ? 'Claude Code for the desk: live questions about the estate, with every step shown.' : 'Claude Code for development: the same window as the editor, in the repository you choose.'}<br />Start a chat or pick one from the list.</p>
          <button className="tbtn pri" disabled={busy} onClick={() => { create(); }}>New chat</button>
        </div></div>
      )}
    </div>
  );
}
