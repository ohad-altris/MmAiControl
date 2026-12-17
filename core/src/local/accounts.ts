/**
 * The five company Claude accounts on this PC: one configuration folder each, connected once by a
 * person, with the work (session history, memory, skills) shared between them so that a session
 * does not depend on which account ran it.
 *
 * This module never reads a login's secret. It looks at whether the login file exists and at one
 * plain field (the plan name). A person makes every switch; this only recommends.
 */
import {
  appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync,
  copyFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

export const ACCOUNT_IDS = ['a1', 'a2', 'a3', 'a4', 'a5'] as const;
export type AccountId = (typeof ACCOUNT_IDS)[number];

export function isAccountId(x: unknown): x is AccountId {
  return typeof x === 'string' && (ACCOUNT_IDS as readonly string[]).includes(x);
}

/** Folders linked from every account folder to one shared place. */
export const SHARED_DIRS = ['projects', 'skills', 'agents', 'commands'] as const;

/** An account at or above this weekly percentage is not recommended. */
export const WEEKLY_STOP = 90;

export interface Window {
  /** Percentage used when it was last read, 0 to 100, or null when never read. */
  readonly usedPct: number | null;
  /** When the window resets (epoch ms), or null when unknown. */
  readonly resetsAt: number | null;
  /** True when the reset time has passed since the reading: the figure is from the previous window. */
  readonly passed: boolean;
}

export interface Usage {
  readonly fiveHour: Window;
  readonly sevenDay: Window;
  /** When the figures were written (epoch ms), or null when there are none. */
  readonly readAt: number | null;
}

/** What Claude Code itself says about an account's login (`claude auth status`). Never the mail address or the organisation. */
export interface Login {
  /** ok: Claude Code says it is logged in. ended: it says it is not, though a login file is there. unknown: not asked yet, or the answer could not be read. */
  readonly state: 'ok' | 'ended' | 'unknown';
  readonly checkedAt: number | null;
  /** When the login ends (epoch ms), as Claude Code says it, or null. */
  readonly expiresAt: number | null;
  /** The plan tier, like max_20x, or null. */
  readonly tier: string | null;
  /** Why the last check gave nothing, in a few words, or null. */
  readonly error: string | null;
}

/** A weekly limit of one model, from Claude Code's own usage report. */
export interface ModelLimit { readonly name: string; readonly usedPct: number; readonly resetsAt: number | null }

export interface Account {
  readonly id: AccountId;
  readonly label: string;
  readonly connected: boolean;
  readonly login: Login;
  /** The weekly limits of single models the last usage report named. An account can have room in its week and none for one model. */
  readonly models: readonly ModelLimit[];
  /** When Claude Code's usage report was last read for this account (epoch ms), or null. */
  readonly reportAt: number | null;
  readonly plan: string | null;
  /** True when this folder's history is the shared one. False means a session cannot simply follow. */
  readonly shared: boolean;
  readonly usage: Usage;
}

const EMPTY_WINDOW: Window = { usedPct: null, resetsAt: null, passed: false };

function toMs(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v < 1e11 ? Math.round(v * 1000) : Math.round(v);
  if (typeof v === 'string' && v.length < 64) { const t = Date.parse(v); return Number.isFinite(t) ? t : null; }
  return null;
}

function window(raw: unknown, now: number): Window {
  if (raw === null || typeof raw !== 'object') return EMPTY_WINDOW;
  const r = raw as Record<string, unknown>;
  const p = r['used_percentage'];
  const usedPct = typeof p === 'number' && Number.isFinite(p) ? Math.min(100, Math.max(0, p)) : null;
  const resetsAt = toMs(r['resets_at']);
  return { usedPct, resetsAt, passed: resetsAt !== null && resetsAt <= now };
}

/** Reads what the status line was handed. Anything unexpected gives "no figure", never a guess. */
export function parseUsage(text: string, readAt: number, now: number): Usage {
  let j: unknown;
  try { j = JSON.parse(text); } catch { return { fiveHour: EMPTY_WINDOW, sevenDay: EMPTY_WINDOW, readAt: null }; }
  const limits = j !== null && typeof j === 'object' ? (j as Record<string, unknown>)['rate_limits'] : undefined;
  if (limits === null || typeof limits !== 'object') return { fiveHour: EMPTY_WINDOW, sevenDay: EMPTY_WINDOW, readAt: null };
  const l = limits as Record<string, unknown>;
  return { fiveHour: window(l['five_hour'], now), sevenDay: window(l['seven_day'], now), readAt };
}

/** What `claude auth status --json` printed, reduced to four facts. The mail address and the organisation in it are not taken. */
export function parseAuthStatus(text: string): { loggedIn: boolean; expiresAt: number | null; plan: string | null; tier: string | null } | null {
  const from = text.indexOf('{'); const to = text.lastIndexOf('}');
  if (from < 0 || to <= from) return null;
  let j: unknown;
  try { j = JSON.parse(text.slice(from, to + 1)); } catch { return null; }
  if (j === null || typeof j !== 'object' || Array.isArray(j)) return null;
  const r = j as Record<string, unknown>;
  if (typeof r['loggedIn'] !== 'boolean') return null;
  const name = (v: unknown): string | null => (typeof v === 'string' && /^[\w .-]{1,40}$/.test(v) ? v : null);
  return { loggedIn: r['loggedIn'], expiresAt: toMs(r['loginExpiresAt']), plan: name(r['subscriptionType']), tier: name(r['planTier']) };
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** "Dec 21, 3am (America/Los_Angeles)" or "3:30pm (Asia/Jerusalem)" as a moment after `now`; null when it is not in that form. */
export function parseReset(words: string, now: number): number | null {
  const m = /^(?:([A-Za-z]{3})[a-z]* (\d{1,2}),? (?:at )?)?(\d{1,2})(?::(\d{2}))? ?(am|pm) \(([A-Za-z_]+(?:\/[A-Za-z_+-]+){0,2})\)$/i.exec(words.trim());
  if (!m) return null;
  const hour = (Number(m[3]) % 12) + (m[5]?.toLowerCase() === 'pm' ? 12 : 0); const minute = Number(m[4] ?? 0);
  if (Number(m[3]) < 1 || Number(m[3]) > 12 || minute > 59) return null;
  let fmt: Intl.DateTimeFormat;
  try { fmt = new Intl.DateTimeFormat('en-US', { timeZone: m[6], hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }); } catch { return null; }
  // The wall clock of the zone at a moment, as if it were UTC: the difference is the zone's offset then.
  const wall = (t: number): number => { const p: Record<string, number> = {}; for (const x of fmt.formatToParts(new Date(t))) if (x.type !== 'literal') p[x.type] = Number(x.value); return Date.UTC(p['year'] ?? 0, (p['month'] ?? 1) - 1, p['day'] ?? 1, p['hour'] ?? 0, p['minute'] ?? 0, p['second'] ?? 0); };
  // Twice: the zone's offset at the first answer can differ from the offset at the guess on a day the clocks change.
  const at = (y: number, mo: number, d: number): number => { const guess = Date.UTC(y, mo, d, hour, minute); const first = guess - (wall(guess) - guess); return guess - (wall(first) - first); };
  const here = new Date(wall(now));
  if (m[1] === undefined) {
    // A time alone is today in that zone, or tomorrow when it has passed.
    const t = at(here.getUTCFullYear(), here.getUTCMonth(), here.getUTCDate());
    return t > now ? t : at(here.getUTCFullYear(), here.getUTCMonth(), here.getUTCDate() + 1);
  }
  const mo = MONTHS.indexOf(m[1].toLowerCase()); const day = Number(m[2]);
  if (mo < 0 || day < 1 || day > 31) return null;
  const t = at(here.getUTCFullYear(), mo, day);
  // A reset is ahead: a date that has passed by more than a day is next year's.
  return t > now - 86_400_000 ? t : at(here.getUTCFullYear() + 1, mo, day);
}

/**
 * Claude Code's own usage report (`/usage`, which costs nothing), reduced to its figures: the session (5-hour) window, the
 * week over all models, and the week of each model it names. Null when the text holds no such line: never a guess.
 */
export function parseUsageReport(text: string, now: number): { fiveHour: Window | null; sevenDay: Window | null; models: ModelLimit[] } | null {
  let fiveHour: Window | null = null; let sevenDay: Window | null = null; const models: ModelLimit[] = [];
  let any = false;
  for (const line of text.split('\n').slice(0, 200)) {
    const m = /^\s*Current (session|week)(?: \(([^)]{1,40})\))?: (\d{1,3})% used\b(.{0,200})$/.exec(line);
    if (!m || Number(m[3]) > 100) continue;
    any = true;
    const usedPct = Number(m[3]);
    const r = /\bresets (.{1,80})$/.exec(m[4] ?? '');
    const resetsAt = r ? parseReset(r[1] as string, now) : null;
    const w: Window = { usedPct, resetsAt, passed: false };
    if (m[1] === 'session') fiveHour = w;
    else if (m[2] === undefined || /^all models$/i.test(m[2])) sevenDay = w;
    else { const name = m[2].replace(/ only$/i, '').trim(); if (/^[\w .-]{1,30}$/.test(name) && models.length < 8) models.push({ name, usedPct, resetsAt }); }
  }
  return any ? { fiveHour, sevenDay, models } : null;
}

/** The share of a model's own weekly limit that is used, or 0 when the account's report names no limit for it. */
export function modelUsed(a: Pick<Account, 'models'>, model: string | undefined, now: number): number {
  if (!model) return 0;
  const m = a.models.find((x) => x.name.toLowerCase() === model.toLowerCase());
  return m && !(m.resetsAt !== null && m.resetsAt <= now) ? m.usedPct : 0;
}

/** The percentage that counts now: a figure from a window that has since reset counts as 0. */
export function effective(w: Window): number {
  if (w.usedPct === null || w.passed) return 0;
  return w.usedPct;
}

/**
 * The account to propose: connected, below the weekly stop, not at its 5-hour limit, with the most
 * weekly room; ties go to the one with more 5-hour room, then the lower number. An account never
 * read counts as unused.
 */
export function recommend(accounts: readonly Account[], model?: string, now = Date.now()): AccountId | null {
  // The week that counts for a model is the fuller of the two: all models, and the model's own limit when the report names one.
  const week = (a: Account): number => Math.max(effective(a.usage.sevenDay), modelUsed(a, model, now));
  const fit = accounts.filter((a) => a.connected && a.login.state !== 'ended' && week(a) < WEEKLY_STOP && effective(a.usage.fiveHour) < 100);
  fit.sort((a, b) => week(a) - week(b) || effective(a.usage.fiveHour) - effective(b.usage.fiveHour) || a.id.localeCompare(b.id));
  return fit[0]?.id ?? null;
}

const STATUSLINE = `#!/bin/sh
# Written by MM AI Control Center. Saves what Claude Code hands the status line, so the Core can
# read this account's usage. It keeps no secret and prints only the account's label.
d="\${CLAUDE_CONFIG_DIR:-}"
if [ -z "$d" ]; then cat >/dev/null; exit 0; fi
t="$d/usage-last.json.tmp.$$"
# A draw that carries no usage figures (the first one of a session) must not replace a reading that does.
if cat > "$t" && grep -q '"rate_limits"' "$t"; then mv -f "$t" "$d/usage-last.json"; else rm -f "$t"; fi
printf '%s' "\${MMCTL_ACCOUNT_LABEL:-account}"
`;

export class AccountManager {
  private readonly lastLogged = new Map<AccountId, string>();

  /**
   * @param root      the accounts folder (~/.claude-accounts)
   * @param usageLog  a file that receives one line per changed usage reading, or null
   */
  constructor(readonly root: string, private readonly usageLog: string | null = null, private readonly now: () => number = Date.now) {}

  dir(id: AccountId): string {
    return join(this.root, id);
  }

  /** The empty folder a connect terminal starts in, so a login never happens inside a repository. */
  connectDir(id: AccountId): string {
    return join(this.root, 'connect', id);
  }

  /**
   * Instruction files Claude Code would read from the folders above one of the accounts' folders (the desk folder, the
   * Ask folder), up to the accounts' root and no further: what the home folder holds is the user's own. A chat or a
   * question started under one of them would be briefed by a text that is not the application's (K2, K9, A1).
   */
  briefedAbove(dir: string): string[] {
    const root = resolve(this.root); const found: string[] = [];
    for (let d = dirname(resolve(dir)); d === root || d.startsWith(root + sep); d = dirname(d)) {
      for (const f of ['CLAUDE.md', 'CLAUDE.local.md']) if (existsSync(join(d, f))) found.push(f);
      if (d === root) break;
    }
    return [...new Set(found)];
  }

  /** What the Ask folder, or a folder above it, holds that would instruct Claude Code: a question and an account check stand in it (A1, I7b). */
  askFolderProblem(): string[] {
    const dir = join(this.root, 'ask', 'cwd');
    return [...new Set([...['CLAUDE.md', 'CLAUDE.local.md', '.claude', '.mcp.json'].filter((f) => existsSync(join(dir, f))), ...this.briefedAbove(dir)])];
  }

  /** An empty folder a headless Ask run stands in: no repository, no CLAUDE.md, nothing to read. */
  askDir(): string {
    return join(this.root, 'ask', 'cwd');
  }

  /** The folder a trading chat stands in: it holds no repository, so the chat reads the estate through the Core's tools. */
  deskDir(): string {
    return join(this.root, 'desk');
  }

  /** Where the Core writes the prompt file of an Ask run, and deletes it when the run ends. */
  askPromptDir(): string {
    return join(this.root, 'ask', 'prompts');
  }

  get statusLineScript(): string {
    return join(this.root, 'bin', 'statusline.sh');
  }

  /** Creates the folders, the shared links and the status-line setting. Safe to run every start. */
  ensure(): void {
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    chmodSync(this.root, 0o700);
    mkdirSync(join(this.root, 'bin'), { recursive: true, mode: 0o700 });
    for (const d of [this.askDir(), this.askPromptDir(), this.deskDir()]) { mkdirSync(d, { recursive: true, mode: 0o700 }); chmodSync(d, 0o700); }
    writeFileSync(this.statusLineScript, STATUSLINE, { mode: 0o700 });
    chmodSync(this.statusLineScript, 0o700);
    for (const d of SHARED_DIRS) mkdirSync(join(this.root, 'shared', d), { recursive: true, mode: 0o700 });
    for (const id of ACCOUNT_IDS) {
      const dir = this.dir(id);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      chmodSync(dir, 0o700);
      mkdirSync(this.connectDir(id), { recursive: true, mode: 0o700 });
      for (const d of SHARED_DIRS) {
        const link = join(dir, d);
        // A folder that already exists there is left alone: it may hold work. It shows as "not shared".
        if (!this.exists(link)) symlinkSync(join('..', 'shared', d), link);
      }
      this.writeSettings(id);
    }
  }

  /**
   * Puts the desk's own skills and agents where every account finds them: the shared folders. The text is this
   * repository's (`config/desk`), written again at each start, so what a chat is offered is what the source says.
   * Only files with plain names are taken, each read once without following a link; nothing else there is touched.
   */
  installDesk(src: string): { skills: string[]; agents: string[] } {
    const plain = /^[a-z][a-z0-9-]{1,40}$/;
    const text = (path: string): string | null => {
      try { const st = lstatSync(path); if (!st.isFile() || st.size > 40_000) return null; return readFileSync(path, 'utf8'); } catch { return null; }
    };
    const put = (path: string, body: string): void => { writeFileSync(`${path}.tmp`, body, { mode: 0o600 }); renameSync(`${path}.tmp`, path); };
    const names = (dir: string): string[] => { try { return readdirSync(dir).sort().slice(0, 60); } catch { return []; } };
    const skills: string[] = []; const agents: string[] = [];
    for (const name of names(join(src, 'skills'))) {
      const body = plain.test(name) ? text(join(src, 'skills', name, 'SKILL.md')) : null;
      if (body === null) continue;
      const dir = join(this.root, 'shared', 'skills', name);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      put(join(dir, 'SKILL.md'), body);
      skills.push(name);
    }
    for (const file of names(join(src, 'agents'))) {
      mkdirSync(join(this.root, 'shared', 'agents'), { recursive: true, mode: 0o700 });
      const name = file.replace(/\.md$/, '');
      const body = file.endsWith('.md') && plain.test(name) ? text(join(src, 'agents', file)) : null;
      if (body === null) continue;
      put(join(this.root, 'shared', 'agents', file), body);
      agents.push(name);
    }
    return { skills, agents };
  }

  /** Where Claude Code keeps what the trading chats remember: its own memory folder for the desk folder, shared by the accounts. */
  private deskMemoryDir(): string {
    return join(this.root, 'shared', 'projects', this.deskDir().replace(/[^A-Za-z0-9]/g, '-'), 'memory');
  }

  /** What the trading chats remember, file by file, as text. A link, a large file or a name that is not plain is left out. */
  deskMemory(): { name: string; text: string; at: number }[] {
    const dir = this.deskMemoryDir();
    let names: string[] = [];
    try { names = readdirSync(dir).filter((n) => /^[\w.-]{1,80}\.md$/.test(n)).sort().slice(0, 200); } catch { return []; }
    return names.flatMap((name) => {
      try { const st = lstatSync(join(dir, name)); if (!st.isFile() || st.size > 100_000) return []; return [{ name, text: readFileSync(join(dir, name), 'utf8'), at: Math.floor(st.mtimeMs) }]; } catch { return []; }
    });
  }

  /** Removes one remembered file, on a person's click. True when it was there. */
  forgetDeskMemory(name: unknown): boolean {
    if (typeof name !== 'string' || !/^[\w.-]{1,80}\.md$/.test(name)) return false;
    const path = join(this.deskMemoryDir(), name);
    try { if (!lstatSync(path).isFile()) return false; rmSync(path); return true; } catch { return false; }
  }

  private exists(path: string): boolean {
    try { lstatSync(path); return true; } catch { return false; }
  }

  /** Sets the status line in the account's settings and keeps every other key as it was. */
  private writeSettings(id: AccountId): void {
    const file = join(this.dir(id), 'settings.json');
    let settings: Record<string, unknown> = {};
    if (existsSync(file)) {
      try {
        const j: unknown = JSON.parse(readFileSync(file, 'utf8'));
        if (j !== null && typeof j === 'object' && !Array.isArray(j)) settings = j as Record<string, unknown>;
        else return;
      } catch { return; } // not ours to repair: leave a file we cannot read
    }
    const want = { type: 'command', command: this.statusLineScript };
    if (JSON.stringify(settings['statusLine']) === JSON.stringify(want)) return;
    settings['statusLine'] = want;
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(settings, null, 1)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
  }

  private labels(): Record<string, string> {
    try {
      const j: unknown = JSON.parse(readFileSync(join(this.root, 'labels.json'), 'utf8'));
      return j !== null && typeof j === 'object' && !Array.isArray(j) ? (j as Record<string, string>) : {};
    } catch { return {}; }
  }

  label(id: AccountId): string {
    const l = this.labels()[id];
    return typeof l === 'string' && l.length > 0 && l.length <= 40 ? l : `Account ${id.slice(1)}`;
  }

  setLabel(id: AccountId, label: string): void {
    // C0 and C1 controls both go: the label is printed into a terminal by the status line.
    const clean = label.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();
    if (clean.length < 1 || clean.length > 40) throw new Error('a label is 1 to 40 characters');
    const all = { ...this.labels(), [id]: clean };
    const file = join(this.root, 'labels.json');
    writeFileSync(`${file}.tmp`, `${JSON.stringify(all, null, 1)}\n`, { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }

  connected(id: AccountId): boolean {
    return existsSync(join(this.dir(id), '.credentials.json'));
  }

  /** The plan name from the login file, and nothing else from it. */
  private plan(id: AccountId): string | null {
    try {
      const j = JSON.parse(readFileSync(join(this.dir(id), '.credentials.json'), 'utf8')) as Record<string, unknown>;
      const o = j['claudeAiOauth'];
      const p = o !== null && typeof o === 'object' ? (o as Record<string, unknown>)['subscriptionType'] : undefined;
      return typeof p === 'string' && /^[\w .-]{1,40}$/.test(p) ? p : null;
    } catch { return null; }
  }

  shared(id: AccountId): boolean {
    try { return lstatSync(join(this.dir(id), 'projects')).isSymbolicLink(); } catch { return false; }
  }

  /** What the status line of a terminal session last saved. */
  private usageFromStatusLine(id: AccountId): Usage {
    const file = join(this.dir(id), 'usage-last.json');
    try {
      // A session could put anything at this path. Only a plain, small file is read.
      const st = lstatSync(file);
      if (!st.isFile() || st.size > 1_000_000) throw new Error('not a plain small file');
      return parseUsage(readFileSync(file, 'utf8'), st.mtimeMs, this.now());
    } catch { return { fiveHour: EMPTY_WINDOW, sevenDay: EMPTY_WINDOW, readAt: null }; }
  }

  /** What a chat was told about the account's limits, per window, with the time it was told. */
  private readonly limits = new Map<AccountId, { fiveHour?: { w: Window; at: number }; sevenDay?: { w: Window; at: number } }>();

  /**
   * A chat has no status line. Claude Code tells it the account's limits in its stream instead: the
   * share of each window that is used, and when the window resets. A window it calls rejected is full.
   */
  noteLimits(id: AccountId, info: unknown): void {
    if (info === null || typeof info !== 'object') return;
    const i = info as Record<string, unknown>;
    const at = this.now();
    const cur = this.limits.get(id) ?? {};
    const one = (raw: unknown): Window | null => {
      if (raw === null || typeof raw !== 'object') return null;
      const r = raw as Record<string, unknown>;
      const u = r['utilization'];
      const full = typeof r['status'] === 'string' && r['status'] !== 'allowed' && r['status'] !== 'allowed_warning';
      if (!full && (typeof u !== 'number' || !Number.isFinite(u))) return null;
      const resetsAt = toMs(r['resetsAt']);
      return { usedPct: full ? 100 : Math.min(100, Math.max(0, (u as number) * 100)), resetsAt, passed: false };
    };
    const windows = i['unifiedWindows'] !== null && typeof i['unifiedWindows'] === 'object' ? (i['unifiedWindows'] as Record<string, unknown>) : {};
    const five = one(windows['five_hour']);
    const seven = one(windows['seven_day']);
    if (five) cur.fiveHour = { w: five, at };
    if (seven) cur.sevenDay = { w: seven, at };
    // A turn that was refused names the window that is full, even when it gives no figure for it.
    if (typeof i['status'] === 'string' && i['status'] === 'rejected') {
      // A refusal that gives no time is believed for an hour, not for ever.
      const w: Window = { usedPct: 100, resetsAt: toMs(i['resetsAt']) ?? at + 3_600_000, passed: false };
      if (i['rateLimitType'] === 'five_hour') cur.fiveHour = { w, at };
      else if (typeof i['rateLimitType'] === 'string' && i['rateLimitType'].startsWith('seven_day')) cur.sevenDay = { w, at };
    }
    this.limits.set(id, cur);
  }

  /** The newest reading of each window, whichever kind of session gave it. */
  usage(id: AccountId): Usage {
    const line = this.usageFromStatusLine(id);
    const told = this.limits.get(id);
    const now = this.now();
    const pick = (a: Window, t: { w: Window; at: number } | undefined): Window => {
      if (!t || (line.readAt !== null && a.usedPct !== null && line.readAt > t.at)) return a;
      return { ...t.w, passed: t.w.resetsAt !== null && t.w.resetsAt <= now };
    };
    const readAt = Math.max(line.readAt ?? 0, told?.fiveHour?.at ?? 0, told?.sevenDay?.at ?? 0);
    return { fiveHour: pick(line.fiveHour, told?.fiveHour), sevenDay: pick(line.sevenDay, told?.sevenDay), readAt: readAt > 0 ? readAt : null };
  }

  /** True when the account can take work now: connected, its login not ended, below the weekly stop (for the model too, when one is named), not at its 5-hour limit. */
  fit(id: AccountId, model?: string): boolean {
    const a = this.get(id);
    return a.connected && a.login.state !== 'ended' && Math.max(effective(a.usage.sevenDay), modelUsed(a, model, this.now())) < WEEKLY_STOP && effective(a.usage.fiveHour) < 100;
  }

  /** What the last check of each account gave. Kept in memory: a restart asks again. */
  private readonly checks = new Map<AccountId, { login: Login; models: ModelLimit[]; reportAt: number | null }>();

  /**
   * Takes what Claude Code printed for an account: its login status and its usage report. Either may be null (not asked,
   * or the run failed, with the reason in `error`). The figures of the report count like any newer reading.
   */
  noteCheck(id: AccountId, got: { auth: string | null; report: string | null; error: string | null }): void {
    const at = this.now();
    const was = this.checks.get(id);
    const auth = got.auth === null ? null : parseAuthStatus(got.auth);
    const why = got.error === null ? null : got.error.replace(/[^\w .,:'-]/g, ' ').slice(0, 120);
    const login: Login = auth
      ? { state: auth.loggedIn ? 'ok' : 'ended', checkedAt: at, expiresAt: auth.loggedIn ? auth.expiresAt : null, tier: auth.tier, error: null }
      : { state: was?.login.state ?? 'unknown', checkedAt: was?.login.checkedAt ?? null, expiresAt: was?.login.expiresAt ?? null, tier: was?.login.tier ?? null, error: why ?? 'Claude Code gave no login status' };
    const report = got.report === null ? null : parseUsageReport(got.report, at);
    if (report) {
      const cur = this.limits.get(id) ?? {};
      if (report.fiveHour) cur.fiveHour = { w: report.fiveHour, at };
      // A report that gives no 5-hour figure takes the earlier figure away ("not reported"), with one exception: a window
      // a chat was told is full (a turn the limit refused) stays full until its reset, or the account would be offered again.
      else if (!(cur.fiveHour && cur.fiveHour.w.usedPct === 100 && cur.fiveHour.w.resetsAt !== null && cur.fiveHour.w.resetsAt > at)) delete cur.fiveHour;
      if (report.sevenDay) cur.sevenDay = { w: report.sevenDay, at };
      this.limits.set(id, cur);
    }
    this.checks.set(id, { login, models: report ? report.models : was?.models ?? [], reportAt: report ? at : was?.reportAt ?? null });
  }

  get(id: AccountId): Account {
    const connected = this.connected(id);
    const c = connected ? this.checks.get(id) : undefined;
    const login: Login = c?.login ?? { state: 'unknown', checkedAt: null, expiresAt: null, tier: null, error: null };
    return { id, label: this.label(id), connected, login, models: c?.models ?? [], reportAt: c?.reportAt ?? null, plan: this.plan(id), shared: this.shared(id), usage: this.usage(id) };
  }

  list(): Account[] {
    return ACCOUNT_IDS.map((id) => this.get(id));
  }

  /** Appends a line to the usage history for each account whose reading changed since the last call. */
  recordUsage(): void {
    if (!this.usageLog) return;
    for (const id of ACCOUNT_IDS) {
      const u = this.usage(id);
      if (u.readAt === null) continue;
      const line = JSON.stringify({ account: id, readAt: new Date(u.readAt).toISOString(), fiveHour: u.fiveHour.usedPct, fiveHourResetsAt: u.fiveHour.resetsAt, sevenDay: u.sevenDay.usedPct, sevenDayResetsAt: u.sevenDay.resetsAt });
      if (this.lastLogged.get(id) === line) continue;
      this.lastLogged.set(id, line);
      // The history is kept to two files of 5 MB.
      try { if (statSync(this.usageLog).size > 5 * 1024 * 1024) renameSync(this.usageLog, `${this.usageLog}.1`); } catch { /* no history yet */ }
      appendFileSync(this.usageLog, `${line}\n`, { mode: 0o600 });
    }
  }

  /** Where a session's history file is under an account, or null. */
  findSessionFile(id: AccountId, sessionId: string): string | null {
    const projects = join(this.dir(id), 'projects');
    let dirs: string[];
    try { dirs = readdirSync(projects); } catch { return null; }
    for (const d of dirs) {
      const f = join(projects, d, `${sessionId}.jsonl`);
      if (existsSync(f)) return f;
    }
    return null;
  }

  /**
   * Makes a session started under one account visible to another. With shared history there is
   * nothing to do. Otherwise the session's history file is copied, never moved.
   */
  shareSession(from: AccountId, to: AccountId, sessionId: string): 'shared' | 'copied' | 'not found' {
    if (this.findSessionFile(to, sessionId)) return 'shared';
    const src = this.findSessionFile(from, sessionId);
    if (!src) return 'not found';
    const project = src.split('/').at(-2) as string;
    const dstDir = join(this.dir(to), 'projects', project);
    mkdirSync(dstDir, { recursive: true, mode: 0o700 });
    copyFileSync(src, join(dstDir, `${sessionId}.jsonl`));
    return 'copied';
  }
}
