import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MemoryAccessLog } from '../src/guard/access-log.js';
import { Guard, GuardRefusal, decide, type DecideState, type GetRequest, type RefusalCode } from '../src/guard/guard.js';
import { ALLOW, NEVER, type AllowRule } from '../src/guard/routes.js';
import type { RawResponse, Transport } from '../src/guard/transport.js';
import { LANE_MAX, LANE_MIN, SERVICE_NAMES, SITES, lanePort, type Service, type Site } from '../src/sites.js';

const st = (over: Partial<DecideState> = {}): DecideState => ({ paused: false, hasToken: () => false, lastSent: new Map(), now: 1_765_800_600_000, ...over });
const req = (service: Service, path: string, query?: Record<string, string>, site: Site = 'aur'): GetRequest =>
  query ? { site, service, path, query } : { site, service, path };
const codeOf = (r: GetRequest, s = st()): RefusalCode | 'ok' => { const d = decide(r, s); return d.ok ? 'ok' : d.code; };

/** A concrete path for a rule, with valid sample parameters. */
function sample(rule: AllowRule): string {
  return rule.path.split('/').map((seg) => {
    if (!seg.startsWith(':')) return seg;
    return seg.slice(1) === 'group' ? 'MM' : '158';
  }).join('/');
}

/** The one valid value of each query key a rule requires; undefined when it requires none. */
const REQUIRED: Record<string, string> = { format: 'json', book: 'physical', session: 'current', since: '1765800000000', limit: '500', from: '2026-12-15T06:00:00Z', to: '2026-12-17T06:00:00Z' };
function sampleQuery(rule: AllowRule): Record<string, string> | undefined {
  const required = Object.entries(rule.query ?? {}).filter(([, q]) => q.required).map(([k]) => k);
  for (const k of required) assert.ok(REQUIRED[k] !== undefined, `${rule.path}: this test has no sample for the required key ${k}`);
  return required.length ? Object.fromEntries(required.map((k) => [k, REQUIRED[k] as string])) : undefined;
}

class SpyTransport implements Transport {
  login(): Promise<never> { return Promise.reject(new Error('no login in this test')); }
  readonly urls: string[] = [];
  constructor(private readonly answer: Partial<RawResponse> = {}) {}
  async get(url: string): Promise<RawResponse> {
    this.urls.push(url);
    return { status: 200, contentType: 'application/json', body: '{"ok":true}', ms: 1, ...this.answer };
  }
}

const OUTSTANDING = '/api/v1/orders/outstanding';

test('allowed reads become the exact lane URL', () => {
  const d = decide(req('meridian', '/api/v1/gateway'), st());
  assert.ok(d.ok);
  assert.equal(d.url, 'http://127.0.0.1:46180/api/v1/gateway');
  const d2 = decide(req('sentinel', '/health', undefined, 'ny51'), st());
  assert.ok(d2.ok);
  assert.equal(d2.url, 'http://127.0.0.1:46281/health');
  const d3 = decide(req('meridian', '/api/v1/positions', { book: 'physical' }, 'ny5'), st());
  assert.ok(d3.ok);
  assert.equal(d3.url, 'http://127.0.0.1:46380/api/v1/positions?book=physical');
  assert.equal(codeOf(req('meridian', `${OUTSTANDING}-count`)), 'ok');
  assert.equal(codeOf(req('meridian', '/api/v1/market/book/158')), 'ok');
  assert.equal(codeOf(req('pulse', '/health.dealerweb')), 'ok');
  assert.equal(codeOf(req('pulse', '/api/v1/health.dealerweb')), 'not-allowed');
  assert.equal(codeOf(req('pulse', '/health.dealerweb/securities.csv')), 'not-allowed');
});

test('every route that changes state is refused, on every service and site', () => {
  const never = [
    OUTSTANDING, `${OUTSTANDING}/158`, `${OUTSTANDING}/`,
    '/api/v1/dte/probe', '/api/v1/reports/eod/download', '/api/v1/reports/a/b/download',
    '/api/v1/quoters/12/templates', '/ws', '/api/v1/ws', '/admin/reload', '/api/v1/admin/x', '/api/v1/gateway/auth-probe',
  ];
  for (const site of SITES) for (const service of SERVICE_NAMES) for (const path of never) {
    const d = decide({ site, service, path }, st({ hasToken: () => true }));
    assert.equal(d.ok, false, `${site} ${service} ${path} must be refused`);
  }
  assert.equal(codeOf(req('meridian', OUTSTANDING)), 'never');
  assert.equal(codeOf(req('meridian', `${OUTSTANDING}/158`)), 'never');
  assert.equal(codeOf(req('pulse', '/api/v1/dte/probe')), 'never');
  assert.equal(codeOf(req('sentinel', '/api/v1/quoters/12/templates'), st({ hasToken: () => true })), 'never');
});

test('anything not on the allow-list is refused', () => {
  const cases: Array<[Service, string]> = [
    ['meridian', '/api/v1'], ['meridian', '/api/v1/orders'], ['meridian', '/api/v1/orders/cancel'],
    ['meridian', '/api/v1/gateway/open'], ['meridian', '/api/v1/gateway/close'], ['meridian', '/metrics'],
    ['sentinel', '/api/v1/auth/login'], ['sentinel', '/api/v1/trader/enable'], ['oracle', '/api/v1/build-info'],
    ['oracle', '/api/v1/chat'], ['prism', '/api/v1/run'], ['conduitAdmin', '/api/v1/gateway'], ['engineMetrics', '/health'],
    ['pulse', '/api/v1/gateway'], ['sentinel', '/api/v1/gateway'], ['meridian', '/api/v1/trader/state'],
    ['meridian', '/api/v1/positions/158'], ['meridian', '/api/v1/market/book'], ['meridian', '/health/extra'],
  ];
  for (const [service, path] of cases) assert.equal(codeOf(req(service, path), st({ hasToken: () => true })), 'not-allowed', `${service} ${path}`);
});

test('malformed paths never reach a rule', () => {
  const bad = [
    '', '/', 'health', 'http://10.0.0.1/health', '//10.0.0.1/health', '/health?x=1', '/health#x', '/health/', '/api/v1//gateway',
    '/api/v1/../v1/gateway', '/api/v1/./gateway', '/api/v1/gateway/..', '/api/v1/%2e%2e/orders/x', '/api/v1/orders%2Fx',
    '/api/v1/gateway\r\nHost: x', '/api/v1/gateway x', '/api/v1/gateway\t', '/api/v1/gateway\\..\\orders', '/@10.0.0.1/health',
    '/api/v1/gateway;x', '/api/v1/gateway:8081', '/api/v1/.hidden', `/${'a'.repeat(300)}`, '/api/v1/gateway\u0000', '/api/v1/gate‮way',
    '/api/v1/gateway∕x', '/api/v1/gаteway',
  ];
  for (const path of bad) assert.equal(codeOf(req('meridian', path)), 'bad-path', JSON.stringify(path));
  for (const path of [null, undefined, 7, {}, ['/health']]) {
    assert.equal(codeOf({ site: 'aur', service: 'meridian', path: path as string }), 'bad-path');
  }
});

test('unknown site or service is refused, including prototype names', () => {
  for (const site of ['', 'AUR', 'aur ', 'ny', 'constructor', '__proto__', 'toString', 'aur-trader-01', '192.0.2.10']) {
    assert.equal(codeOf({ site: site as Site, service: 'meridian', path: '/health' }), 'bad-site', site);
  }
  for (const service of ['', 'conduit', 'conduitSocket', 'postgres', 'nats', 'constructor', '__proto__', 'hasOwnProperty', 'Meridian']) {
    assert.equal(codeOf({ site: 'aur', service: service as Service, path: '/health' }), 'bad-service', service);
  }
});

test('parameters and query are validated before anything is sent', () => {
  assert.equal(codeOf(req('meridian', '/api/v1/market/book/abc')), 'bad-param');
  assert.equal(codeOf(req('meridian', '/api/v1/market/book/1-2')), 'bad-param');
  assert.equal(codeOf(req('meridian', '/api/v1/market/book/1234567890')), 'bad-param');
  assert.equal(codeOf(req('meridian', '/api/v1/gateway/group/mm')), 'bad-param');
  assert.equal(codeOf(req('meridian', '/api/v1/gateway/group/MM')), 'ok');
  assert.equal(codeOf(req('meridian', '/api/v1/gateway', { x: '1' })), 'bad-query');
  assert.equal(codeOf(req('meridian', '/api/v1/positions', { book: 'physical', extra: '1' })), 'bad-query');
  assert.equal(codeOf(req('meridian', '/api/v1/positions', { book: 'a b' })), 'bad-query');
  assert.equal(codeOf(req('meridian', '/api/v1/positions', { book: 'x&y=1' })), 'bad-query');
  assert.equal(codeOf(req('meridian', '/api/v1/positions', { book: '../x' })), 'bad-query');
  assert.equal(codeOf(req('meridian', '/api/v1/positions', JSON.parse('{"__proto__":"x"}') as Record<string, string>)), 'bad-query');
  assert.equal(codeOf(req('meridian', '/api/v1/positions', { constructor: 'x' })), 'bad-query');
  assert.equal(codeOf(req('meridian', '/api/v1/positions', { toString: 'x' })), 'bad-query');
  assert.equal(codeOf({ site: 'aur', service: 'meridian', path: '/api/v1/positions', query: { book: ['a', 'b'] as unknown as string } }), 'bad-query');
  assert.equal(codeOf({ site: 'aur', service: 'meridian', path: '/api/v1/positions', query: [] as unknown as Record<string, string> }), 'bad-query');
  // The cursor is Meridian's own sequence number: a whole number, not a time.
  assert.equal(codeOf(req('meridian', '/api/v1/fills/today', { since: '1061', book: 'physical' })), 'ok');
  assert.equal(codeOf(req('meridian', '/api/v1/fills/today', { since: '2026-12-14T07:19:00Z' })), 'bad-query');
});

test('a non-display instrument cannot be asked for', () => {
  assert.equal(codeOf(req('meridian', '/api/v1/market/book/276')), 'non-display');
  assert.equal(codeOf(req('meridian', '/api/v1/market/book/277')), 'non-display');
  assert.equal(codeOf(req('meridian', '/api/v1/market/book/0276')), 'non-display');
  assert.equal(codeOf(req('meridian', '/api/v1/market/book/275')), 'ok');
  // The lots of a position are asked by instrument id as well, and hold prices.
  assert.equal(codeOf(req('meridian', '/api/v1/positions/276/lots')), 'non-display');
  assert.equal(codeOf(req('meridian', '/api/v1/positions/275/lots')), 'ok');
  // Every route with an instrument id in its path says so, so the check cannot be forgotten on a new one.
  for (const r of ALLOW.filter((x) => /:(?:instrument_id|id)\b/.test(x.path) && x.service === 'meridian')) assert.ok(r.instrumentParam, `${r.path} names an id and has no non-display check`);
});

test('the end-of-day report is asked as JSON only; a book is one Meridian knows', () => {
  assert.equal(codeOf(req('meridian', '/api/v1/reports/eod')), 'bad-query');
  assert.equal(codeOf(req('meridian', '/api/v1/reports/eod', { format: 'csv' })), 'bad-query');
  assert.equal(codeOf(req('meridian', '/api/v1/reports/eod', { format: 'json' })), 'ok');
  assert.equal(codeOf(req('meridian', '/api/v1/reports/eod', { format: 'json', session: 'previous' })), 'ok');
  assert.equal(codeOf(req('meridian', '/api/v1/reports/eod', { format: 'json', session_date: '2026-12-14' })), 'bad-query');
  assert.equal(codeOf(req('meridian', '/api/v1/positions', { book: 'Zzz_9' })), 'bad-query');
  assert.equal(codeOf(req('meridian', '/api/v1/positions', { book: 'physical' })), 'ok');
});

test('routes that need the read-only login are refused until a token exists', () => {
  const needs = ALLOW.filter((r) => r.needsToken);
  assert.ok(needs.length >= 25);
  for (const r of needs) {
    assert.equal(codeOf(req(r.service, sample(r), sampleQuery(r))), 'needs-login', r.path);
    assert.equal(codeOf(req(r.service, sample(r), sampleQuery(r)), st({ hasToken: () => true })), 'ok', r.path);
    // A token of one service's refusal is asked per service: Meridian's routes are refused when only Sentinel takes it.
    assert.equal(codeOf(req(r.service, sample(r), sampleQuery(r)), st({ hasToken: (_site, service) => service !== r.service })), 'needs-login', r.path);
    assert.equal(r.body, 'json');
  }
  // No route of the login takes a free parameter: on Sentinel an error status past the token check writes an audit row.
  for (const r of needs.filter((x) => x.service === 'sentinel')) assert.ok(!r.path.includes(':'), `Sentinel ${r.path} takes a parameter`);
  assert.equal(codeOf(req('sentinel', '/api/v1/quoters/12'), st({ hasToken: () => true })), 'not-allowed');
  for (const r of ALLOW.filter((x) => x.service === 'sentinel' && x.path.startsWith('/api/v1/') && x.path !== '/api/v1/build-info')) {
    assert.equal(r.needsToken, true, `Sentinel ${r.path} must need the login: a failed Sentinel GET writes an audit row`);
  }
});

test('the once-a-minute route is held to its rate', () => {
  const path = '/api/v1/credit-line';
  const last = new Map([[`aur meridian ${path}`, 1_765_800_600_000 - 30_000]]);
  assert.equal(codeOf(req('meridian', path), st({ hasToken: () => true, lastSent: last })), 'too-soon');
  assert.equal(codeOf(req('meridian', path), st({ hasToken: () => true, lastSent: last, now: 1_765_800_600_000 + 31_000 })), 'ok');
  assert.equal(codeOf(req('meridian', path, undefined, 'ny51'), st({ hasToken: () => true, lastSent: last })), 'ok');
});

test('pause refuses everything', () => {
  for (const r of ALLOW) assert.equal(codeOf(req(r.service, sample(r)), st({ paused: true, hasToken: () => true })), 'paused');
});

test('the tables are consistent: every allow rule is reachable and none is also on the never list', () => {
  for (const r of ALLOW) {
    const p = sample(r);
    for (const n of NEVER) assert.equal(n.re.test(p), false, `${r.path} is on both lists`);
    // A required query key is given its one valid value; without it the route is refused before anything is sent.
    const required = Object.entries(r.query ?? {}).filter(([, q]) => q.required).map(([k]) => k);
    const query = sampleQuery(r);
    if (required.length) assert.equal(codeOf(req(r.service, p), st({ hasToken: () => true })), 'bad-query', `${r.path} is sent without ${required.join()}`);
    const d = decide(req(r.service, p, query), st({ hasToken: () => true }));
    assert.ok(d.ok, `${r.service} ${r.path} is not reachable`);
    assert.equal(d.rule, r, `${r.service} ${r.path} is shadowed by an earlier rule`);
    for (const seg of r.path.split('/')) if (seg.startsWith(':')) assert.ok(r.params?.[seg.slice(1)], `${r.path}: parameter ${seg} has no validator`);
    for (const re of [...Object.values(r.params ?? {}), ...Object.values(r.query ?? {}).map((q) => q.re)]) {
      assert.ok(re.source.startsWith('^') && re.source.endsWith('$'), `${r.path}: validator ${re} is not anchored`);
      assert.equal(re.global || re.sticky, false);
    }
  }
});

test('fuzz: no generated request yields a URL outside the lanes, the allow-list or its own path', () => {
  const pieces = ['api', 'v1', 'orders', 'outstanding', 'outstanding-count', 'working-top', 'gateway', 'group', 'MM', 'health', 'ready',
    'metrics', 'build-info', 'positions', 'summary', 'lots', 'market', 'book', 'quotes', '276', '158', '..', '.', '', 'ws', 'admin',
    'dte', 'probe', 'quoters', 'templates', 'reports', 'eod', 'download', 'fills', 'today', '%2e%2e', 'a b', 'x?y', '#', '@h', 'trader', 'state'];
  let seed = 20261214;
  const rnd = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  let okCount = 0;
  for (let i = 0; i < 60_000; i++) {
    const n = 1 + rnd(6);
    const path = `/${Array.from({ length: n }, () => pieces[rnd(pieces.length)]).join('/')}`;
    const service = SERVICE_NAMES[rnd(SERVICE_NAMES.length)] as Service;
    const site = SITES[rnd(SITES.length)] as Site;
    const d = decide({ site, service, path }, st({ hasToken: () => true }));
    if (!d.ok) continue;
    okCount++;
    const u = new URL(d.url);
    assert.equal(u.hostname, '127.0.0.1');
    assert.equal(Number(u.port), lanePort(site, service));
    assert.ok(Number(u.port) >= LANE_MIN && Number(u.port) <= LANE_MAX);
    assert.equal(u.pathname, path, 'the URL parser must not rewrite the path');
    assert.equal(u.search, '');
    for (const nv of NEVER) assert.equal(nv.re.test(path), false, `never-route allowed: ${path}`);
    assert.ok(!/\/orders\/outstanding(\/|$)/.test(path));
  }
  assert.ok(okCount > 50, `fuzz reached only ${okCount} allowed requests`);
});

test('Guard.get: a refusal throws, is logged, and the transport is never called', async () => {
  const spy = new SpyTransport();
  const log = new MemoryAccessLog();
  const guard = new Guard({ transport: spy, log });
  await assert.rejects(guard.get(req('meridian', OUTSTANDING)), (e) => e instanceof GuardRefusal && e.code === 'never');
  await assert.rejects(guard.get(req('sentinel', '/api/v1/trader/state')), (e) => e instanceof GuardRefusal && e.code === 'needs-login');
  await assert.rejects(guard.get(req('meridian', '/api/v1/market/book/276')), (e) => e instanceof GuardRefusal && e.code === 'non-display');
  assert.deepEqual(spy.urls, []);
  assert.deepEqual(log.entries.map((e) => `${e.decision}:${e.code}`), ['refused:never', 'refused:needs-login', 'refused:non-display']);
  assert.equal(guard.stats.refused, 3);
});

test('Guard.get: an allowed read is sent once, scrubbed and logged without its body', async () => {
  const body = JSON.stringify({ quotes: [{ instrument_id: 158, bid: 1 }, { instrument_id: 276, bid: 71.2 }, { symbol: 'CLF7', last: 70 }] });
  const spy = new SpyTransport({ body });
  const log = new MemoryAccessLog();
  const guard = new Guard({ transport: spy, log });
  const r = await guard.get(req('meridian', '/api/v1/market/quotes'));
  assert.deepEqual(spy.urls, ['http://127.0.0.1:46180/api/v1/market/quotes']);
  assert.deepEqual(r.json, { quotes: [{ instrument_id: 158, bid: 1 }] });
  assert.equal(r.dropped, 2);
  assert.ok(!r.text.includes('71.2') && !r.text.includes('CLF7'));
  assert.equal(log.entries.length, 1);
  assert.ok(!JSON.stringify(log.entries).includes('bid'));
  guard.pause();
  await assert.rejects(guard.get(req('meridian', '/health')), (e) => e instanceof GuardRefusal && e.code === 'paused');
  guard.resume();
  await guard.get(req('meridian', '/health'));
  assert.equal(spy.urls.length, 2);
});

test('Guard.get: the body of an error answer is kept only for a health route that answers 503 in the shape of its 200, and it is scrubbed', async () => {
  const log = new MemoryAccessLog();
  // Pulse says why Dealerweb is not up in the body of its 503.
  const off = await new Guard({ transport: new SpyTransport({ status: 503, body: JSON.stringify({ service: 'pulse', feature: 'dealerweb', enabled: false, state: 'DOWN', reason: 'module is off' }) }), log }).get(req('pulse', '/health.dealerweb'));
  assert.equal(off.ok, false);
  assert.deepEqual(off.json, { service: 'pulse', feature: 'dealerweb', enabled: false, state: 'DOWN', reason: 'module is off' });
  // A service's own health: which dependency is degraded.
  const deg = await new Guard({ transport: new SpyTransport({ status: 503, body: '{"status":"degraded","checks":{"db":"ok","redis":"down"}}' }), log }).get(req('meridian', '/health'));
  assert.equal(deg.ok, false);
  assert.match(deg.text, /redis/);
  // Any other status, and any other route, keeps nothing: an error page is not a known shape.
  for (const [service, path, status] of [['pulse', '/health.dealerweb', 500], ['meridian', '/health', 502], ['meridian', '/api/v1/positions/allocations', 503], ['meridian', '/api/v1/gateway', 503]] as const) {
    const r = await new Guard({ transport: new SpyTransport({ status, body: '{"secret":"x","bid":71.2}' }), log }).get(req(service, path));
    assert.deepEqual([r.ok, r.text, r.json], [false, '', undefined], `${service} ${path} ${status}`);
  }
  // A 503 that is not JSON where JSON is expected is a status and no more, never a failed read.
  const page = await new Guard({ transport: new SpyTransport({ status: 503, body: '<html>Service Unavailable</html>' }), log }).get(req('pulse', '/health.dealerweb'));
  assert.deepEqual([page.status, page.text, page.json], [503, '', undefined]);
  // The kept body is scrubbed like any answer, and never written to the log.
  const crude = await new Guard({ transport: new SpyTransport({ status: 503, body: '{"health":{"state":"DOWN","last_error":"CLF7 at 71.25 rejected"}}' }), log }).get(req('pulse', '/health.dealerweb'));
  assert.ok(!crude.text.includes('71.25'), crude.text);
  assert.ok(!JSON.stringify(log.entries).includes('module is off'));
});

test('audit 2026-12-16: the time of the audit messages must be recent, not only well formed', () => {
  const now = 1_797_000_000_000;
  const at = (since: number): string => codeOf({ site: 'aur', service: 'meridian', path: '/api/v1/audit/messages', query: { since: String(since), limit: '500' } }, { paused: false, hasToken: () => true, lastSent: new Map(), now });
  assert.equal(at(now - 600_000), 'ok');
  assert.equal(at(now - 24 * 3_600_000), 'ok');
  assert.equal(at(now - 40 * 24 * 3_600_000), 'bad-query', 'forty days of the audit table were asked for');
  assert.equal(at(now + 3_600_000), 'bad-query');
});
