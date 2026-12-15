/**
 * Application login for the interface this PC serves on its own loopback.
 *
 * AUR-TRADER-01's loopback is shared by every Windows user of the machine, so the interface port is
 * reachable by people who are not this seat's user. Nothing but the login page and the login call
 * answers without a valid session, and the terminal channel does not exist for anyone else.
 *
 * Passwords are stored as scrypt hashes in a file only this user can read. Sessions live in memory:
 * a restart of the Core logs everyone out.
 *
 * The session token travels in a request header, never in a cookie. Cookies on 127.0.0.1 are shared
 * by every port of the machine, so a cookie would be handed to any other local web service the same
 * browser opens; a header is sent only by this interface's own code, which also rules out forged
 * cross-site requests.
 */
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const SCRYPT_N = 1 << 15;
const KEY_LEN = 32;
export const MIN_PASSWORD = 12;
export const MAX_PASSWORD = 256;
const NAME = /^[a-z][a-z0-9_-]{1,31}$/;

export type Mode = 'developer';

interface StoredUser {
  readonly name: string;
  readonly mode: Mode;
  readonly salt: string;
  readonly hash: string;
  readonly n: number;
}

function derive(password: string, salt: Buffer, n: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, KEY_LEN, { N: n, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

export function validName(name: unknown): name is string {
  return typeof name === 'string' && NAME.test(name);
}

export function passwordProblem(password: unknown): string | null {
  if (typeof password !== 'string') return 'the password must be text';
  if (password.length < MIN_PASSWORD) return `the password must have at least ${MIN_PASSWORD} characters`;
  if (password.length > MAX_PASSWORD) return `the password must have at most ${MAX_PASSWORD} characters`;
  return null;
}

export class UserStore {
  constructor(private readonly file: string) {}

  private load(): StoredUser[] {
    if (!existsSync(this.file)) return [];
    const j = JSON.parse(readFileSync(this.file, 'utf8')) as { users?: unknown };
    if (!Array.isArray(j.users)) throw new Error(`${this.file} is not a user file`);
    return j.users as StoredUser[];
  }

  names(): string[] {
    return this.load().map((u) => u.name);
  }

  async setPassword(name: string, password: string, mode: Mode = 'developer'): Promise<void> {
    if (!validName(name)) throw new Error('a user name is 2 to 32 characters: a lower-case letter, then letters, digits, - or _');
    const problem = passwordProblem(password);
    if (problem) throw new Error(problem);
    const salt = randomBytes(16);
    const hash = await derive(password, salt, SCRYPT_N);
    const users = this.load().filter((u) => u.name !== name);
    users.push({ name, mode, salt: salt.toString('base64'), hash: hash.toString('base64'), n: SCRYPT_N });
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ users }, null, 1)}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.file);
  }

  /** The same work is done for an unknown name as for a wrong password, so timing tells nothing. */
  async verify(name: unknown, password: unknown): Promise<{ name: string; mode: Mode } | null> {
    const users = this.load();
    const user = typeof name === 'string' ? users.find((u) => u.name === name) : undefined;
    const usable = typeof password === 'string' && password.length <= MAX_PASSWORD;
    const salt = user ? Buffer.from(user.salt, 'base64') : Buffer.alloc(16, 7);
    const want = user ? Buffer.from(user.hash, 'base64') : Buffer.alloc(KEY_LEN, 9);
    const got = await derive(usable ? (password) : 'x', salt, user?.n ?? SCRYPT_N);
    const same = got.length === want.length && timingSafeEqual(got, want);
    return user && usable && same ? { name: user.name, mode: user.mode } : null;
  }
}

/**
 * Slows guessing. Every caller is 127.0.0.1, so the count is global: after five failures in a row
 * the login is closed for 30 seconds, and after each further failure for 60. A success clears it.
 * Attempts being checked count as failures until they are known not to be, so a burst sent at once
 * gets no more tries than the same guesses sent one by one.
 *
 * The closed time is short on purpose. Someone on this PC who keeps sending wrong logins can delay
 * the owner's login; with a long closed time they could keep the owner out for good. At most five
 * guesses a minute against a password of twelve characters or more is still no way in.
 */
export class LoginThrottle {
  private failures = 0;
  private pending = 0;
  private closedUntil = 0;
  constructor(private readonly now: () => number = Date.now) {}

  /** Seconds until a login may be tried, or 0. */
  waitSeconds(): number {
    return Math.max(0, Math.ceil((this.closedUntil - this.now()) / 1000));
  }

  /**
   * Claims a try. False when the login is closed or when the tries already being checked would
   * reach the limit. A caller that gets true must call failed() or succeeded() exactly once.
   */
  begin(): boolean {
    if (this.waitSeconds() > 0) return false;
    if (Math.min(this.failures, 4) + this.pending >= 5) return false;
    this.pending += 1;
    return true;
  }

  failed(): void {
    this.pending = Math.max(0, this.pending - 1);
    this.failures += 1;
    if (this.failures >= 5) this.closedUntil = this.now() + (this.failures === 5 ? 30_000 : 60_000);
  }

  succeeded(): void {
    this.pending = Math.max(0, this.pending - 1);
    this.failures = 0;
    this.closedUntil = 0;
  }
}

export interface Session {
  readonly user: string;
  readonly mode: Mode;
  readonly createdAt: number;
  lastActive: number;
}

export const IDLE_MS = 30 * 60_000;
export const ABSOLUTE_MS = 12 * 60 * 60_000;

const key = (token: string): string => createHash('sha256').update(token).digest('hex');

/** In-memory sessions. Only the hash of a token is kept. */
export class SessionStore {
  private readonly sessions = new Map<string, Session>();
  constructor(private readonly now: () => number = Date.now, private readonly idleMs = IDLE_MS, private readonly absoluteMs = ABSOLUTE_MS) {}

  create(user: string, mode: Mode): { token: string; session: Session } {
    const token = randomBytes(32).toString('base64url');
    const t = this.now();
    const session: Session = { user, mode, createdAt: t, lastActive: t };
    this.sessions.set(key(token), session);
    return { token, session };
  }

  /** The session for a token, or null when there is none or it has ended. Does not extend it. */
  get(token: unknown): Session | null {
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
    const k = key(token);
    const s = this.sessions.get(k);
    if (!s) return null;
    const t = this.now();
    if (t - s.lastActive > this.idleMs || t - s.createdAt > this.absoluteMs) { this.sessions.delete(k); return null; }
    return s;
  }

  /** Called when the person did something (typed, clicked). Polling does not count. */
  touch(token: unknown): void {
    const s = this.get(token);
    if (s) s.lastActive = this.now();
  }

  end(token: unknown): void {
    if (typeof token === 'string') this.sessions.delete(key(token));
  }

  endAll(): void {
    this.sessions.clear();
  }

  /** Drops every login that has ended. Called on a timer, so ended logins do not pile up. */
  sweep(): void {
    const t = this.now();
    for (const [k, s] of this.sessions) if (t - s.lastActive > this.idleMs || t - s.createdAt > this.absoluteMs) this.sessions.delete(k);
  }

  /** Milliseconds of idle time left, for the countdown the interface shows. */
  idleLeftMs(s: Session): number {
    return Math.max(0, Math.min(this.idleMs - (this.now() - s.lastActive), this.absoluteMs - (this.now() - s.createdAt)));
  }

  count(): number {
    return this.sessions.size;
  }
}
