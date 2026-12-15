import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { collectSite, renderStatus, summariseClock, summariseGateway } from '../src/estate.js';
import {
  RecordingBoxRunner, RecordingTransport, ReplayBoxRunner, ReplayTransport, emptyFixture, loadFixture, saveFixture,
} from '../src/fixtures/fixture.js';
import { MemoryAccessLog } from '../src/guard/access-log.js';
import { BoxReader, type BoxResult, type BoxRunner } from '../src/guard/boxread.js';
import { Guard } from '../src/guard/guard.js';
import { TransportError, type RawResponse, type Transport } from '../src/guard/transport.js';
import { SITES } from '../src/sites.js';

const BASELINE = join(process.cwd(), 'fixtures', 'baseline.json');

/** A pretend estate: AUR fully up, everything else dead. One quote row is crude. */
class FakeEstate implements Transport, BoxRunner {
  login(): Promise<never> { return Promise.reject(new Error('no login in this test')); }
  async get(url: string): Promise<RawResponse> {
    const u = new URL(url);
    if (!u.port.startsWith('461')) throw new TransportError('unreachable', 'ECONNREFUSED');
    if (u.pathname === '/health') return { status: 200, contentType: 'text/plain', body: 'ok', ms: 140 };
    if (u.pathname === '/api/v1/build-info') return { status: 200, contentType: 'application/json', body: '{"git_sha":"abcdef0123456789","git_dirty":false,"build_time":"2026-12-14T07:17:19Z"}', ms: 141 };
    if (u.pathname === '/api/v1/gateway') return { status: 200, contentType: 'application/json', body: '{"open":true}', ms: 139 };
    if (u.pathname === '/api/v1/market/quotes') return { status: 200, contentType: 'application/json', body: '[{"instrument_id":158,"bid":1},{"instrument_id":276,"bid":71.2}]', ms: 150 };
    return { status: 404, contentType: 'text/plain', body: 'not found', ms: 130 };
  }
  async run(alias: string, command: string): Promise<BoxResult> {
    if (command.startsWith('hostname')) return { code: 0, stdout: `${alias}-01\n 10:00:00 up 3 days\n`, ms: 300 };
    if (command.startsWith('pgrep')) return alias === 'aur' ? { code: 0, stdout: '100 /opt/trading/bin/apex --secret=1\n', ms: 300 } : { code: 1, stdout: '', ms: 300 };
    if (command.startsWith('cat')) return { code: 0, stdout: '{"locked":true,"offset_ns":-3.5}', ms: 300 };
    return { code: 0, stdout: '20261214_071948\n', ms: 300 };
  }
}

test('record, save, load and replay give the same estate status', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mmai-fx-'));
  try {
    const fake = new FakeEstate();
    const fx = emptyFixture('test', '2026-12-14T10:00:00.000Z');
    const liveGuard = new Guard({ transport: new RecordingTransport(fake, fx), log: new MemoryAccessLog() });
    const liveBox = new BoxReader(new RecordingBoxRunner(fake, fx), new MemoryAccessLog());
    const live = await Promise.all(SITES.map((s) => collectSite(s, liveGuard, liveBox)));
    await liveGuard.get({ site: 'aur', service: 'meridian', path: '/api/v1/market/quotes' });

    const file = join(dir, 'fx.json');
    saveFixture(file, fx);
    const raw = readFileSync(file, 'utf8');
    assert.ok(!raw.includes('71.2'), 'a crude price must not be written to a fixture');
    assert.ok(!raw.includes('secret'), 'process arguments must not be written to a fixture');

    const loaded = loadFixture(file);
    const log = new MemoryAccessLog();
    const replayT = new ReplayTransport(loaded);
    const guard = new Guard({ transport: replayT, log });
    const box = new BoxReader(new ReplayBoxRunner(loaded), log);
    const replayed = await Promise.all(SITES.map((s) => collectSite(s, guard, box)));
    assert.deepEqual(replayed, live);
    assert.deepEqual(replayed.map((s) => s.verdict), ['up', 'no stack', 'no stack']);
    assert.equal(replayed[0]?.engine?.running, true);
    assert.equal(replayed[0]?.builds[0]?.sha, 'abcdef0123456789');
    assert.equal(replayed[0]?.gateway?.summary, 'open');
    assert.deepEqual(replayT.misses, []);
    assert.equal(log.entries.filter((e) => e.decision === 'refused').length, 0);
    const text = renderStatus(replayed);
    assert.match(text, /AUR {3}UP/);
    assert.match(text, /clock {5}locked, offset -3.5 ns/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('replay: a read with no record fails like a dead link; a bad file is rejected', async () => {
  const fx = emptyFixture('empty', '2026-12-14T10:00:00.000Z');
  const guard = new Guard({ transport: new ReplayTransport(fx), log: new MemoryAccessLog() });
  await assert.rejects(guard.get({ site: 'aur', service: 'meridian', path: '/health' }), (e) => e instanceof TransportError && e.kind === 'unreachable');
  const r = await new ReplayBoxRunner(fx).run('aur', 'hostname; uptime');
  assert.equal(r.code, 255);
  assert.throws(() => loadFixture(join(process.cwd(), 'package.json')));
});

test('replay: several records for one read are served in order, the last repeats', async () => {
  const url = 'http://127.0.0.1:46180/health';
  const fx = emptyFixture('seq', '2026-12-14T10:00:00.000Z');
  fx.http.push({ url, status: 200, body: 'a' }, { url, error: 'timeout' }, { url, status: 503, body: 'c' });
  const t = new ReplayTransport(fx);
  const o = { timeoutMs: 1, maxBytes: 10 };
  assert.equal((await t.get(url, o)).body, 'a');
  await assert.rejects(t.get(url, o), (e) => e instanceof TransportError && e.kind === 'timeout');
  assert.equal((await t.get(url, o)).status, 503);
  assert.equal((await t.get(url, o)).status, 503);
});

test('the recorded baseline of the real estate replays cleanly', async () => {
  const fx = loadFixture(BASELINE);
  const log = new MemoryAccessLog();
  const t = new ReplayTransport(fx);
  const guard = new Guard({ transport: t, log });
  const box = new BoxReader(new ReplayBoxRunner(fx), log);
  const sites = await Promise.all(SITES.map((s) => collectSite(s, guard, box)));
  assert.deepEqual(sites.map((s) => s.site), ['aur', 'ny51', 'ny5']);
  for (const s of sites) assert.equal(s.reachable, true, `${s.site} was reachable when the baseline was recorded`);
  assert.equal(sites[0]?.verdict, 'up');
  assert.equal(sites[1]?.verdict, 'up');
  for (const s of sites.slice(0, 2)) {
    assert.equal(s.engine?.running, true);
    assert.equal(s.builds.length, 3);
    assert.match(s.builds[0]?.sha ?? '', /^[0-9a-f]{40}$/);
    assert.equal(new Set(s.builds.map((b) => b.sha)).size, 1, 'the three services run one build');
    assert.equal(s.clock?.summary.startsWith('locked'), true);
  }
  assert.deepEqual(t.misses, []);
  assert.equal(log.entries.filter((e) => e.decision === 'refused').length, 0);
  const raw = readFileSync(BASELINE, 'utf8');
  for (const secretish of ['password', 'token', 'secret', 'BEGIN ', '10.230.', '172.29.', '--config']) {
    assert.ok(!raw.toLowerCase().includes(secretish.toLowerCase()), `the baseline fixture contains "${secretish}"`);
  }
});

test('summaries read the shapes the boxes really send', () => {
  assert.equal(summariseClock({ locked: true, offset_ns: 19.5, servo_state: 'ptp:sync/servo:sync' }), 'locked, offset 19.5 ns');
  assert.equal(summariseClock({ locked: false, offset_ns: 900 }), 'NOT locked, offset 900 ns');
  assert.equal(summariseClock(null), 'unreadable');
  assert.equal(summariseGateway({ open: true }), 'open');
  assert.equal(summariseGateway({ open: false }), 'closed');
  assert.equal(summariseGateway('x'), 'unreadable');
});
