import { Component, useCallback, useEffect, useRef, useState, type ErrorInfo, type ReactNode } from 'react';
import { ApiError, api, getToken, onLocked, type Accounts, type Estate, type IncidentSummary, type Me } from './api';
import { SEV_MARK, noneOpen, noneOpenShort, watchNote } from './incidents';
import { clock, curfewIn, pct } from './format';
import { typing, useHash, usePoll, useRealNow, useReplay, useStored } from './hooks';
import { Scrubber } from './Scrubber';
import { AccountsPage } from './pages/AccountsPage';
import { ChatPage } from './pages/ChatPage';
import { KnowledgePage } from './pages/KnowledgePage';
import { EstatePage } from './pages/EstatePage';
import { AccessPage } from './pages/AccessPage';
import { DevelopmentPage } from './pages/DevelopmentPage';
import { IncidentsPage } from './pages/IncidentsPage';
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
  { id: 'incidents', label: 'Incidents', icon: 'M8 2 14.5 13.5h-13z M8 6.5v3.2 M8 11.6v.2' },
  { id: 'ask', label: 'Ask', icon: 'M2.5 3h11v8h-6l-3 2.5V11h-2z' },
  'sep',
  { id: 'code', label: 'Workbench', icon: 'M2.5 2.5h11v8h-6l-3 3v-3h-2z M6.5 5 5 6.5 6.5 8 M9.5 5 11 6.5 9.5 8' },
  { id: 'workbench', label: 'Terminal', icon: 'M1.5 3h13v10h-13z M4 6l2.5 2L4 10 M8 10.5h4' },
  { id: 'development', label: 'Development', icon: 'M5 4 1.5 8 5 12 M11 4l3.5 4L11 12 M9 3 7 13' },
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

function Rail({ page, incidents, small, onSmall }: { page: string; incidents: IncidentSummary | null; small: boolean; onSmall: (v: boolean) => void }): JSX.Element {
  const nav = useRef<HTMLElement>(null);
  useEffect(() => { nav.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [page]);
  return (
    <nav className="rail" aria-label="Pages" ref={nav}>
      <button className="railfold" aria-pressed={small} aria-label={small ? 'Open the navigation: show the names of the pages' : 'Roll the navigation up to its icons'} title={small ? 'Show the names (Alt+R)' : 'Roll up to icons (Alt+R)'} onClick={() => { onSmall(!small); }}><span aria-hidden="true">{small ? '»' : '«'}</span><span className="lab">Roll up</span></button>
      {PAGES.map((p, i) => p === 'sep' ? <div className="sep" key={`s${i}`} /> : (
        <a key={p.id} href={`#/${p.id}`} aria-current={p.id === page ? 'page' : undefined} className={p.iteration ? 'later' : undefined} title={small ? p.label : undefined}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d={p.icon} /></svg><span className="lab">{p.label}</span>{p.iteration && <span className="it" title={`Arrives in iteration ${p.iteration}`}>{p.iteration}</span>}
          {p.id === 'incidents' && incidents && incidents.open > 0 ? <span className={`it open sev-${incidents.worst ?? 'low'}`} title={`${incidents.open} open when the Watcher last judged, the worst ${incidents.worst ?? ''}`} aria-label={`${incidents.open} open, the worst ${incidents.worst ?? ''}`}><span aria-hidden="true">{SEV_MARK[incidents.worst ?? 'low']}</span>{incidents.open}</span> : null}
        </a>
      ))}
    </nav>
  );
}

interface ViewState { focus: boolean; setFocus: (v: boolean) => void; rail: boolean; setRail: (v: boolean) => void; dense: boolean; setDense: (v: boolean) => void }

function chipClass(verdict: string): string {
  if (verdict === 'up') return 'up';
  if (verdict === 'degraded' || verdict === 'paused') return 'degraded';
  if (verdict === 'unreachable' || verdict === 'link failed') return 'bad';
  return '';
}

/** "Pause all collection": one press stops every read and closes every link. Resuming asks first. */
function Collection({ estate, reload }: { estate: Estate; reload: () => void }): JSX.Element | null {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  if (estate.source === 'off') return null;
  const set = (paused: boolean): void => {
    if (!paused && estate.source === 'live' && !confirm('Resume reading the estate? The links to the boxes are opened again and collection starts at the set rates.')) return;
    setBusy(true); setFailed(null);
    // A pause that did not reach the Core is said, loudly: the person must not believe that reading stopped.
    api.setPaused(paused).then(() => { reload(); }, (e: unknown) => { setFailed(`${paused ? 'The pause' : 'Resume'} did not reach the Core (${e instanceof Error ? e.message : 'no answer'}). Collection is ${paused ? 'NOT known to be paused' : 'as it was'}.`); reload(); }).finally(() => { setBusy(false); });
  };
  const sent = Object.values(estate.lastMinute ?? {}).reduce((a, x) => a + x.sent, 0);
  const said = failed ? <span className="chip bad" role="alert" data-pause-failed>{failed}</span> : null;
  return estate.paused
    ? <>{said}{estate.fault ? <span className="chip bad" role="alert"><b />database fault<span className="note" style={{ overflowWrap: 'anywhere' }}>{estate.fault.length > 140 ? `${estate.fault.slice(0, 140)}…` : estate.fault}</span></span> : !estate.pauseSaved ? <span className="chip bad" role="alert" title="The pause could not be written to the database. After a restart of the Core, collection would start again."><b />pause not saved<span className="note">a restart of the Core would read again</span></span> : null}<span className="chip degraded" role="status" title={estate.fault ?? undefined}><b />PAUSED{estate.pausedBy ? ` by ${estate.pausedBy}` : ''}</span><button className="tbtn pri" disabled={busy} onClick={() => { set(false); }}>Resume</button></>
    : <>{said}<span className="chip lg" style={{ color: 'var(--mut)' }} title="Reads sent to the estate in the last full minute">{estate.source === 'replay' ? 'fixture' : 'reading'} · {sent}/min</span><button className="tbtn danger" disabled={busy} title="Stop every read and close every link, at once" onClick={() => { set(true); }}>Pause all collection</button></>;
}

/** The open incidents, always as they are now. While the Watcher cannot judge, the count is of what was open when it last could, and says so. */
function IncidentChip({ s, error }: { s: IncidentSummary | null; error: string | null }): JSX.Element | null {
  const real = useRealNow(5000);
  if (!s || s.source === 'off') return null;
  const note = watchNote(s, real, error);
  const blind = note !== null;
  if (s.open === 0) return <a href="#/incidents" className="chip lg" data-incidents="0" style={{ textDecoration: 'none', color: 'var(--mut)' }} title={noneOpen(s, note)}>{blind ? (s.blind !== null ? 'Watcher not judging' : 'Watcher: not checked now') : noneOpenShort(s)}</a>;
  const worst = s.worst ?? 'low';
  return (
    <a href={`#/incidents${s.open === 1 && s.top[0] ? `/${s.top[0].id}` : ''}`} className={`chip sev-${worst}`} data-incidents={s.open} style={{ textDecoration: 'none' }}
      title={`${s.unacked} of ${s.open} not acknowledged by a person\n${s.top.slice(0, 6).map((i) => i.title).join('\n')}${blind ? `\nNot checked now (${note}): these were open when the Watcher last could.` : ''}`}>
      <span aria-hidden="true">{SEV_MARK[worst]}</span> {s.open} incident{s.open === 1 ? '' : 's'}<span className="sr">, the worst is {worst}</span>{s.unacked > 0 ? <span className="xl"> · {s.unacked} new</span> : null}{blind ? <span> · not checked now</span> : null}
    </a>
  );
}

function TopBar({ me, estate, estateError, accounts, incidents, incidentsError, onLock, reloadEstate, view }: { me: Me; estate: Estate | null; estateError: string | null; accounts: Accounts | null; incidents: IncidentSummary | null; incidentsError: string | null; onLock: () => void; reloadEstate: () => void; view: ViewState }): JSX.Element {
  const now = useRealNow();
  const [clocks, setClocks] = useState(false);
  const [menu, setMenu] = useState(false);
  // A panel of the bar closes on Escape and on a press anywhere else.
  useEffect(() => {
    if (!clocks && !menu) return;
    // The focus goes back to the button that opened the panel, not to the top of the page.
    const key = (e: KeyboardEvent): void => { if (e.key === 'Escape') { document.querySelector<HTMLElement>('.top .popbtn[aria-expanded="true"]')?.focus(); setClocks(false); setMenu(false); } };
    const out = (e: PointerEvent): void => { if (!(e.target as HTMLElement).closest('.pop,.popbtn')) { setClocks(false); setMenu(false); } };
    addEventListener('keydown', key, true); addEventListener('pointerdown', out, true);
    return () => { removeEventListener('keydown', key, true); removeEventListener('pointerdown', out, true); };
  }, [clocks, menu]);
  const rec = accounts?.accounts.find((a) => a.id === accounts.recommended);
  return (
    <header className="top">
      <button className="skip" onClick={() => { document.querySelector('main')?.focus(); }}>Skip to the page</button>
      <div className="brand"><i /><span>MM AI Control<span className="lg lg2"> Center</span></span></div>
      {/* The chips are the last answer of the Core. When it stopped answering they are old, and the bar says so first. */}
      {estateError ? <span className="chip bad" role="alert" data-core-silent title={estateError}><b />the Core does not answer: what follows is its last answer</span> : null}
      {(estate?.sites ?? []).map((s) => (
        <a key={s.site} href={`#/sites/${s.site}`} className={`chip ${s.site} ${estateError ? '' : chipClass(s.verdict)}`} style={{ textDecoration: 'none', opacity: estateError ? 0.6 : 1 }} title={s.link.phase === 'up' ? s.host ?? '' : s.link.detail}><b />{s.site.toUpperCase()} · {s.verdict}</a>
      ))}
      {/* Before the clocks: when the bar is too narrow for everything, it is a clock that is covered, not an incident. */}
      <IncidentChip s={incidents} error={incidentsError} />
      {/* One clock on the bar; the other places and the curfew open from it, so the bar is one row. */}
      <span className="popwrap lg">
        <button className="clk popbtn" aria-expanded={clocks} aria-controls={clocks ? 'clocks' : undefined} title="The other clocks and the New York curfew" onClick={() => { setClocks(!clocks); setMenu(false); }}>Israel <span>{clock(now, 'Asia/Jerusalem')}</span> <span aria-hidden="true">▾</span></button>
        {clocks ? (
          <div className="pop" id="clocks" role="group" aria-label="Clocks">
            <dl className="kv">
              <dt>Israel</dt><dd className="mono">{clock(now, 'Asia/Jerusalem')}</dd>
              <dt>UTC</dt><dd className="mono">{clock(now, 'UTC')}</dd>
              <dt>Chicago</dt><dd className="mono">{clock(now, 'America/Chicago')}</dd>
              <dt>New York</dt><dd className="mono">{clock(now, 'America/New_York')}</dd>
              <dt>NY curfew in</dt><dd className="mono">{curfewIn(now)}</dd>
            </dl>
            <p className="note">The New York quoter curfew is 22:49 Israel time (record QUOTECURFEW-0917). These are clocks, not readings from the estate.</p>
          </div>
        ) : null}
      </span>
      <span className="sp" />
      <span className="right">
        {estate && <Collection estate={estate} reload={reloadEstate} />}
        {rec && <a href="#/accounts" className="chip xl nofocus" style={{ textDecoration: 'none', color: 'var(--mut)' }} title="The account with the most room this week">Next: {rec.label} · {pct(rec.usage.sevenDay)}</a>}
        <span className="popwrap">
          <button className="tbtn popbtn" aria-expanded={menu} aria-controls={menu ? 'viewmenu' : undefined} data-view-menu onClick={() => { setMenu(!menu); setClocks(false); }}>{view.focus ? 'Focus view' : 'View'} <span aria-hidden="true">▾</span></button>
          {menu ? (
            <div className="pop right" id="viewmenu" role="group" aria-label="View">
              <label className="check"><input type="checkbox" checked={view.focus} onChange={(e) => { view.setFocus(e.target.checked); }} /> Focus view: the most room for the page</label>
              <label className="check"><input type="checkbox" checked={view.rail} disabled={view.focus} onChange={(e) => { view.setRail(e.target.checked); }} /> Navigation rolled up to icons</label>
              <label className="check"><input type="checkbox" checked={view.dense} onChange={(e) => { view.setDense(e.target.checked); }} /> Compact rows in tables</label>
              <h2>Keys</h2>
              <dl className="kv keys">
                <dt>Alt+Z</dt><dd>Focus view, on and off</dd>
                <dt>Alt+R</dt><dd>Roll the navigation up or open it</dd>
                <dt>Alt+C</dt><dd>The list of chats or sessions</dd>
                <dt>Alt+N</dt><dd>A new chat</dd>
                <dt>Alt+↑ Alt+↓</dt><dd>The question before and after, in a chat</dd>
                <dt>/</dt><dd>The find box of a page, or the box of a chat</dd>
                <dt>F6</dt><dd>Leave the terminal</dd>
              </dl>
              <p className="note">These choices are kept in this browser. Pause all collection, the sites and the incidents stay on the bar in every view.</p>
            </div>
          ) : null}
        </span>
        <span className="clk nofocus">{me.user}</span>
        <button className="tbtn" onClick={onLock}>Lock</button>
      </span>
    </header>
  );
}

/**
 * A page that fails while it is drawn (a field an older Core or an old written-down moment does not send) takes only
 * itself down: the top bar, the pause button, the rail and the scrubber stay. The error is shown as text.
 * `at` is where the person is: going anywhere else tries the page again.
 */
class ErrorBoundary extends Component<{ at: string; children: ReactNode }, { error: Error | null; at: string }> {
  override state: { error: Error | null; at: string } = { error: null, at: this.props.at };
  static getDerivedStateFromError(error: unknown): { error: Error } {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }
  static getDerivedStateFromProps(props: { at: string }, state: { error: Error | null; at: string }): { error: Error | null; at: string } | null {
    return props.at === state.at ? null : { error: null, at: props.at };
  }
  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('A page could not be drawn.', error, info.componentStack);
  }
  override render(): ReactNode {
    const { error } = this.state;
    if (error === null) return this.props.children;
    return (
      <div style={{ padding: 16 }} data-page-error>
        <h1>This page could not be drawn</h1>
        <p className="err" role="alert" style={{ overflowWrap: 'anywhere' }}>{(error.message || 'An error with no text.').slice(0, 600)}</p>
        <p className="note">Nothing else stopped: the top bar, the pause button and the other pages work. The reading that came from the Core did not have the form this page expects.</p>
        <button className="tbtn pri" onClick={() => { this.setState({ error: null }); }}>Try again</button>
      </div>
    );
  }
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
  // How the frame is laid out, as a person last chose it. Focus view rolls up everything that can roll; the bar keeps the sites, the incidents and the pause.
  const [railSmall, setRail] = useStored('rail', false);
  const [focus, setFocus] = useStored('focus', false);
  const [dense, setDense] = useStored('dense', false);
  useEffect(() => {
    if (!me) return;
    const on = (e: KeyboardEvent): void => {
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        // By the place of the key, so that it works on a Hebrew layout too; a key held down counts once.
        if (e.repeat) return;
        const k = e.code;
        if (k === 'KeyZ') { e.preventDefault(); setFocus(!focus); } else if (k === 'KeyR') { e.preventDefault(); if (!focus) setRail(!railSmall); }
        return;
      }
      // `/` goes to the find box of the page, or to the box of a chat, unless a person is typing somewhere.
      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !typing(e)) { const box = document.querySelector<HTMLElement>('main [data-find], main textarea[aria-label="Message"]'); if (box) { e.preventDefault(); box.focus(); } }
    };
    addEventListener('keydown', on);
    return () => { removeEventListener('keydown', on); };
  }, [me, focus, railSmall, setFocus, setRail]);
  // Two readings of the estate: as it is now, for the top bar and the pause button, which are always about now;
  // and as it is at the moment the scrubber shows, for the pages. While the scrubber is at now they are the same call.
  const replay = useReplay();
  const estateNow = usePoll(api.estateNow, 2000, loggedIn, '', false);
  const estateThen = usePoll(api.estate, 2000, loggedIn && replay !== null);
  const estate = replay === null ? estateNow : estateThen;
  const accounts = usePoll(api.accounts, 8000, loggedIn, '', false);
  // What is open is always about now, like the rest of the top bar.
  const incidents = usePoll(api.incidentSummary, 3000, loggedIn, '', false);
  usePoll(api.me, 30_000, loggedIn, '', false);
  // The tab says which page it is, and the page itself can take the focus (the skip button, and after a change of page).
  const pageLabel = PAGES.find((p): p is PageDef => p !== 'sep' && p.id === page)?.label ?? 'Estate';
  useEffect(() => { document.title = loggedIn ? `${pageLabel} · MM AI Control Center` : 'MM AI Control Center'; document.querySelector('main')?.setAttribute('tabindex', '-1'); }, [pageLabel, loggedIn]);
  const lock = useCallback(() => { void api.logout().catch(() => { /* the login ends on this page whatever the Core says */ }).finally(() => { setMe(null); }); }, []);

  if (!checked) return <div className="login" />;
  if (!me) return <Login onDone={setMe} />;

  const def = PAGES.find((p): p is PageDef => p !== 'sep' && p.id === page);
  const flush = page === 'workbench' || page === 'ask' || page === 'code';
  // On a phone the rail is a scrolling bar: keep the current page's entry in view.
  // (Declared before the early returns above would break the hook order, so it lives in Rail.)
  return (
    <div className={`app ${replay === null ? '' : 'replaying'}${railSmall || focus ? ' railmin' : ''}${focus ? ' focus' : ''}${dense ? ' dense' : ''}`}>
      <TopBar me={me} estate={estateNow.data} estateError={estateNow.data ? estateNow.error : null} accounts={accounts.data} incidents={incidents.data} incidentsError={incidents.error} onLock={lock} reloadEstate={estateNow.reload} view={{ focus, setFocus, rail: railSmall, setRail, dense, setDense }} />
      <Rail page={page} incidents={incidents.data} small={railSmall || focus} onSmall={(v) => { if (focus) setFocus(false); setRail(v); }} />
      <main className={flush ? 'flush' : undefined}>
        <ErrorBoundary key={page} at={`${hash}@${replay ?? 'now'}`}>
          {page === 'workbench' ? <WorkbenchPage accounts={accounts.data} reloadAccounts={accounts.reload} selected={hash.split('/')[1] ?? null} />
            : page === 'accounts' ? <AccountsPage data={accounts.data} error={accounts.error} reload={accounts.reload} />
            : page === 'estate' ? <EstatePage estate={estate.data} error={estate.error} />
            : page === 'sites' ? <SitesPage estate={estate.data} selected={parts[1] ?? null} />
            : page === 'seats' ? <SeatsPage estate={estate.data} />
            : page === 'trading' ? <TradingPage estate={estate.data} parts={parts.slice(1)} />
            : page === 'reference' ? <ReferencePage estate={estate.data} parts={parts.slice(1)} />
            : page === 'timeline' ? <TimelinePage estate={estate.data} />
            : page === 'incidents' ? <IncidentsPage estate={estate.data} selected={parts[1] ?? null} />
            : page === 'development' ? <DevelopmentPage />
            : page === 'access' ? <AccessPage estate={estate.data} />
            : page === 'settings' ? <SettingsPage />
            : page === 'ask' ? <ChatPage key="trading" mode="trading" accounts={accounts.data} selected={parts[1] ?? null} />
            : page === 'code' ? <ChatPage key="dev" mode="dev" accounts={accounts.data} selected={parts[1] ?? null} />
            : page === 'knowledge' ? <KnowledgePage parts={parts.slice(1)} />
            : <PlannedPage label={def?.label ?? 'Not a page'} iteration={def?.iteration ?? null} plan={def?.plan ?? 'There is no page with this name.'} />}
        </ErrorBoundary>
      </main>
      <Scrubber page={page} focus={focus} />
    </div>
  );
}
