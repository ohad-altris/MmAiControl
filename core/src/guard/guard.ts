/**
 * The Guard: the single gate between the application and the estate's services.
 *
 * `decide` is a pure function that turns a request into "send this URL" or "refused, because".
 * `Guard.get` is the only way the rest of the application reads a box over HTTP. There is no method
 * for POST, PUT, PATCH or DELETE (hard limit L1) and no way to pass a URL.
 *
 * The one call that is not a GET is the read-only login (`ensureLogin`): the fixed name, the password
 * from the private file, to Sentinel's login route and nothing else. The token it gives is held in
 * memory only, is kept only when Sentinel says its role is `readonly`, and is put on a request only
 * when the route's rule says it needs it. A password Sentinel refused is never sent a second time.
 */
import { createHash } from 'node:crypto';
import { CONTROL_USER, NON_DISPLAY_IDS, isService, isSite, lanePort, type Service, type Site } from '../sites.js';
import type { AccessLog } from './access-log.js';
import { NO_CREDENTIALS, type Credentials } from './credentials.js';
import { ScrubError, scrubBody } from './redact.js';
import { ALLOW, NEVER, type AllowRule } from './routes.js';
import { LOGIN_PATH, REFRESH_PATH, TransportError, assertToken, type RawResponse, type Transport } from './transport.js';

export interface GetRequest {
  readonly site: Site;
  readonly service: Service;
  readonly path: string;
  readonly query?: Readonly<Record<string, string>>;
}

export type RefusalCode =
  | 'paused' | 'bad-site' | 'bad-service' | 'bad-path' | 'never' | 'not-allowed'
  | 'bad-param' | 'bad-query' | 'non-display' | 'needs-login' | 'too-soon';

export type Decision =
  | { readonly ok: true; readonly url: string; readonly rule: AllowRule; readonly site: Site; readonly service: Service; readonly path: string }
  | { readonly ok: false; readonly code: RefusalCode; readonly reason: string; readonly seen: { readonly site: string; readonly service: string; readonly path: string } };

export interface DecideState {
  readonly paused: boolean;
  readonly hasToken: (site: Site, service: Service) => boolean;
  /** Time of the last sent call per `site service path`, in ms. */
  readonly lastSent: ReadonlyMap<string, number>;
  readonly now: number;
}

export class GuardRefusal extends Error {
  constructor(readonly code: RefusalCode, readonly reason: string) {
    super(`refused (${code}): ${reason}`);
    this.name = 'GuardRefusal';
  }
}

export interface GuardResponse {
  readonly status: number;
  readonly ok: boolean;
  /** Body after the non-display scrub. */
  readonly text: string;
  /** Parsed and scrubbed body for JSON routes; undefined when the body is not JSON. */
  readonly json: unknown;
  readonly ms: number;
  /** Lines or objects removed by the non-display scrub. */
  readonly dropped: number;
}

const PATH_CHARS = /^\/[A-Za-z0-9._\-/]*$/;
const MAX_PATH = 200;

function matchRule(rule: AllowRule, segs: readonly string[]): Record<string, string> | null {
  const want = rule.path.split('/').slice(1);
  if (want.length !== segs.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < want.length; i++) {
    const w = want[i] as string;
    const got = segs[i] as string;
    if (w.startsWith(':')) params[w.slice(1)] = got;
    else if (w !== got) return null;
  }
  return params;
}

export function decide(req: GetRequest, st: DecideState): Decision {
  // Read every field exactly once: a request object must not be able to answer differently later.
  const raw = (req !== null && typeof req === 'object' ? req : {}) as unknown as Record<string, unknown>;
  const site = raw['site'];
  const service = raw['service'];
  const path = raw['path'];
  const queryIn = raw['query'];
  const show = (v: unknown): string => (typeof v === 'string' ? v.slice(0, 240) : `(${typeof v})`);
  const seen = { site: show(site), service: show(service), path: show(path) };
  const refuse = (code: RefusalCode, reason: string): Decision => ({ ok: false, code, reason, seen });
  if (st.paused) return refuse('paused', 'all collection is paused');
  if (typeof site !== 'string' || !isSite(site)) return refuse('bad-site', 'unknown site');
  if (typeof service !== 'string' || !isService(service)) return refuse('bad-service', 'unknown service');
  // The database lane is not HTTP: it is read by the named reads of dbread.ts and by nothing here.
  if (service === 'postgres') return refuse('bad-service', 'the database is not read over HTTP');
  if (typeof path !== 'string' || path.length > MAX_PATH || !PATH_CHARS.test(path)) {
    return refuse('bad-path', 'path has characters outside letters, digits, . _ - /');
  }
  const segs = path.split('/').slice(1);
  if (segs.some((sg) => sg === '' || sg.startsWith('.'))) {
    return refuse('bad-path', 'path has an empty, dot or hidden segment');
  }

  for (const n of NEVER) {
    if (n.re.test(path)) return refuse('never', n.reason);
  }

  let rule: AllowRule | undefined;
  let params: Record<string, string> = {};
  for (const cand of ALLOW) {
    if (cand.service !== service) continue;
    const p = matchRule(cand, segs);
    if (p) { rule = cand; params = p; break; }
  }
  if (!rule) return refuse('not-allowed', 'route is not on the allow-list');

  for (const [name, value] of Object.entries(params)) {
    const re = rule.params?.[name];
    if (!re || !re.test(value)) return refuse('bad-param', `parameter ${name} is not valid`);
  }

  // The query must be a plain map. Its entries are copied once, checked, and only the checked copy
  // is ever turned into a URL.
  const pairs: Array<[string, string]> = [];
  if (queryIn !== undefined) {
    if (queryIn === null || typeof queryIn !== 'object') return refuse('bad-query', 'query must be a plain map');
    const proto: unknown = Object.getPrototypeOf(queryIn);
    if (proto !== Object.prototype && proto !== null) return refuse('bad-query', 'query must be a plain map');
    if (Object.getOwnPropertySymbols(queryIn).length > 0) return refuse('bad-query', 'query must be a plain map');
    for (const [k, v] of Object.entries(queryIn as Record<string, unknown>)) {
      const qr = rule.query && Object.hasOwn(rule.query, k) ? rule.query[k] : undefined;
      if (!qr) return refuse('bad-query', `query key ${JSON.stringify(k).slice(0, 40)} is not allowed on this route`);
      if (typeof v !== 'string' || !qr.re.test(v)) return refuse('bad-query', `query value of ${k} is not valid`);
      // A time that must be recent: its form alone would let a caller ask a box for weeks of its tables.
      if (qr.recentMs !== undefined && !(Number(v) >= st.now - qr.recentMs && Number(v) <= st.now + 60_000)) return refuse('bad-query', `query value of ${k} is not a recent time`);
      pairs.push([k, v]);
    }
  }
  for (const [k, qr] of Object.entries(rule.query ?? {})) {
    if (qr.required && !pairs.some(([pk]) => pk === k)) return refuse('bad-query', `query key ${k} is required`);
  }

  if (rule.instrumentParam) {
    const id = Number(params[rule.instrumentParam]);
    if (NON_DISPLAY_IDS[site].includes(id)) return refuse('non-display', 'instrument is licensed non-display');
  }
  if (rule.needsToken && !st.hasToken(site, service)) return refuse('needs-login', 'route needs the read-only login, and this site has no token now');
  if (rule.minIntervalMs) {
    const last = st.lastSent.get(`${site} ${service} ${path}`);
    // A clock set back makes the last time lie in the future: that is not "too soon" for as long as the clock was moved.
    if (last !== undefined && st.now >= last && st.now - last < rule.minIntervalMs) return refuse('too-soon', `allowed once every ${rule.minIntervalMs} ms`);
  }

  const qs = new URLSearchParams(pairs).toString();
  return { ok: true, rule, site, service, path, url: `http://127.0.0.1:${lanePort(site, service)}${path}${qs ? `?${qs}` : ''}` };
}

export interface GuardOptions {
  readonly transport: Transport;
  readonly log: AccessLog;
  readonly now?: () => number;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  /** Where the login's password comes from. Absent: there is no login and every route that needs it is refused. */
  readonly credentials?: Credentials;
}

export type LoginState = 'no password' | 'not tried' | 'logged in' | 'refused' | 'waiting' | 'failed';
export interface LoginView {
  readonly state: LoginState;
  readonly detail: string;
  /** When the token in use was given, and when it ends. */
  readonly since: number | null;
  readonly until: number | null;
  /** False when this site's Meridian answered 401 to the token Sentinel gave. */
  readonly meridian: boolean;
}

interface Login {
  token: string | null; since: number | null; until: number; state: LoginState; detail: string;
  /** How long before its end the token is renewed. */
  lead: number;
  nextAt: number; lastCallAt: number; failures: number; refusedFor: string | null; meridianRefused: boolean; busy: boolean;
}

/** A token is renewed this long before it ends, and is not used in its last minute. */
export const REFRESH_AHEAD_MS = 2 * 3_600_000;
const TOKEN_MARGIN_MS = 60_000;
const MAX_TOKEN_MS = 24 * 3_600_000;
/** A token with less life than this is not kept. */
export const MIN_TOKEN_MS = 10 * 60_000;
/** Never two login calls to one site closer than this, whatever happened. */
export const LOGIN_GAP_MS = 30_000;
/** Sentinel counts five failed logins a minute and then answers 429 for a minute. */
const LIMITED_WAIT_MS = 90_000;
const LOGIN_RETRY_MS = [30_000, 60_000, 120_000, 300_000, 600_000] as const;
const fingerprint = (password: string): string => createHash('sha256').update(password).digest('hex');

export class Guard {
  private paused = false;
  private readonly lastSent = new Map<string, number>();
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  /** Counters for the access summary. */
  readonly stats = { sent: 0, refused: 0, failed: 0 };
  private readonly creds: Credentials;
  private readonly logins = new Map<Site, Login>();

  constructor(private readonly opts: GuardOptions) {
    this.now = opts.now ?? Date.now;
    this.timeoutMs = opts.timeoutMs ?? 4000;
    this.maxBytes = opts.maxBytes ?? 8 * 1024 * 1024;
    this.creds = opts.credentials ?? NO_CREDENTIALS;
  }

  // ---------------------------------------------------------------- the read-only login

  private loginOf(site: Site): Login {
    let l = this.logins.get(site);
    if (!l) { l = { token: null, since: null, until: 0, lead: REFRESH_AHEAD_MS, state: 'not tried', detail: '', nextAt: 0, lastCallAt: -Infinity, failures: 0, refusedFor: null, meridianRefused: false, busy: false }; this.logins.set(site, l); }
    return l;
  }

  private tokenFor(site: Site, service: Service): string | null {
    const l = this.logins.get(site);
    if (!l || l.token === null || this.now() >= l.until - TOKEN_MARGIN_MS) return null;
    if (service === 'meridian' && l.meridianRefused) return null;
    return l.token;
  }

  /** Whether a password of the read-only login is set for a site. That one exists, never what it is. */
  hasPassword(site: Site): boolean { try { return this.creds.password(site, 'login') !== null; } catch { return false; } }

  loginView(site: Site): LoginView {
    const l = this.loginOf(site);
    const live = l.token !== null && this.now() < l.until - TOKEN_MARGIN_MS;
    return { state: l.state === 'logged in' && !live ? 'not tried' : l.state, detail: l.detail, since: live ? l.since : null, until: live ? l.until : null, meridian: !l.meridianRefused };
  }

  /** Forgets a site's token. The next `ensureLogin` logs in again if a password is set. */
  dropToken(site: Site): void {
    const l = this.loginOf(site);
    l.token = null; l.since = null; l.until = 0; l.meridianRefused = false;
    if (l.state === 'logged in') { l.state = 'not tried'; l.detail = ''; }
  }

  /**
   * Makes sure the site has a token, when it can have one: logs in, or renews a token that ends soon.
   * It is safe to call often: it does nothing while a token is good, while paused, while a call is out,
   * inside the gap between two calls, and for a password that was already refused.
   */
  async ensureLogin(site: Site): Promise<LoginView> {
    if (!isSite(site)) throw new GuardRefusal('bad-site', 'unknown site');
    const l = this.loginOf(site);
    const t = this.now();
    if (this.paused || l.busy) return this.loginView(site);
    const password = this.creds.password(site, 'login');
    if (password === null) {
      // The password was taken away (or never set): the token goes with it.
      this.dropToken(site);
      l.state = 'no password'; l.detail = this.creds.problem() ?? 'no password is set for this site'; l.failures = 0;
      // What Sentinel refused stays remembered: a file that was unreadable for a moment must not send the same password again (R6).
      return this.loginView(site);
    }
    if (l.state === 'no password') { l.state = 'not tried'; l.detail = ''; }
    const live = l.token !== null && t < l.until - TOKEN_MARGIN_MS;
    if (live && t < l.until - l.lead) return this.loginView(site);
    // The same password Sentinel refused, back after the file could not be read or was written again: still refused, and said so.
    if (l.refusedFor !== null && l.refusedFor === fingerprint(password)) { l.state = 'refused'; if (!l.detail) l.detail = 'Sentinel refused this password; it is not tried again until the password is changed'; return this.loginView(site); }
    // A clock set back: the times kept from before move back with it, so a wait lasts as long as it had left and no longer (R6).
    if (l.lastCallAt > t) { const back = l.lastCallAt - t; l.lastCallAt = t; l.nextAt -= back; }
    if (t < l.nextAt || t - l.lastCallAt < LOGIN_GAP_MS) return this.loginView(site);

    l.busy = true; l.lastCallAt = t;
    const renew = live && l.token !== null;
    const path = renew ? REFRESH_PATH : LOGIN_PATH;
    const base = { ts: new Date(t).toISOString(), site, service: 'sentinel', path };
    const retry = (detail: string): void => {
      l.failures += 1; l.detail = detail;
      if (!live) { l.state = 'failed'; }
      l.nextAt = this.now() + (LOGIN_RETRY_MS[Math.min(l.failures - 1, LOGIN_RETRY_MS.length - 1)] as number);
    };
    try {
      let raw: RawResponse;
      try {
        raw = await this.opts.transport.login(`http://127.0.0.1:${lanePort(site, 'sentinel')}${path}`, renew ? { bearer: l.token as string } : { username: CONTROL_USER, password }, { timeoutMs: this.timeoutMs, maxBytes: 64 * 1024 });
      } catch (e) {
        this.stats.failed++;
        retry('Sentinel did not answer the login');
        this.opts.log.write({ ...base, decision: 'sent', error: e instanceof TransportError ? e.kind : 'error' });
        return this.loginView(site);
      }
      this.stats.sent++;
      // The answer holds the token: only its status and size are ever written anywhere.
      // A refusal is remembered before the log is written: a log that cannot be written must not let the refused password go out again.
      if (raw.status === 401 && !renew) l.refusedFor = fingerprint(password);
      this.opts.log.write({ ...base, decision: 'sent', status: raw.status, ms: raw.ms, bytes: raw.body.length, dropped: 0 });
      // A pause that came while the call was out: no token of its answer is kept. A refusal is remembered all the
      // same, or the refused password would go out again after the pause.
      const paused = this.paused;
      if (raw.status === 401) {
        if (renew) { this.dropToken(site); l.state = 'failed'; l.detail = 'the token could not be renewed'; l.nextAt = this.now() + LOGIN_GAP_MS; }
        else { this.dropToken(site); l.state = 'refused'; l.detail = 'Sentinel refused the name or the password; it is not tried again until the password is changed'; l.refusedFor = fingerprint(password); }
        return this.loginView(site);
      }
      if (raw.status === 429) { if (!live) l.state = 'waiting'; l.detail = 'Sentinel is limiting logins from this address'; l.nextAt = this.now() + LIMITED_WAIT_MS; return this.loginView(site); }
      if (paused) return this.loginView(site);
      if (raw.status < 200 || raw.status >= 300) { retry(`the login was answered with status ${raw.status}`); return this.loginView(site); }
      let j: unknown;
      try { j = JSON.parse(raw.body); } catch { j = null; }
      const o = (j !== null && typeof j === 'object' ? j : {}) as Record<string, unknown>;
      const token = o['token']; const exp = o['expires_at'];
      let ok = typeof token === 'string';
      if (ok) { try { assertToken(token as string); } catch { ok = false; } }
      if (!ok) { retry('the login answer held no usable token'); return this.loginView(site); }
      if (o['role'] !== 'readonly') {
        // A token that may do more than read is not something this application holds, even for a moment longer.
        this.dropToken(site);
        l.state = 'refused'; l.detail = 'the login is not of the read-only role; its token was not kept'; l.refusedFor = fingerprint(password);
        return this.loginView(site);
      }
      const now = this.now();
      const until = typeof exp === 'number' && Number.isFinite(exp) ? exp * 1000 : now + MAX_TOKEN_MS / 2;
      // A token that has ended, or ends in minutes, is not a login: keeping it would mean a new call every 30 seconds
      // for ever (this PC's clock ahead of the box's, or a lifetime nobody expects). It is a failure, tried again slowly.
      if (until - now < MIN_TOKEN_MS) { this.dropToken(site); retry('the token Sentinel gave has already ended, or nearly: is this PC\'s clock right?'); l.state = 'failed'; return this.loginView(site); }
      l.token = token as string; l.since = now; l.until = Math.min(until, now + MAX_TOKEN_MS);
      // Renewed two hours before its end, or at half its life when it is shorter than four hours.
      l.lead = Math.min(REFRESH_AHEAD_MS, Math.floor((l.until - now) / 2));
      l.state = 'logged in'; l.detail = renew ? 'token renewed' : 'logged in'; l.failures = 0; l.nextAt = 0; l.refusedFor = null; l.meridianRefused = false;
      return this.loginView(site);
    } finally { l.busy = false; }
  }

  /** "Pause all collection": every request is refused until resume(). */
  pause(): void { this.paused = true; }
  resume(): void { this.paused = false; }
  get isPaused(): boolean { return this.paused; }

  check(req: GetRequest): Decision {
    return decide(req, { paused: this.paused, hasToken: (site, service) => this.tokenFor(site, service) !== null, lastSent: this.lastSent, now: this.now() });
  }

  async get(req: GetRequest): Promise<GuardResponse> {
    const d = this.check(req);
    const ts = new Date(this.now()).toISOString();
    if (!d.ok) {
      this.stats.refused++;
      this.opts.log.write({ ts, site: d.seen.site, service: d.seen.service, path: d.seen.path, decision: 'refused', code: d.code });
      throw new GuardRefusal(d.code, d.reason);
    }
    // From here on only the checked copies in the decision are used, never the caller's object.
    const base = { ts, site: d.site, service: d.service, path: d.path };
    // The token goes only on a route whose rule says it needs it; an open route is asked without one.
    const bearer = d.rule.needsToken ? this.tokenFor(d.site, d.service) : null;
    if (d.rule.needsToken && bearer === null) {
      // The token ended between the decision and here: the request is not sent without one (hard limit L4).
      this.stats.refused++;
      this.opts.log.write({ ...base, decision: 'refused', code: 'needs-login' });
      throw new GuardRefusal('needs-login', 'the token ended before the request was sent');
    }
    this.lastSent.set(`${d.site} ${d.service} ${d.path}`, this.now());
    this.stats.sent++;
    try {
      const raw = await this.opts.transport.get(d.url, { timeoutMs: this.timeoutMs, maxBytes: this.maxBytes, ...(bearer !== null ? { bearer } : {}) });
      const okStatus = raw.status >= 200 && raw.status < 300;
      if (raw.status === 401 && d.rule.needsToken) {
        // Sentinel no longer takes the token: it is dropped, and the next login decides. A Meridian that does
        // not take it (another signing key) is not asked with it again; Sentinel's routes go on.
        const l = this.loginOf(d.site);
        if (d.service === 'meridian') l.meridianRefused = true;
        else if (l.token === bearer) { this.dropToken(d.site); l.state = 'failed'; l.detail = 'Sentinel no longer accepts the token'; l.nextAt = this.now() + LOGIN_GAP_MS; }
      }
      // An error answer's body is never kept: only its status matters, and it is not a known shape. One exception, by
      // name: a health route that answers 503 in the shape of its 200 (`errorBody`). It is scrubbed like any answer.
      const none: { text: string; json: unknown; isJson: boolean; dropped: number } = { text: '', json: undefined, isJson: false, dropped: 0 };
      const scrub = (): typeof none => scrubBody(raw.body, d.rule.body === 'json' ? 'json' : 'text', new Set(NON_DISPLAY_IDS[d.site]), d.rule.keyLists ?? []);
      // A 503 whose body is not the shape of the 200 (a proxy's page, nothing at all) is a status and no more.
      const body = okStatus ? scrub() : raw.status === 503 && d.rule.errorBody === true ? (() => { try { return scrub(); } catch { return none; } })() : none;
      this.opts.log.write({ ...base, decision: 'sent', status: raw.status, ms: raw.ms, bytes: raw.body.length, dropped: body.dropped });
      return { status: raw.status, ok: okStatus, text: body.text, json: body.json, ms: raw.ms, dropped: body.dropped };
    } catch (e) {
      this.stats.failed++;
      const err = e instanceof ScrubError ? new TransportError('bad-body', e.message) : e;
      this.opts.log.write({ ...base, decision: 'sent', error: err instanceof TransportError ? err.kind : 'error' });
      throw err;
    }
  }
}
