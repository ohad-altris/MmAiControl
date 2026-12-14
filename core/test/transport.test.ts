import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { connect } from 'node:net';
import { test } from 'node:test';
import { LiveTransport, TransportError, assertLaneUrl } from '../src/guard/transport.js';

test('the transport accepts only plain http to 127.0.0.1 on a lane port', () => {
  assert.equal(assertLaneUrl('http://127.0.0.1:46180/health').pathname, '/health');
  const bad = [
    'https://127.0.0.1:46180/health', 'http://localhost:46180/health', 'http://192.0.2.10:8081/health', 'http://127.0.0.1:8081/health',
    'http://127.0.0.1/health', 'http://127.0.0.1:46100/health', 'http://127.0.0.1:9090/ws', 'http://127.0.0.1:46190.evil.test/health',
    'http://user:pw@127.0.0.1:46180/health', 'http://127.0.0.1:46180/health#x', 'http://127.0.0.2:46180/health', 'http://[::1]:46180/health',
    'ws://127.0.0.1:46180/ws', 'file:///etc/passwd', 'not a url', 'http://127.0.0.1:46180@10.0.0.1/health',
  ];
  for (const u of bad) assert.throws(() => assertLaneUrl(u), TransportError, u);
});

const busy = (port: number): Promise<boolean> => new Promise((resolve) => {
  const s = connect({ host: '127.0.0.1', port });
  s.setTimeout(500, () => { s.destroy(); resolve(false); });
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('error', () => resolve(false));
});

/** A local stand-in for a service, on the NY5 engine-metrics lane. Returns false when that port is busy. */
async function withServer(handler: Parameters<typeof createServer>[1], run: (base: string, seen: string[]) => Promise<void>): Promise<boolean> {
  const seen: string[] = [];
  const server: Server = createServer((req, res) => { seen.push(`${req.method} ${req.url}`); handler!(req, res); });
  const ok = await new Promise<boolean>((resolve) => {
    server.once('error', () => resolve(false));
    server.listen(46394, '127.0.0.1', () => resolve(true));
  });
  if (!ok) return false;
  try { await run('http://127.0.0.1:46394', seen); } finally { await new Promise((r) => server.close(() => r(null))); }
  return true;
}

const opts = { timeoutMs: 600, maxBytes: 1000 };

test('live transport: sends GET, returns the body, never follows a redirect, caps size and time', async (ctx) => {
  const t = new LiveTransport();
  const ran = await withServer((req, res) => {
    if (req.url === '/metrics') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('up 1\n'); return; }
    if (req.url === '/health') { res.writeHead(302, { location: 'http://127.0.0.1:46394/metrics' }); res.end(); return; }
    if (req.url === '/ready') { res.writeHead(200); res.end('x'.repeat(5000)); return; }
    if (req.url === '/api/v1/gateway') { res.writeHead(503); res.end('down'); return; }
    // anything else: never answer
  }, async (base, seen) => {
    const r = await t.get(`${base}/metrics`, opts);
    assert.equal(r.status, 200);
    assert.equal(r.body, 'up 1\n');
    await assert.rejects(t.get(`${base}/health`, opts), (e) => e instanceof TransportError && e.kind === 'redirect');
    await assert.rejects(t.get(`${base}/ready`, opts), (e) => e instanceof TransportError && e.kind === 'too-large');
    const down = await t.get(`${base}/api/v1/gateway`, opts);
    assert.equal(down.status, 503);
    await assert.rejects(t.get(`${base}/hang`, opts), (e) => e instanceof TransportError && e.kind === 'timeout');
    assert.ok(seen.length >= 5);
    for (const s of seen) assert.ok(s.startsWith('GET '), s);
    assert.equal(seen.filter((s) => s === 'GET /metrics').length, 1, 'the redirect target must not have been fetched');
  });
  if (!ran) ctx.skip('lane port 46394 is in use (is an NY5 link open?): close it and run again');
});

test('live transport: a dead lane is reported as unreachable', async (ctx) => {
  const t = new LiveTransport();
  // Never send a test request into a lane that something answers on: it could be a live link.
  if (await busy(46388)) { ctx.skip('lane port 46388 is in use (is an NY5 link open?)'); return; }
  // NY5 Sentinel-metrics lane: nothing listens there during tests.
  await assert.rejects(t.get('http://127.0.0.1:46388/metrics', opts), (e) => e instanceof TransportError && (e.kind === 'unreachable' || e.kind === 'timeout'));
  await assert.rejects(t.get('http://192.0.2.10:8081/health', opts), (e) => e instanceof TransportError && e.kind === 'bad-target');
});
