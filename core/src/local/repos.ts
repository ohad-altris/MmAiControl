/**
 * What the Development page says about the two clones on this PC, read from their files.
 *
 * No program is run: git is not started, so what is known is what git wrote down the last time a person
 * (or a session) fetched: where each branch pointed then. Whether one commit is before or after another is
 * not known here. A link is never followed, a file is read once and only up to a fixed size, and a name that
 * is not a plain branch or file name is left out. Nothing is written.
 *
 * Pull requests and their checks are on GitHub, which this application does not reach (it reaches this PC and
 * the lanes to the boxes, and nothing else): the page says so and shows the branches instead.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export interface Branch { readonly name: string; readonly sha: string; readonly atMaster: boolean }
export interface RepoState {
  readonly name: string;
  /** False when there is no clone at the place, or it is not a plain clone (a worktree, a link). */
  readonly present: boolean; readonly problem: string | null;
  /** The branch that is checked out, or null when the clone stands on a commit. */
  readonly branch: string | null; readonly head: string | null;
  /** Where origin's main branch pointed at the last fetch. */
  readonly master: string | null; readonly headAtMaster: boolean | null;
  /** When the clone last fetched from origin; null when never. */
  readonly fetchedAt: number | null;
  /** The branches origin had at the last fetch, without the main one. */
  readonly branches: readonly Branch[]; readonly branchesLeftOut: number;
}
export interface Migrations { readonly present: boolean; readonly count: number; readonly newest: readonly { n: number; name: string }[]; readonly highest: number | null }

const SHA = /^[0-9a-f]{40}$/;
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const MAX_BRANCHES = 200;

/** A plain file's text, up to `max` bytes; null for a link, a folder, a missing file or one that cannot be read. */
function text(file: string, max: number): string | null {
  let fd: number | null = null;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    const st = fstatSync(fd);
    if (!st.isFile()) return null;
    const buf = Buffer.alloc(Math.min(max, st.size));
    const n = readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).toString('utf8');
  } catch { return null; } finally { if (fd !== null) { try { closeSync(fd); } catch { /* nothing to do */ } } }
}
const isDir = (p: string): boolean => { try { return lstatSync(p).isDirectory(); } catch { return false; } };

export function repoState(name: string, dir: string): RepoState {
  const none = (problem: string): RepoState => ({ name, present: false, problem, branch: null, head: null, master: null, headAtMaster: null, fetchedAt: null, branches: [], branchesLeftOut: 0 });
  if (!isDir(dir)) return none('there is no clone at its place on this PC');
  const git = join(dir, '.git');
  if (!isDir(git)) return none('its .git is not a plain folder (a worktree or a link): not read');
  const packed = new Map<string, string>();
  for (const line of (text(join(git, 'packed-refs'), 2_000_000) ?? '').split('\n')) {
    const m = /^([0-9a-f]{40}) (refs\/[A-Za-z0-9._/-]{1,200})$/.exec(line);
    if (m?.[1] && m[2]) packed.set(m[2], m[1]);
  }
  const resolve = (ref: string): string | null => {
    if (!/^refs\/[A-Za-z0-9._/-]{1,200}$/.test(ref) || ref.includes('..')) return null;
    const loose = (text(join(git, ref), 100) ?? '').trim();
    return SHA.test(loose) ? loose : packed.get(ref) ?? null;
  };
  const headText = (text(join(git, 'HEAD'), 300) ?? '').trim();
  const onBranch = /^ref: (refs\/heads\/([A-Za-z0-9._/-]{1,120}))$/.exec(headText);
  const head = onBranch?.[1] ? resolve(onBranch[1]) : SHA.test(headText) ? headText : null;
  const master = resolve('refs/remotes/origin/master') ?? resolve('refs/remotes/origin/main');
  const names = new Set<string>();
  // A branch in a folder (backup/x) or with a name that is not plain is left out, and counted.
  let odd = 0;
  try { for (const e of readdirSync(join(git, 'refs', 'remotes', 'origin'), { withFileTypes: true })) if (e.isFile() && BRANCH.test(e.name)) names.add(e.name); else if (e.name !== 'HEAD') odd += 1; } catch { /* no loose refs */ }
  for (const ref of packed.keys()) { const m = /^refs\/remotes\/origin\/(.+)$/.exec(ref); if (m?.[1] && BRANCH.test(m[1])) names.add(m[1]); else if (m) odd += 1; }
  const all = [...names].filter((n) => n !== 'HEAD' && n !== 'master' && n !== 'main').sort()
    .flatMap((n): Branch[] => { const sha = resolve(`refs/remotes/origin/${n}`); return sha ? [{ name: n, sha, atMaster: sha === master }] : []; });
  let fetchedAt: number | null = null;
  try { const st = lstatSync(join(git, 'FETCH_HEAD')); if (st.isFile()) fetchedAt = Math.round(st.mtimeMs); } catch { /* never fetched */ }
  return {
    name, present: true, problem: null, branch: onBranch?.[2] ?? null, head, master, headAtMaster: head === null || master === null ? null : head === master, fetchedAt,
    branches: all.slice(0, MAX_BRANCHES), branchesLeftOut: Math.max(0, all.length - MAX_BRANCHES) + odd,
  };
}

/** The numbered migrations in a clone's working tree, as their file names say. The file names only: no file is opened. */
export function migrations(dir: string): Migrations {
  const at = join(dir, 'db', 'migrations');
  if (!isDir(at)) return { present: false, count: 0, newest: [], highest: null };
  let rows: { n: number; name: string }[] = [];
  try {
    rows = readdirSync(at, { withFileTypes: true }).flatMap((e) => { const m = /^(\d{3,4})_([a-z0-9_]{1,100})\.sql$/.exec(e.name); return e.isFile() && m?.[1] && m[2] ? [{ n: Number(m[1]), name: m[2] }] : []; });
  } catch { return { present: false, count: 0, newest: [], highest: null }; }
  rows.sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
  return { present: true, count: rows.length, newest: rows.slice(0, 12), highest: rows[0]?.n ?? null };
}
