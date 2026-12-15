/**
 * Regression tests for the findings of the iteration 0 audit. Each test names what was broken.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseStatusArgs } from '../src/cli/args.js';
import { linkFailed, renderStatus } from '../src/estate.js';
import { RecordingTransport, emptyFixture } from '../src/fixtures/fixture.js';
import { MemoryAccessLog } from '../src/guard/access-log.js';
import { BOX_TEMPLATES, BoxRefusal, SshBoxRunner, boxSshArgs } from '../src/guard/boxread.js';
import { Guard, GuardRefusal, decide, type DecideState, type GetRequest } from '../src/guard/guard.js';
import { ALLOW } from '../src/guard/routes.js';
import { TransportError, type RawResponse, type Transport } from '../src/guard/transport.js';
import { LinkManager, forwardsFor, sshArgs, type LinkChild } from '../src/link/manager.js';
import { FORBIDDEN_REMOTE_PORTS, SITES, type Site } from '../src/sites.js';

const st = (over: Partial<DecideState> = {}): DecideState => ({ paused: false, hasToken: () => false, lastSent: new Map(), now: 1_000_000, ...over });

class Spy implements Transport {
  login(): Promise<never> { return Promise.reject(new Error('no login in this test')); }
  readonly urls: string[] = [];
  constructor(private readonly answer: Partial<RawResponse> = {}) {}
  async get(url: string): Promise<RawResponse> {
    this.urls.push(url);
    return { status: 200, contentType: 'application/json', body: '{"ok":true}', ms: 1, ...this.answer };
  }
}

test('query: only a plain map is accepted; nothing unchecked can reach the URL', async () => {
  const hostile: unknown[] = [
    new Map([['cmd', 'open']]), new URLSearchParams('prune=1'), new Set([['a', 'b']]), [['a', 'b']], 'a=b', 7, null,
    { [Symbol.iterator]: function* () { yield ['evil', '1']; } }, Object.create({ book: 'physical' }), new (class Q { book = 'physical'; })(),
  ];
  const spy = new Spy();
  const guard = new Guard({ transport: spy, log: new MemoryAccessLog() });
  for (const query of hostile) {
    for (const path of ['/health', '/api/v1/gateway', '/api/v1/positions', '/api/v1/orders/outstanding-count']) {
      const d = decide({ site: 'aur', service: 'meridian', path, query } as unknown as GetRequest, st());
      assert.equal(d.ok, false, `${path} with ${Object.prototype.toString.call(query)}`);
      await assert.rejects(guard.get({ site: 'aur', service: 'meridian', path, query } as unknown as GetRequest), GuardRefusal);
    }
  }
  assert.deepEqual(spy.urls, []);
  // A value that changes between reads is read once: what was checked is what is sent.
  let n = 0;
  const flip = { get book(): string { return ++n === 1 ? 'physical' : 'x&evil=1'; } };
  const d = decide({ site: 'aur', service: 'meridian', path: '/api/v1/positions', query: flip }, st());
  assert.ok(d.ok);
  assert.equal(d.url, 'http://127.0.0.1:46180/api/v1/positions?book=physical');
  assert.equal(n, 1);
});

test('request: site, service and path are read once, and the scrub uses the checked site', async () => {
  let c = 0;
  const shifty = { get site(): string { return ++c <= 1 ? 'aur' : 'ny51'; }, service: 'meridian', path: '/api/v1/market/quotes' } as unknown as GetRequest;
  const spy = new Spy({ body: '[{"instrument_id":276,"bid":71.2},{"instrument_id":158,"bid":1}]' });
  const log = new MemoryAccessLog();
  const r = await new Guard({ transport: spy, log }).get(shifty);
  assert.equal(c, 1);
  assert.deepEqual(spy.urls, ['http://127.0.0.1:46180/api/v1/market/quotes']);
  assert.deepEqual(r.json, [{ instrument_id: 158, bid: 1 }]);
  assert.equal(log.entries[0]?.site, 'aur');
  let k = 0;
  const swap = { get site(): string { return ++k <= 1 ? 'aur' : 'constructor'; }, service: 'meridian', path: '/health' } as unknown as GetRequest;
  const d = decide(swap, st());
  assert.ok(d.ok);
  assert.equal(d.url, 'http://127.0.0.1:46180/health');
  for (const junk of [null, undefined, 7, 'aur', []]) assert.equal(decide(junk as unknown as GetRequest, st()).ok, false);
});

test('answers: an unreadable JSON answer is withheld, and an error answer keeps no body', async () => {
  const leak = '[{"instrument_id":276,"bid":71.2}]';
  for (const body of [`﻿${leak}x`, `${leak}\n}`, '{"instrument_id":158}\n{"instrument_id":276,"bid":71.2}\n', leak.slice(0, -2)]) {
    const log = new MemoryAccessLog();
    const guard = new Guard({ transport: new Spy({ body }), log });
    await assert.rejects(guard.get({ site: 'aur', service: 'meridian', path: '/api/v1/market/quotes' }), (e) => e instanceof TransportError && e.kind === 'bad-body');
    assert.equal(log.entries[0]?.error, 'bad-body');
  }
  // JSON arriving on a text route, with a text content-type.
  for (const contentType of ['text/plain', 'Application/JSON', '']) {
    const r = await new Guard({ transport: new Spy({ body: `  ${leak}`, contentType }), log: new MemoryAccessLog() }).get({ site: 'aur', service: 'engineMetrics', path: '/metrics' });
    assert.ok(!r.text.includes('71.2'), contentType);
    assert.equal(r.dropped, 1);
  }
  const err = await new Guard({ transport: new Spy({ status: 500, body: 'panic: inst=276 px=71.2' }), log: new MemoryAccessLog() }).get({ site: 'aur', service: 'meridian', path: '/api/v1/gateway' });
  assert.deepEqual([err.status, err.ok, err.text, err.json], [500, false, '', undefined]);
});

test('Guard.check never treats a site as logged in, for every route that needs the login', async () => {
  const guard = new Guard({ transport: new Spy(), log: new MemoryAccessLog() });
  for (const r of ALLOW.filter((x) => x.needsToken)) {
    const path = r.path.replace(/:[a-z_]+/g, '158');
    for (const site of SITES) {
      const d = guard.check({ site, service: r.service, path });
      assert.equal(d.ok, false, `${site} ${path}`);
    }
  }
});

test('fixtures: an answer the scrub cannot read is recorded as a failure, never as its raw body', async () => {
  const fx = emptyFixture('t', '2026-12-14T10:00:00.000Z');
  const deep = `${'['.repeat(300)}{"instrument_id":276,"bid":71.2}${']'.repeat(300)}`;
  await new RecordingTransport(new Spy({ body: deep }), fx).get('http://127.0.0.1:46180/api/v1/market/quotes', { timeoutMs: 1, maxBytes: 1e6 });
  await new RecordingTransport(new Spy({ status: 503, body: 'tick inst=276 px=71.2' }), fx).get('http://127.0.0.1:46180/api/v1/gateway', { timeoutMs: 1, maxBytes: 1e6 });
  assert.equal(fx.http[0]?.error, 'bad-body');
  assert.equal(fx.http[1]?.body, '');
  assert.ok(!JSON.stringify(fx).includes('71.2'));
});

test('box reads: the ssh command line is fixed and refuses anything else, even when built directly', () => {
  const args = boxSshArgs('aur', BOX_TEMPLATES.clockStatus.command);
  assert.deepEqual(args.slice(-3), ['--', 'aur', 'cat /run/apex/clock_status.json']);
  assert.equal(args[0], '-T');
  const opts = args.filter((_, i) => args[i - 1] === '-o');
  assert.deepEqual(opts, ['BatchMode=yes', 'ConnectTimeout=10', 'StrictHostKeyChecking=yes', 'ClearAllForwardings=yes', 'ControlMaster=no', 'ControlPath=none', 'ForwardAgent=no', 'ForwardX11=no', 'PermitLocalCommand=no']);
  assert.equal(args.length, 1 + opts.length * 2 + 3);
  for (const [alias, command] of [['aur', 'id'], ['aur', 'cat /opt/trading/.env'], ['aur-trader-01', 'hostname; uptime'], ['-oProxyCommand=x', 'hostname; uptime'], ['aur', '']]) {
    assert.throws(() => boxSshArgs(alias as string, command as string), BoxRefusal);
  }
  assert.throws(() => { void new SshBoxRunner().run('aur', 'reboot'); }, BoxRefusal);
});

test('links: every ssh option is on a fixed list, and no option can add a forward', () => {
  const allowed = new Set([
    'BatchMode=yes', 'ExitOnForwardFailure=yes', 'StrictHostKeyChecking=yes', 'ConnectTimeout=10', 'ServerAliveInterval=15', 'ServerAliveCountMax=3',
    'ControlMaster=no', 'ControlPath=none', 'ForwardAgent=no', 'ForwardX11=no', 'PermitLocalCommand=no', 'GatewayPorts=no',
  ]);
  for (const site of SITES) {
    const args = sshArgs(site);
    for (const o of args.filter((_, i) => args[i - 1] === '-o')) assert.ok(allowed.has(o), `${site}: unexpected option ${o}`);
    const flags = args.filter((a, i) => a.startsWith('-') && args[i - 1] !== '-o' && args[i - 1] !== '-L');
    assert.deepEqual([...new Set(flags)].sort(), ['--', '-L', '-N', '-T', '-o'].sort());
  }
  for (const bad of ['evil', '__proto__', 'constructor', '', 'aur-trader-01']) assert.throws(() => sshArgs(bad as Site));
  for (const p of [9090, 9200, 9201, 50051, 50052]) assert.ok(FORBIDDEN_REMOTE_PORTS.includes(p));
});

function child(): LinkChild & { killed: boolean; exit(code: number): void } {
  const cbs: Array<(code: number | null) => void> = [];
  return { pid: 1, killed: false, kill() { this.killed = true; }, onExit(f) { cbs.push(f); }, exit(code) { for (const f of cbs) f(code); } };
}
const tick = async (): Promise<void> => { await new Promise((r) => setImmediate(r)); };

test('links: two starts for one site make one ssh, and stopping kills it', async () => {
  const made: Array<ReturnType<typeof child>> = [];
  let listening = false;
  const lm = new LinkManager({ spawn: () => { const c = child(); made.push(c); listening = true; return c; }, probe: async () => { await tick(); return listening; }, sleep: tick });
  const [a, b, c] = await Promise.all([lm.up('aur'), lm.up('aur'), lm.up('aur')]);
  assert.equal(made.length, 1);
  assert.deepEqual([a.state, b.state, c.state], ['up', 'up', 'up']);
  lm.downAll();
  assert.equal(made[0]?.killed, true);
});

test('links: a listener that is not ours is never reported as the link', async () => {
  // Another program takes the lane after the first check; our ssh then exits on the bind failure.
  const c = child();
  let calls = 0;
  const lanes = forwardsFor('ny51').length; // the first check asks every lane once
  const lm = new LinkManager({
    spawn: () => c,
    probe: async () => { calls++; return calls > lanes; },
    sleep: async () => { if (calls > lanes) c.exit(255); },
  });
  const st1 = await lm.up('ny51');
  assert.equal(st1.state, 'failed');
  assert.match(st1.detail, /held by another program|exited/);
  assert.equal(lm.status('ny51').state, 'failed');
});

test('links: a start that throws leaves nothing running and no stuck state', async () => {
  const lm = new LinkManager({ spawn: () => { throw new Error('EAGAIN'); }, probe: async () => false, sleep: tick });
  const st1 = await lm.up('aur');
  assert.equal(st1.state, 'failed');
  const c = child();
  let n = 0;
  const lm2 = new LinkManager({ spawn: () => c, probe: async () => { if (++n > forwardsFor('aur').length) throw new Error('probe broke'); return false; }, sleep: tick });
  const st2 = await lm2.up('aur');
  assert.equal(st2.state, 'failed');
  assert.equal(c.killed, true);
  const bad = await new LinkManager({ spawn: () => child(), probe: async () => false, sleep: tick }).up('evil' as Site);
  assert.equal(bad.state, 'failed');
});

test('status command: a flag without its value is an error, never a live run', () => {
  for (const argv of [['--replay'], ['--replay', ''], ['--replay', '--json'], ['--record'], ['--record', '--json'], ['--sites'], ['--sites', 'aur,evil'], ['--bogus'], ['--replay', 'a.json', '--record', 'b.json']]) {
    assert.ok('error' in parseStatusArgs(argv), argv.join(' '));
  }
  assert.deepEqual(parseStatusArgs([]), { json: false, sites: ['aur', 'ny51', 'ny5'] });
  assert.deepEqual(parseStatusArgs(['--sites', 'aur,aur,ny5', '--json']), { json: true, sites: ['aur', 'ny5'] });
  assert.deepEqual(parseStatusArgs(['--replay', 'fixtures/baseline.json']), { replay: 'fixtures/baseline.json', json: false, sites: ['aur', 'ny51', 'ny5'] });
});

test('status command: a site whose link failed is shown as not read', () => {
  const s = linkFailed('ny51', 'lane port 46280 is already in use by another program; not touching it');
  assert.equal(s.verdict, 'link failed');
  assert.match(renderStatus([s]), /NY51 {2}LINK FAILED[\s\S]*not read: lane port 46280/);
});
