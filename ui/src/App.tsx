import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, effective, getToken, onLocked, type Accounts, type Estate, type Me } from './api';
import { clock, curfewIn } from './format';
import { useHash, useNow, usePoll } from './hooks';
import { AccountsPage } from './pages/AccountsPage';
import { ChatPage } from './pages/ChatPage';
import { KnowledgePage } from './pages/KnowledgePage';
import { EstatePage } from './pages/EstatePage';
import { AccessPage } from './pages/AccessPage';
import { PlannedPage } from './pages/PlannedPage';
import { ReferencePage } from './pages/ReferencePage';
import { SeatsPage } from './pages/SeatsPage';
import { SettingsPage } from './pages/SettingsPage';
import { SitesPage } from './pages/SitesPage';
import { TimelinePage } from './pages/TimelinePage';
import { TradingPage } from './pages/TradingPage';
import { WorkbenchPage } from './pages/WorkbenchPage';

interface PageDef { id: string; label: string; icon: string; iteration?: number; plan?: string }

// Every page of the design is on the rail. A page that is not built yet says in which iteration it
// arrives, so the frame never pretends to show something it does not have.
const PAGES: (PageDef | 'sep')[] = [
  { id: 'estate', label: 'Estate', icon: 'M8 1.5 14 5v6l-6 3.5L2 11V5z M2 5l6 3.5L14 5 M8 8.5v6' },
  { id: 'sites', label: 'Sites', icon: 'M2.5 3h11v4h-11z M2.5 9h11v4h-11z M5 5h.2 M5 11h.2' },
  { id: 'seats', label: 'Seats', icon: 'M8 7.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z M3 14c0-3 2.2-4.5 5-4.5s5 1.5 5 4.5' },
  { id: 'trading', label: 'Trading', icon: 'M2 12l3.5-4 3 2.5L14 4 M10.5 4H14v3.5' },
  { id: 'reference', label: 'Reference', icon: 'M3 2.5h10v11H3z M5.5 5.5h5 M5.5 8h5 M5.5 10.5h3' },
  { id: 'timeline', label: 'Timeline', icon: 'M2 8h12 M5 5v6 M9 3v10 M12 6v4' },
  { id: 'incidents', label: 'Incidents', icon: 'M8 2 14.5 13.5h-13z M8 6.5v3.2 M8 11.6v.2', iteration: 6, plan: 'The Watcher: fixed rules over the live model, incidents and a first AI diagnosis.' },
  { id: 'ask', label: 'Ask', icon: 'M2.5 3h11v8h-6l-3 2.5V11h-2z' },
  'sep',
  { id: 'code', label: 'Workbench', icon: 'M2 3h12v10H2z M4.5 6.5l2 1.8-2 1.8 M8.5 10.5h3' },
  { id: 'workbench', label: 'Terminal', icon: 'M1.5 3h13v10h-13z M4 6l2.5 2L4 10 M8 10.5h4' },
  { id: 'development', label: 'Development', icon: 'M5 4 1.5 8 5 12 M11 4l3.5 4L11 12 M9 3 7 13', iteration: 6, plan: 'Pull requests, the build matrix, pending migrations and the record browser.' },
  { id: 'accounts', label: 'Accounts', icon: 'M2 12.5h12 M4 12.5V8 M8 12.5V4 M12 12.5V6.5' },
  'sep',
  { id: 'knowledge', label: 'Knowledge', icon: 'M3 2.5h7l3 3v8H3z M10 2.5v3h3 M5.5 8h5 M5.5 10.5h5' },
  { id: 'access', label: 'Access log', icon: 'M3 3h10v10H3z M5.5 6h5 M5.5 8.5h5 M5.5 11h3' },
  { id: 'settings', label: 'Settings', icon: 'M8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z M8 1.5v2 M8 12.5v2 M1.5 8h2 M12.5 8h2 M3.4 3.4l1.4 1.4 M11.2 11.2l1.4 1.4 M3.4 12.6l1.4-1.4 M11.2 4.8l1.4-1.4' },
];

function Login({ onDone }: { onDone: (me: Me) => void }): JSX.Element {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [noUsers, setNoUsers] = useState(false);
  useEffect(() => { api.hello().then((h) => { setNoUsers(!h.users); }, () => { setError('The Core does not answer.'); }); }, []);
  const submit = (e: React.FormEvent): void => {
    e.preventDefault();
    setBusy(true); setError(null);
    api.login(name.trim(), password).then(onDone, (err: unknown) => { setError(err instanceof ApiError ? err.message : 'Login failed.'); setPassword(''); }).finally(() => { setBusy(false); });
  };
  return (
    <div className="login">
      <form className="card" onSubmit={submit}>
        <div className="brand"><i />MM AI Control Center</div>
        <p className="note" style={{ margin: 0 }}>Read-only control room. This PC only.</p>
        <label>User<input autoFocus autoComplete="username" value={name} onChange={(e) => { setName(e.target.value); }} /></label>
        <label>Password<input type="password" autoComplete="current-password" value={password} onChange={(e) => { setPassword(e.target.value); }} /></label>
        <button type="submit" disabled={busy || !name || !password}>{busy ? 'Checking…' : 'Log in'}</button>
        {error && <div className="err" role="alert">{error}</div>}
        {noUsers && <div className="note">No user exists yet. Create one in a terminal on this PC: <span className="mono">npm run user -- set &lt;name&gt;</span></div>}
      </form>
    </div>
  );
}

function Rail({ page }: { page: string }): JSX.Element {
  const nav = useRef<HTMLElement>(null);
  useEffect(() => { nav.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [page]);
  return (
    <nav className="rail" aria-label="Pages" ref={nav}>
      {PAGES.map((p, i) => p === 'sep' ? <div className="sep" key={`s${i}`} /> : (
        <a key={p.id} href={`#/${p.id}`} aria-current={p.id === page ? 'page' : undefined} className={p.iteration ? 'later' : undefined}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d={p.icon} /></svg><span>{p.label}</span>{p.iteration && <span className="it" title={`Arrives in iteration ${p.iteration}`}>{p.iteration}</span>}
        </a>
      ))}
    </nav>
  );
}

function chipClass(verdict: string): string {
  if (verdict === 'up') return 'up';
  if (verdict === 'degraded' || verdict === 'paused') return 'degraded';
  if (verdict === 'unreachable' || verdict === 'link failed') return 'bad';
  return '';
}

/** "Pause all collection": one press stops every read and closes every link. Resuming asks first. */
function Collection({ estate, reload }: { estate: Estate; reload: () => void }): JSX.Element | null {
  const [busy, setBusy] = useState(false);
  if (estate.source === 'off') return null;
  const set = (paused: boolean): void => {
    if (!paused && estate.source === 'live' && !confirm('Resume reading the estate? The links to the boxes are opened again and collection starts at the set rates.')) return;
    setBusy(true);
    api.setPaused(paused).then(reload, reload).finally(() => { setBusy(false); });
  };
  const sent = Object.values(estate.lastMinute).reduce((a, x) => a + x.sent, 0);
  return estate.paused
    ? <>{estate.fault ? <span className="chip bad" role="alert" title={estate.fault}><b />database fault</span> : !estate.pauseSaved ? <span className="chip bad" role="alert" title="The pause could not be written to the database. After a restart of the Core, collection would start again."><b />pause not saved</span> : null}<span className="chip degraded" role="status" title={estate.fault ?? undefined}><b />PAUSED{estate.pausedBy ? ` by ${estate.pausedBy}` : ''}</span><button className="tbtn pri" disabled={busy} onClick={() => { set(false); }}>Resume</button></>
    : <><span className="chip lg" style={{ color: 'var(--mut)' }} title="Reads sent to the estate in the last full minute">{estate.source === 'replay' ? 'fixture' : 'reading'} · {sent}/min</span><button className="tbtn danger" disabled={busy} title="Stop every read and close every link, at once" onClick={() => { set(true); }}>Pause all collection</button></>;
}

function TopBar({ me, estate, accounts, onLock, reloadEstate }: { me: Me; estate: Estate | null; accounts: Accounts | null; onLock: () => void; reloadEstate: () => void }): JSX.Element {
  const now = useNow();
  const rec = accounts?.accounts.find((a) => a.id === accounts.recommended);
  return (
    <header className="top">
      <div className="brand"><i /><span>MM AI Control<span className="lg"> Center</span></span></div>
      {(estate?.sites ?? []).map((s) => (
        <a key={s.site} href={`#/sites/${s.site}`} className={`chip ${s.site} ${chipClass(s.verdict)}`} style={{ textDecoration: 'none' }} title={s.link.phase === 'up' ? s.host ?? '' : s.link.detail}><b />{s.site.toUpperCase()} · {s.verdict}</a>
      ))}
      <span className="clk lg">Israel <span>{clock(now, 'Asia/Jerusalem')}</span> · UTC <span>{clock(now, 'UTC')}</span><span className="xl"> · Chicago <span>{clock(now, 'America/Chicago')}</span> · New York <span>{clock(now, 'America/New_York')}</span></span></span>
      <span className="clk xl" title="The New York quoter curfew is 22:49 Israel time (record QUOTECURFEW-0917). This is a clock, not a reading from the estate.">NY curfew in <span>{curfewIn(now)}</span></span>
      <span className="sp" />
      <span className="right">
        {estate && <Collection estate={estate} reload={reloadEstate} />}
        {rec && <a href="#/accounts" className="chip lg" style={{ textDecoration: 'none', color: 'var(--mut)' }} title="The account with the most room this week">Next: {rec.label} · {Math.round(effective(rec.usage.sevenDay))} %</a>}
        <span className="clk">{me.user}</span>
        <button className="tbtn" onClick={onLock}>Lock</button>
      </span>
    </header>
  );
}

export function App(): JSX.Element {
  const [me, setMe] = useState<Me | null>(null);
  const [checked, setChecked] = useState(false);
  const hash = useHash();
  const parts = hash.split('/');
  const page = parts[0] || 'estate';

  useEffect(() => {
    if (!getToken()) { setChecked(true); return; }
    api.me().then(setMe, () => { /* the token ended: the login page shows */ }).finally(() => { setChecked(true); });
  }, []);
  useEffect(() => onLocked(() => { setMe(null); }), []);

  // Activity keeps the login alive; polling does not. Sent at most once a minute.
  useEffect(() => {
    if (!me) return;
    let last = Date.now();
    const on = (): void => { if (Date.now() - last > 60_000) { last = Date.now(); api.activity().catch(() => { /* a lock shows by itself */ }); } };
    // Capture phase: the terminal stops key events from bubbling, and typing there is activity too.
    addEventListener('pointerdown', on, true); addEventListener('keydown', on, true);
    return () => { removeEventListener('pointerdown', on, true); removeEventListener('keydown', on, true); };
  }, [me]);

  const loggedIn = me !== null;
  const estate = usePoll(api.estate, 2000, loggedIn);
  const accounts = usePoll(api.accounts, 8000, loggedIn);
  usePoll(api.me, 30_000, loggedIn);
  const lock = useCallback(() => { void api.logout().catch(() => { /* the login ends on this page whatever the Core says */ }).finally(() => { setMe(null); }); }, []);

  if (!checked) return <div className="login" />;
  if (!me) return <Login onDone={setMe} />;

  const def = PAGES.find((p): p is PageDef => p !== 'sep' && p.id === page);
  // On a phone the rail is a scrolling bar: keep the current page's entry in view.
  // (Declared before the early returns above would break the hook order, so it lives in Rail.)
  return (
    <div className="app">
      <TopBar me={me} estate={estate.data} accounts={accounts.data} onLock={lock} reloadEstate={estate.reload} />
      <Rail page={page} />
      {page === 'workbench' ? <main className="flush"><WorkbenchPage accounts={accounts.data} reloadAccounts={accounts.reload} selected={hash.split('/')[1] ?? null} /></main>
        : page === 'accounts' ? <main><AccountsPage data={accounts.data} error={accounts.error} reload={accounts.reload} /></main>
        : page === 'estate' ? <main><EstatePage estate={estate.data} error={estate.error} /></main>
        : page === 'sites' ? <main><SitesPage estate={estate.data} selected={parts[1] ?? null} /></main>
        : page === 'seats' ? <main><SeatsPage estate={estate.data} /></main>
        : page === 'trading' ? <main><TradingPage estate={estate.data} parts={parts.slice(1)} /></main>
        : page === 'reference' ? <main><ReferencePage estate={estate.data} parts={parts.slice(1)} /></main>
        : page === 'timeline' ? <main><TimelinePage estate={estate.data} /></main>
        : page === 'access' ? <main><AccessPage estate={estate.data} /></main>
        : page === 'settings' ? <main><SettingsPage /></main>
        : page === 'ask' ? <main className="flush"><ChatPage key="trading" mode="trading" accounts={accounts.data} selected={parts[1] ?? null} /></main>
        : page === 'code' ? <main className="flush"><ChatPage key="dev" mode="dev" accounts={accounts.data} selected={parts[1] ?? null} /></main>
        : page === 'knowledge' ? <main><KnowledgePage parts={parts.slice(1)} /></main>
        : <main><PlannedPage label={def?.label ?? 'Not a page'} iteration={def?.iteration ?? null} plan={def?.plan ?? 'There is no page with this name.'} /></main>}
    </div>
  );
}
