/**
 * The only place in the application that opens an HTTP connection to the estate.
 *
 * It can send GET and nothing else, only to 127.0.0.1, only to one of this PC's own lane ports, and it
 * never follows a redirect. The Guard decides what may be asked; this module makes it impossible to
 * ask for anything else even if the Guard were bypassed.
 */
import { allLanePorts } from '../sites.js';

export interface RawResponse {
  readonly status: number;
  readonly contentType: string;
  readonly body: string;
  readonly ms: number;
}

export interface TransportOptions {
  readonly timeoutMs: number;
  readonly maxBytes: number;
}

export interface Transport {
  get(url: string, opts: TransportOptions): Promise<RawResponse>;
}

export type TransportFailure = 'unreachable' | 'timeout' | 'too-large' | 'redirect' | 'bad-target' | 'bad-body';

export class TransportError extends Error {
  constructor(readonly kind: TransportFailure, message: string) {
    super(message);
    this.name = 'TransportError';
  }
}

const LANES = new Set(allLanePorts());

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

export class LiveTransport implements Transport {
  async get(url: string, opts: TransportOptions): Promise<RawResponse> {
    const u = assertLaneUrl(url);
    const t0 = performance.now();
    let res: Response;
    try {
      res = await fetch(u, {
        method: 'GET',
        redirect: 'error',
        headers: { accept: 'application/json, text/plain;q=0.9', 'user-agent': 'mm-ai-control' },
        signal: AbortSignal.timeout(opts.timeoutMs),
      });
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
