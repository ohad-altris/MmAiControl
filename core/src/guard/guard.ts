/**
 * The Guard: the single gate between the application and the estate's services.
 *
 * `decide` is a pure function that turns a request into "send this URL" or "refused, because".
 * `Guard.get` is the only way the rest of the application reads a box over HTTP. There is no method
 * for POST, PUT, PATCH or DELETE (hard limit L1) and no way to pass a URL.
 */
import { NON_DISPLAY_IDS, isService, isSite, lanePort, type Service, type Site } from '../sites.js';
import type { AccessLog } from './access-log.js';
import { ScrubError, scrubBody } from './redact.js';
import { ALLOW, NEVER, type AllowRule } from './routes.js';
import { TransportError, type Transport } from './transport.js';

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
  readonly hasToken: (site: Site) => boolean;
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
  if (rule.needsToken && !st.hasToken(site)) return refuse('needs-login', 'route needs the read-only login, which is not set up');
  if (rule.minIntervalMs) {
    const last = st.lastSent.get(`${site} ${service} ${path}`);
    if (last !== undefined && st.now - last < rule.minIntervalMs) return refuse('too-soon', `allowed once every ${rule.minIntervalMs} ms`);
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
}

export class Guard {
  private paused = false;
  private readonly lastSent = new Map<string, number>();
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  /** Counters for the access summary. */
  readonly stats = { sent: 0, refused: 0, failed: 0 };

  constructor(private readonly opts: GuardOptions) {
    this.now = opts.now ?? Date.now;
    this.timeoutMs = opts.timeoutMs ?? 4000;
    this.maxBytes = opts.maxBytes ?? 8 * 1024 * 1024;
  }

  /** "Pause all collection": every request is refused until resume(). */
  pause(): void { this.paused = true; }
  resume(): void { this.paused = false; }
  get isPaused(): boolean { return this.paused; }

  check(req: GetRequest): Decision {
    // No read-only login exists yet (it arrives with CTRLLOGIN), so no site has a token.
    return decide(req, { paused: this.paused, hasToken: () => false, lastSent: this.lastSent, now: this.now() });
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
    this.lastSent.set(`${d.site} ${d.service} ${d.path}`, this.now());
    this.stats.sent++;
    try {
      const raw = await this.opts.transport.get(d.url, { timeoutMs: this.timeoutMs, maxBytes: this.maxBytes });
      const okStatus = raw.status >= 200 && raw.status < 300;
      // An error answer's body is never kept: only its status matters, and it is not a known shape.
      const body = okStatus
        ? scrubBody(raw.body, d.rule.body === 'json' ? 'json' : 'text', new Set(NON_DISPLAY_IDS[d.site]))
        : { text: '', json: undefined, isJson: false, dropped: 0 };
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
