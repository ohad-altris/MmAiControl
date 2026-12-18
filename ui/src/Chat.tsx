import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api, type Accounts, type ChatItem, type ChatSource, type ChatSummary, type ChatTool } from './api';
import { pct } from './format';
import { useChat, useStored } from './hooks';
import { CopyButton, DeskLine, Markdown } from './Markdown';

/** True while the window is as narrow as a phone: the list and the pane are then shown one at a time, as before. */
export function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => matchMedia('(max-width:820px)').matches);
  useEffect(() => {
    const q = matchMedia('(max-width:820px)');
    const on = (): void => { setNarrow(q.matches); };
    on();
    q.addEventListener('change', on);
    return () => { q.removeEventListener('change', on); };
  }, []);
  return narrow;
}

export interface Drawer {
  /** The list stands beside the pane (a person pinned it). */ docked: boolean;
  /** The list is a drawer: out of the layout until it is opened over the left of the pane. */ drawn: boolean;
  open: boolean; focus: boolean; narrow: boolean;
  toggle: () => void; close: () => void; /** Opens the drawer, where the list is one. */ show: () => void; pin: (v: boolean) => void;
  /** The classes of the `.wb` box. */ cls: string;
}

/**
 * The list of a page (chats, sessions) as a drawer. While something is open the list is not in the layout: a button
 * opens it over the left of the pane, Escape and a press outside close it, and a pin keeps it beside the pane (remembered
 * under `key`). In the focus view it is never docked. A narrow window keeps the old form: one of the two at a time.
 */
export function useDrawer(key: string, picked: boolean): Drawer {
  const [pinned, setPinned] = useStored(key, false);
  const [focus] = useStored('focus', false);
  const narrow = useNarrow();
  const [open, setOpen] = useState(false);
  const docked = picked && pinned && !focus && !narrow;
  const drawn = picked && !docked && !narrow;
  useEffect(() => { if (focus || !drawn) setOpen(false); }, [focus, drawn]);
  useEffect(() => {
    if (!drawn || !open) return;
    // The terminal takes every key: Escape typed into it is its own.
    const key = (e: KeyboardEvent): void => { if (e.key === 'Escape' && !(e.target as HTMLElement | null)?.closest?.('.xterm')) { document.querySelector<HTMLElement>('[data-drawer-btn]')?.focus(); setOpen(false); } };
    const out = (e: PointerEvent): void => { if (!(e.target as HTMLElement | null)?.closest?.('aside.list,[data-drawer-btn]')) setOpen(false); };
    addEventListener('keydown', key, true); addEventListener('pointerdown', out, true);
    return () => { removeEventListener('keydown', key, true); removeEventListener('pointerdown', out, true); };
  }, [drawn, open]);
  return {
    docked, drawn, open: drawn && open, focus, narrow,
    toggle: () => { if (docked) { setPinned(false); setOpen(false); } else if (drawn) setOpen((o) => !o); },
    close: () => { setOpen(false); },
    show: () => { setOpen(true); },
    // Unpinned, the list stays where the person is looking at it: open, as a drawer.
    pin: (v) => { if (focus) return; setPinned(v); setOpen(!v); },
    cls: `${picked ? 'picked' : ''}${drawn ? ' drawn' : ''}${drawn && open ? ' open' : ''}${docked ? ' docked' : ''}`,
  };
}

/** The button of a bar that opens and closes the drawer. Not shown in a narrow window, where the back button does it. */
export function DrawerButton({ drawer, label }: { drawer: Drawer; label: string }): JSX.Element | null {
  if (drawer.narrow) return null;
  return <button className="tbtn quiet drawerbtn" data-drawer-btn aria-expanded={drawer.docked || drawer.open} aria-controls="drawerlist" title={`${drawer.docked ? 'Hide' : drawer.open ? 'Close' : 'Open'} the list (Alt+C)`} onClick={drawer.toggle}><span aria-hidden="true">☰ </span>{label}</button>;
}

/** The pin of a list: pressed, the list stays beside the pane. */
export function DrawerPin({ drawer, what }: { drawer: Drawer; what: string }): JSX.Element | null {
  if (drawer.narrow || !(drawer.drawn || drawer.docked)) return null;
  return <button type="button" className="tbtn quiet pinbtn" aria-pressed={drawer.docked} disabled={drawer.focus} aria-label={`Keep this list open beside the ${what}`} onClick={() => { drawer.pin(!drawer.docked); }}>{drawer.docked ? 'Pinned' : 'Pin'}</button>;
}

/** True in a trading chat: the desk's words (a site, a seat, OLD, HALTED) are marked in what is shown. */
const Desk = createContext(false);

/** The page of this application that shows what a reading shows. */
const READING_PAGE: Readonly<Record<string, (site: string | null) => string>> = {
  estate: () => '#/estate', site: (s) => `#/sites${s ? `/${s}` : ''}`, seats: () => '#/seats', positions: () => '#/trading', pnl: () => '#/trading', fills: () => '#/trading', books: () => '#/trading',
  hunters: () => '#/trading', rolls: () => '#/trading', volbot: () => '#/trading', reference: () => '#/reference', timeline: () => '#/timeline', login: () => '#/settings', problems: () => '#/access',
  incidents: () => '#/incidents', incident: () => '#/incidents', collection: () => '#/settings', knowledge: () => '#/knowledge', document: () => '#/knowledge', glossary: () => '#/knowledge',
  builds: () => '#/development', accounts: () => '#/accounts', pnl_history: () => '#/trading', activity: () => '#/trading', changes: () => '#/estate',
};
const pageOf = (tool: string, site: string | null): string | null => READING_PAGE[tool]?.(site) ?? null;
const HEAD = /^== (.{1,200}?) == (?:read ([^;]{1,40}); (fresh|OLD READING|PAST MOMENT)|from a file on this PC(?:; document (\d{1,9}) line (\d{1,7}))?)$/;

/**
 * A reading of the estate, as cards: one per part, with its time and whether it is fresh. The words are the
 * Core's own, as Claude Code was given them; a text that is not in the form of a reading is shown as it is.
 */
function Reading({ tool, site, text, cut }: { tool: string; site: string | null; text: string; cut: boolean }): JSX.Element {
  const parts: { title: string; read: string | null; state: 'fresh' | 'old' | 'past' | 'file'; doc: number | null; from: number | null; lines: string[] }[] = [];
  const before: string[] = [];
  for (const l of text.split('\n')) {
    const h = HEAD.exec(l);
    if (h) parts.push({ title: h[1] as string, read: h[2] ?? null, state: h[3] === undefined ? 'file' : h[3] === 'fresh' ? 'fresh' : h[3] === 'PAST MOMENT' ? 'past' : 'old', doc: h[4] ? Number(h[4]) : null, from: h[5] ? Number(h[5]) : null, lines: [] });
    else if (parts.length) (parts[parts.length - 1] as { lines: string[] }).lines.push(l);
    else if (l.trim()) before.push(l);
  }
  if (parts.length === 0) return <pre className="io out">{text}{cut ? '\n… (cut: the rest is not shown)' : ''}</pre>;
  const page = pageOf(tool, site);
  return (
    <div className="readings">
      {before.length > 0 && <div className="note rnote">{before.map((l, k) => <div key={k}><DeskLine text={l} /></div>)}</div>}
      {parts.map((p, k) => (
        <section key={k} className={`rcard ${p.state}`}>
          <header>
            <strong>{p.title}</strong>
            <span className={`pill ${p.state === 'fresh' ? 'ok' : p.state === 'old' ? 'warn' : p.state === 'past' ? 'acc' : ''}`}>{p.state === 'fresh' ? 'fresh' : p.state === 'old' ? 'old reading' : p.state === 'past' ? 'a past moment' : 'from the records'}</span>
            {p.read && <span className="note">{p.state === 'past' ? 'as it was at' : 'read'} {p.read}</span>}
            <span className="sp" />
            {p.doc !== null ? <a className="rlink" href={`#/knowledge/doc/${p.doc}/${p.from ?? 1}`}>Open the document</a> : page ? <a className="rlink" href={page}>Open the page</a> : null}
          </header>
          <div className="rlines">{p.lines.filter((l, j, all) => l.trim() || (j > 0 && j < all.length - 1)).map((l, j) => <div key={j} className={/^\s{2,}/.test(l) ? 'in' : undefined}><DeskLine text={l} /></div>)}</div>
        </section>
      ))}
      {cut && <div className="note">… cut: the rest is not shown.</div>}
    </div>
  );
}

/** How many of the things an answer rests on fit one row; the rest open by a button. */
const SOURCES_ROW = 4;

/** What the answer above rests on: every reading and every passage the turn was given, as the Core noted them. */
function Sources({ list }: { list: ChatSource[] }): JSX.Element | null {
  const [all, setAll] = useState(false);
  if (list.length === 0) return null;
  const old = list.filter((x) => x.state === 'old').length;
  const shown = all || list.length <= SOURCES_ROW ? list : list.slice(0, SOURCES_ROW);
  return (
    <div className="sources" role="group" aria-label="What this answer rests on">
      <span className="stitle">Rests on</span>
      {shown.map((x, k) => {
        const href = x.doc !== null ? `#/knowledge/doc/${x.doc}/${x.from ?? 1}` : pageOf(x.tool, x.site);
        const body = <><b className={x.state} aria-hidden="true" /><span className="sname">{x.title}</span><span className="swhen">{x.state === 'file' ? (x.path ?? 'records') : `${x.read ? (x.state === 'past' ? x.read : x.read.replace(/^\d{4}-\d{2}-\d{2} /, '')) : 'not read'}${x.state === 'old' ? ' · old' : x.state === 'past' ? ' · past' : ''}`}</span></>;
        return href ? <a key={k} className={`src ${x.state}`} href={href} title={x.state === 'file' ? 'A passage of the records on this PC' : x.state === 'past' ? 'The estate as it was written down at that moment, not now' : x.state === 'old' ? 'This reading was old when the answer was written' : 'A fresh reading'}>{body}</a> : <span key={k} className={`src ${x.state}`}>{body}</span>;
      })}
      {list.length > SOURCES_ROW && <button type="button" className="srcmore" aria-expanded={all} onClick={() => { setAll(!all); }}>{all ? 'Show fewer' : `+${list.length - SOURCES_ROW} more`}</button>}
      {old > 0 && <span className="note swarn">{old} of these {old === 1 ? 'was an old reading' : 'were old readings'}.</span>}
    </div>
  );
}

// One chat with Claude Code, shown as its own window shows it: the text as it is written, the
// thinking, every tool step with what went in and what came out, agents with their own steps under
// them, and each request for approval as buttons. Everything here is text from the Core; nothing is
// rendered as HTML and nothing is loaded from outside this PC.

const rec = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const s = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : JSON.stringify(v));
const short = (p: string): string => (p.length > 70 ? `…${p.slice(-68)}` : p);
const kilo = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n));

/** What a step is, in a line: the tool by a plain name, and the one thing about it worth reading first. */
function headline(t: ChatTool): { label: string; detail: string; mono: boolean } {
  const i = rec(t.input);
  const estate = /^mcp__estate__(\w+)$/.exec(t.name);
  if (estate) return { label: 'Estate reading', detail: [estate[1], s(i['site']), s(i['query'])].filter(Boolean).join(' · '), mono: false };
  const mcp = /^mcp__(.+?)__(.+)$/.exec(t.name);
  if (mcp) return { label: `${mcp[1]}`, detail: mcp[2] as string, mono: false };
  switch (t.name) {
    case 'Bash': case 'PowerShell': return { label: 'Run', detail: s(i['command']).split('\n')[0] ?? '', mono: true };
    case 'Read': return { label: 'Read', detail: short(s(i['file_path'])), mono: true };
    case 'Write': return { label: 'Write', detail: short(s(i['file_path'])), mono: true };
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return { label: 'Edit', detail: short(s(i['file_path'] ?? i['notebook_path'])), mono: true };
    case 'Grep': return { label: 'Search', detail: `${s(i['pattern'])}${i['path'] ? ` in ${short(s(i['path']))}` : ''}`, mono: true };
    case 'Glob': return { label: 'Find files', detail: s(i['pattern']), mono: true };
    case 'Agent': case 'Task': return { label: `Agent${t.agent?.type || i['subagent_type'] ? ` · ${t.agent?.type || s(i['subagent_type'])}` : ''}`, detail: t.agent?.about || s(i['description']), mono: false };
    case 'TodoWrite': return { label: 'Plan of work', detail: `${Array.isArray(i['todos']) ? i['todos'].length : 0} items`, mono: false };
    case 'WebSearch': return { label: 'Web search', detail: s(i['query']), mono: false };
    case 'WebFetch': return { label: 'Fetch', detail: s(i['url']), mono: true };
    case 'ToolSearch': return { label: 'Load tools', detail: s(i['query']), mono: true };
    case 'AskUserQuestion': return { label: 'Question for you', detail: '', mono: false };
    case 'ExitPlanMode': return { label: 'Plan', detail: 'ready for your approval', mono: false };
    case 'Skill': return { label: 'Skill', detail: s(i['skill']), mono: false };
    default: return { label: t.name, detail: s(i['description'] ?? i['file_path'] ?? ''), mono: false };
  }
}

function Diff({ before, after }: { before: string; after: string }): JSX.Element {
  return (
    <pre className="diff" aria-label="Change">
      {before.split('\n').map((l, k) => <span key={`a${k}`} className="del">- {l}{'\n'}</span>)}
      {after.split('\n').map((l, k) => <span key={`b${k}`} className="add">+ {l}{'\n'}</span>)}
    </pre>
  );
}

/** What went into a step, shown the way that suits the tool. */
function Input({ t }: { t: ChatTool }): JSX.Element | null {
  const i = rec(t.input);
  if (t.state === 'writing' && t.partial) return <pre className="io">{t.partial}</pre>;
  // An estate reading is named whole in its headline.
  if (/^mcp__estate__/.test(t.name)) return null;
  switch (t.name) {
    case 'Bash': case 'PowerShell': return <>{i['description'] ? <div className="note">{s(i['description'])}</div> : null}<pre className="io cmd">{s(i['command'])}</pre></>;
    case 'Edit': return <Diff before={s(i['old_string'])} after={s(i['new_string'])} />;
    case 'MultiEdit': return <>{(Array.isArray(i['edits']) ? i['edits'] : []).map((e, k) => <Diff key={k} before={s(rec(e)['old_string'])} after={s(rec(e)['new_string'])} />)}</>;
    case 'Write': return <pre className="io">{s(i['content'])}</pre>;
    case 'TodoWrite': return <ul className="todos">{(Array.isArray(i['todos']) ? i['todos'] : []).map((raw, k) => { const d = rec(raw); const st = s(d['status']); return <li key={k} className={st}><span aria-hidden="true">{st === 'completed' ? '☑' : st === 'in_progress' ? '◐' : '☐'}</span> {s(d['content'])}</li>; })}</ul>;
    case 'Agent': case 'Task': return <div className="agentprompt"><Markdown text={s(i['prompt'])} /></div>;
    case 'ExitPlanMode': return <div className="plan"><Markdown text={s(i['plan'])} /></div>;
    case 'AskUserQuestion': return null;
    case 'Read': case 'Glob': case 'Grep': case 'ToolSearch': return Object.keys(i).length > 1 ? <pre className="io">{JSON.stringify(i, null, 1)}</pre> : null;
    default: return Object.keys(i).length ? <pre className="io">{JSON.stringify(i, null, 1)}</pre> : null;
  }
}

function Questions({ t, busy, answer }: { t: ChatTool; busy: boolean; answer: (answers: Record<string, string> | null) => void }): JSX.Element {
  const qs = (Array.isArray(rec(t.input)['questions']) ? (rec(t.input)['questions'] as unknown[]) : []).map(rec);
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const value = (q: string): string => [...(picked[q] ?? []), ...(other[q]?.trim() ? [other[q].trim()] : [])].join(', ');
  const complete = qs.every((q) => value(s(q['question'])) !== '');
  return (
    <div className="askbox">
      {qs.map((q, k) => {
        const text = s(q['question']);
        const multi = q['multiSelect'] === true;
        return (
          <fieldset key={k}>
            <legend>{text}</legend>
            <div className="opts">
              {(Array.isArray(q['options']) ? q['options'] : []).map((raw, j) => {
                const o = rec(raw); const label = s(o['label']); const on = (picked[text] ?? []).includes(label);
                return <button key={j} type="button" className={`opt${on ? ' on' : ''}`} aria-pressed={on} onClick={() => { setPicked((p) => ({ ...p, [text]: multi ? (on ? (p[text] ?? []).filter((x) => x !== label) : [...(p[text] ?? []), label]) : on ? [] : [label] })); }}><b>{label}</b>{o['description'] ? <span>{s(o['description'])}</span> : null}</button>;
              })}
            </div>
            <input aria-label={`Another answer to: ${text}`} placeholder="Another answer…" value={other[text] ?? ''} maxLength={1000} onChange={(e) => { setOther((p) => ({ ...p, [text]: e.target.value })); }} />
          </fieldset>
        );
      })}
      <div className="row">
        <button className="tbtn pri" disabled={busy || !complete} onClick={() => { answer(Object.fromEntries(qs.map((q) => [s(q['question']), value(s(q['question']))]))); }}>Send answer</button>
        <button className="tbtn" disabled={busy} onClick={() => { answer(null); }}>Skip</button>
      </div>
    </div>
  );
}

function Approval({ chat, t }: { chat: string; t: ChatTool }): JSX.Element | null {
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const ask = t.ask;
  if (!ask) return null;
  const reply = (o: { allow: boolean; always?: boolean; answers?: Record<string, string>; message?: string }): void => {
    setBusy(true); setErr(null);
    api.chatPermit(chat, { requestId: ask.requestId, ...o }).catch((e: unknown) => { setErr(e instanceof ApiError ? e.message : 'That did not work.'); }).finally(() => { setBusy(false); });
  };
  if (ask.kind === 'question') return <><Questions t={t} busy={busy} answer={(a) => { reply(a ? { allow: true, answers: a } : { allow: false, message: 'The person skipped the question.' }); }} />{err && <div className="err" role="alert">{err}</div>}</>;
  return (
    <div className="askbox" role="group" aria-label="Approval needed">
      <div className="asktitle">{ask.kind === 'plan' ? 'Claude Code has a plan. Approve it to let the work start.' : 'Claude Code asks to do this. Nothing happens until you answer.'}</div>
      <div className="row">
        <button className="tbtn pri" disabled={busy} onClick={() => { reply({ allow: true }); }}>{ask.kind === 'plan' ? 'Approve plan' : 'Allow once'}</button>
        {ask.always && <button className="tbtn" disabled={busy} onClick={() => { reply({ allow: true, always: true }); }}>{ask.always}</button>}
        <button className="tbtn danger" disabled={busy} onClick={() => { reply({ allow: false, ...(why.trim() ? { message: why.trim() } : {}) }); }}>{ask.kind === 'plan' ? 'Keep planning' : 'Deny'}</button>
        <input aria-label="Tell Claude Code what to do instead" placeholder="Optional: say what to do instead" value={why} maxLength={1000} onChange={(e) => { setWhy(e.target.value); }} />
      </div>
      {err && <div className="err" role="alert">{err}</div>}
    </div>
  );
}

const STATE_MARK: Record<ChatTool['state'], string> = { writing: '…', asking: '?', running: '', done: '✓', error: '✕', refused: '⦸' };
const STATE_WORD: Record<ChatTool['state'], string> = { writing: 'being written', asking: 'needs your answer', running: 'running', done: 'done', error: 'failed', refused: 'refused' };

const Step = memo(function Step({ chat, item, inside }: { chat: string; item: ChatItem; inside: ChatItem[] }): JSX.Element {
  const t = item.tool as ChatTool;
  const h = headline(t);
  const busy = t.state === 'running' || t.state === 'writing';
  const isAgent = t.name === 'Agent' || t.name === 'Task';
  const desk = useContext(Desk);
  const estate = /^mcp__estate__(\w+)$/.exec(t.name);
  const startOpen = t.state === 'asking' || t.state === 'error' || t.state === 'refused' || t.name === 'TodoWrite' || t.name === 'ExitPlanMode' || t.name === 'AskUserQuestion';
  const [open, setOpen] = useState<boolean | null>(null);
  const shown = open ?? (startOpen || (isAgent && busy));
  const first = (t.result ?? '').split('\n').find((l) => l.trim()) ?? '';
  return (
    <div className={`step ${t.state}${isAgent ? ' agent' : ''}`} data-tool={t.name} data-step={item.id}>
      <button className="stephead" aria-expanded={shown} onClick={() => { setOpen(!shown); }}>
        <span className={`mark${busy ? ' spin' : ''}`} title={STATE_WORD[t.state]} aria-label={STATE_WORD[t.state]}>{STATE_MARK[t.state]}</span>
        <span className="lab">{h.label}</span>
        <span className={`det${h.mono ? ' mono' : ''}`}>{h.detail}</span>
        {t.agent && <span className="note agentstat">{t.agent.uses} steps · {kilo(t.agent.tokens)} tokens{t.agent.status !== 'running' ? ` · ${t.agent.status}` : ''}</span>}
        {!shown && t.state === 'done' && first && !isAgent && <span className="peek">{first.slice(0, 120)}</span>}
        <span className="chev" aria-hidden="true">{shown ? '▾' : '▸'}</span>
      </button>
      {shown && (
        <div className="stepbody">
          <Input t={t} />
          {inside.length > 0 && <div className="inside">{inside.map((c) => <Part key={c.id} chat={chat} item={c} inside={[]} />)}</div>}
          {t.result !== null && t.name !== 'TodoWrite' && (isAgent ? <div className="agentout"><Markdown text={t.result} desk={desk} /></div> : estate && t.state === 'done' ? <Reading tool={estate[1] as string} site={typeof rec(t.input)['site'] === 'string' ? (rec(t.input)['site'] as string) : null} text={t.result} cut={t.cut} /> : <pre className={`io out${t.state === 'error' || t.state === 'refused' ? ' bad' : ''}`}>{t.result}{t.cut ? '\n… (cut: the rest is not shown)' : ''}</pre>)}
        </div>
      )}
      {t.ask && <div className="asknote" role="status">{t.ask.kind === 'question' ? 'Claude Code asks you a question' : t.ask.kind === 'plan' ? 'This plan waits for your approval' : 'This step waits for your approval'}: answer in the bar above the message box.</div>}
    </div>
  );
}, (a, b) => a.item === b.item && a.inside.length === b.inside.length && a.inside.every((x, i) => x === b.inside[i]));

function Part({ chat, item, inside }: { chat: string; item: ChatItem; inside: ChatItem[] }): JSX.Element | null {
  const desk = useContext(Desk);
  switch (item.kind) {
    case 'user': return <div className="msg user" data-q={item.id}><div className="who">{item.by ?? 'you'}</div><div className="bubble">{item.text}</div></div>;
    case 'text': return item.text || !item.done ? <div className="msg ai"><Markdown text={item.text} live={!item.done} desk={desk} />{item.done && item.text ? <CopyButton text={item.text} what="this answer as it was written" /> : null}</div> : null;
    case 'thinking': return (
      <details className="think" open={!item.done}>
        <summary>{item.done ? `Thought${item.text ? ` · ${item.text.trim().split(/\s+/).length} words` : ''}` : 'Thinking…'}</summary>
        {item.text ? <div className="thinktext"><Markdown text={item.text} live={!item.done} /></div> : <div className="note">Claude Code did not share the words of this thought.</div>}
      </details>
    );
    case 'tool': return <Step chat={chat} item={item} inside={inside} />;
    case 'note': return <div className={`cnote ${item.tone ?? 'info'}`} role={item.tone === 'error' ? 'alert' : 'status'}>{item.text}</div>;
    case 'result': {
      const r = item.result;
      if (!r) return null;
      const bits = [`${(r.ms / 1000).toFixed(1)} s`, r.turns !== null ? `${r.turns} step${r.turns === 1 ? '' : 's'}` : '', r.inTokens !== null ? `${kilo(r.inTokens)} in / ${kilo(r.outTokens ?? 0)} out` : ''].filter(Boolean).join(' · ');
      if (!r.ok && /^aborted/.test(r.reason ?? '')) return <div className="turnend" title="The turn was stopped by a person">stopped{bits ? ` · ${bits}` : ''}</div>;
      return r.ok ? <><Sources list={r.sources ?? []} /><div className="turnend" title="The end of a turn">{bits}</div></> : <div className="turnend bad" role="alert">{item.text || 'The turn did not finish.'}{bits ? <span className="note"> · {bits}</span> : null}</div>;
    }
    default: return null;
  }
}

function Composer({ chat, disabled, onError }: { chat: ChatSummary; disabled: string | null; onError: (m: string | null) => void }): JSX.Element {
  const desk = chat.mode === 'trading' ? DESK_ACTIONS.filter((a) => chat.info.commands === undefined || chat.info.commands.includes(a.cmd)) : [];
  // A question prepared on another page ("Ask about this") waits here for a person to read, change and send. It is taken once.
  const [text, setText] = useState(() => { const k = chat.mode === 'trading' ? 'mmctl.askDraft' : 'mmctl.devDraft'; const d = sessionStorage.getItem(k) ?? ''; sessionStorage.removeItem(k); return d.slice(0, 2000); });
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const working = chat.state === 'working' || chat.state === 'asking';
  useEffect(() => { const el = box.current; if (el) { el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 220)}px`; } }, [text]);
  useEffect(() => { box.current?.focus(); }, [chat.id]);
  const send = (): void => {
    const t = text.trim();
    if (!t || busy) return;
    setBusy(true); onError(null);
    api.chatSend(chat.id, t).then(() => { setText((now) => (now.trim() === t ? '' : now)); }, (e: unknown) => { onError(e instanceof ApiError ? e.message : 'The message was not sent.'); }).finally(() => { setBusy(false); });
  };
  // The first press asks Claude Code to stop the turn. If it does not, the second ends the process; the chat and its history stay.
  const [asked, setAsked] = useState(false);
  useEffect(() => { if (!working) setAsked(false); }, [working]);
  const stop = (): void => { const end = asked; api.chatAction(chat.id, end ? 'stop' : 'interrupt').catch((e: unknown) => { onError(`${end ? 'The process was not ended' : 'The turn was not stopped'}: ${e instanceof ApiError ? e.message : 'the Core did not answer'}.`); }); setAsked(true); };
  const commands = text.startsWith('/') && !text.includes(' ') ? (chat.info.commands ?? []).filter((c) => c.startsWith(text.slice(1))).slice(0, 8) : [];
  return (
    <div className="composer">
      {commands.length > 0 && <div className="cmds" role="listbox" aria-label="Commands">{commands.map((c) => <button key={c} role="option" aria-selected="false" onClick={() => { setText(`/${c} `); box.current?.focus(); }}>/{c}</button>)}</div>}
      <div className="row">
        {desk.length > 0 && !working && <div className="deskrow" role="group" aria-label="Desk commands">{desk.map((a) => <button key={a.cmd} type="button" className="tbtn" title={`${a.about}${a.needs ? `. Then type ${a.needs}` : ''}`} disabled={disabled !== null} onClick={() => { setText(`/${a.cmd} `); box.current?.focus(); }}>{a.label}</button>)}</div>}
        <div className="boxrow">
        <textarea ref={box} aria-label="Message" rows={1} maxLength={30000} placeholder={disabled ?? (chat.state === 'asking' ? 'Answer the request above first…' : chat.mode === 'trading' ? 'Ask about the desk, the estate, a record…  (Enter to send, Shift+Enter for a new line, / for commands)' : 'Ask Claude Code to do something…  (Enter to send, Shift+Enter for a new line, / for commands)')}
          value={text} disabled={disabled !== null} onChange={(e) => { setText(e.target.value); }}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } else if (e.key === 'Escape' && working) stop(); }} />
        {working && <button className="tbtn danger" onClick={stop} title={asked ? 'End the Claude Code process of this chat. The chat stays and reopens at the next message.' : 'Stop this turn (Esc)'}>{asked ? 'End process' : 'Stop'}</button>}
        <button className="tbtn pri" disabled={busy || disabled !== null || !text.trim() || chat.state === 'asking'} onClick={send}>{working ? 'Queue' : 'Send'}</button>
        </div>
      </div>
    </div>
  );
}

/** The desk's own commands (skills written by this application), as buttons. One that needs a word waits in the box for it. */
const DESK_ACTIONS: readonly { cmd: string; label: string; needs: string | null; about: string }[] = [
  { cmd: 'brief', label: 'Desk brief', needs: null, about: 'The state of the desk now, in one screen' },
  { cmd: 'handover', label: 'Handover', needs: null, about: 'What happened in the last eight hours, for the next shift. Add a time to change the start' },
  { cmd: 'eod', label: 'End of day', needs: null, about: 'Books, positions left open, the day, checks and incidents' },
  { cmd: 'seat', label: 'A seat…', needs: 'the seat, like SP_SECTORS', about: 'One seat in depth' },
  { cmd: 'incident', label: 'An incident…', needs: 'its number, or nothing for the most severe open one', about: 'Review an incident with the records and steps for a person' },
  { cmd: 'explain', label: 'Explain…', needs: 'a term, an alert or a parameter', about: 'What something means, from the glossary and the catalogues' },
];

/** The chat as a text file a person can keep: what was asked, what was answered, and what each answer rested on. Built in the page; nothing leaves this PC. */
function exportChat(chat: ChatSummary, items: ChatItem[]): void {
  const out: string[] = [`# ${chat.title}`, '', `${chat.mode === 'trading' ? 'Desk chat' : `Development chat in ${chat.repo ?? ''}`} · ${chat.model} · started ${chat.createdAt.slice(0, 16).replace('T', ' ')} UTC`, ''];
  for (const i of items) {
    if (i.parent) continue;
    if (i.kind === 'user') out.push(`## ${i.by ?? 'Operator'} · ${new Date(i.at).toISOString().slice(0, 16).replace('T', ' ')} UTC`, '', i.text, '');
    else if (i.kind === 'text' && i.text) out.push(i.text, '');
    else if (i.kind === 'note') out.push(`> ${i.text}`, '');
    else if (i.kind === 'tool' && i.tool) { const e = /^mcp__estate__(\w+)$/.exec(i.tool.name); out.push(`- step: ${e ? `estate reading ${e[1] as string}` : i.tool.name} (${i.tool.state})`); }
    else if (i.kind === 'result' && i.result?.sources?.length) out.push('', 'Rests on:', ...i.result.sources.map((x) => `- ${x.title} · ${x.state === 'file' ? (x.path ?? 'records') : `read ${x.read ?? '—'}${x.state === 'old' ? ' (old reading)' : x.state === 'past' ? ' (past moment)' : ''}`}`), '');
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([out.join('\n')], { type: 'text/markdown' }));
  a.download = `${chat.title.replace(/[^\w -]/g, '').trim().replace(/\s+/g, '_') || 'chat'}_${chat.createdAt.slice(0, 10)}.md`;
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); }, 5000);
}

const STARTERS: Record<string, string[]> = {
  trading: ['What is the P&L of each seat right now?', 'Which positions are open at AUR, and is anything unhedged?', 'Is anything unhealthy on NY51?', 'Are all the seats connected and is the dead-man armed?', 'What does the record say about the Guardian quarterly drill?'],
  dev: ['Summarise what changed in this repository since the last commit.', 'Run the tests and tell me what fails.', 'Explain how the Guard decides what may be sent to a box.'],
};

/** A step or a thought that a finished turn folds away. A step that asks, failed or was refused, a plan of work, a plan and a question stay on the page. */
function folds(i: ChatItem): boolean {
  if (i.kind === 'thinking') return true;
  if (i.kind !== 'tool' || !i.tool) return false;
  const t = i.tool;
  return !(t.ask || t.state === 'asking' || t.state === 'error' || t.state === 'refused' || t.name === 'TodoWrite' || t.name === 'ExitPlanMode' || t.name === 'AskUserQuestion');
}

/** The messages of a person in a transcript, in order. */
const questions = (el: HTMLElement): HTMLElement[] => [...el.querySelectorAll<HTMLElement>('.col > .msg.user')];

/** A turn: what stands between a message of a person and the next one. */
interface Turn { key: string; rows: { item: ChatItem; at: number }[] }

/** The folded steps of a finished turn, in a line: "11 steps · 9 readings · 23 s". */
function foldLine(folded: ChatItem[], ms: number | null): string {
  const steps = folded.filter((i) => i.kind === 'tool');
  const readings = steps.filter((i) => /^mcp__estate__/.test(i.tool?.name ?? '')).length;
  return [steps.length ? `${steps.length} step${steps.length === 1 ? '' : 's'}` : 'thought', readings ? `${readings} reading${readings === 1 ? '' : 's'}` : '', ms !== null ? `${(ms / 1000).toFixed(ms < 9950 ? 1 : 0)} s` : ''].filter(Boolean).join(' · ');
}

const EFFORT_WORD = (x: string): string => (x === 'medium' ? 'standard' : x === 'max' ? 'maximum' : x);
const APPROVAL_WORD = (p: string): string => (p === 'manual' ? 'ask me' : p === 'acceptEdits' ? 'accept edits' : p === 'plan' ? 'plan first' : 'automatic');

/** What the list of the page offers the bar of a chat: the drawer, and a new chat with the defaults. */
export interface ChatList { drawer: Drawer; label: string; onNew: () => void; creating: boolean }

export function ChatWindow({ id, accounts, onGone, back, list }: { id: string; accounts: Accounts | null; onGone: () => void; back: () => void; list?: ChatList }): JSX.Element {
  const { chat, items, error } = useChat(id);
  const [msg, setMsg] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [pop, setPop] = useState<'set' | 'more' | 'details' | null>(null);
  /** The turns a person opened to see their steps again, by the id of their first part. */
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  /** True while the person has scrolled up from the newest text. */
  const [away, setAway] = useState(false);
  /** The question whose answer is on screen, once the question itself has scrolled away. */
  const [asked, setAsked] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const frame = useRef(0);
  useEffect(() => { setMsg(null); setPop(null); setOpened(new Set()); setAway(false); setAsked(null); stick.current = true; }, [id]);
  const look = useCallback((): void => {
    const el = scroller.current;
    if (!el) return;
    const edge = el.getBoundingClientRect().top;
    let cur: string | null = null;
    for (const m of questions(el)) { if (m.getBoundingClientRect().bottom < edge + 4) cur = m.dataset['q'] ?? null; else break; }
    setAsked(cur);
    setAway(!stick.current);
  }, []);
  const waiting = useMemo(() => items.filter((i) => i.tool?.ask), [items]);
  // The view follows the newest text unless the person has scrolled up to read.
  useEffect(() => { const el = scroller.current; if (el && stick.current) el.scrollTop = el.scrollHeight; look(); }, [items, chat?.state, waiting.length, opened, look]);
  useEffect(() => () => { cancelAnimationFrame(frame.current); }, []);
  // A panel of the bar or the footer closes on Escape and on a press anywhere else.
  useEffect(() => {
    if (!pop) return;
    const key = (e: KeyboardEvent): void => { if (e.key === 'Escape') { document.querySelector<HTMLElement>('.chatpane .popbtn[aria-expanded="true"]')?.focus(); setPop(null); } };
    const out = (e: PointerEvent): void => { if (!(e.target as HTMLElement | null)?.closest?.('.pop,.popbtn')) setPop(null); };
    addEventListener('keydown', key, true); addEventListener('pointerdown', out, true);
    return () => { removeEventListener('keydown', key, true); removeEventListener('pointerdown', out, true); };
  }, [pop]);
  // Alt+Up and Alt+Down: the question before, the question after. Past the last one, the newest text.
  useEffect(() => {
    const on = (e: KeyboardEvent): void => {
      if (!e.altKey || e.ctrlKey || e.metaKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      const el = scroller.current;
      // A list of choices opens by the same keys: it keeps them.
      if (!el || (e.target as HTMLElement | null)?.tagName === 'SELECT') return;
      e.preventDefault();
      const base = el.getBoundingClientRect().top - el.scrollTop;
      const tops = questions(el).map((m) => Math.max(0, Math.round(m.getBoundingClientRect().top - base) - 40));
      const to = e.key === 'ArrowUp' ? tops.filter((t) => t < el.scrollTop - 2).pop() ?? 0 : tops.find((t) => t > el.scrollTop + 2) ?? el.scrollHeight;
      el.scrollTop = to;
    };
    addEventListener('keydown', on);
    return () => { removeEventListener('keydown', on); };
  }, []);
  const { top, inside } = useMemo(() => {
    const toolIds = new Set(items.filter((i) => i.tool).map((i) => (i.tool as ChatTool).id));
    const inside = new Map<string, ChatItem[]>();
    const top: ChatItem[] = [];
    for (const i of items) {
      if (i.parent && toolIds.has(i.parent)) { const l = inside.get(i.parent) ?? []; l.push(i); inside.set(i.parent, l); }
      else top.push(i);
    }
    return { top, inside };
  }, [items]);
  const turns = useMemo(() => {
    const out: Turn[] = [];
    top.forEach((item, at) => {
      // A turn runs to its result. A message queued while a turn runs stays in it: the answer above it is not split in two.
      const last = out[out.length - 1];
      if (!last || last.rows.some((r) => r.item.kind === 'result')) out.push({ key: item.id, rows: [] });
      (out[out.length - 1] as Turn).rows.push({ item, at });
    });
    return out;
  }, [top]);
  if (!chat) return <section className="pane chatpane"><div className="empty">{error ?? 'Opening the chat…'}</div></section>;
  const act = (action: string, value?: string, then?: () => void): void => {
    setMsg(null);
    api.chatAction(chat.id, action, value).then(() => { then?.(); }, (e: unknown) => { setMsg(e instanceof ApiError ? e.message : 'That did not work.'); });
  };
  const connected = (accounts?.accounts ?? []).filter((a) => a.connected);
  const noAccount = accounts !== null && connected.length === 0;
  const working = chat.state === 'working' || chat.state === 'asking';
  const estate = chat.info.mcp?.find((m) => m.name === 'estate');
  // What came after the last finished turn is the turn in progress while Claude Code works: it stays open as it is written.
  let lastEnd = -1;
  top.forEach((i, k) => { if (i.kind === 'result') lastEnd = k; });
  const openFrom = working ? lastEnd + 1 : top.length;
  // A step of an agent that asks, failed or was refused keeps its agent on the page: nothing a person must see is folded away.
  const mayFold = (i: ChatItem): boolean => folds(i) && !(i.tool ? inside.get(i.tool.id) ?? [] : []).some((c) => c.kind === 'tool' && !folds(c));
  const parts: JSX.Element[] = [];
  for (const turn of turns) {
    const folded = turn.rows.filter((r) => r.at < openFrom && mayFold(r.item)).map((r) => r.item);
    const isOpen = opened.has(turn.key);
    const ms = turn.rows.find((r) => r.item.kind === 'result')?.item.result?.ms ?? null;
    let said = false;
    for (const r of turn.rows) {
      const fold = r.at < openFrom && mayFold(r.item);
      if (fold && !said) {
        said = true;
        parts.push(<button key={`fold:${turn.key}`} type="button" className="turnfold" aria-expanded={isOpen} title={isOpen ? 'Fold the steps of this turn' : 'Show the steps of this turn'} onClick={() => { stick.current = false; setOpened((was) => { const next = new Set(was); if (!next.delete(turn.key)) next.add(turn.key); return next; }); }}><span className="chev" aria-hidden="true">{isOpen ? '▾' : '▸'}</span>{foldLine(folded, ms)}</button>);
      }
      if (fold && !isOpen) continue;
      parts.push(<Part key={r.item.id} chat={chat.id} item={r.item} inside={r.item.tool ? inside.get(r.item.tool.id) ?? [] : []} />);
    }
  }
  const first = waiting[0];
  const firstHead = first?.tool ? headline(first.tool) : null;
  const showStep = (item: string): void => {
    const go = (): boolean => {
      const el = [...(scroller.current?.querySelectorAll<HTMLElement>('.step') ?? [])].find((x) => x.dataset['step'] === item);
      if (!el) return false;
      el.scrollIntoView({ block: 'center' });
      el.querySelector<HTMLElement>('.stephead')?.focus();
      return true;
    };
    if (go()) return;
    // It is inside a folded turn, or inside an agent's step: the turn is opened first.
    const parent = items.find((i) => i.id === item)?.parent ?? null;
    const turn = turns.find((t) => t.rows.some((r) => r.item.id === item || (parent !== null && r.item.tool?.id === parent)));
    if (!turn) return;
    stick.current = false;
    setOpened((was) => new Set(was).add(turn.key));
    requestAnimationFrame(() => { requestAnimationFrame(() => { go(); }); });
  };
  const askedText = asked ? (items.find((i) => i.id === asked)?.text ?? '').trim().split('\n')[0] ?? '' : '';
  const account = chat.auto ? `automatic, now ${chat.accountLabel}` : chat.accountLabel;
  const summary = `${chat.model} · ${EFFORT_WORD(chat.effort)} · ${APPROVAL_WORD(chat.permission)} · ${account}`;
  const context = chat.info.context ? `context ${kilo(chat.info.context)} tokens${chat.info.contextWindow ? ` of ${kilo(chat.info.contextWindow)} (${Math.max(1, Math.round((chat.info.context / chat.info.contextWindow) * 100))} %)` : ''}` : null;
  return (
    <section className="pane chatpane" data-chat={chat.id} data-state={chat.state}>
      <div className="bar2">
        <button className="tbtn backbtn" onClick={back}>‹ Chats</button>
        {list && <DrawerButton drawer={list.drawer} label={list.label} />}
        {list && <button className="tbtn quiet newbtn" aria-label="New chat with the defaults" title="New chat with the defaults (Alt+N)" disabled={list.creating} onClick={list.onNew}>+</button>}
        <strong className="ctitle" title={chat.title}>{chat.title}</strong>
        <button className="tbtn quiet" aria-label="Rename this chat" title="Rename" onClick={() => { const t = prompt('Title of this chat', chat.title); if (t?.trim()) act('rename', t.trim()); }}>✎</button>
        <span className={`pill ${chat.state === 'working' ? 'ok' : chat.state === 'asking' ? 'warn' : chat.state === 'ready' ? 'acc' : 'off'}`} data-testid="chat-state">{chat.state === 'working' ? 'working' : chat.state === 'asking' ? 'waiting for you' : chat.state === 'ready' ? 'ready' : 'asleep'}</span>
        {chat.repo && <span className="pill">{chat.repo}</span>}
        <span className="sp" />
        <span className="popwrap setwrap">
          <button className="tbtn quiet popbtn setbtn" data-testid="chat-settings" aria-expanded={pop === 'set'} aria-controls={pop === 'set' ? 'chatset' : undefined} aria-label={`Model, effort, approval and account of this chat: ${summary}`} onClick={() => { setPop(pop === 'set' ? null : 'set'); }}><span className="setsum">{summary}</span> <span aria-hidden="true">▾</span></button>
          {pop === 'set' && (
            <div className="pop right chatset" id="chatset" role="group" aria-label="Model, effort, approval and account of this chat">
              <label className="pick">Model<select aria-label="Model" value={chat.model} onChange={(e) => { act('model', e.target.value); }}>{['fable', 'opus', 'sonnet', 'haiku'].map((m) => <option key={m} value={m}>{m}</option>)}</select></label>
              <label className="pick">Effort<select aria-label="Effort" value={chat.effort} disabled={working} title={working ? 'The effort is changed between turns' : 'How long the model thinks before it answers. A change closes the chat\'s process; it reopens with its history at your next message.'} onChange={(e) => { act('effort', e.target.value); }}>{(chat.efforts ?? ['medium', 'high', 'max']).map((x) => <option key={x} value={x}>{EFFORT_WORD(x)}</option>)}</select></label>
              <p className="note">{working ? 'The effort is changed between turns: it cannot be changed while Claude Code works.' : 'How long the model thinks before it answers. A change closes the chat\'s process; it reopens with its history at your next message.'}</p>
              <label className="pick">Approval<select aria-label="Approval" value={chat.permission} onChange={(e) => { act('permission', e.target.value); }}>{chat.permissions.map((p) => <option key={p} value={p}>{APPROVAL_WORD(p)}</option>)}</select></label>
              <label className="pick">Account<select aria-label="Account" value={chat.auto ? 'auto' : chat.account} disabled={working} title={working ? 'An account is changed between turns' : 'Automatic: the account with the most room, moving on when a limit is reached'} onChange={(e) => { act('account', e.target.value); }}>
                <option value="auto">Automatic · now {chat.accountLabel}</option>
                {connected.map((a) => <option key={a.id} value={a.id}>{a.label} · 7-day {pct(a.usage.sevenDay)}</option>)}
              </select></label>
              <p className="note">{working ? 'An account is changed between turns: it cannot be changed while Claude Code works.' : 'Automatic: the account with the most room, moving on when a limit is reached.'}</p>
            </div>
          )}
        </span>
        <span className="popwrap">
          <button className="tbtn quiet popbtn" data-testid="chat-more" aria-expanded={pop === 'more'} aria-controls={pop === 'more' ? 'chatmore' : undefined} aria-label="More: export or forget this chat" onClick={() => { setPop(pop === 'more' ? null : 'more'); }}>More <span aria-hidden="true">▾</span></button>
          {pop === 'more' && (
            <div className="pop right chatmore" id="chatmore" role="group" aria-label="More">
              <button className="tbtn" disabled={items.length === 0} onClick={() => { exportChat(chat, items); setPop(null); }}>Export</button>
              <p className="note">Saves this chat as a text file on this PC.{items.length === 0 ? ' Nothing has been said in it yet.' : ''}</p>
              <button className="tbtn" onClick={() => { if (confirm('Forget this chat? It is removed from the list.')) act('forget', undefined, onGone); }}>Forget</button>
              <p className="note">Removes the chat from this list. Claude Code's own history file stays.</p>
            </div>
          )}
        </span>
      </div>
      {(msg || error) ? <div className="banner" role="alert"><span className="err">{msg ?? error}</span></div> : <div />}
      <div className="transcript" ref={scroller} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; cancelAnimationFrame(frame.current); frame.current = requestAnimationFrame(look); }}>
        {askedText && <div className="qnow" aria-hidden="true"><div><b>Question</b><span>{askedText.slice(0, 300)}</span></div></div>}
        <Desk.Provider value={chat.mode === 'trading'}><div className="col" role="log" aria-live="off" aria-label="The chat">
          {top.length === 0 && (
            <div className="hello">
              <h1>{chat.mode === 'trading' ? 'Ask' : 'Workbench'}</h1>
              <p className="sub">{chat.mode === 'trading'
                ? 'This is Claude Code, with everything it has. For the live estate it uses the control room\'s own readings (positions, P&L, fills, services, seats) and the desk\'s records. It asks before it runs or writes anything.'
                : `This is Claude Code in ${chat.repo ?? 'the repository'}, with everything it has: tools, agents, skills, commands. It can also read the live estate through the control room's own readings.`}</p>
              {chat.mode === 'trading' && <div className="starters deskacts" role="group" aria-label="Desk commands">{DESK_ACTIONS.filter((a) => a.needs === null).map((a) => <button key={a.cmd} className="tbtn pri" disabled={noAccount || starting} title={a.about} onClick={() => { setStarting(true); api.chatSend(chat.id, `/${a.cmd}`).finally(() => { setStarting(false); }).catch((e: unknown) => { setMsg(e instanceof ApiError ? e.message : 'The message was not sent.'); }); }}>{a.label}</button>)}</div>}
              <div className="starters">{(STARTERS[chat.mode] ?? []).map((q) => <button key={q} className="tbtn" disabled={noAccount || starting} onClick={() => { setStarting(true); api.chatSend(chat.id, q).finally(() => { setStarting(false); }).catch((e: unknown) => { setMsg(e instanceof ApiError ? e.message : 'The message was not sent.'); }); }}>{q}</button>)}</div>
            </div>
          )}
          {parts}
          {chat.state === 'working' && <div className="working" role="status"><span className="dots"><i /><i /><i /></span>{chat.status === 'requesting' ? 'Claude Code is thinking' : chat.status === 'starting' ? 'Starting Claude Code' : chat.status ? `Claude Code: ${chat.status}` : 'Claude Code is working'}</div>}
        </div></Desk.Provider>
      </div>
      <div className="chatfoot">
        {away && <button type="button" className="latest" onClick={() => { const el = scroller.current; if (el) { stick.current = true; el.scrollTop = el.scrollHeight; } setAway(false); }}>Latest <span aria-hidden="true">↓</span></button>}
        {first?.tool && firstHead && (
          <div className="waitbar" role="group" aria-label="Waiting for you">
            <div className="waithead">
              <strong>Waiting for you</strong>
              <span className="lab">{firstHead.label}</span>
              {firstHead.detail && <span className={`det${firstHead.mono ? ' mono' : ''}`}>{firstHead.detail}</span>}
              {waiting.length > 1 && <span className="note">and {waiting.length - 1} more after this one</span>}
              <button type="button" className="tbtn quiet" onClick={() => { showStep(first.id); }}>Show the step</button>
            </div>
            <Approval key={first.tool.ask?.requestId} chat={chat.id} t={first.tool} />
          </div>
        )}
        <Composer chat={chat} disabled={noAccount ? 'No Claude account is connected. Connect one on the Accounts page.' : null} onError={setMsg} />
        <div className="note foot">
          {context ? <span data-testid="chat-context">{context}</span> : null}
          {estate && estate.status !== 'connected' ? <span className="err">estate readings {estate.status}</span> : null}
          <span className="sent long">What you write and what Claude Code reads goes to Anthropic through this account's own login.</span>
          <span className="sent short">What you write and what Claude Code reads goes to Anthropic.</span>
          <span className="sp" />
          <span className="popwrap">
            <button type="button" className="tbtn quiet popbtn" aria-expanded={pop === 'details'} aria-controls="chatdetails" onClick={() => { setPop(pop === 'details' ? null : 'details'); }}>Details</button>
            <div className="pop right up chatdetails" id="chatdetails" role="group" aria-label="Details of this chat" hidden={pop !== 'details'}>
              <dl className="kv">
                <dt>Model</dt><dd>{chat.info.model ?? chat.model}</dd>
                <dt>Account</dt><dd>{chat.accountLabel}{chat.accounts.length > 1 ? ` (was on ${chat.accounts.slice(0, -1).length} other${chat.accounts.length > 2 ? 's' : ''})` : ''}</dd>
                <dt>Claude Code</dt><dd>{chat.info.tools ? `${chat.info.tools} tools · ${chat.info.agents?.length ?? 0} agents · ${chat.info.skills ?? 0} skills` : 'not known until the chat\'s process runs'}</dd>
                <dt>Estate</dt><dd className={estate && estate.status !== 'connected' ? 'err' : undefined}>{estate ? `estate readings ${estate.status}` : 'estate readings: not known until the chat\'s process runs'}</dd>
                <dt>Context</dt><dd>{context ?? 'not reported yet'}</dd>
                <dt>Cost</dt><dd>{chat.costUsd > 0 ? `≈ $${chat.costUsd.toFixed(2)} at list price: what this chat would have cost; a subscription account is not charged per message` : 'nothing counted yet'}</dd>
              </dl>
            </div>
          </span>
        </div>
      </div>
    </section>
  );
}
