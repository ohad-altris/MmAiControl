/**
 * The five company Claude accounts on this PC: one configuration folder each, connected once by a
 * person, with the work (session history, memory, skills) shared between them so that a session
 * does not depend on which account ran it.
 *
 * This module never reads a login's secret. It looks at whether the login file exists and at one
 * plain field (the plan name). A person makes every switch; this only recommends.
 */
import {
  appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync, writeFileSync,
  copyFileSync,
} from 'node:fs';
import { join } from 'node:path';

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

export interface Account {
  readonly id: AccountId;
  readonly label: string;
  readonly connected: boolean;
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
export function recommend(accounts: readonly Account[]): AccountId | null {
  const fit = accounts.filter((a) => a.connected && effective(a.usage.sevenDay) < WEEKLY_STOP && effective(a.usage.fiveHour) < 100);
  fit.sort((a, b) => effective(a.usage.sevenDay) - effective(b.usage.sevenDay) || effective(a.usage.fiveHour) - effective(b.usage.fiveHour) || a.id.localeCompare(b.id));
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

  /** True when the account can take work now: connected, below the weekly stop, not at its 5-hour limit. */
  fit(id: AccountId): boolean {
    const a = this.get(id);
    return a.connected && effective(a.usage.sevenDay) < WEEKLY_STOP && effective(a.usage.fiveHour) < 100;
  }

  get(id: AccountId): Account {
    return { id, label: this.label(id), connected: this.connected(id), plan: this.plan(id), shared: this.shared(id), usage: this.usage(id) };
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
