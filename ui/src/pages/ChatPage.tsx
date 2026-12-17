import { useEffect, useMemo, useState } from 'react';
import { ApiError, api, type Accounts, type ChatHit, type ChatMode } from '../api';
import { Markdown } from '../Markdown';
import { ChatWindow } from '../Chat';
import { ago, pct } from '../format';
import { useRealNow, usePoll } from '../hooks';

/** What the trading chats remember between chats: Claude Code's own memory files for the desk folder, shown as text. A person can remove one. */
function MemoryPane({ back }: { back: () => void }): JSX.Element {
  const r = usePoll(api.deskMemory, 15_000, true, '', false);
  const [msg, setMsg] = useState<string | null>(null);
  const items = r.data?.items ?? [];
  return (
    <section className="pane chatpane memorypane">
      <div className="bar2"><button className="tbtn backbtn" onClick={back}>‹ Chats</button><strong className="ctitle">What the desk chats remember</strong></div>
      <div className="transcript"><div className="col">
        <p className="sub">Claude Code keeps notes between chats in files on this PC, shared by the five accounts. A desk chat reads them when it starts. They are shown here as they are; remove one that is wrong and the chats stop using it.</p>
        {msg && <div className="err" role="alert">{msg}</div>}
        {r.error && <div className="err" role="alert">{r.error}</div>}
        {r.data && items.length === 0 && <div className="cnote info">Nothing is remembered yet.</div>}
        {items.map((m) => (
          <section className="card" key={m.name}>
            <div className="hd"><h2>{m.name}</h2><span className="sp" /><span className="note">changed {new Date(m.at).toISOString().slice(0, 16).replace('T', ' ')} UTC</span>
              <button className="tbtn danger" onClick={() => { if (confirm(`Remove ${m.name}? The chats will no longer remember it.`)) api.deskMemoryForget(m.name).then(() => { r.reload(); }, (e: unknown) => { setMsg(e instanceof ApiError ? e.message : 'That did not work.'); }); }}>Remove</button></div>
            <div className="bd"><Markdown text={m.text} desk /></div>
          </section>
        ))}
      </div></div>
    </section>
  );
}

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
  const [find, setFind] = useState('');
  const [hits, setHits] = useState<ChatHit[] | null>(null);
  const [findError, setFindError] = useState<string | null>(null);
  // Words typed into the search look through every chat of this kind, in the Core, a moment after the typing stops.
  useEffect(() => {
    const q = find.trim();
    setFindError(null);
    if (q.length < 2) { setHits(null); return; }
    let live = true;
    // A search that failed is not a search that found nothing: the list of chats stays and the error is said.
    const t = setTimeout(() => { api.chatSearch(q, mode).then((x) => { if (live) { setHits(x.hits); setFindError(null); } }, (e: unknown) => { if (live) { setHits(null); setFindError(`The search did not work: ${e instanceof ApiError ? e.message : 'the Core did not answer'}`); } }); }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [find, mode]);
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
    <div className={`wb chats ${open || (mode === 'trading' && selected === 'memory') ? 'picked' : ''}`}>
      <aside className="list">
        <div className="top2">
          <div className="row"><h2>{mode === 'trading' ? 'Desk chats' : 'Development chats'}</h2><span className="sp" /><span className="note">{data ? `${data.running} of ${data.cap} running` : ''}</span></div>
          <form onSubmit={create}>
            {mode === 'dev' && <select aria-label="Repository" value={repo} onChange={(e) => { setRepo(e.target.value); }}>{(data?.repos ?? ['MmAiControl']).map((r) => <option key={r}>{r}</option>)}</select>}
            <div className="row two">
              <select aria-label="Model for the new chat" value={model || data?.defaultModel || 'fable'} onChange={(e) => { setModel(e.target.value); }}>{(data?.models ?? ['fable']).map((m) => <option key={m} value={m}>{m}</option>)}</select>
              <select aria-label="Account for the new chat" value={account} onChange={(e) => { setAccount(e.target.value); }}>
                <option value="auto">Automatic account</option>
                {connected.map((a) => <option key={a.id} value={a.id}>{a.label} · {pct(a.usage.sevenDay)}</option>)}
              </select>
            </div>
            <input aria-label="Title" placeholder="Title (optional)" maxLength={80} value={title} onChange={(e) => { setTitle(e.target.value); }} />
            <button className="tbtn pri" type="submit" disabled={busy}>{busy ? 'Creating…' : 'New chat'}</button>
          </form>
          {accounts !== null && connected.length === 0 && <p className="note" style={{ margin: 0 }}>No account is connected yet. Connect one on the <a href="#/accounts" style={{ color: 'var(--accent)' }}>Accounts</a> page; a chat needs it to answer.</p>}
          {msg && <div className="err" role="alert">{msg}</div>}
          <input aria-label="Search the chats" placeholder="Search in these chats…" maxLength={60} value={find} onChange={(e) => { setFind(e.target.value); }} />
          {mode === 'trading' && <a className="note" href="#/ask/memory" style={{ color: 'var(--accent)' }}>What the desk chats remember</a>}
        </div>
        {findError && <div className="err" role="alert" style={{ padding: 12 }}>{findError}</div>}
        {hits !== null && (hits.length === 0 ? <div className="empty">No chat holds these words.</div> : hits.map((h) => (
          <button key={`h${h.id}`} className="sess hit" onClick={() => { pick(h.id); }}>
            <span className="t">{h.title}</span>
            {h.snippet && <span className="note snip">{h.by}: {h.snippet}</span>}
            <span className="note">active {ago(Date.parse(h.lastActiveAt), now)}</span>
          </button>
        )))}
        {data === null && listError ? <div className="err" role="alert" style={{ padding: 12 }}>The list of chats could not be read: {listError}</div> : chats.length === 0 ? <div className="empty">{data === null ? 'Loading…' : 'No chat yet.'}</div> : null}
        {hits === null && chats.map((c) => (
          <button key={c.id} className="sess" aria-current={c.id === open} onClick={() => { pick(c.id); }}>
            <span className="t">{c.title}</span>
            <span className="row" style={{ gap: 8 }}>
              <span className={`pill ${c.state === 'working' ? 'ok' : c.state === 'asking' ? 'warn' : c.state === 'ready' ? 'acc' : 'off'}`}>{c.state === 'asking' ? 'waiting for you' : c.state === 'idle' ? 'asleep' : c.state}</span>
              {c.repo && <span className="pill">{c.repo}</span>}<span className="pill">{c.model}</span><span className="pill acc">{c.accountLabel}{c.auto ? ' · auto' : ''}</span>
            </span>
            <span className="note">active {ago(Date.parse(c.lastActiveAt), now)}</span>
          </button>
        ))}
      </aside>
      {mode === 'trading' && selected === 'memory' ? <MemoryPane back={() => { pick(null); }} /> : open ? <ChatWindow key={open} id={open} accounts={accounts} onGone={() => { reload(); pick(null); }} back={() => { pick(null); }} /> : (
        <div className="empty pane"><div>
          <h1>{mode === 'trading' ? 'Ask' : 'Workbench'}</h1>
          <p>{mode === 'trading' ? 'Claude Code for the desk: live questions about the estate, with every step shown.' : 'Claude Code for development: the same window as the editor, in the repository you choose.'}<br />Start a chat or pick one from the list.</p>
          <button className="tbtn pri" disabled={busy} onClick={() => { create(); }}>New chat</button>
        </div></div>
      )}
    </div>
  );
}
