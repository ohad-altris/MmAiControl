/**
 * The passwords of this application's two read-only identities on a box: the Sentinel login
 * (`control.center`, role `readonly`) and the database role (`control_read`).
 *
 * They are kept in one private file outside both repositories, written by the `estate-login` command
 * from what a person types. The names are fixed in `sites.ts`; only the passwords are in the file.
 * The file is used only when it is a plain file of this user that nobody else can read. A password is
 * never printed, logged, sent to the page or given to a chat: `has` is all the views may know.
 */
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { SITES, isSite, type Site } from '../sites.js';

export type SecretKind = 'login' | 'db';
export const SECRET_KINDS: readonly SecretKind[] = ['login', 'db'];

export interface Credentials {
  /** The password, or null when none is set or the file may not be used. */
  password(site: Site, kind: SecretKind): string | null;
  /** Why the file is not used, when it is not. */
  problem(): string | null;
}

export const DEFAULT_CREDENTIALS_FILE = join(homedir(), '.config', 'mm-ai-control', 'estate-login.json');
const MAX_BYTES = 16_384;

export function passwordIssue(p: unknown): string | null {
  if (typeof p !== 'string' || p.length < 8) return 'a password has at least 8 characters';
  if (p.length > 256) return 'a password has at most 256 characters';
  if (/[\u0000-\u001f\u007f]/.test(p)) return 'a password has no control characters';
  return null;
}

type Table = Partial<Record<Site, Partial<Record<SecretKind, string>>>>;

function load(file: string): { table: Table; problem: string | null } {
  let st;
  try { st = lstatSync(file); } catch { return { table: {}, problem: null }; }
  if (!st.isFile()) return { table: {}, problem: 'the passwords file is not a plain file' };
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return { table: {}, problem: 'the passwords file belongs to another user' };
  if ((st.mode & 0o077) !== 0) return { table: {}, problem: 'the passwords file can be read by others; it must be mode 600' };
  if (st.size > MAX_BYTES) return { table: {}, problem: 'the passwords file is too large' };
  // Its folder is private too (R2): a folder others may write into lets them put another file in this one's place.
  try {
    const dir = lstatSync(dirname(file));
    if (!dir.isDirectory()) return { table: {}, problem: 'the folder of the passwords file is not a plain folder' };
    if (typeof process.getuid === 'function' && dir.uid !== process.getuid()) return { table: {}, problem: 'the folder of the passwords file belongs to another user' };
    if ((dir.mode & 0o022) !== 0) return { table: {}, problem: 'the folder of the passwords file can be written by others; it must be mode 700' };
  } catch { return { table: {}, problem: 'the folder of the passwords file cannot be checked' }; }
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch { return { table: {}, problem: 'the passwords file cannot be read' }; }
  const table: Table = {};
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const site of SITES) {
      const row = (raw as Record<string, unknown>)[site];
      if (row === null || typeof row !== 'object') continue;
      for (const kind of SECRET_KINDS) {
        const v = (row as Record<string, unknown>)[kind];
        if (passwordIssue(v) === null) (table[site] ??= {})[kind] = v as string;
      }
    }
  }
  return { table, problem: null };
}

/** Reads the file again when it changed, so a password set while the Core runs is taken up without a restart. */
export class FileCredentials implements Credentials {
  private table: Table = {};
  private why: string | null = null;
  private seen = '';
  constructor(private readonly file: string = DEFAULT_CREDENTIALS_FILE) {}

  private fresh(): void {
    let mark = 'none';
    try { const st = lstatSync(this.file); mark = `${st.mtimeMs}:${st.size}:${st.mode}:${st.ino}`; } catch { /* no file */ }
    if (mark === this.seen) return;
    this.seen = mark;
    const l = load(this.file);
    this.table = l.table; this.why = l.problem;
  }

  password(site: Site, kind: SecretKind): string | null { this.fresh(); return this.table[site]?.[kind] ?? null; }
  problem(): string | null { this.fresh(); return this.why; }
}

/** No password at all: the login does not exist for this run. */
export const NO_CREDENTIALS: Credentials = { password: () => null, problem: () => null };

/** Fixed passwords, for replay and tests. */
export function fixedCredentials(table: Table): Credentials {
  return { password: (site, kind) => table[site]?.[kind] ?? null, problem: () => null };
}

/** Sets or removes one password. The file is written whole, privately, and put in place in one step. */
export function writeSecret(file: string, site: unknown, kind: SecretKind, password: string | null): void {
  if (!isSite(site)) throw new Error('unknown site');
  if (password !== null) { const issue = passwordIssue(password); if (issue) throw new Error(issue); }
  const l = load(file);
  if (l.problem) throw new Error(`${l.problem}; nothing was changed`);
  const row = { ...(l.table[site] ?? {}) };
  if (password === null) delete row[kind]; else row[kind] = password;
  const table: Table = { ...l.table, [site]: row };
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.new`;
  writeFileSync(tmp, `${JSON.stringify(table, null, 1)}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

/** Which passwords are set: names only. */
export function listSecrets(file: string): { problem: string | null; set: { site: Site; kind: SecretKind }[] } {
  const l = load(file);
  return { problem: l.problem, set: SITES.flatMap((site) => SECRET_KINDS.filter((k) => l.table[site]?.[k] !== undefined).map((kind) => ({ site, kind }))) };
}
