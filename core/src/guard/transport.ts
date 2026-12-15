/**
 * The only place in the application that opens an HTTP connection to the estate.
 *
 * It can send GET, only to 127.0.0.1, only to one of this PC's own lane ports, and it never follows a
 * redirect. The Guard decides what may be asked; this module makes it impossible to ask for anything
 * else even if the Guard were bypassed.
 *
 * One thing is not a GET (the planned exception of hard limit L1, design 6.2): the read-only login.
 * `login` sends POST to exactly two paths of Sentinel's lane, `/api/auth/login` and `/api/auth/refresh`,
 * and to nothing else. Sentinel's own fence gives the `readonly` role the same two and no other.
 */
import { SITES, httpLanePorts, lanePort } from '../sites.js';

export interface RawResponse {
  readonly status: number;
  readonly contentType: string;
  readonly body: string;
  readonly ms: number;
}

export interface TransportOptions {
  readonly timeoutMs: number;
  readonly maxBytes: number;
  /** The read-only login's token, for a route that needs it. It goes in the Authorization header and nowhere else. */
  readonly bearer?: string;
}

/** What a login call carries: the name and password (login), or the token still valid (refresh). Never both. */
export type LoginBody = { readonly username: string; readonly password: string } | { readonly bearer: string };

export interface Transport {
  get(url: string, opts: TransportOptions): Promise<RawResponse>;
  login(url: string, body: LoginBody, opts: TransportOptions): Promise<RawResponse>;
}

export type TransportFailure = 'unreachable' | 'timeout' | 'too-large' | 'redirect' | 'bad-target' | 'bad-body';

export class TransportError extends Error {
  constructor(readonly kind: TransportFailure, message: string) {
    super(message);
    this.name = 'TransportError';
  }
}

const LANES = new Set(httpLanePorts());
const SENTINEL_LANES = new Set(SITES.map((s) => lanePort(s, 'sentinel')));
export const LOGIN_PATH = '/api/auth/login';
export const REFRESH_PATH = '/api/auth/refresh';
const TOKEN_CHARS = /^[A-Za-z0-9._~+/=-]{20,4096}$/;

/** Throws unless the URL is plain http to 127.0.0.1 on one of this PC's lane ports. */
export function assertLaneUrl(url: string): URL {
  let u: URL;
  try { u = new URL(url); } catch { throw new TransportError('bad-target', 'not a URL'); }
  if (u.protocol !== 'http:' || u.hostname !== '127.0.0.1' || u.username !== '' || u.password !== '' || u.hash !== '') {
    throw new TransportError('bad-target', 'target is not a local lane');
  }
  if (!LANES.has(Number(u.port))) throw new TransportError('bad-target', `port ${u.port || '80'} is not a lane port`);
  return u;
}

/** Throws unless the URL is exactly the login or the refresh call on a Sentinel lane, with no query. */
export function assertLoginUrl(url: string, body: LoginBody): URL {
  const u = assertLaneUrl(url);
  if (!SENTINEL_LANES.has(Number(u.port)) || u.search !== '') throw new TransportError('bad-target', 'not a login call');
  const want = 'bearer' in body ? REFRESH_PATH : LOGIN_PATH;
  if (u.pathname !== want) throw new TransportError('bad-target', 'not a login call');
  return u;
}

const TOKEN_LANES: ReadonlySet<number> = new Set(SITES.flatMap((site) => [lanePort(site, 'sentinel'), lanePort(site, 'meridian')]));

/** A token as it may be put in a header: one line of token characters. */
export function assertToken(token: string): string {
  if (!TOKEN_CHARS.test(token)) throw new TransportError('bad-target', 'not a token');
  return token;
}

export class LiveTransport implements Transport {
  async get(url: string, opts: TransportOptions): Promise<RawResponse> {
    const u = assertLaneUrl(url);
    const headers: Record<string, string> = { accept: 'application/json, text/plain;q=0.9', 'user-agent': 'mm-ai-control' };
    // The token is Sentinel's, and Meridian takes it: it is put on a request to those two services' lanes and to no other.
    if (opts.bearer !== undefined) {
      if (!TOKEN_LANES.has(Number(u.port))) throw new TransportError('bad-target', 'the token does not go to this service');
      headers['authorization'] = `Bearer ${assertToken(opts.bearer)}`;
    }
    return this.send(u, { method: 'GET', headers }, opts);
  }

  async login(url: string, body: LoginBody, opts: TransportOptions): Promise<RawResponse> {
    const u = assertLoginUrl(url, body);
    const headers: Record<string, string> = { accept: 'application/json', 'user-agent': 'mm-ai-control' };
    if ('bearer' in body) return this.send(u, { method: 'POST', headers: { ...headers, authorization: `Bearer ${assertToken(body.bearer)}` } }, opts);
    return this.send(u, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ username: body.username, password: body.password }) }, opts);
  }

  private async send(u: URL, init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string }, opts: TransportOptions): Promise<RawResponse> {
    const t0 = performance.now();
    let res: Response;
    try {
      res = await fetch(u, { ...init, redirect: 'error', signal: AbortSignal.timeout(opts.timeoutMs) });
    } catch (e) {
      const name = (e as { name?: string }).name ?? '';
      if (name === 'TimeoutError' || name === 'AbortError') throw new TransportError('timeout', `no answer in ${opts.timeoutMs} ms`);
      const cause = (e as { cause?: { message?: string; code?: string } }).cause;
      if (cause?.message?.includes('redirect')) throw new TransportError('redirect', 'the service answered with a redirect');
      throw new TransportError('unreachable', cause?.code ?? cause?.message ?? 'connection failed');
    }
    const declared = Number(res.headers.get('content-length') ?? '0');
    if (declared > opts.maxBytes) {
      await res.body?.cancel();
      throw new TransportError('too-large', `answer of ${declared} bytes is over the ${opts.maxBytes} byte cap`);
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      if (res.body) {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          size += chunk.byteLength;
          if (size > opts.maxBytes) {
            await res.body.cancel().catch(() => undefined);
            throw new TransportError('too-large', `answer is over the ${opts.maxBytes} byte cap`);
          }
          chunks.push(chunk);
        }
      }
    } catch (e) {
      if (e instanceof TransportError) throw e;
      const name = (e as { name?: string }).name ?? '';
      throw new TransportError(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'unreachable', 'answer was cut off');
    }
    return {
      status: res.status,
      contentType: res.headers.get('content-type') ?? '',
      body: Buffer.concat(chunks).toString('utf8'),
      ms: Math.round(performance.now() - t0),
    };
  }
}
