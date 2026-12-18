/**
 * Chat host: Claude Code itself, with everything it has (tools, agents, skills, commands), run in the
 * streaming form its own editor window uses, one process per chat, under one of the five accounts.
 * The page shows what Claude Code reports as it happens: text, thinking, every tool step, every
 * agent, and each request for a person's approval.
 *
 * Two kinds of chat. A development chat stands in one of the two repositories. A trading chat stands
 * in an empty folder. Both are handed the Core's own readings of the estate as tools, served by the
 * Core from what it already holds: a chat never reaches a box through this application.
 *
 * What this host decides, and nothing else does:
 *  - the program (Claude Code), the folder, the short environment and the arguments, all fixed here;
 *  - the deny rules of this seat, given to every chat, and checked again here for a shell command;
 *  - the account: the one a person chose, or, when they chose "automatic", the one with the most
 *    room, moving to the next when a limit is reached. A move is always written into the chat.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ACCOUNT_IDS, effective, isAccountId, modelUsed, type Account, type AccountId, type AccountManager } from './accounts.js';
import { BRIEF } from './brief.js';
import { REPOS, SessionError, cleanTitle, isRepo, sessionEnv, type Repo } from './sessions.js';

export interface Pipe {
  readonly pid: number;
  onLine(listener: (line: string) => void): void;
  onError(listener: (text: string) => void): void;
  onExit(listener: (code: number | null) => void): void;
  /** Writes one line. */
  write(text: string): void;
  kill(signal?: string): void;
}
export interface PipeOptions { readonly cwd: string; readonly env: Record<string, string> }
export type PipeSpawn = (file: string, args: readonly string[], options: PipeOptions) => Pipe;

export type ChatMode = 'trading' | 'dev';
export const MODELS = ['fable', 'opus', 'sonnet', 'haiku'] as const;
export type Model = (typeof MODELS)[number];
/** How a chat treats what needs approval. Nothing here lets a chat skip approval altogether. */
export const PERMISSIONS: Readonly<Record<ChatMode, readonly string[]>> = { trading: ['manual', 'plan'], dev: ['manual', 'acceptEdits', 'plan', 'auto'] };

/** How hard the model thinks before it answers. A person's choice per chat; a change takes effect when the chat's process next starts. */
export const EFFORTS = ['medium', 'high', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];
const DEFAULT_EFFORT: Readonly<Record<ChatMode, Effort>> = { trading: 'medium', dev: 'high' };

/**
 * What an answer rests on: one line per reading of the estate and per passage of the records that the turn
 * was given. Made by this host from the results of the turn's own tool steps, never from what the model says.
 */
export interface Source { readonly tool: string; readonly site: string | null; readonly title: string; readonly read: string | null; readonly state: 'fresh' | 'old' | 'past' | 'file'; readonly doc: number | null; readonly from: number | null; readonly path: string | null }
const SOURCE_HEAD = /^== (.{1,200}?) == (?:read ([^;]{1,40}); (fresh|OLD READING|PAST MOMENT)|from a file on this PC(?:; document (\d{1,9}) line (\d{1,7}))?)$/;
const MAX_SOURCES = 40;

export interface ToolPart {
  id: string;
  name: string;
  input: unknown;
  /** The input as it is being written, before it is whole. */
  partial: string;
  state: 'writing' | 'asking' | 'running' | 'done' | 'error' | 'refused';
  result: string | null;
  cut: boolean;
  ask: { requestId: string; kind: 'tool' | 'question' | 'plan'; always: string | null } | null;
  agent: { type: string; about: string; uses: number; tokens: number; status: string } | null;
}

export interface Item {
  readonly id: string;
  v: number;
  readonly kind: 'user' | 'text' | 'thinking' | 'tool' | 'note' | 'result';
  /** The tool step of the agent this belongs to, or null for the chat itself. */
  readonly parent: string | null;
  readonly at: number;
  text: string;
  done: boolean;
  by?: string;
  tone?: 'info' | 'warn' | 'error';
  tool?: ToolPart;
  result?: { ok: boolean; ms: number; costUsd: number | null; inTokens: number | null; outTokens: number | null; turns: number | null; reason: string; sources?: Source[] };
}

export interface ChatRecord {
  readonly id: string;
  readonly mode: ChatMode;
  readonly repo: Repo | null;
  title: string;
  account: AccountId;
  /** Every account this chat has run under, in order. */
  accounts: AccountId[];
  /** True when the application chooses the account and moves the chat when a limit is reached. */
  auto: boolean;
  model: Model;
  effort: Effort;
  permission: string;
  readonly by: string;
  readonly createdAt: string;
  lastActiveAt: string;
  /** True once Claude Code has finished a turn of it, so the next start is a resume. */
  started: boolean;
  costUsd: number;
  /** True once the title is a person's (given when the chat was made, or by a rename) or the chat has named itself: it is then never changed by the Core. */
  named: boolean;
}

/** The desk commands, in words: a chat that opens with one is called by it. */
const DESK_TITLES: Readonly<Record<string, string>> = { brief: 'Desk brief', handover: 'Handover', eod: 'End of day', seat: 'Seat', incident: 'Incident', explain: 'Explain' };
const AUTO_TITLE = 60;
const defaultTitle = (mode: ChatMode, repo: unknown): string => (mode === 'dev' ? `${String(repo)} chat` : 'Desk chat');

/**
 * The title a chat gives itself from the first message a person sends: its first line, at most 60 characters, cleaned
 * like every title. A desk command gives its name in words; any other command, and a line the scrub withholds, gives nothing.
 */
export function titleFrom(message: string, scrub: (text: string) => string): string {
  const lines = message.split('\n');
  const at = lines.findIndex((l) => l.trim());
  // A first line the scrub withholds, alone or because of the lines around it, names nothing.
  if (at < 0 || scrub(message).split('\n')[at] !== lines[at]) return '';
  const line = (lines[at] as string).replace(/\s+/g, ' ').trim();
  let words = line;
  if (line.startsWith('/')) {
    const m = /^\/([a-z]{1,20})(?: (.+))?$/.exec(line);
    const name = m ? DESK_TITLES[m[1] as string] : undefined;
    if (!name) return '';
    words = m?.[2] ? `${name}: ${m[2]}` : name;
  }
  const safe = scrub(words);
  if (safe !== words) return '';
  return cleanTitle(cleanTitle(safe).slice(0, AUTO_TITLE));
}

interface Live {
  rec: ChatRecord;
  proc: Pipe | null;
  token: string | null;
  state: 'idle' | 'ready' | 'working' | 'asking';
  status: string;
  items: Item[];
  loaded: boolean;
  v: number;
  seq: number;
  /** Streaming parts by message and index, and tool steps by their id. */
  open: Map<string, Item>;
  tools: Map<string, Item>;
  asks: Map<string, { item: Item; input: unknown; suggestions: unknown[] }>;
  info: Record<string, unknown>;
  waiters: Set<() => void>;
  limitHit: boolean;
  switched: boolean;
  errTail: string;
  idleSince: number;
  exited: Promise<void> | null;
  /** The last message a person sent, for the one retry after a start that could not find or could not begin its history. */
  lastText: string;
  retried: boolean;
  /** Accounts a refused message was already tried on: a message is moved to each account once at most. */
  tried: Set<AccountId>;
  /** What the running process has reported as its cost so far (it counts from its own start). */
  procCost: number;
}

export interface ChatOptions {
  readonly spawn: PipeSpawn;
  /** Absolute path of the Claude Code program. */
  readonly claude: string;
  readonly repos: Readonly<Record<Repo, string>>;
  readonly accounts: AccountManager;
  /** Folder for chats.json and the transcripts. */
  readonly dataDir: string;
  /** The settings file with the deny rules of this seat. */
  readonly denySettings: string;
  /** What that file held when the Core started. A chat is not started when the file no longer says the same. */
  readonly denyText?: string;
  /** Those rules as patterns (the parts of each, in order): a shell command that matches one is refused here as well. */
  readonly forbidden: readonly (readonly string[])[];
  /** The interface port: the estate tools are served there. */
  readonly port: number;
  /** Most Claude Code processes at once, terminal sessions included. */
  readonly cap: number;
  /** The other processes that take a place under the cap. */
  readonly others: () => number;
  /** What a chat may keep and show (the crude and non-display rule). */
  readonly scrub: (text: string) => string;
  readonly defaultModel?: Model;
  readonly idleMs?: number;
  readonly now?: () => number;
}

/** Files that would give every trading chat instructions, settings or tools of their own. */
const DESK_CONFIG = ['.claude', 'CLAUDE.md', 'CLAUDE.local.md', '.mcp.json'];
const MAX_CHATS = 200;
const MAX_ITEMS = 3000;
const MAX_TEXT = 200_000;
const MAX_RESULT = 30_000;
const MAX_INPUT_STRING = 12_000;
export const MAX_MESSAGE = 30_000;
const KINDS = ['user', 'text', 'thinking', 'tool', 'note', 'result'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const obj = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown, max = 400): string => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Sources read back from a kept transcript, as if someone else wrote them. */
function readSources(v: unknown): Source[] {
  return (Array.isArray(v) ? v : []).slice(0, MAX_SOURCES).map(obj).filter((x) => typeof x['title'] === 'string' && typeof x['tool'] === 'string').map((x) => ({
    tool: str(x['tool'], 40), site: str(x['site'], 10) || null, title: str(x['title'], 200), read: str(x['read'], 40) || null,
    state: x['state'] === 'fresh' ? 'fresh' as const : x['state'] === 'file' ? 'file' as const : x['state'] === 'past' ? 'past' as const : 'old' as const, doc: num(x['doc']), from: num(x['from']), path: str(x['path'], 300) || null,
  }));
}

export class ChatHost {
  private readonly chats = new Map<string, Live>();
  private readonly tokens = new Map<string, string>();
  private readonly file: string;
  private readonly dir: string;
  private readonly now: () => number;
  private readonly sweep: NodeJS.Timeout;
  /** Processes this host is stopping itself: their end is not reported as a failure. */
  private readonly ending = new WeakSet<Pipe>();
  /** Set when the Core closes: what was still on its way to a start (a move to another account) starts nothing after it. */
  private stopped = false;

  constructor(private readonly o: ChatOptions) {
    this.file = join(o.dataDir, 'chats.json');
    this.dir = join(o.dataDir, 'chat');
    this.now = o.now ?? Date.now;
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    chmodSync(this.dir, 0o700);
    // A token file of a Core that did not end cleanly opens nothing (the token lived in that Core), and is removed.
    for (const f of readdirSync(this.dir)) if (/^mcp-[0-9a-f-]{36}\.json$/.test(f)) rmSync(join(this.dir, f), { force: true });
    this.load();
    // A chat nobody has used for a while gives its place back. Its history stays; the next message reopens it.
    this.sweep = setInterval(() => { this.closeIdle(); }, 30_000);
    this.sweep.unref();
  }

  // ---------------------------------------------------------------- the list

  private load(): void {
    if (!existsSync(this.file)) return;
    try {
      const j = JSON.parse(readFileSync(this.file, 'utf8')) as { chats?: unknown[]; titles?: unknown };
      for (const raw of (Array.isArray(j.chats) ? j.chats : []).slice(0, MAX_CHATS)) {
        const r = obj(raw);
        const id = str(r['id'], 40);
        const mode = r['mode'] === 'dev' ? 'dev' : r['mode'] === 'trading' ? 'trading' : null;
        if (!UUID.test(id) || !mode || !isAccountId(r['account'])) continue;
        if (mode === 'dev' && !isRepo(r['repo'])) continue;
        const model = MODELS.find((m) => m === r['model']) ?? this.o.defaultModel ?? 'fable';
        const permission = PERMISSIONS[mode].find((p) => p === r['permission']) ?? 'manual';
        const rec: ChatRecord = {
          id, mode, repo: mode === 'dev' ? (r['repo'] as Repo) : null, title: cleanTitle(r['title']) || 'Chat', account: r['account'],
          accounts: (Array.isArray(r['accounts']) ? r['accounts'] : []).filter(isAccountId).slice(-12), auto: r['auto'] !== false, model, effort: EFFORTS.find((e) => e === r['effort']) ?? DEFAULT_EFFORT[mode], permission,
          by: str(r['by'], 80), createdAt: str(r['createdAt'], 40), lastActiveAt: str(r['lastActiveAt'], 40), started: r['started'] === true, costUsd: num(r['costUsd']) ?? 0,
          // A list written before chats named themselves: a chat that has had a turn, or has a title of its own, keeps its title.
          named: typeof r['named'] === 'boolean' ? r['named'] : r['started'] === true || (cleanTitle(r['title']) || 'Chat') !== defaultTitle(mode, r['repo']),
        };
        this.chats.set(id, this.fresh(rec, false));
      }
      // Once: a chat used before chats named themselves is called by the first message a person sent in it.
      if (j.titles !== 1) { for (const c of this.chats.values()) this.nameOld(c.rec); try { this.save(); } catch { /* tried again at the next start */ } }
    } catch { /* an unreadable list starts empty; Claude Code's own history files are untouched */ }
  }

  /** A chat that still carries the title every chat was given: the first line a person wrote in it, as the transcript keeps it (scrubbed), names it. */
  private nameOld(rec: ChatRecord): void {
    if (!rec.started || rec.title !== defaultTitle(rec.mode, rec.repo)) return;
    try {
      const f = this.transcript(rec.id);
      if (statSync(f).size > 64 * 1024 * 1024) return;
      const j = JSON.parse(readFileSync(f, 'utf8')) as { items?: unknown[] };
      for (const raw of Array.isArray(j.items) ? j.items : []) {
        const r = obj(raw);
        if (r['kind'] !== 'user' || typeof r['text'] !== 'string') continue;
        const t = titleFrom(r['text'].slice(0, 4000), this.o.scrub);
        if (t) { rec.title = t; rec.named = true; }
        return;
      }
    } catch { /* no transcript was kept: the chat keeps its title */ }
  }

  private fresh(rec: ChatRecord, loaded: boolean): Live {
    return { rec, proc: null, token: null, state: 'idle', status: '', items: [], loaded, v: 1, seq: 0, open: new Map(), tools: new Map(), asks: new Map(), info: {}, waiters: new Set(), limitHit: false, switched: false, errTail: '', idleSince: this.now(), exited: null, lastText: '', retried: false, tried: new Set(), procCost: 0 };
  }

  private save(): void {
    const chats = [...this.chats.values()].map((c) => c.rec);
    writeFileSync(`${this.file}.tmp`, `${JSON.stringify({ titles: 1, chats }, null, 1)}\n`, { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }

  private transcript(id: string): string {
    return join(this.dir, `${id}.json`);
  }

  private saveItems(c: Live): void {
    if (c.items.length > MAX_ITEMS) c.items = c.items.slice(-MAX_ITEMS);
    try {
      const f = this.transcript(c.rec.id);
      writeFileSync(`${f}.tmp`, JSON.stringify({ items: c.items }), { mode: 0o600 });
      renameSync(`${f}.tmp`, f);
    } catch { /* the chat goes on; only the page's copy of the history is not kept */ }
  }

  /** The transcript of a chat from before the Core was restarted. Read as if someone else wrote it. */
  private loadItems(c: Live): void {
    if (c.loaded) return;
    c.loaded = true;
    try {
      const j = JSON.parse(readFileSync(this.transcript(c.rec.id), 'utf8')) as { items?: unknown[] };
      for (const raw of (Array.isArray(j.items) ? j.items : []).slice(-MAX_ITEMS)) {
        const r = obj(raw);
        const kind = KINDS.find((k) => k === r['kind']) as Item['kind'] | undefined;
        if (!kind) continue;
        const item: Item = { id: `i${++c.seq}`, v: ++c.v, kind, parent: typeof r['parent'] === 'string' ? r['parent'].slice(0, 80) : null, at: num(r['at']) ?? 0, text: str(r['text'], MAX_TEXT), done: true };
        if (typeof r['by'] === 'string') item.by = r['by'].slice(0, 80);
        if (r['tone'] === 'warn' || r['tone'] === 'error' || r['tone'] === 'info') item.tone = r['tone'];
        if (kind === 'tool') {
          const t = obj(r['tool']);
          const was = str(t['state'], 12);
          const a = t['agent'] === null || t['agent'] === undefined ? null : obj(t['agent']);
          item.tool = {
            id: str(t['id'], 80), name: str(t['name'], 120), input: t['input'] ?? {}, partial: '', result: typeof t['result'] === 'string' ? t['result'].slice(0, MAX_RESULT + 200) : null, cut: t['cut'] === true, ask: null,
            state: was === 'done' || was === 'refused' ? was : 'error',
            agent: a ? { type: str(a['type'], 60), about: str(a['about'], 300), uses: num(a['uses']) ?? 0, tokens: num(a['tokens']) ?? 0, status: str(a['status'], 30) } : null,
          };
          if (item.tool.id) c.tools.set(item.tool.id, item);
        }
        if (kind === 'result') {
          const x = obj(r['result']);
          item.result = { ok: x['ok'] === true, ms: num(x['ms']) ?? 0, costUsd: num(x['costUsd']), inTokens: num(x['inTokens']), outTokens: num(x['outTokens']), turns: num(x['turns']), reason: str(x['reason'], 60), sources: readSources(x['sources']) };
        }
        c.items.push(item);
      }
    } catch { /* no transcript was kept */ }
  }

  private chat(id: unknown): Live {
    const c = typeof id === 'string' ? this.chats.get(id) : undefined;
    if (!c) throw new SessionError(404, 'no such chat');
    this.loadItems(c);
    return c;
  }

  private summary(c: Live): Record<string, unknown> {
    const r = c.rec;
    return {
      id: r.id, mode: r.mode, repo: r.repo, title: r.title, account: r.account, accountLabel: this.o.accounts.label(r.account), accounts: r.accounts, auto: r.auto,
      model: r.model, effort: r.effort, efforts: EFFORTS, permission: r.permission, by: r.by, createdAt: r.createdAt, lastActiveAt: r.lastActiveAt, state: c.state, status: c.status, costUsd: r.costUsd,
      asking: c.asks.size, info: c.info, permissions: PERMISSIONS[r.mode],
    };
  }

  list(): Record<string, unknown> {
    const chats = [...this.chats.values()].sort((a, b) => b.rec.lastActiveAt.localeCompare(a.rec.lastActiveAt)).map((c) => this.summary(c));
    return { chats, cap: this.o.cap, running: this.running() + this.o.others(), models: MODELS, repos: REPOS, defaultModel: this.o.defaultModel ?? 'fable' };
  }

  /** The records the chats rested an answer on, most used first: from the sources kept with each finished turn. Counts and paths, no text. */
  recordsUsed(limit = 12): { doc: number; path: string; title: string; uses: number; lastAt: string }[] {
    const by = new Map<string, { doc: number; path: string; title: string; uses: number; lastAt: string }>();
    for (const c of this.chats.values()) {
      this.loadItems(c);
      for (const it of c.items) {
        for (const s of it.result?.sources ?? []) {
          if (s.state !== 'file' || s.doc === null || s.path === null) continue;
          const x = by.get(s.path) ?? { doc: s.doc, path: s.path, title: s.title, uses: 0, lastAt: c.rec.lastActiveAt };
          x.uses += 1; x.doc = s.doc; if (c.rec.lastActiveAt > x.lastAt) x.lastAt = c.rec.lastActiveAt;
          by.set(s.path, x);
        }
      }
    }
    return [...by.values()].sort((a, b) => b.uses - a.uses || a.path.localeCompare(b.path)).slice(0, limit);
  }

  /** The model a new chat starts with. */
  defaultModel(): Model { return this.o.defaultModel ?? 'fable'; }

  /** The chats of one kind in which a person or Claude Code wrote the words, newest first, each with the passage. */
  search(q: unknown, mode: unknown): Record<string, unknown> {
    // The words as they were typed, whatever signs they hold ("P&L", "12:30"): each is looked for as it stands, in any case.
    const words = (typeof q === 'string' ? q : '').toLowerCase().split(/\s+/).filter((w) => w.length >= 2).slice(0, 8);
    if (words.length === 0) return { hits: [] };
    const hits: Record<string, unknown>[] = [];
    for (const c of [...this.chats.values()].sort((a, b) => b.rec.lastActiveAt.localeCompare(a.rec.lastActiveAt))) {
      if ((mode === 'trading' || mode === 'dev') && c.rec.mode !== mode) continue;
      this.loadItems(c);
      const inTitle = words.every((w) => c.rec.title.toLowerCase().includes(w));
      const found = c.items.find((i) => (i.kind === 'user' || i.kind === 'text') && i.parent === null && words.every((w) => i.text.toLowerCase().includes(w)));
      if (!inTitle && !found) continue;
      let snippet = '';
      if (found) { const low = found.text.toLowerCase(); const at = Math.max(0, low.indexOf(words[0] as string) - 60); snippet = `${at > 0 ? '…' : ''}${found.text.slice(at, at + 220).replace(/\s+/g, ' ')}${found.text.length > at + 220 ? '…' : ''}`; }
      hits.push({ id: c.rec.id, mode: c.rec.mode, title: c.rec.title, lastActiveAt: c.rec.lastActiveAt, by: found?.kind === 'user' ? 'you' : found ? 'Claude Code' : 'title', snippet: this.o.scrub(snippet) });
      if (hits.length >= 30) break;
    }
    return { hits };
  }

  /** Chat processes that are alive. Each takes a place under the cap. */
  running(): number {
    return [...this.chats.values()].filter((c) => c.proc !== null).length;
  }

  /** How many chats are running under an account. */
  inUse(account: AccountId): number {
    return [...this.chats.values()].filter((c) => c.proc !== null && c.rec.account === account).length;
  }

  // ---------------------------------------------------------------- the transcript

  private bump(c: Live, item?: Item): void {
    c.v += 1;
    if (item) item.v = c.v;
    if (c.waiters.size === 0) return;
    const waiting = [...c.waiters];
    c.waiters.clear();
    // A short pause, so a burst of small changes is answered as one.
    setTimeout(() => { for (const w of waiting) w(); }, 40);
  }

  private add(c: Live, kind: Item['kind'], parent: string | null, text: string, more: Partial<Item> = {}): Item {
    const item: Item = { id: `i${++c.seq}`, v: 0, kind, parent, at: this.now(), text, done: kind !== 'text' && kind !== 'thinking', ...more };
    c.items.push(item);
    this.bump(c, item);
    return item;
  }

  private note(c: Live, text: string, tone: Item['tone'] = 'info'): void {
    this.add(c, 'note', null, text, { tone });
  }

  /** What the page gets: the chat as it stands, and every part that changed since the version it holds. */
  private view(c: Live, after: number): Record<string, unknown> {
    const reset = after > c.v;
    const items = c.items.filter((i) => reset || i.v > after).map((i) => (i.kind === 'tool' ? (i.tool?.partial ? { ...i, tool: { ...i.tool, partial: this.o.scrub(i.tool.partial) } } : i) : i.done ? i : { ...i, text: this.o.scrub(i.text) }));
    return { chat: this.summary(c), v: c.v, reset, items };
  }

  /** Answers at once when something changed since `after`; otherwise when something does, or after `waitMs`. */
  poll(id: unknown, after: number, waitMs: number): Promise<Record<string, unknown>> {
    const c = this.chat(id);
    if (c.v !== after || waitMs <= 0) return Promise.resolve(this.view(c, after));
    return new Promise((done) => {
      const wake = (): void => { clearTimeout(timer); c.waiters.delete(wake); done(this.view(c, after)); };
      const timer = setTimeout(wake, waitMs);
      timer.unref();
      c.waiters.add(wake);
    });
  }

  // ---------------------------------------------------------------- starting and stopping

  create(input: { mode: unknown; repo?: unknown; title?: unknown; model?: unknown; account?: unknown; permission?: unknown }, by: string): Record<string, unknown> {
    const mode = input.mode === 'dev' ? 'dev' : input.mode === 'trading' ? 'trading' : null;
    if (!mode) throw new SessionError(400, 'a chat is for trading or for development');
    if (mode === 'dev' && !isRepo(input.repo)) throw new SessionError(400, 'unknown repository');
    if (mode === 'dev' && !existsSync(this.o.repos[input.repo as Repo])) throw new SessionError(409, `${String(input.repo)} is not cloned on this PC`);
    if (this.chats.size >= MAX_CHATS) throw new SessionError(409, `the list holds ${MAX_CHATS} chats; forget some first`);
    const model = input.model === undefined ? this.o.defaultModel ?? 'fable' : MODELS.find((m) => m === input.model);
    if (!model) throw new SessionError(400, 'unknown model');
    const permission = input.permission === undefined ? 'manual' : PERMISSIONS[mode].find((p) => p === input.permission);
    if (!permission) throw new SessionError(400, 'unknown permission mode');
    const auto = input.account === undefined || input.account === 'auto';
    if (!auto && !isAccountId(input.account)) throw new SessionError(400, 'unknown account');
    // With no account that has room, one whose login stands comes before one whose login ended.
    const account = auto ? this.best(null, model) ?? this.connected().find((a) => this.o.accounts.get(a).login.state !== 'ended') ?? this.connected()[0] ?? 'a1' : (input.account as AccountId);
    const at = new Date(this.now()).toISOString();
    const given = cleanTitle(typeof input.title === 'string' ? this.o.scrub(input.title) : input.title);
    const rec: ChatRecord = {
      id: randomUUID(), mode, repo: mode === 'dev' ? (input.repo as Repo) : null, title: given || defaultTitle(mode, input.repo),
      account, accounts: [account], auto, model, effort: DEFAULT_EFFORT[mode], permission, by: by.slice(0, 80), createdAt: at, lastActiveAt: at, started: false, costUsd: 0, named: given !== '',
    };
    const c = this.fresh(rec, true);
    this.chats.set(rec.id, c);
    this.save();
    return this.summary(c);
  }

  private connected(): AccountId[] {
    return ACCOUNT_IDS.filter((a) => this.o.accounts.connected(a));
  }

  /** The account with the most room this week for the model, that can take work now, other than `except`. */
  private best(except: AccountId | null, model: string, tried: ReadonlySet<AccountId> = new Set()): AccountId | null {
    const fit = ACCOUNT_IDS.filter((a) => a !== except && !tried.has(a) && this.o.accounts.fit(a, model)).map((a) => this.o.accounts.get(a));
    // A model can be at its own weekly limit while the week has room: the fuller of the two counts.
    const week = (a: Account): number => Math.max(effective(a.usage.sevenDay), modelUsed(a, model, this.now()));
    fit.sort((a, b) => week(a) - week(b) || effective(a.usage.fiveHour) - effective(b.usage.fiveHour) || a.id.localeCompare(b.id));
    return fit[0]?.id ?? null;
  }

  /** Moves the chat's record to another account and says so in the chat. The process is started by the caller. */
  private move(c: Live, to: AccountId, why: string): void {
    const from = c.rec.account;
    if (from === to) return;
    if (c.rec.started) this.o.accounts.shareSession(from, to, c.rec.id);
    c.rec.account = to;
    c.rec.accounts = [...c.rec.accounts, to].slice(-12);
    c.switched = c.rec.started;
    this.note(c, `${why} The chat continues on ${this.o.accounts.label(to)} (it was on ${this.o.accounts.label(from)}).`, 'warn');
    this.save();
  }

  private launch(c: Live): void {
    const r = c.rec;
    if (this.stopped) throw new SessionError(409, 'The application is closing: no chat is started.');
    if (!this.o.accounts.connected(r.account)) throw new SessionError(409, `${this.o.accounts.label(r.account)} is not connected. Connect it on the Accounts page.`);
    // A login file is not a login: when Claude Code itself says the login ended, a chat there would only be told to log in.
    if (this.o.accounts.get(r.account).login.state === 'ended') throw new SessionError(409, `The login of ${this.o.accounts.label(r.account)} has ended. Log in again on the Accounts page.`);
    if (this.running() + this.o.others() >= this.o.cap) throw new SessionError(409, `${this.o.cap} sessions are already running; stop one first`);
    const cwd = r.mode === 'dev' ? this.o.repos[r.repo as Repo] : this.o.accounts.deskDir();
    // The rules every chat runs under are the ones the Core started with, and a trading chat stands in a folder that configures nothing.
    if (this.o.denyText !== undefined) {
      let now: string | null = null;
      try { now = readFileSync(this.o.denySettings, 'utf8'); } catch { /* refused below */ }
      if (now !== this.o.denyText) throw new SessionError(409, 'The deny rules of this seat changed since the Core started. No chat is started until a person has looked at them and restarted the Core.');
    }
    if (r.mode === 'trading') {
      const found = DESK_CONFIG.filter((f) => existsSync(join(cwd, f)));
      if (found.length) throw new SessionError(409, `The desk folder holds ${found.join(', ')}, which would configure every trading chat. A person must remove it first.`);
      // The folders above it, up to the accounts folder and no further: what the home folder holds is the user's own.
      const above = this.o.accounts.briefedAbove(cwd);
      if (above.length) throw new SessionError(409, `A folder above the desk folder holds ${above.join(', ')}, which would instruct every trading chat. A person must remove it first.`);
    }
    const token = randomBytes(32).toString('hex');
    const mcpFile = join(this.dir, `mcp-${r.id}.json`);
    rmSync(mcpFile, { force: true });
    writeFileSync(mcpFile, JSON.stringify({ mcpServers: { estate: { type: 'http', url: `http://127.0.0.1:${this.o.port}/mcp`, headers: { Authorization: `Bearer ${token}` }, alwaysLoad: true } } }), { mode: 0o600, flag: 'wx' });
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-prompt-tool', 'stdio', '--permission-mode', r.permission, '--model', r.model, '--settings', this.o.denySettings, '--mcp-config', mcpFile, '--allowedTools', 'mcp__estate', '--append-system-prompt', BRIEF[r.mode], '--effort', r.effort, '--forward-subagent-text', ...(r.mode === 'trading' ? ['--strict-mcp-config'] : []), ...(r.started ? ['--resume', r.id] : ['--session-id', r.id]), ...(c.switched ? ['--allow-account-switch'] : [])];
    const proc = this.o.spawn(this.o.claude, args, { cwd, env: sessionEnv(this.o.accounts, r.account) });
    c.proc = proc;
    c.token = token;
    this.tokens.set(token, r.id);
    c.state = 'ready';
    c.status = '';
    c.errTail = '';
    c.limitHit = false;
    c.switched = false;
    c.procCost = 0;
    c.idleSince = this.now();
    let ended: () => void = () => { /* set below */ };
    c.exited = new Promise<void>((done) => { ended = done; });
    proc.onLine((line) => { if (c.proc === proc) { try { this.event(c, line); } catch { /* one line this host could not read does not end the chat */ } } });
    proc.onError((text) => { c.errTail = (c.errTail + text).slice(-1500); });
    proc.onExit((code) => {
      if (c.proc !== proc) { ended(); return; }
      this.tokens.delete(token);
      rmSync(mcpFile, { force: true });
      const was = c.state;
      c.proc = null; c.token = null; c.state = 'idle'; c.status = '';
      this.settle(c, this.ending.has(proc) ? 'Stopped.' : 'Claude Code ended before this finished.');
      // A history that is not where Claude Code looks for it, or one that is there when none was expected, would fail
      // every start the same way: the chat is started the other way instead, and the message is sent once more.
      const lost = r.started && /No conversation found/i.test(c.errTail);
      const there = !r.started && /already in use/i.test(c.errTail);
      if ((lost || there) && !this.ending.has(proc)) {
        r.started = there;
        this.save();
        if (lost) this.note(c, 'Claude Code could not find the earlier history of this chat under this account. It starts afresh; what is shown above stays on the page only.', 'warn');
        if (was === 'working' && c.lastText && !c.retried && this.chats.get(r.id) === c) {
          c.retried = true;
          try { this.launch(c); this.put(c, c.lastText); } catch (e) { this.note(c, e instanceof SessionError ? e.message : 'The chat could not be started again.', 'error'); }
        }
      }
      else if ((was === 'working' || was === 'asking') && !this.ending.has(proc)) this.note(c, `Claude Code ended${code !== null ? ` (exit code ${code})` : ''}.${c.errTail ? ` ${this.o.scrub(c.errTail.trim()).slice(-400)}` : ''}`, 'error');
      this.bump(c);
      this.saveItems(c);
      ended();
    });
    this.bump(c);
  }

  /** Parts still open when a turn or the process ends are closed, so nothing is shown as running for ever. */
  private settle(c: Live, why: string): void {
    for (const [, a] of c.asks) { if (a.item.tool) { a.item.tool.ask = null; } }
    c.asks.clear();
    for (const i of c.items) {
      if (i.kind === 'tool' && i.tool && i.tool.partial) { i.tool.partial = ''; this.bump(c, i); }
      if (i.kind === 'tool' && i.tool && (i.tool.state === 'writing' || i.tool.state === 'running' || i.tool.state === 'asking')) { i.tool.state = 'error'; i.tool.result ??= why; this.bump(c, i); }
      else if (!i.done) { i.done = true; i.text = this.o.scrub(i.text); this.bump(c, i); }
    }
    c.open.clear();
  }

  private async end(c: Live): Promise<void> {
    const proc = c.proc;
    if (!proc) return;
    this.ending.add(proc);
    proc.kill('SIGTERM');
    const timer = setTimeout(() => { proc.kill('SIGKILL'); }, 4000);
    // A process whose end is never reported does not hold its place for ever.
    const lost = new Promise<void>((done) => { setTimeout(done, 9000).unref(); });
    await Promise.race([c.exited ?? Promise.resolve(), lost]);
    clearTimeout(timer);
    if (c.proc === proc) { c.proc = null; if (c.token) this.tokens.delete(c.token); c.token = null; c.state = 'idle'; this.settle(c, 'stopped'); this.bump(c); }
  }

  private closeIdle(): void {
    const limit = this.o.idleMs ?? 20 * 60_000;
    for (const c of this.chats.values()) if (c.proc && c.state === 'ready' && this.now() - c.idleSince > limit) void this.end(c);
  }

  async stopAll(): Promise<void> {
    this.stopped = true;
    clearInterval(this.sweep);
    await Promise.all([...this.chats.values()].map((c) => this.end(c)));
  }

  // ---------------------------------------------------------------- what a person does

  /** A message from a person. Starts Claude Code for the chat if it is not running, on the right account. */
  async send(id: unknown, raw: unknown, by: string): Promise<Record<string, unknown>> {
    const c = this.chat(id);
    if (typeof raw !== 'string') throw new SessionError(400, 'give a message');
     
    const text = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f‪-‮⁦-⁩]/g, ' ').trim();
    if (text.length < 1) throw new SessionError(400, 'the message is empty');
    if (text.length > MAX_MESSAGE) throw new SessionError(400, `a message is at most ${MAX_MESSAGE} characters`);
    if (c.state === 'asking') throw new SessionError(409, 'answer the open request first, or stop the turn');
    // The account is looked at between turns only: a turn that is running is never moved.
    if (c.rec.auto && c.state !== 'working' && !this.o.accounts.fit(c.rec.account, c.rec.model)) {
      const next = this.best(c.rec.account, c.rec.model);
      if (next) { await this.end(c); if (this.chats.get(c.rec.id) !== c) throw new SessionError(404, 'no such chat'); this.move(c, next, !this.o.accounts.connected(c.rec.account) ? `${this.o.accounts.label(c.rec.account)} is not connected.` : this.o.accounts.get(c.rec.account).login.state === 'ended' ? `The login of ${this.o.accounts.label(c.rec.account)} has ended.` : `${this.o.accounts.label(c.rec.account)} is at its limit.`); }
    }
    // A process this host is ending (an idle close, a change of effort or account, a stop) takes no message: it would be
    // lost with it. Its end is waited for, and the chat starts again below.
    if (c.proc && this.ending.has(c.proc)) { await this.end(c); if (this.chats.get(c.rec.id) !== c) throw new SessionError(404, 'no such chat'); }
    if (!c.proc) this.launch(c);
    // What goes to Claude Code is what the chat keeps: a line with a crude price is not forwarded either.
    const safe = this.o.scrub(text);
    // A chat nobody named is called by the first message a person sends. A person's title is never changed.
    if (!c.rec.named) { const t = titleFrom(text, this.o.scrub); if (t) { c.rec.title = t; c.rec.named = true; } }
    this.add(c, 'user', null, safe, { by: by.slice(0, 80) });
    c.lastText = safe; c.retried = false; c.tried = new Set();
    this.put(c, safe);
    return this.summary(c);
  }

  private put(c: Live, text: string): void {
    c.state = 'working';
    c.status = 'starting';
    c.rec.lastActiveAt = new Date(this.now()).toISOString();
    c.proc?.write(JSON.stringify({ type: 'user', message: { role: 'user', content: text } }));
    this.bump(c);
    this.save();
  }

  /** A person's answer to a request for approval, to a question Claude Code asked, or to a plan. */
  permit(id: unknown, input: { requestId: unknown; allow: unknown; always?: unknown; answers?: unknown; message?: unknown }): Record<string, unknown> {
    const c = this.chat(id);
    const a = typeof input.requestId === 'string' ? c.asks.get(input.requestId) : undefined;
    if (!a || !c.proc) throw new SessionError(409, 'that request is no longer open');
    const requestId = input.requestId as string;
    let response: Record<string, unknown>;
    if (input.allow === true) {
      const answers: Record<string, string> = {};
      for (const [k, v] of Object.entries(obj(input.answers)).slice(0, 8)) if (typeof v === 'string') answers[k.slice(0, 600)] = this.o.scrub(v.slice(0, 2000));
      // What a person writes here goes to Claude Code like a message: a line with a crude price is not forwarded.
      const updatedInput = Object.keys(answers).length > 0 ? { ...obj(a.input), answers } : a.input;
      response = { behavior: 'allow', updatedInput, ...(input.always === true && a.suggestions.length > 0 ? { updatedPermissions: a.suggestions } : {}) };
    } else {
      response = { behavior: 'deny', message: this.o.scrub(str(input.message, 2000)).trim() || 'The operator refused this.' };
    }
    c.proc.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } }));
    c.asks.delete(requestId);
    if (a.item.tool) { a.item.tool.ask = null; a.item.tool.state = input.allow === true ? 'running' : 'refused'; }
    // The mode the page shows is the one in force: "always" may have accepted edits, and an approved plan ends planning.
    if (input.allow === true && input.always === true && a.suggestions.some((x) => obj(x)['type'] === 'setMode') && c.rec.permission !== 'acceptEdits') { c.rec.permission = 'acceptEdits'; this.note(c, 'Approval: acceptEdits, for the rest of this chat.'); this.save(); }
    else if (input.allow === true && a.item.tool?.name === 'ExitPlanMode' && c.rec.permission === 'plan') { c.rec.permission = 'manual'; this.control(c, { subtype: 'set_permission_mode', mode: 'default' }); this.note(c, 'The plan was approved. Approval: manual.'); this.save(); }
    this.bump(c, a.item);
    if (c.asks.size === 0 && c.state === 'asking') { c.state = 'working'; this.bump(c); }
    return this.summary(c);
  }

  private control(c: Live, request: Record<string, unknown>): void {
    c.proc?.write(JSON.stringify({ type: 'control_request', request_id: randomUUID(), request }));
  }

  async action(id: unknown, action: unknown, value: unknown): Promise<Record<string, unknown>> {
    const c = this.chat(id);
    switch (action) {
      case 'interrupt':
        if (c.proc && (c.state === 'working' || c.state === 'asking')) this.control(c, { subtype: 'interrupt' });
        break;
      case 'stop': await this.end(c); this.saveItems(c); break;
      case 'forget': {
        await this.end(c);
        this.chats.delete(c.rec.id);
        rmSync(this.transcript(c.rec.id), { force: true });
        this.save();
        return { ok: true };
      }
      case 'rename': {
        const t = cleanTitle(typeof value === 'string' ? this.o.scrub(value) : value);
        if (!t) throw new SessionError(400, 'a title is 1 to 80 characters');
        c.rec.title = t; c.rec.named = true;
        break;
      }
      case 'model': {
        const m = MODELS.find((x) => x === value);
        if (!m) throw new SessionError(400, 'unknown model');
        // A running Claude Code says so itself; a sleeping chat starts with the new model at its next message.
        if (m !== c.rec.model) { c.rec.model = m; if (c.proc) this.control(c, { subtype: 'set_model', model: m }); else this.note(c, `Model: ${m}.`); }
        break;
      }
      case 'effort': {
        const e = EFFORTS.find((x) => x === value);
        if (!e) throw new SessionError(400, 'unknown effort');
        if (c.state === 'working' || c.state === 'asking') throw new SessionError(409, 'stop the turn first');
        // Claude Code takes the effort when it starts: a chat that is open is closed here and reopens, with its history, at the next message.
        if (e !== c.rec.effort) { c.rec.effort = e; await this.end(c); this.note(c, `Effort: ${e === 'medium' ? 'standard' : e === 'max' ? 'maximum' : e}.`); }
        break;
      }
      case 'permission': {
        const p = PERMISSIONS[c.rec.mode].find((x) => x === value);
        if (!p) throw new SessionError(400, 'unknown permission mode');
        if (p !== c.rec.permission) { c.rec.permission = p; this.control(c, { subtype: 'set_permission_mode', mode: p === 'manual' ? 'default' : p }); this.note(c, `Approval: ${p}.`); }
        break;
      }
      case 'account': {
        // A person's choice. "auto" hands the choice back to the application.
        if (value === 'auto') { c.rec.auto = true; break; }
        if (!isAccountId(value)) throw new SessionError(400, 'unknown account');
        if (!this.o.accounts.connected(value)) throw new SessionError(409, `${this.o.accounts.label(value)} is not connected`);
        if (this.o.accounts.get(value).login.state === 'ended') throw new SessionError(409, `The login of ${this.o.accounts.label(value)} has ended. Log in again on the Accounts page.`);
        if (c.state === 'working' || c.state === 'asking') throw new SessionError(409, 'stop the turn first');
        c.rec.auto = false;
        if (value !== c.rec.account) { await this.end(c); this.move(c, value, 'Moved by a person.'); }
        break;
      }
      default: throw new SessionError(400, 'unknown action');
    }
    this.bump(c);
    this.save();
    return this.summary(c);
  }

  // ---------------------------------------------------------------- the estate tools

  /** The chat a token of the estate tools belongs to. A token lives as long as the process it was made for. */
  byToken(token: string | null): string | null {
    return token === null ? null : this.tokens.get(token) ?? null;
  }

  // ---------------------------------------------------------------- what Claude Code reports

  private clean(v: unknown, depth = 0, hot = false): unknown {
    if (typeof v === 'string') { const s = this.o.scrub(v); return s.length > MAX_INPUT_STRING ? `${s.slice(0, MAX_INPUT_STRING)}\n… (${s.length - MAX_INPUT_STRING} more characters)` : s; }
    if (hot && typeof v === 'number') return '[withheld: non-display instrument]';
    if (depth > 5) return null;
    if (Array.isArray(v)) return v.slice(0, 60).map((x) => this.clean(x, depth + 1, hot));
    if (v !== null && typeof v === 'object') {
      const entries = Object.entries(v).slice(0, 60);
      // A figure that stands beside a crude name in the same object is a crude price, whichever field holds it, and so is
      // one in a list or an object under it: the name covers everything below.
      const here = hot || entries.some(([k, x]) => this.named(k) || (typeof x === 'string' && x.length < 400 && this.named(x)));
      return Object.fromEntries(entries.map(([k, x]) => [k.slice(0, 80), this.clean(x, depth + 1, here)]));
    }
    return v;
  }

  /** True when a text names something whose figures are not shown. */
  private named(text: string): boolean {
    const probe = `${text.replace(/\n/g, ' ')} 1`;
    return this.o.scrub(probe) !== probe;
  }

  private toolItem(c: Live, id: string, name: string, parent: string | null): Item {
    const known = c.tools.get(id);
    if (known) return known;
    const item = this.add(c, 'tool', parent, '', { tool: { id, name: name.slice(0, 120), input: {}, partial: '', state: 'writing', result: null, cut: false, ask: null, agent: null } });
    c.tools.set(id, item);
    return item;
  }

  private resultText(content: unknown): string {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content.map((b) => { const x = obj(b); return x['type'] === 'text' ? str(x['text'], MAX_RESULT) : x['type'] === 'tool_reference' ? `[tool loaded: ${str(x['tool_name'], 120)}]` : x['type'] === 'image' ? '[image]' : ''; }).filter(Boolean).join('\n');
  }

  private event(c: Live, line: string): void {
    const j = obj(JSON.parse(line));
    const parent = typeof j['parent_tool_use_id'] === 'string' ? j['parent_tool_use_id'].slice(0, 80) : null;
    switch (j['type']) {
      case 'system': this.system(c, j); return;
      case 'stream_event': this.stream(c, obj(j['event']), str(j['api_message_id'], 80), parent); return;
      case 'assistant': {
        const m = obj(j['message']);
        const mid = str(m['id'], 80);
        // What the model was sent for this step is the size of the chat's context now: Claude Code's own count, a number.
        if (parent === null && m['usage'] !== undefined) { const mu = obj(m['usage']); const n = (num(mu['input_tokens']) ?? 0) + (num(mu['cache_read_input_tokens']) ?? 0) + (num(mu['cache_creation_input_tokens']) ?? 0); if (n > 0) c.info['context'] = n; }
        for (const raw of Array.isArray(m['content']) ? m['content'] : []) {
          const b = obj(raw);
          if (b['type'] === 'tool_use') {
            const item = this.toolItem(c, str(b['id'], 80), str(b['name'], 120), parent);
            const t = item.tool as ToolPart;
            t.input = this.clean(b['input']); t.partial = '';
            if (t.state === 'writing') t.state = 'running';
            this.bump(c, item);
          } else if (b['type'] === 'text' || b['type'] === 'thinking') {
            const kind = b['type'];
            const full = str(kind === 'text' ? b['text'] : b['thinking'], MAX_TEXT);
            const open = [...c.open.entries()].find(([k, i]) => k.startsWith(`${mid}:`) && i.kind === kind && !i.done);
            const item = open ? open[1] : this.add(c, kind, parent, '');
            if (open) c.open.delete(open[0]);
            item.text = this.o.scrub(full || kind === 'text' ? full : item.text);
            item.done = true;
            this.bump(c, item);
          }
        }
        if (typeof j['error'] === 'string') c.status = '';
        return;
      }
      case 'user': {
        const content = obj(j['message'])['content'];
        if (typeof content === 'string') {
          const out = /<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/.exec(content);
          if (out && out[1]?.trim()) this.note(c, this.o.scrub(out[1].trim()).slice(0, 2000));
          return;
        }
        for (const raw of Array.isArray(content) ? content : []) {
          const b = obj(raw);
          if (b['type'] === 'tool_result') {
            const item = c.tools.get(str(b['tool_use_id'], 80));
            if (!item?.tool) continue;
            const text = this.o.scrub(this.resultText(b['content']));
            // What the Core said when it refused a step stays; Claude Code only repeats it.
            if (!(item.tool.state === 'refused' && item.tool.result !== null)) { item.tool.cut = text.length > MAX_RESULT; item.tool.result = text.slice(0, MAX_RESULT); }
            item.tool.ask = null;
            if (item.tool.state !== 'refused') item.tool.state = b['is_error'] === true ? 'error' : 'done';
            this.bump(c, item);
          } else if (b['type'] === 'text' && parent === null && /^\[Request interrupted/.test(str(b['text']))) this.note(c, 'Stopped by a person.', 'warn');
        }
        return;
      }
      case 'rate_limit_event': {
        const info = obj(j['rate_limit_info']);
        this.o.accounts.noteLimits(c.rec.account, info);
        if (info['status'] === 'rejected') c.limitHit = true;
        return;
      }
      case 'control_request': this.asked(c, str(j['request_id'], 80), obj(j['request'])); return;
      case 'control_cancel_request': {
        const a = c.asks.get(str(j['request_id'], 80));
        if (!a) return;
        c.asks.delete(str(j['request_id'], 80));
        if (a.item.tool) { a.item.tool.ask = null; if (a.item.tool.state === 'asking') a.item.tool.state = 'error'; a.item.tool.result ??= 'The request was withdrawn.'; }
        if (c.asks.size === 0 && c.state === 'asking') c.state = 'working';
        this.bump(c, a.item);
        return;
      }
      case 'control_response': {
        // A setting Claude Code did not take is said in the chat, so the page never shows one that is not in force.
        const r = obj(j['response']);
        if (r['subtype'] === 'error') this.note(c, `Claude Code did not accept a change: ${this.o.scrub(str(r['error'], 300))}`, 'warn');
        return;
      }
      case 'result': this.finished(c, j); return;
      default: return;
    }
  }

  private system(c: Live, j: Record<string, unknown>): void {
    const tool = typeof j['tool_use_id'] === 'string' ? c.tools.get(j['tool_use_id']) : undefined;
    switch (j['subtype']) {
      case 'init': {
        const names = (v: unknown, max: number): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, max).map((x) => x.slice(0, 80)) : []);
        c.info = {
          model: str(j['model'], 60), permissionMode: str(j['permissionMode'], 30), version: str(j['claude_code_version'], 30), tools: names(j['tools'], 400).length,
          commands: names(j['slash_commands'], 200), agents: names(j['agents'], 60), skills: names(j['skills'], 200).length,
          mcp: (Array.isArray(j['mcp_servers']) ? j['mcp_servers'] : []).slice(0, 20).map((s) => ({ name: str(obj(s)['name'], 60), status: str(obj(s)['status'], 30) })),
        };
        // Claude Code has opened the session under this id: from here on it is resumed, never begun again.
        if (!c.rec.started) { c.rec.started = true; this.save(); }
        this.bump(c);
        return;
      }
      case 'status': c.status = str(j['status'], 40); this.bump(c); return;
      case 'api_retry': {
        // Claude Code waits and tries again by itself: the page says so, with the time an account's limit ends when that is the reason.
        const until = num(obj(j['usage_limit'])['resets_at']);
        const why = str(j['error'], 30) === 'rate_limit' ? 'the account is at a limit' : str(j['error'], 30) === 'overloaded' ? 'Anthropic is busy' : 'the request failed';
        c.status = `waiting: ${why}${until !== null ? `, until ${new Date(until * 1000).toISOString().slice(11, 16)} UTC` : ''}; try ${String(num(j['attempt']) ?? 1)}`;
        this.bump(c);
        return;
      }
      case 'task_started':
        if (tool?.tool) { tool.tool.agent = { type: str(j['subagent_type'], 60), about: this.o.scrub(str(j['description'], 300)), uses: 0, tokens: 0, status: 'running' }; this.bump(c, tool); }
        return;
      case 'task_progress':
        if (tool?.tool?.agent) { const u = obj(j['usage']); tool.tool.agent.about = this.o.scrub(str(j['description'], 300)) || tool.tool.agent.about; tool.tool.agent.uses = num(u['tool_uses']) ?? tool.tool.agent.uses; tool.tool.agent.tokens = num(u['total_tokens']) ?? tool.tool.agent.tokens; this.bump(c, tool); }
        return;
      case 'task_notification':
        if (tool?.tool?.agent) { tool.tool.agent.status = str(j['status'], 30) || 'done'; this.bump(c, tool); }
        return;
      case 'compact_boundary': this.note(c, 'Claude Code summarised the earlier part of this chat to make room.'); return;
      default: return;
    }
  }

  private stream(c: Live, e: Record<string, unknown>, mid: string, parent: string | null): void {
    const key = `${mid}:${String(num(e['index']) ?? 0)}`;
    if (e['type'] === 'content_block_start') {
      const b = obj(e['content_block']);
      if (b['type'] === 'text' || b['type'] === 'thinking') c.open.set(key, this.add(c, b['type'], parent, ''));
      else if (b['type'] === 'tool_use') c.open.set(key, this.toolItem(c, str(b['id'], 80), str(b['name'], 120), parent));
      // A turn that was waiting in Claude Code's own queue has begun.
      if (c.state === 'ready' && parent === null) { c.state = 'working'; this.bump(c); }
      if (c.status) { c.status = ''; this.bump(c); }
      return;
    }
    const item = c.open.get(key);
    if (!item) return;
    if (e['type'] === 'content_block_delta') {
      const d = obj(e['delta']);
      if (d['type'] === 'text_delta' && item.kind === 'text') item.text = (item.text + str(d['text'], MAX_TEXT)).slice(0, MAX_TEXT);
      else if (d['type'] === 'thinking_delta' && item.kind === 'thinking') item.text = (item.text + str(d['thinking'], MAX_TEXT)).slice(0, MAX_TEXT);
      else if (d['type'] === 'input_json_delta' && item.tool) item.tool.partial = (item.tool.partial + str(d['partial_json'], MAX_TEXT)).slice(0, MAX_TEXT);
      else return;
      this.bump(c, item);
    } else if (e['type'] === 'content_block_stop' && item.tool) {
      // The whole input arrives again with the message; until then the page shows what was written.
      c.open.delete(key);
    }
  }

  /** Claude Code asks whether it may use a tool, asks the person a question, or presents a plan. */
  private asked(c: Live, requestId: string, r: Record<string, unknown>): void {
    const refuse = (message: string): void => { c.proc?.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response: { behavior: 'deny', message } } })); };
    if (r['subtype'] !== 'can_use_tool') {
      c.proc?.write(JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: requestId, error: 'this host does not answer that request' } }));
      return;
    }
    const name = str(r['tool_name'], 120);
    const item = this.toolItem(c, str(r['tool_use_id'], 80) || `ask-${requestId}`, name, typeof r['parent_tool_use_id'] === 'string' ? r['parent_tool_use_id'].slice(0, 80) : null);
    const t = item.tool as ToolPart;
    t.input = this.clean(r['input']); t.partial = '';
    // The rules of this seat, once more: a shell command that names what must never run here is refused
    // without being put to a person, whatever the settings file did with it.
    // Whatever the tool is called, a `command` in its input is a command. It is tested as a shell would read it: a line
    // continued with a backslash is one line, and quotes and backslashes inside a word are not part of the word. This is
    // a copy for the test only; the person is shown the command as it was written.
    const bare = (text: string): string => text.toLowerCase().replace(/\\\r?\n/g, '').replace(/["'\\]/g, '').replace(/\s+/g, ' ');
    const command = bare(str(obj(r['input'])['command'], 100_000));
    const found = command ? this.o.forbidden.find((parts) => { let at = 0; let any = false; for (const w of parts.map(bare)) { if (!w) continue; const i = command.indexOf(w, at); if (i < 0) return false; at = i + w.length; any = true; } return any; }) : undefined;
    const hit = found?.join(' … ').trim();
    if (hit) {
      refuse(`The rules of this seat forbid running "${hit}" from this PC. Do not try another way; tell the person.`);
      t.state = 'refused'; t.result = `Refused by the Core: the rules of this seat forbid "${hit}".`;
      this.bump(c, item);
      return;
    }
    const kind = name === 'AskUserQuestion' ? 'question' : name === 'ExitPlanMode' ? 'plan' : 'tool';
    // "Always" is offered only for this chat, and never for a change that widens the chat's mode beyond accepting edits.
    const suggestions: unknown[] = [];
    let always: string | null = null;
    for (const raw of Array.isArray(r['permission_suggestions']) ? r['permission_suggestions'] : []) {
      const s = obj(raw);
      if (s['type'] === 'addRules' && s['behavior'] === 'allow') { suggestions.push({ ...s, destination: 'session' }); always ??= 'Allow, and do not ask again for this in this chat'; }
      else if (s['type'] === 'setMode' && s['mode'] === 'acceptEdits' && c.rec.mode === 'dev') { suggestions.push({ ...s, destination: 'session' }); always ??= 'Allow, and accept edits for the rest of this chat'; }
    }
    t.state = 'asking';
    t.ask = { requestId, kind, always: kind === 'tool' ? always : null };
    c.asks.set(requestId, { item, input: r['input'], suggestions });
    c.state = 'asking';
    this.bump(c, item);
  }

  /** The readings and passages the turn that just ended was given, in the order they were made. */
  private sources(c: Live): Source[] {
    let from = 0;
    for (let i = c.items.length - 1; i >= 0; i--) { const it = c.items[i] as Item; if (it.kind === 'user' && it.parent === null) { from = i; break; } }
    const out: Source[] = [];
    const seen = new Set<string>();
    for (const it of c.items.slice(from)) {
      const t = it.tool;
      const m = t ? /^mcp__estate__(\w{1,40})$/.exec(t.name) : null;
      if (!t || !m || t.state !== 'done' || t.result === null) continue;
      const site = str(obj(t.input)['site'], 10) || null;
      const lines = t.result.split('\n');
      lines.forEach((l, k) => {
        const h = SOURCE_HEAD.exec(l);
        if (!h || out.length >= MAX_SOURCES) return;
        const isFile = h[3] === undefined;
        const path = isFile ? (/^(.{1,300}?), lines \d/.exec(lines[k + 1] ?? '')?.[1] ?? null) : null;
        const key = `${h[1] as string}|${h[2] ?? path ?? ''}|${h[5] ?? ''}`;
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ tool: m[1] as string, site, title: h[1] as string, read: h[2] ?? null, state: isFile ? 'file' : h[3] === 'fresh' ? 'fresh' : h[3] === 'PAST MOMENT' ? 'past' : 'old', doc: h[4] ? Number(h[4]) : null, from: h[5] ? Number(h[5]) : null, path });
      });
    }
    return out;
  }

  private finished(c: Live, j: Record<string, unknown>): void {
    const u = obj(j['usage']);
    const ok = j['is_error'] !== true;
    const cost = num(j['total_cost_usd']);
    const inTokens = (num(u['input_tokens']) ?? 0) + (num(u['cache_read_input_tokens']) ?? 0) + (num(u['cache_creation_input_tokens']) ?? 0);
    // How much the model can hold, as Claude Code reports it for the model of this turn.
    for (const mu of Object.values(obj(j['modelUsage']))) { const w = num(obj(mu)['contextWindow']); if (w !== null && w > (num(c.info['contextWindow']) ?? 0)) c.info['contextWindow'] = w; }
    this.settle(c, 'This step did not finish.');
    this.add(c, 'result', null, ok ? '' : this.o.scrub(str(j['result'], 2000) || str(j['api_error'], 200) || 'The turn failed.'), {
      result: { ok, ms: num(j['duration_ms']) ?? 0, costUsd: cost, inTokens: inTokens || null, outTokens: num(u['output_tokens']), turns: num(j['num_turns']), reason: str(j['terminal_reason'], 60), sources: this.sources(c) },
    });
    if (cost !== null) { c.rec.costUsd += Math.max(0, cost - c.procCost); c.procCost = cost; }
    if (ok) { c.rec.started = true; c.retried = false; c.tried = new Set(); }
    const queued = num(j['queued_turn_count']) ?? 0;
    c.state = queued > 0 ? 'working' : 'ready';
    c.status = '';
    c.idleSince = this.now();
    c.rec.lastActiveAt = new Date(this.now()).toISOString();
    this.bump(c);
    this.save();
    this.saveItems(c);
    if (!ok && c.limitHit && c.state === 'ready') void this.rollOver(c);
    c.limitHit = false;
  }

  /** A turn was refused because the account is at a limit: the chat moves to the account with the most room and goes on. */
  private async rollOver(c: Live): Promise<void> {
    if (!c.rec.auto) { this.note(c, `${this.o.accounts.label(c.rec.account)} is at its limit. Choose another account for this chat, or set it to automatic.`, 'warn'); return; }
    // A message is tried on each account once at most, whatever the accounts say about their room.
    c.tried.add(c.rec.account);
    const next = this.best(c.rec.account, c.rec.model, c.tried);
    if (!next) { this.note(c, 'Every connected account is at its limit. The chat waits here.', 'error'); return; }
    try {
      await this.end(c);
      if (this.chats.get(c.rec.id) !== c) return;
      this.move(c, next, `${this.o.accounts.label(c.rec.account)} reached its limit during the turn.`);
      this.launch(c);
      // The refused message is given again in full: the history it was written into may not hold it.
      const again = c.lastText ? `The account's limit stopped this before it was answered. Here it is again:\n\n${c.lastText}` : 'Continue from where the limit stopped you.';
      this.add(c, 'user', null, c.lastText ? 'Continue from where the limit stopped you.' : again, { by: 'the Core, after the account change' });
      this.put(c, again);
    } catch (e) {
      this.note(c, e instanceof SessionError ? e.message : 'The chat could not be continued on another account.', 'error');
    }
  }
}
