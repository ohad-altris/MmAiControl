/**
 * Session host: runs Claude Code itself in a pseudo-terminal, one process per Workbench session,
 * under the configuration folder of the account the person chose.
 *
 * It starts exactly one program (Claude Code), in one of the listed repositories or in an account's
 * empty connect folder, with a small fixed environment. It stops only the processes it started.
 * Moving a session to another account is always a person's click: nothing here decides to switch.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import type { AccountId, AccountManager } from './accounts.js';
import { ACCOUNT_IDS, isAccountId, parseAuthStatus } from './accounts.js';

/** What the host needs from a pseudo-terminal. node-pty provides it; tests provide a fake. */
export interface Pty {
  readonly pid: number;
  onData(listener: (data: string) => void): void;
  onExit(listener: (e: { exitCode: number; signal?: number }) => void): void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}

export interface PtyOptions {
  readonly cwd: string;
  readonly env: Record<string, string>;
  readonly cols: number;
  readonly rows: number;
}

export type PtySpawn = (file: string, args: readonly string[], options: PtyOptions) => Pty;

export type Repo = 'MmAiControl' | 'MarketMaking';
export const REPOS: readonly Repo[] = ['MmAiControl', 'MarketMaking'];
export function isRepo(x: unknown): x is Repo {
  return typeof x === 'string' && (REPOS as readonly string[]).includes(x);
}

export interface SessionRecord {
  /** Also Claude Code's own session id for a work session. */
  readonly id: string;
  readonly kind: 'work' | 'connect';
  readonly repo: Repo | null;
  title: string;
  account: AccountId;
  /** Every account this session has run under, in order. */
  accounts: AccountId[];
  readonly createdAt: string;
  lastActiveAt: string;
  state: 'running' | 'stopped';
  exitCode: number | null;
  /** True once Claude Code has been started for it at least once, so the next start is a resume. */
  started: boolean;
  /** Started with Remote Control, so the Claude app of its account can drive it. */
  remote?: boolean;
}

export interface HostOptions {
  readonly spawn: PtySpawn;
  /** Absolute path of the Claude Code program. */
  readonly claude: string;
  readonly repos: Readonly<Record<Repo, string>>;
  readonly accounts: AccountManager;
  /** Folder for sessions.json. */
  readonly dataDir: string;
  /** A settings file with the deny rules, given to every work session. */
  readonly denySettings: string;
  /** What that file held when the Core started. Nothing is started when the file no longer says the same. */
  readonly denyText?: string;
  /** Most work sessions running at once. */
  readonly cap: number;
  /** 'resume' reopens the same session; 'handover' starts a new one that reads the old history. */
  readonly continueMode?: 'resume' | 'handover';
  readonly now?: () => number;
}

export class SessionError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const SCROLLBACK = 512 * 1024;
/** Sessions kept in the list. Beyond this a new one is refused until old ones are forgotten. */
export const MAX_RECORDS = 200;
/** How many of a session's past accounts are remembered. */
const MAX_ACCOUNT_TRAIL = 12;
/** The one sentence a headless Ask run is started with. The question and the evidence are in its prompt file. */
const ASK_PROMPT = 'Answer the operator\'s question from the evidence cards, in the JSON form your instructions give.';
const ASK_FILE = /^ask-[0-9a-f-]{36}-\d\.txt$/;
const ASK_OUTPUT = 2 * 1024 * 1024;
const ASK_GIVE_UP = 9000;
/** A check of an account: how long one run may take, and how much of what it prints is kept. */
const CHECK_MS = 20_000;
const CHECK_OUTPUT = 200_000;

/** A plain file with one name, readable by this user only: what the Ask engine writes, and nothing put in its place. */
function plainPrivateFile(path: string): boolean {
  try {
    const st = lstatSync(path);
    return st.isFile() && st.nlink === 1 && (st.mode & 0o077) === 0;
  } catch { return false; }
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface Live {
  readonly pty: Pty;
  chunks: Buffer[];
  bytes: number;
  cols: number;
  rows: number;
  readonly sinks: Set<Sink>;
  readonly exited: Promise<void>;
}

export interface Sink {
  data(chunk: Buffer): void;
  exit(code: number | null): void;
}

export function cleanTitle(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim().slice(0, 80);
}

/**
 * The environment of every Claude Code process the Core starts, terminal or chat. A fixed list:
 * nothing else of the Core's environment reaches a session, no key, no token, and none of the
 * variables of a Claude Code session the Core itself may have been started from.
 */
export function sessionEnv(accounts: AccountManager, account: AccountId): Record<string, string> {
  const env: Record<string, string> = {
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    CLAUDE_CONFIG_DIR: accounts.dir(account),
    MMCTL_ACCOUNT_LABEL: accounts.label(account),
  };
  for (const k of ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TZ', 'WSL_DISTRO_NAME', 'WSL_INTEROP', 'WSLENV']) {
    const v = process.env[k];
    if (typeof v === 'string') env[k] = v;
  }
  if (!env['LANG']) env['LANG'] = 'C.UTF-8';
  return env;
}

export class SessionHost {
  private readonly records = new Map<string, SessionRecord>();
  private readonly live = new Map<string, Live>();
  private readonly file: string;
  private readonly now: () => number;
  /** Ids with a start or a move in progress, so two clicks cannot start two processes. */
  private readonly busy = new Set<string>();
  /** Headless runs for the Ask page, each with the account it runs under. They count under the cap. */
  private readonly asks = new Map<Pty, AccountId>();

  constructor(private readonly o: HostOptions) {
    this.file = join(o.dataDir, 'sessions.json');
    this.now = o.now ?? Date.now;
    this.load();
  }

  private load(): void {
    if (!existsSync(this.file)) return;
    try {
      const j = JSON.parse(readFileSync(this.file, 'utf8')) as { sessions?: SessionRecord[] };
      for (const r of j.sessions ?? []) {
        if (typeof r.id !== 'string' || !UUID.test(r.id) || !isAccountId(r.account) || r.kind !== 'work' || !isRepo(r.repo)) continue;
        // Nothing survives a restart of the Core: every process it had was its child.
        this.records.set(r.id, { ...r, state: 'stopped', accounts: (r.accounts ?? []).filter(isAccountId), title: cleanTitle(r.title) });
      }
    } catch { /* an unreadable list starts empty; the history files themselves are untouched */ }
  }

  private save(): void {
    mkdirSync(this.o.dataDir, { recursive: true, mode: 0o700 });
    const sessions = [...this.records.values()].filter((r) => r.kind === 'work');
    writeFileSync(`${this.file}.tmp`, `${JSON.stringify({ sessions }, null, 1)}\n`, { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }

  /** The branch each repository is on, read from its HEAD file: no program is run for it. */
  branches(): Record<string, string | null> {
    const out: Record<string, string | null> = {};
    for (const repo of REPOS) {
      out[repo] = null;
      try {
        const f = join(this.o.repos[repo], '.git', 'HEAD');
        const st = lstatSync(f);
        if (!st.isFile() || st.size > 400) continue;
        const text = readFileSync(f, 'utf8').trim();
        const m = /^ref: refs\/heads\/([\w./-]{1,100})$/.exec(text);
        out[repo] = m ? (m[1] as string) : /^[0-9a-f]{40}$/.test(text) ? `detached at ${text.slice(0, 8)}` : null;
      } catch { /* not a clone, or not readable: no branch is shown */ }
    }
    return out;
  }

  list(): SessionRecord[] {
    return [...this.records.values()].sort((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt));
  }

  get(id: string): SessionRecord | null {
    return this.records.get(id) ?? null;
  }

  runningWork(): number {
    return [...this.records.values()].filter((r) => r.kind === 'work' && r.state === 'running').length;
  }

  inUse(account: AccountId): number {
    return [...this.records.values()].filter((r) => r.state === 'running' && r.account === account).length + [...this.asks.values()].filter((a) => a === account).length;
  }

  get cap(): number {
    return this.o.cap;
  }

  private env(account: AccountId): Record<string, string> {
    return sessionEnv(this.o.accounts, account);
  }

  /** Other processes that take a place under the same cap: the chats. Set once, by the command that starts the Core. */
  private also: () => number = () => 0;
  countAlso(count: () => number): void {
    this.also = count;
  }

  /** The rules every session runs under are the ones the Core started with. */
  private requireRules(): void {
    if (this.o.denyText === undefined) return;
    let now: string | null = null;
    try { now = readFileSync(this.o.denySettings, 'utf8'); } catch { /* refused below */ }
    if (now !== this.o.denyText) throw new SessionError(409, 'The deny rules of this seat changed since the Core started. Nothing is started until a person has looked at them and restarted the Core.');
  }

  private launch(rec: SessionRecord, args: readonly string[], cwd: string): void {
    this.requireRules();
    const pty = this.o.spawn(this.o.claude, args, { cwd, env: this.env(rec.account), cols: 120, rows: 32 });
    let done: () => void = () => {};
    const exited = new Promise<void>((r) => { done = r; });
    const live: Live = { pty, chunks: [], bytes: 0, cols: 120, rows: 32, sinks: new Set(), exited };
    this.live.set(rec.id, live);
    rec.state = 'running';
    rec.exitCode = null;
    rec.lastActiveAt = new Date(this.now()).toISOString();
    pty.onData((data) => {
      const chunk = Buffer.from(data, 'utf8');
      live.chunks.push(chunk);
      live.bytes += chunk.length;
      while (live.bytes > SCROLLBACK && live.chunks.length > 1) live.bytes -= (live.chunks.shift() as Buffer).length;
      for (const s of live.sinks) s.data(chunk);
    });
    pty.onExit(({ exitCode }) => {
      if (this.live.get(rec.id) === live) this.live.delete(rec.id);
      rec.state = 'stopped';
      rec.exitCode = exitCode;
      rec.lastActiveAt = new Date(this.now()).toISOString();
      for (const s of live.sinks) s.exit(exitCode);
      live.sinks.clear();
      if (rec.kind === 'connect') this.records.delete(rec.id);
      else this.save();
      done();
      // A login terminal that ended may have logged in, or out: Claude Code is asked at once.
      if (rec.kind === 'connect' && !this.closing) void this.checkAccounts(rec.account).catch(() => { /* shown as not checked */ });
    });
    if (rec.kind === 'work') this.save();
  }

  private requireAccount(account: unknown): AccountId {
    if (!isAccountId(account)) throw new SessionError(400, 'unknown account');
    if (!this.o.accounts.connected(account)) throw new SessionError(409, `${this.o.accounts.label(account)} is not connected`);
    return account;
  }

  /** Every process the host has running: work sessions and a connect terminal alike. */
  running(): number {
    return [...this.records.values()].filter((r) => r.state === 'running').length + this.asks.size;
  }

  /** Everything under the cap: this host's processes and the chats. */
  used(): number {
    return this.running() + this.also();
  }

  /** @param leaving a session that is about to be stopped and so does not count */
  private requireCap(leaving?: string): void {
    const n = [...this.records.values()].filter((r) => r.state === 'running' && r.id !== leaving).length + this.asks.size + this.also();
    if (n >= this.o.cap) throw new SessionError(409, `${this.o.cap} sessions are already running; stop one first`);
  }

  private requireRoom(): void {
    if (this.records.size >= MAX_RECORDS) throw new SessionError(409, `the list holds ${MAX_RECORDS} sessions; forget some first`);
  }

  private workArgs(rec: SessionRecord, switched: boolean): string[] {
    // Claude Code keeps a history only once something was said. A session that was closed before that has
    // nothing to resume: it is begun again under the same id.
    const args = rec.started && this.o.accounts.findSessionFile(rec.account, rec.id) !== null ? ['--resume', rec.id] : ['--session-id', rec.id];
    if (switched) args.push('--allow-account-switch');
    args.push('--settings', this.o.denySettings);
    // Remote Control: the session can also be driven from the Claude app of the same account, on a phone.
    // The connection is made outwards by Claude Code itself; nothing listens on this PC for it.
    // The name is an argument of its own: it must never begin like an option, whatever the title is.
    if (rec.remote) args.push('--remote-control', `MM ${rec.title.replace(/[^\w .]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)}`.trim());
    return args;
  }

  /** A new work session in a repository, under an account. */
  start(input: { repo: unknown; account: unknown; title?: unknown; remote?: unknown }): SessionRecord {
    if (!isRepo(input.repo)) throw new SessionError(400, 'unknown repository');
    const cwd = this.o.repos[input.repo];
    if (!existsSync(cwd)) throw new SessionError(409, `${input.repo} is not cloned on this PC`);
    const account = this.requireAccount(input.account);
    this.requireCap();
    this.requireRoom();
    const at = new Date(this.now()).toISOString();
    const rec: SessionRecord = {
      id: randomUUID(), kind: 'work', repo: input.repo, title: cleanTitle(input.title) || `${input.repo} session`, account, accounts: [account],
      createdAt: at, lastActiveAt: at, state: 'stopped', exitCode: null, started: false, remote: input.remote === true,
    };
    this.records.set(rec.id, rec);
    // A session that could not be started leaves nothing behind.
    try { this.launch(rec, this.workArgs(rec, false), cwd); } catch (e) { this.records.delete(rec.id); this.live.delete(rec.id); throw e; }
    rec.started = true;
    this.save();
    return rec;
  }

  /** Reopens a stopped session under the account it last ran on. */
  resume(id: string): SessionRecord {
    const rec = this.records.get(id);
    if (!rec || rec.kind !== 'work' || !rec.repo) throw new SessionError(404, 'no such session');
    if (rec.state === 'running' || this.busy.has(id)) throw new SessionError(409, 'the session is already running');
    this.requireAccount(rec.account);
    this.requireCap();
    try { this.launch(rec, this.workArgs(rec, false), this.o.repos[rec.repo]); } catch (e) { rec.state = 'stopped'; this.live.delete(id); throw e; }
    return rec;
  }

  /**
   * Continue on another account: stops the session's own process, makes its history visible to the
   * chosen account, and reopens the same session there. One call per click; never called by a rule.
   */
  async continueOn(id: string, to: unknown): Promise<{ record: SessionRecord; history: 'shared' | 'copied' | 'not found'; mode: 'resume' | 'handover' }> {
    const rec = this.records.get(id);
    if (!rec || rec.kind !== 'work' || !rec.repo) throw new SessionError(404, 'no such session');
    const account = this.requireAccount(to);
    if (account === rec.account) throw new SessionError(409, 'the session is already on that account');
    if (this.busy.has(id)) throw new SessionError(409, 'the session is being moved');
    // Everything that can refuse the move is checked before the session's process is touched.
    this.requireCap(id);
    this.busy.add(id);
    const from = rec.account;
    const trail = [...rec.accounts];
    try {
      await this.stop(id);
      this.requireCap(id);
      const history = this.o.accounts.shareSession(from, account, id);
      const mode = this.o.continueMode ?? 'resume';
      // With no history there is nothing to carry or to hand over: the same, still empty, session starts on the other account.
      if (mode === 'resume' || history === 'not found') {
        rec.account = account;
        rec.accounts = [...trail, account].slice(-MAX_ACCOUNT_TRAIL);
        // If the start fails the session is as it was: stopped, on its old account.
        try { this.launch(rec, this.workArgs(rec, true), this.o.repos[rec.repo]); } catch (e) { rec.account = from; rec.accounts = trail; rec.state = 'stopped'; this.live.delete(id); this.save(); throw e; }
        return { record: rec, history, mode: 'resume' };
      }
      // Hand-over: a new session on the other account that is told where the old history is.
      // The earlier session is not changed.
      this.requireRoom();
      const old = this.o.accounts.findSessionFile(from, id);
      const next: SessionRecord = {
        id: randomUUID(), kind: 'work', repo: rec.repo, title: rec.title, account, accounts: [...trail, account].slice(-MAX_ACCOUNT_TRAIL),
        createdAt: new Date(this.now()).toISOString(), lastActiveAt: new Date(this.now()).toISOString(), state: 'stopped', exitCode: null, started: false, remote: rec.remote === true,
      };
      this.records.set(next.id, next);
      const args = [...this.workArgs(next, false)];
      if (old) args.push(`Continue the work of an earlier session. Its full history is the file ${old}. Read it first, then summarise where the work stands and wait.`);
      try { this.launch(next, args, this.o.repos[rec.repo]); } catch (e) { this.records.delete(next.id); this.live.delete(next.id); throw e; }
      next.started = true;
      this.save();
      return { record: next, history, mode: 'handover' };
    } finally {
      this.busy.delete(id);
    }
  }

  /**
   * A terminal in an account's own empty folder, for logging in. It is Claude Code like any other
   * session, so it gets the same deny rules and takes a place under the same cap.
   */
  connect(account: unknown): SessionRecord {
    if (!isAccountId(account)) throw new SessionError(400, 'unknown account');
    for (const r of this.records.values()) if (r.kind === 'connect' && r.state === 'running') throw new SessionError(409, 'another connect terminal is open; finish or close it first');
    this.requireCap();
    const at = new Date(this.now()).toISOString();
    const rec: SessionRecord = {
      id: randomUUID(), kind: 'connect', repo: null, title: `Connect ${this.o.accounts.label(account)}`, account, accounts: [account],
      createdAt: at, lastActiveAt: at, state: 'stopped', exitCode: null, started: false,
    };
    this.records.set(rec.id, rec);
    try { this.launch(rec, ['--settings', this.o.denySettings], this.o.accounts.connectDir(account)); } catch (e) { this.records.delete(rec.id); this.live.delete(rec.id); throw e; }
    return rec;
  }

  /**
   * One headless run of Claude Code for the Ask page: it reads the prompt file the Core wrote, prints
   * one answer and ends. It is given no tool (`--tools ""`), no MCP server, no slash command and no
   * history, the same deny rules as every session, and an empty folder to stand in. Every argument
   * is fixed here; the caller chooses the account, the model's name and which prompt file.
   */
  ask(job: { account: unknown; promptFile: unknown; model: unknown }): { done: Promise<{ code: number | null; output: string }>; cancel: () => void } {
    const account = this.requireAccount(job.account);
    this.plainAskFolder();
    const dir = this.o.accounts.askPromptDir();
    if (typeof job.promptFile !== 'string' || !job.promptFile.startsWith(dir + sep) || !ASK_FILE.test(job.promptFile.slice(dir.length + 1)) || !plainPrivateFile(job.promptFile)) throw new SessionError(400, 'not a prompt file of the Ask page');
    if (typeof job.model !== 'string' || !/^[a-z0-9][a-z0-9.-]{0,39}$/.test(job.model)) throw new SessionError(400, 'not a model name');
    if (this.asks.size > 0) throw new SessionError(409, 'another question is being answered');
    this.requireCap();
    this.requireRules();
    const args = ['-p', ASK_PROMPT, '--system-prompt-file', job.promptFile, '--tools', '', '--output-format', 'json', '--no-session-persistence', '--disable-slash-commands', '--strict-mcp-config', '--safe-mode', '--model', job.model, '--settings', this.o.denySettings];
    const pty = this.o.spawn(this.o.claude, args, { cwd: this.o.accounts.askDir(), env: this.env(account), cols: 200, rows: 50 });
    this.asks.set(pty, account);
    let output = '';
    pty.onData((data) => { output += data; if (output.length > ASK_OUTPUT) output = output.slice(-ASK_OUTPUT); });
    let release: (code: number | null) => void = () => { /* set below */ };
    const kill = (): void => {
      try { pty.kill('SIGHUP'); } catch { /* gone */ }
      setTimeout(() => { if (this.asks.has(pty)) { try { pty.kill('SIGKILL'); } catch { /* gone */ } } }, 4000).unref();
      // A run whose end is never reported does not hold its place for ever.
      setTimeout(() => { if (this.asks.has(pty)) release(null); }, ASK_GIVE_UP).unref();
    };
    // Whatever the caller does, a run does not outlive ten minutes.
    const limit = setTimeout(kill, 600_000);
    limit.unref();
    const done = new Promise<{ code: number | null; output: string }>((r) => {
      release = (code) => { clearTimeout(limit); this.asks.delete(pty); r({ code, output }); };
      pty.onExit(({ exitCode }) => { release(exitCode); });
    });
    return { done, cancel: kill };
  }

  /** The Ask folder is empty of instructions, and so are the folders above it: a question and an account check stand in it (A1, I7b). */
  private plainAskFolder(): void {
    const found = this.o.accounts.askFolderProblem();
    if (found.length) throw new SessionError(409, `The Ask folder, or a folder above it, holds ${found.join(', ')}, which would instruct Claude Code. A person must remove it first.`);
  }

  private checking: Promise<void> | null = null;
  private closing = false;
  private readonly probes = new Set<Pty>();

  /** One short run of Claude Code that prints and ends. At most `ms`; what it printed, or null when it could not be started. */
  private probe(account: AccountId, args: readonly string[], ms: number): Promise<{ code: number | null; output: string } | null> {
    let pty: Pty;
    // Nothing is started once the Core is closing: a round that was waiting ends with nothing asked.
    if (this.closing) return Promise.resolve(null);
    try { this.plainAskFolder(); } catch { return Promise.resolve(null); }
    try { pty = this.o.spawn(this.o.claude, [...args], { cwd: this.o.accounts.askDir(), env: this.env(account), cols: 200, rows: 50 }); } catch { return Promise.resolve(null); }
    this.probes.add(pty);
    let output = '';
    pty.onData((d) => { if (output.length < CHECK_OUTPUT) output += d; });
    return new Promise((r) => {
      let ended = false;
      const end = (code: number | null): void => { if (ended) return; ended = true; clearTimeout(limit); this.probes.delete(pty); r({ code, output }); };
      const limit = setTimeout(() => { try { pty.kill('SIGKILL'); } catch { /* gone */ } end(null); }, ms);
      limit.unref();
      pty.onExit(({ exitCode }) => { end(exitCode); });
    });
  }

  /**
   * Asks Claude Code about one connected account: whether its login stands and when it ends (`auth status`), and its own
   * usage report (`/usage`, which makes no request to a model and costs nothing: measured 2026-12-16). Both are fixed
   * arguments; the report runs with no tool, no MCP server, no history and the seat's rules, in the empty Ask folder.
   * Each run is over in about a second and is ended after twenty; one account is asked at a time.
   */
  private async checkOne(account: AccountId): Promise<void> {
    if (!this.o.accounts.connected(account)) return;
    try { this.requireRules(); } catch { this.o.accounts.noteCheck(account, { auth: null, report: null, error: 'the deny rules of this seat changed: nothing is started' }); return; }
    const auth = await this.probe(account, ['auth', 'status', '--json'], CHECK_MS);
    const said = auth === null ? null : parseAuthStatus(auth.output);
    // A login Claude Code calls ended is not asked for its usage: the run would only say "log in".
    const report = said?.loggedIn === true ? await this.probe(account, ['-p', '/usage', '--tools', '', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config', '--safe-mode', '--settings', this.o.denySettings], CHECK_MS) : null;
    let text: string | null = null;
    if (report) {
      const from = report.output.indexOf('{'); const to = report.output.lastIndexOf('}');
      try { const j = JSON.parse(report.output.slice(from, to + 1)) as Record<string, unknown>; if (typeof j['result'] === 'string' && j['is_error'] !== true) text = j['result'].slice(0, 20_000); } catch { /* not a report */ }
    }
    this.o.accounts.noteCheck(account, { auth: auth?.output ?? null, report: text, error: auth === null ? 'Claude Code could not be started' : auth.code === null ? 'Claude Code did not answer in time' : said === null ? 'the login status could not be read' : null });
  }

  /** The accounts the running check has not begun to ask yet. */
  private checkLeft = new Set<AccountId>();
  /** The one check that waits behind the running one, and the accounts it will ask. */
  private checkNext: { ids: Set<AccountId>; done: Promise<void> } | null = null;

  /**
   * Checks one account, or every connected one, one after the other. A check that is running is joined, not doubled,
   * when it has still to ask what is wanted. When it has passed an account (a check asked for right after a login), the
   * account is asked again in one more round behind the running one: still one account at a time, and at most one round waits.
   */
  checkAccounts(only?: unknown): Promise<void> {
    if (only !== undefined && !isAccountId(only)) throw new SessionError(400, 'unknown account');
    const want: readonly AccountId[] = only === undefined ? ACCOUNT_IDS : [only];
    const round = (ids: ReadonlySet<AccountId>): Promise<void> => {
      this.checkLeft = new Set(ids);
      const run = async (): Promise<void> => { for (const id of ACCOUNT_IDS) { if (!ids.has(id)) continue; this.checkLeft.delete(id); try { await this.checkOne(id); } catch { /* the next account is still asked */ } } };
      const p: Promise<void> = run().finally(() => { if (this.checking === p) this.checking = null; });
      this.checking = p;
      return p;
    };
    const running = this.checking;
    if (!running && !this.checkNext) return round(new Set(want));
    if (running && want.every((id) => this.checkLeft.has(id))) return running;
    if (!this.checkNext) {
      const next = { ids: new Set<AccountId>(), done: Promise.resolve() };
      next.done = (running ?? Promise.resolve()).then(() => { this.checkNext = null; return round(next.ids); });
      this.checkNext = next;
    }
    for (const id of want) this.checkNext.ids.add(id);
    return this.checkNext.done;
  }

  /** Stops the session's own process and waits for it to end. A stopped session stays in the list. */
  async stop(id: string): Promise<void> {
    const live = this.live.get(id);
    if (!live) return;
    try { live.pty.kill('SIGHUP'); } catch { /* gone */ }
    const timer = setTimeout(() => { try { live.pty.kill('SIGKILL'); } catch { /* gone */ } }, 4000);
    await live.exited;
    clearTimeout(timer);
  }

  async stopAll(): Promise<void> {
    this.closing = true;
    for (const pty of [...this.asks.keys(), ...this.probes]) { try { pty.kill('SIGKILL'); } catch { /* gone */ } }
    await Promise.all([...this.live.keys()].map((id) => this.stop(id)));
  }

  /** Removes a stopped session from the list. Its history file is not deleted. */
  forget(id: string): void {
    const rec = this.records.get(id);
    if (!rec) throw new SessionError(404, 'no such session');
    if (rec.state === 'running') throw new SessionError(409, 'stop the session first');
    this.records.delete(id);
    this.save();
  }

  rename(id: string, title: unknown): SessionRecord {
    const rec = this.records.get(id);
    if (!rec || rec.kind !== 'work') throw new SessionError(404, 'no such session');
    const t = cleanTitle(title);
    if (!t) throw new SessionError(400, 'a title is 1 to 80 characters');
    rec.title = t;
    this.save();
    return rec;
  }

  /** Attaches a viewer: it gets what is on the screen so far, then everything after. */
  attach(id: string, sink: Sink): { detach: () => void; cols: number; rows: number } | null {
    const live = this.live.get(id);
    if (!live) return null;
    if (live.chunks.length) sink.data(Buffer.concat(live.chunks));
    live.sinks.add(sink);
    return { detach: () => { live.sinks.delete(sink); }, cols: live.cols, rows: live.rows };
  }

  write(id: string, data: string): void {
    const live = this.live.get(id);
    if (!live || typeof data !== 'string' || data.length > 65536) return;
    const rec = this.records.get(id);
    if (rec) rec.lastActiveAt = new Date(this.now()).toISOString();
    live.pty.write(data);
  }

  resize(id: string, cols: unknown, rows: unknown): void {
    const live = this.live.get(id);
    if (!live || !Number.isInteger(cols) || !Number.isInteger(rows)) return;
    const c = cols as number;
    const r = rows as number;
    if (c < 20 || c > 500 || r < 5 || r > 200) return;
    live.cols = c; live.rows = r;
    try { live.pty.resize(c, r); } catch { /* the process ended between the check and the call */ }
  }
}
