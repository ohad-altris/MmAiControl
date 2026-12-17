/**
 * Iteration 2: the collectors, the live model, the local database and the views. Offline.
 *
 * The collectors add a schedule and nothing else, so these tests are about what is sent, how often,
 * and what happens when a box is slow, down, or paused. The views are checked for what they must
 * never carry: a non-display price, a market price, a raw answer.
 */
import { fixedCredentials } from '../src/guard/credentials.js';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Collector, DEFAULT_RATES, DOWN_SITE_INTERVAL_MS, GOOD_TO_RECOVER, MAX_INTERVAL_MS, MAX_IN_FLIGHT_PER_SITE, RATE_BOUNDS, TIERS, cleanRates, mergeRates, type HttpTask, type Task, type Tier, PLAN_HOLD_MS } from '../src/collect/collector.js';
import { LOT_RECENT_MS, LiveEstate, ViewError, unhedgedFact } from '../src/collect/live.js';
import {
  MAX_CURSOR, MAX_RECENT_FILLS, Unreadable, emptySite, mergeFills, parseMetrics, readConduit, readDeadman, readDealerweb, readEngine, readFills, readGateway, readHealthChecks,
  readInstruments, readOutstanding, readPinCount, readPnl, readPositions, readUnhedged, readWorking,
} from '../src/collect/model.js';
import { ReplayBoxRunner, ReplayTransport, emptyFixture, loadFixture, saveFixture } from '../src/fixtures/fixture.js';
import { BoxRefusal } from '../src/guard/boxread.js';
import { GuardRefusal } from '../src/guard/guard.js';
import { LinkManager } from '../src/link/manager.js';
import { BoxReader, type BoxResult, type BoxRunner } from '../src/guard/boxread.js';
import { Guard, decide, type DecideState } from '../src/guard/guard.js';
import { ALLOW, NEVER } from '../src/guard/routes.js';
import { DB_QUERIES, DbReader, DbRefusal, type DbRunner } from '../src/guard/dbread.js';
import { TransportError, assertLaneUrl, type LoginBody, type RawResponse, type Transport, type TransportOptions } from '../src/guard/transport.js';
import { SITES, lanePort, type Site } from '../src/sites.js';
import { MIN_CAP_BYTES, RETENTION, Store } from '../src/store/db.js';

const SAMPLE = join(process.cwd(), 'fixtures', 'live-sample.json');
const flush = async (): Promise<void> => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
const st = (): DecideState => ({ paused: false, hasToken: () => false, lastSent: new Map(), now: 1 });

// ------------------------------------------------------------------ the new query keys

test('the Guard: P&L and today\'s fills take a book and a cursor, and nothing else', () => {
  const ok = (path: string, query: Record<string, string>): boolean => decide({ site: 'aur', service: 'meridian', path, query }, st()).ok;
  for (const book of ['physical', 'MM', 'SP_SECTORS', 'CREDIT_FUTURES', 'ROLL', 'CRYPTO_CFE']) {
    assert.ok(ok('/api/v1/pnl/summary', { book }), book);
    assert.ok(ok('/api/v1/fills/today', { since: '0', book }), book);
  }
  // A caller that names no book is given the MM book by Meridian, not the desk: the Guard refuses it (C7).
  assert.ok(!ok('/api/v1/fills/today', { since: '123456' }));
  assert.ok(!ok('/api/v1/pnl/summary', {}));
  assert.ok(!ok('/api/v1/positions', {}));
  for (const book of ['', 'mm', 'EVERYTHING', 'MM,ROLL', 'MM&x=1', 'physical ', '*', '../MM']) {
    assert.ok(!ok('/api/v1/pnl/summary', { book }), `pnl book "${book}"`);
    assert.ok(!ok('/api/v1/fills/today', { book }), `fills book "${book}"`);
  }
  for (const since of ['', '-1', '1.5', '1e3', '0x10', ' 1', '1 OR 1', '9'.repeat(30)]) assert.ok(!ok('/api/v1/fills/today', { since }), `since "${since}"`);
  // The key that makes Meridian scan its database twice stays refused, and so does any other key.
  assert.ok(!ok('/api/v1/pnl/summary', { strategy_split: '1' }));
  assert.ok(!ok('/api/v1/pnl/summary', { book: 'MM', strategy_split: 'true' }));
  assert.ok(!ok('/api/v1/fills/today', { since: '0', limit: '10' }));
  assert.ok(!ok('/api/v1/fills/today', { date: '2026-12-14' }));
});

// ------------------------------------------------------------------ the database

const entry = (over: Record<string, unknown> = {}): Parameters<Store['write']>[0] => ({ ts: new Date(1_800_000_000_000).toISOString(), site: 'aur', service: 'meridian', path: '/api/v1/gateway', decision: 'sent', status: 200, ms: 4, bytes: 20, dropped: 0, ...over });

test('the database: the access log keeps every request, and finds the problems', () => {
  let now = 1_800_000_000_000;
  const s = new Store(':memory:', MIN_CAP_BYTES, () => now);
  s.write(entry());
  s.write(entry({ status: 503 }));
  s.write(entry({ site: 'ny51', decision: 'refused', code: 'never', status: undefined, ms: undefined }));
  s.write(entry({ error: 'timeout', status: undefined }));
  s.write(entry({ service: 'box', path: 'engineProcs', status: 1 })); // pgrep found nothing: an answer, not a fault
  assert.equal(s.access().length, 5);
  assert.deepEqual(s.access().map((r) => r.id), [5, 4, 3, 2, 1], 'newest first');
  assert.equal(s.access({ kind: 'refused' }).length, 1);
  assert.equal(s.access({ kind: 'sent' }).length, 4);
  assert.deepEqual(s.access({ kind: 'problem' }).map((r) => r.id), [4, 3, 2]);
  assert.equal(s.access({ site: 'ny51' }).length, 1);
  assert.equal(s.access({ site: "aur' OR '1'='1" }).length, 0, 'a filter is a value, never SQL');
  assert.deepEqual(s.access({ beforeId: 3, limit: 1 }).map((r) => r.id), [2]);
  assert.equal(s.access({ limit: 100_000 }).length, 5);
  assert.equal(s.access({ limit: -5 }).length, 1);
  const totals = s.accessTotals(now - 60_000);
  assert.deepEqual(totals.map((t) => [t.site, t.sent, t.failed, t.refused]), [['aur', 4, 2, 0], ['ny51', 0, 0, 1]]);
  const route = s.accessByRoute(now - 60_000).find((r) => r.path === '/api/v1/gateway' && r.site === 'aur');
  assert.deepEqual([route?.sent, route?.failed, route?.msAvg, route?.msMax], [3, 2, 4, 4]);
  // Nothing of an answer is ever in a row: the columns are fixed.
  assert.deepEqual(Object.keys(s.access()[0] ?? {}).sort(), ['bytes', 'code', 'decision', 'dropped', 'error', 'id', 'ms', 'path', 'service', 'site', 'status', 'ts']);
  now += 1;
  s.close();
  s.write(entry()); // after close: dropped, not thrown
});

test('the database: each kind of row is kept for its own time', () => {
  let now = 1_800_000_000_000;
  const s = new Store(':memory:', MIN_CAP_BYTES, () => now);
  const at = (ms: number): string => new Date(ms).toISOString();
  s.write(entry({ ts: at(now) }));
  s.write(entry({ ts: at(now), decision: 'refused', code: 'never' }));
  s.link('aur', true, 12);
  s.keepFills('aur', [{ id: 'f1', ts: now }]);
  s.keepFills('aur', [{ id: 'f1', ts: now + 5 }]);
  assert.deepEqual(s.fills().map((f) => f.ts), [now], 'a fill is kept once, as it first came');
  for (let i = 0; i < 12; i++) { now += 10_000; s.metric('aur', 'pnl.total', 100 + i); }
  s.metric('aur', 'pnl.total', Number.NaN);
  assert.equal(s.metricSeries('aur', 'pnl.total', 0).length, 12);
  // Three days on: single requests are gone, the refusal stays, samples became minute averages.
  now += 3 * 86_400_000;
  s.maintain();
  assert.deepEqual(s.access().map((r) => r.decision), ['refused']);
  const series = s.metricSeries('aur', 'pnl.total', 0);
  assert.equal(series.length, 3, 'twelve samples over two minutes became one average a minute');
  assert.equal(series[0]?.value, 102);
  assert.equal(s.stats().rows['metric_sample'], 0);
  assert.equal(s.linkSeries('aur', 0).length, 1);
  assert.equal(s.fills().length, 1);
  assert.equal(s.accessTotals(0).length, 1);
  // A hundred days on: everything has passed its time, settings stay.
  s.setSetting('paused', '1');
  now += 100 * 86_400_000;
  s.maintain();
  const rows = s.stats().rows;
  assert.deepEqual([rows['access_log'], rows['access_minute'], rows['link_sample'], rows['metric_minute'], rows['fill_cache'], rows['setting']], [0, 0, 0, 0, 0, 1]);
  assert.equal(s.setting('paused'), '1');
  assert.ok(RETENTION.accessProblemMs > RETENTION.accessRawMs);
  s.close();
});

test('the database: it stays under its size cap by dropping the oldest history, and its file is private', () => {
  assert.throws(() => new Store(':memory:', 1024));
  assert.throws(() => new Store(':memory:', Number.NaN));
  let now = 1_800_000_000_000;
  const file = join(mkdtempSync(join(tmpdir(), 'mmctl-db-')), 'control.db');
  const s = new Store(file, MIN_CAP_BYTES, () => now);
  assert.equal(statSync(file).mode & 0o077, 0, 'the database file is readable by others');
  const long = `/api/v1/${'x'.repeat(220)}`;
  for (let i = 0; i < 70_000; i++) { now += 10; s.write(entry({ ts: new Date(now).toISOString(), path: long, decision: 'refused', code: 'not-allowed' })); }
  const before = s.stats();
  assert.ok(before.bytes > MIN_CAP_BYTES, `the test did not fill the database (${before.bytes})`);
  const newest = s.access({ limit: 1 })[0]?.id;
  // Upkeep works a slice at a time and says when there is more to do.
  let r = s.maintain(); let deleted = r.deleted; let passes = 1;
  assert.equal(r.more, true);
  while (r.more && passes < 60) { r = s.maintain(); deleted += r.deleted; passes += 1; }
  assert.ok(r.bytes <= MIN_CAP_BYTES, `still ${r.bytes} bytes after ${passes} passes of upkeep`);
  assert.ok(deleted > 0);
  assert.equal(s.access({ limit: 1 })[0]?.id, newest, 'the newest row went first');
  assert.ok((s.stats().rows['access_log'] ?? 0) > 1000, 'upkeep deleted nearly everything');
  s.close();
  // It opens again with what it had.
  const again = new Store(file, MIN_CAP_BYTES, () => now);
  assert.equal(again.access({ limit: 1 })[0]?.id, newest);
  again.close();
});

// ------------------------------------------------------------------ the schedule

class Scripted implements Transport {
  login(): Promise<never> { return Promise.reject(new Error('no login in this test')); }
  readonly urls: string[] = [];
  answer: (url: string) => Partial<RawResponse> | Error | Promise<Partial<RawResponse> | Error> = () => ({});
  async get(url: string): Promise<RawResponse> {
    assertLaneUrl(url);
    this.urls.push(url);
    const a = await this.answer(url);
    if (a instanceof Error) throw a;
    return { status: 200, contentType: 'application/json', body: '{}', ms: 1, ...a };
  }
}
class Runner implements BoxRunner {
  readonly runs: string[] = [];
  result: BoxResult = { code: 0, stdout: 'ok\n', ms: 5 };
  async run(alias: string, command: string): Promise<BoxResult> { this.runs.push(`${alias} ${command}`); return this.result; }
}

interface Rig { c: Collector; t: Scripted; runner: Runner; store: Store; guard: Guard; box: BoxReader; clock: { now: number }; step: (ms: number) => Promise<void>; results: (string | null)[] }
const http = (id: string, tier: Tier, path: string, over: Partial<HttpTask> = {}): HttpTask => ({ kind: 'get', id, tier, service: 'meridian', path, done: () => { /* nothing kept */ }, ...over });

function rig(tasks: (results: (string | null)[]) => Task[], o: { sites?: readonly Site[]; link?: { open: (site: Site) => Promise<{ up: boolean; detail: string }>; alive: (site: Site) => boolean } } = {}): Rig {
  const clock = { now: 1_800_000_000_000 };
  const t = new Scripted(); const runner = new Runner();
  const store = new Store(':memory:', MIN_CAP_BYTES, () => clock.now);
  const guard = new Guard({ transport: t, log: store, now: () => clock.now });
  const box = new BoxReader(runner, store, () => clock.now);
  const results: (string | null)[] = [];
  const list = tasks(results);
  const c = new Collector({
    guard, box, sites: o.sites ?? ['aur'], now: () => clock.now, tasks: () => list,
    ...(o.link ? { openLink: o.link.open, linkAlive: o.link.alive } : {}),
  });
  const step = async (ms: number): Promise<void> => { clock.now += ms; c.tick(); await flush(); };
  return { c, t, runner, store, guard, box, clock, step, results };
}

test('rates: every tier has bounds, and a rate outside them is pulled back inside', () => {
  assert.deepEqual(TIERS, ['fast', 'normal', 'metrics', 'health', 'slow', 'box']);
  for (const t of TIERS) { const b = RATE_BOUNDS[t]; assert.ok(b.min >= 1000 && b.min <= b.dflt && b.dflt <= b.max, t); }
  // The engine's metrics port serves one caller at a time: never more often than every 10 seconds.
  assert.ok(RATE_BOUNDS.metrics.min >= 10_000);
  assert.ok(RATE_BOUNDS.box.min >= 60_000);
  assert.deepEqual(cleanRates(null), DEFAULT_RATES);
  assert.deepEqual(cleanRates('fast'), DEFAULT_RATES);
  assert.deepEqual(cleanRates({ fast: 0, normal: 1e12, metrics: Number.NaN, health: '5000', slow: -1, box: Number.POSITIVE_INFINITY }), { fast: 1000, normal: 15_000, metrics: 15_000, health: 10_000, slow: 15_000, box: 120_000 });
  assert.deepEqual(cleanRates({ fast: 1500.6 }).fast, 1501);
  assert.equal(cleanRates(Object.create({ fast: 5000 }) as object).fast, DEFAULT_RATES.fast, 'an inherited value is not a setting');
});

test('the schedule: health first, then each read at its rate, never twice at once', async () => {
  const r = rig(() => [
    http('h', 'health', '/health', { whenDown: true }),
    http('gw', 'fast', '/api/v1/gateway'),
  ]);
  await r.step(0);
  assert.deepEqual(r.t.urls, ['http://127.0.0.1:46180/health'], 'nothing but health before the site is known to answer');
  await r.step(250);
  assert.equal(r.t.urls.length, 1);
  r.c.setStack('aur', true);
  await r.step(250);
  assert.equal(r.t.urls.length, 1, 'first calls are spread out: the second read waits its turn');
  await r.step(500);
  assert.equal(r.t.urls.filter((u) => u.endsWith('/gateway')).length, 1);
  for (let i = 0; i < 7; i++) await r.step(250); // 1.75 s later: not yet
  assert.equal(r.t.urls.filter((u) => u.endsWith('/gateway')).length, 1);
  await r.step(250);
  assert.equal(r.t.urls.filter((u) => u.endsWith('/gateway')).length, 2, 'two seconds after the first call');
  // An answer that does not come: the read is not sent again on top of itself.
  let release: (v: Partial<RawResponse>) => void = () => { /* set below */ };
  r.t.answer = (url) => (url.endsWith('/gateway') ? new Promise((res) => { release = res; }) : {});
  for (let i = 0; i < 40; i++) await r.step(250);
  assert.equal(r.t.urls.filter((u) => u.endsWith('/gateway')).length, 3);
  assert.equal(r.c.runtime()[0]?.inFlight, 1);
  release({});
  await flush();
  assert.equal(r.c.runtime()[0]?.inFlight, 0);
  await r.step(250);
  assert.equal(r.t.urls.filter((u) => u.endsWith('/gateway')).length, 4);
  assert.equal(r.c.tasks('aur').find((t) => t.id === 'gw')?.state, 'ok');
  assert.throws(() => rig(() => [http('a', 'fast', '/health'), http('a', 'fast', '/health')]), /listed twice/);
});

test('the schedule: a read whose condition does not hold is not sent, and goes as soon as it holds, not an interval later', async () => {
  let on = false;
  const r = rig(() => [
    http('h', 'health', '/health', { whenDown: true }),
    http('ref', 'slow', '/api/v1/gateway', { enabled: () => on }),
    http('odd', 'slow', '/api/v1/gateway/status', { enabled: () => { throw new Error('a condition that cannot be told'); } }),
  ]);
  await r.step(0);
  r.c.setStack('aur', true);
  for (let i = 0; i < 40; i++) await r.step(250); // ten seconds without the condition
  assert.equal(r.t.urls.filter((u) => u.endsWith('/gateway')).length, 0);
  assert.equal(r.c.tasks('aur').find((t) => t.id === 'ref')?.state, 'not asked');
  on = true;
  await r.step(250);
  assert.equal(r.t.urls.filter((u) => u.endsWith('/gateway')).length, 1, 'sent at the first tick after the condition held');
  for (let i = 0; i < 40; i++) await r.step(250);
  assert.equal(r.t.urls.filter((u) => u.endsWith('/gateway')).length, 1, 'and then at its own rate, once a minute');
  on = false;
  for (let i = 0; i < 300; i++) await r.step(250);
  assert.equal(r.t.urls.filter((u) => u.endsWith('/gateway')).length, 1, 'not sent once the condition is gone');
  assert.equal(r.t.urls.filter((u) => u.endsWith('/status')).length, 0, 'a condition that throws counts as not holding');
  assert.equal(r.c.tasks('aur').find((t) => t.id === 'odd')?.state, 'not asked');
});

test('the schedule: a site never has more than a few requests in flight', async () => {
  const paths = ['/api/v1/gateway', '/api/v1/positions/summary', '/api/v1/fills/sessions', '/api/v1/market/quotes', '/api/v1/unhedged-lots', '/api/v1/risk/last-prices', '/api/v1/fills'];
  const r = rig(() => paths.map((p, i) => http(`t${i}`, 'fast', p)));
  r.c.setStack('aur', true);
  r.t.answer = () => new Promise(() => { /* never */ });
  for (let i = 0; i < 20; i++) await r.step(500);
  assert.equal(r.t.urls.length, MAX_IN_FLIGHT_PER_SITE);
  assert.equal(r.c.runtime()[0]?.inFlight, MAX_IN_FLIGHT_PER_SITE);
});

test('back-off: three slow or failed answers halve the rate, down to once a minute; it recovers slowly', async () => {
  const r = rig(() => [http('gw', 'fast', '/api/v1/gateway')]);
  r.c.setStack('aur', true);
  const view = (): { state: string; intervalMs: number } => r.c.tasks('aur')[0] as { state: string; intervalMs: number };
  r.t.answer = () => ({ ms: 1500 });
  await r.step(0); await r.step(2000);
  assert.equal(view().state, 'slow');
  assert.equal(view().intervalMs, 2000, 'two slow answers change nothing yet');
  await r.step(2000);
  assert.equal(view().intervalMs, 4000);
  assert.equal(view().state, 'backed off');
  // It keeps failing, in different ways: timeout, server error, an answer that cannot be read.
  const kinds: (Partial<RawResponse> | Error)[] = [new TransportError('timeout', 'x'), { status: 500 }, { status: 200, body: 'not json' }];
  let n = 0;
  r.t.answer = () => kinds[n++ % kinds.length] as Partial<RawResponse> | Error;
  for (let i = 0; i < 400; i++) await r.step(1000);
  assert.equal(view().intervalMs, MAX_INTERVAL_MS, 'never slower than once a minute, never stopped');
  const sentWhileDown = r.t.urls.length;
  for (let i = 0; i < 120; i++) await r.step(1000);
  assert.equal(r.t.urls.length - sentWhileDown, 2, 'two calls in two minutes at the slowest rate');
  // Good answers again: one step back for every twenty.
  r.t.answer = () => ({});
  const steps: number[] = [];
  for (let i = 0; i < 4000 && view().intervalMs > 2000; i++) { await r.step(1000); if (steps.at(-1) !== view().intervalMs) steps.push(view().intervalMs); }
  assert.deepEqual(steps, [60_000, 30_000, 15_000, 7500, 3750, 2000]);
  assert.equal(view().state, 'ok');
  const t = r.c.tasks('aur')[0];
  assert.ok((t?.runs ?? 0) >= GOOD_TO_RECOVER * 5 && (t?.failures ?? 0) > 6);
});

test('back-off: an error status that is the route\'s way of answering is not a fault; an unreadable answer is', async () => {
  const r = rig((results) => [
    http('dw', 'fast', '/health.dealerweb', { service: 'pulse', statusIsAnswer: true, done: (_r, f) => { results.push(f); } }),
    http('gw', 'fast', '/api/v1/gateway', { done: () => { throw new Unreadable('gateway'); } }),
  ]);
  r.c.setStack('aur', true);
  r.t.answer = (url) => (url.includes('dealerweb') ? { status: 503, body: 'down' } : {});
  for (let i = 0; i < 20; i++) await r.step(1000);
  const [dw, gw] = r.c.tasks('aur');
  assert.equal(dw?.state, 'ok');
  assert.equal(dw?.failures, 0);
  assert.equal(dw?.lastResult, 'status 503');
  assert.ok(r.results.every((f) => f === 'status 503'));
  assert.equal(gw?.lastResult, 'unreadable answer');
  assert.ok((gw?.intervalMs ?? 0) > 2000, 'a read whose answers cannot be used was not slowed down');
});

test('a site where nothing answers is asked for health only, every 30 seconds', async () => {
  const r = rig(() => [
    http('h', 'health', '/health', { whenDown: true }),
    http('gw', 'fast', '/api/v1/gateway'),
    { kind: 'box', id: 'box', tier: 'box', template: 'hostUptime', whenDown: true, done: () => { /* nothing kept */ } },
  ]);
  r.t.answer = () => new TransportError('unreachable', 'ECONNREFUSED');
  r.c.setStack('aur', false);
  for (let i = 0; i < 600; i++) await r.step(500); // five minutes
  assert.equal(r.t.urls.filter((u) => u.endsWith('/gateway')).length, 0);
  const health = r.t.urls.length;
  assert.ok(health >= 5 && health <= 11, `${health} health calls in five minutes`);
  assert.ok(DOWN_SITE_INTERVAL_MS >= 30_000);
  assert.ok(r.runner.runs.length >= 2 && r.runner.runs.length <= 3, 'the box reads keep their own slow rate');
  // It comes back: the other reads start again.
  r.t.answer = () => ({});
  r.c.setStack('aur', true);
  for (let i = 0; i < 8; i++) await r.step(500);
  assert.ok(r.t.urls.some((u) => u.endsWith('/gateway')));
});

test('a read the Guard refuses is a mistake in the plan: it is logged once and never tried again', async () => {
  const r = rig((results) => [
    http('probe', 'fast', '/api/v1/dte/probe', { service: 'pulse', done: (_r, f) => { results.push(f); } }),
    http('login', 'fast', '/api/v1/trader/state', { service: 'sentinel', done: (_r, f) => { results.push(f); } }),
    http('odd', 'fast', '/api/v1/positions', { query: () => ({ book: 'physical', limit: '5' }), done: (_r, f) => { results.push(f); } }),
    http('crude', 'fast', '/api/v1/market/book/276', { done: (_r, f) => { results.push(f); } }),
    http('gw', 'fast', '/api/v1/gateway'),
    { kind: 'box', id: 'box', tier: 'fast', template: 'rm -rf /' as never, done: (_r, f) => { results.push(f); } },
  ]);
  r.c.setStack('aur', true);
  for (let i = 0; i < 40; i++) await r.step(1000);
  assert.deepEqual(r.t.urls.filter((u) => !u.endsWith('/gateway')), [], 'a refused read reached the transport');
  assert.equal(r.runner.runs.length, 0);
  // A login that is not there is a matter of timing, like a pause: that read is not stopped, it is asked again
  // at its own rate (the plan itself only asks such a read while the site is logged in).
  const waiting = r.results.filter((x) => x === 'refused: needs-login').length;
  assert.ok(waiting >= 20 && waiting <= 41, `${waiting} reads waited for the login`);
  assert.deepEqual([...new Set(r.results)].sort(), ['refused: bad-query', 'refused: needs-login', 'refused: never', 'refused: non-display', 'refused: not-a-template']);
  assert.equal(r.results.length, waiting + 4, 'a read that can never be allowed was tried twice');
  assert.deepEqual(r.c.tasks('aur').map((t) => t.state), ['stopped', 'stopped', 'stopped', 'stopped', 'ok', 'stopped'].map((x, i) => (i === 1 ? r.c.tasks('aur')[1]?.state : x)));
  assert.notEqual(r.c.tasks('aur')[1]?.state, 'stopped');
  assert.equal(r.store.access({ kind: 'refused' }).length, waiting + 4, 'each refusal is in the access log exactly once');
  assert.ok(r.t.urls.length >= 20, 'the good read went on');
});

test('paused means nothing is sent; resume starts again', async () => {
  const r = rig(() => [http('h', 'health', '/health', { whenDown: true }), http('gw', 'fast', '/api/v1/gateway'), { kind: 'box', id: 'box', tier: 'box', template: 'hostUptime', whenDown: true, done: () => { /* nothing kept */ } }]);
  r.c.setStack('aur', true);
  for (let i = 0; i < 8; i++) await r.step(250);
  const sent = r.t.urls.length; const ran = r.runner.runs.length;
  assert.ok(sent >= 2 && ran === 1);
  r.c.setPaused(true); r.guard.pause(); r.box.pause();
  for (let i = 0; i < 400; i++) await r.step(1000);
  assert.equal(r.t.urls.length, sent);
  assert.equal(r.runner.runs.length, ran);
  assert.equal(r.store.access({ kind: 'refused' }).length, 0, 'while paused the collectors do not even ask');
  r.c.setPaused(false); r.guard.resume(); r.box.resume();
  await r.step(250);
  assert.ok(r.t.urls.length > sent);
  r.c.stop();
  const end = r.t.urls.length;
  for (let i = 0; i < 20; i++) await r.step(1000);
  assert.equal(r.t.urls.length, end, 'a stopped collector sent something');
});

test('links: a site is read only while its link is ours; a failed link is retried with a growing wait', async () => {
  let up = false; let alive = true; const opened: number[] = [];
  const r = rig(() => [http('h', 'health', '/health', { whenDown: true })], {
    link: { open: async () => { opened.push(r.clock.now); return { up, detail: up ? 'up' : 'no route to host' }; }, alive: () => alive },
  });
  const t0 = r.clock.now;
  for (let i = 0; i < 700; i++) await r.step(1000);
  assert.equal(r.t.urls.length, 0, 'a site without a link was read');
  assert.equal(r.c.runtime()[0]?.link, 'failed');
  assert.equal(r.c.runtime()[0]?.linkDetail, 'no route to host');
  const waits = opened.map((t, i) => (i === 0 ? t - t0 : t - (opened[i - 1] as number)) / 1000);
  assert.deepEqual(waits.slice(0, 7), [1, 5, 15, 30, 60, 120, 300], 'the retry does not hammer the box');
  up = true;
  for (let i = 0; i < 310; i++) await r.step(1000);
  assert.equal(r.c.runtime()[0]?.link, 'up');
  assert.ok(r.t.urls.length > 0);
  // The ssh dies: reading stops at once and the link is opened again.
  alive = false; up = false;
  const sent = r.t.urls.length;
  await r.step(1000);
  assert.equal(r.c.runtime()[0]?.link, 'failed');
  for (let i = 0; i < 4; i++) await r.step(1000);
  assert.equal(r.t.urls.length, sent);
  // Pause while a link is opening: the link is not taken as up afterwards.
  let finish: (v: { up: boolean; detail: string }) => void = () => { /* set below */ };
  const p = rig(() => [http('h', 'health', '/health', { whenDown: true })], { link: { open: () => new Promise((res) => { finish = res; }), alive: () => true } });
  await p.step(0);
  assert.equal(p.c.runtime()[0]?.link, 'opening');
  p.c.setPaused(true);
  finish({ up: true, detail: 'up' });
  await flush();
  assert.equal(p.c.runtime()[0]?.link, 'off');
  for (let i = 0; i < 10; i++) await p.step(1000);
  assert.equal(p.t.urls.length, 0);
});

// ------------------------------------------------------------------ the readers

test('readers: an answer of another shape is unreadable, never something odd in the model', () => {
  for (const bad of [null, 'x', 5, {}, { rows: [] }]) assert.throws(() => readPositions(bad), Unreadable);
  for (const bad of [null, [], 'x', { total_pnl: '5' }, { total_pnl: Number.NaN }]) assert.throws(() => readPnl(bad), Unreadable);
  for (const bad of [null, [], { open: 'true' }, { open: 1 }]) assert.throws(() => readGateway(bad), Unreadable);
  for (const bad of [null, [], { count: '5' }, { count: 1.5 }]) assert.throws(() => readOutstanding(bad), Unreadable);
  assert.throws(() => readFills('x'), Unreadable);
  assert.throws(() => readWorking([]), Unreadable);
  assert.throws(() => readPinCount([1, 2]), Unreadable);
  // Rows of the wrong shape are dropped one by one; text is cut and cleaned; numbers must be numbers.
  const p = readPositions([{ instrument_id: 5, seat_group: 'mm', net_futures: '7', realised_pnl: 2, total_pnl: 2, instrument_type: 'FUT\u0007URE\u001b[31m' + 'x'.repeat(100) }, { instrument_id: '6' }, null, [1], { instrument_id: 1.5 }]);
  assert.equal(p.length, 1);
  assert.equal(p[0]?.seat, 'MM');
  assert.equal(p[0]?.netFutures, 0);
  assert.equal(p[0]?.type?.length, 24);
  assert.ok(!/[\u0000-\u001f]/.test(p[0]?.type ?? ''));
  assert.equal(readPositions(Array.from({ length: 9000 }, (_, i) => ({ instrument_id: i }))).length, 5000);
  const seats = readPositions([{ instrument_id: 1, seat_group: 'DROP TABLE' }, { instrument_id: 2, seat_group: 7 }]);
  assert.deepEqual(seats.map((x) => x.seat), [null, null]);
});

test('readers: market prices are not kept', () => {
  const quotes = readInstruments({ quotes: [{ instrument_id: 5, symbol: 'ESZ6', asset_type: 'FUTURE', bid: 5000.25, ask: 5000.5, mid: 5000.375, mark: 5000.4, has_quote: true, is_stale: false, real_tick_age_ms: 40 }] });
  assert.deepEqual(quotes, [{ instrumentId: 5, symbol: 'ESZ6', assetType: 'FUTURE', hasQuote: true, stale: false, tickAgeMs: 40 }]);
  const pos = readPositions([{ instrument_id: 5, last_price: 5000.25, mark_price: 5000.3, avg_entry_price: 4990, total_pnl: 1 }]);
  assert.ok(!JSON.stringify(pos).includes('5000'), 'a market price was kept with a position');
  assert.equal(pos[0]?.avgEntry, 4990, 'the desk\'s own entry price is its own');
  assert.equal(readPinCount({ '5': 5000.25, '6': 12.5 }), 2);
});

test('readers: metrics text, health bodies and the dead-man', () => {
  const text = [
    '# HELP apex_gateway_open x', 'apex_gateway_open 1', 'apex_trader_enabled 0', 'apex_outstanding_qty{inst="5",side="buy"} 3', 'apex_outstanding_qty{inst="6",side="sell"} 0',
    'apex_md_tick_age_seconds{inst="5"} 2', 'apex_md_tick_age_seconds{inst="6"} 400', 'apex_secret_thing 9', 'apex_tps_held_now NaN', 'garbage line', `apex_gateway_open ${'9'.repeat(3000)}`,
  ].join('\n');
  const e = readEngine(text);
  assert.deepEqual([e.gatewayOpen, e.traderEnabled, e.quoterEnabled, e.resting, e.restingQty, e.staleFeeds, e.worstTickAgeS, e.tpsHeld], [true, false, null, 1, 3, 1, 400, null]);
  assert.equal(parseMetrics(text, new Set(['apex_secret_thing'])).length, 1);
  assert.equal(parseMetrics('a 1\n'.repeat(50), new Set(['a']), 10).length, 10);
  const c = readConduit('conduit_ws_sessions_active 9\nconduit_ws_sessions_by_seat{seat="MM"} 5\nconduit_ws_sessions_by_seat{seat="<script>"} 4\nconduit_sessionwatchdog_enabled 1\n');
  assert.deepEqual([c.sessions, c.bySeat, c.watchdogEnabled], [9, { MM: 5 }, true]);
  assert.deepEqual(readHealthChecks('{"db":"ok","nats":"down\\u0007","n":3,"deep":{"a":1},"bad key":"x"}'), { db: 'ok', nats: 'down ', n: '3' });
  assert.deepEqual(readHealthChecks('OK'), {});
  assert.deepEqual(readHealthChecks('[1]'), {});
  assert.equal(readDeadman('OK'), null);
  assert.deepEqual(readDeadman('{"checks":{"gui_loss_deadman":{"enabled":true,"disable_all_armed":false,"grace_window_sec":60,"guardian_down_sent":2,"disable_all_sent":true}}}'), { enabled: true, armed: true, disableAll: false, graceSec: 60, guardianDownSent: 2, disableAllSent: 1, seatAware: null });
  // Armed is `enabled` (the gateway is closed when the windows are lost); a dead-man that is not enabled is not armed.
  assert.equal(readDeadman('{"checks":{"gui_loss_deadman":{"enabled":false,"disable_all_armed":true}}}')?.armed, false);
});

test('fills: only what is new is added, a snapshot replaces, and the list stays short', () => {
  const f = (i: number): Record<string, unknown> => ({ fill_id: `f${i}`, instrument_id: 5, qty: 1, side: 'BUY', price: 10, timestamp: new Date(1_800_000_000_000 + i * 1000).toISOString(), seat_group: 'MM', ingest_seq: i });
  const m = emptySite();
  assert.equal(mergeFills(m, readFills({ session_date: '2026-12-14', cursor: 3, snapshot: true, total: 3, fills: [f(1), f(2), f(3)] })).length, 3);
  assert.equal(m.fillCursor, 3);
  assert.deepEqual(mergeFills(m, readFills({ cursor: 5, snapshot: false, total: 5, fills: [f(3), f(4), f(5)] })).map((x) => x.id), ['f4', 'f5']);
  assert.equal(m.recentFills.length, 5);
  assert.equal(mergeFills(m, readFills({ cursor: 5, snapshot: false, total: 5, fills: [] })).length, 0);
  assert.equal(m.fillCursor, 5);
  mergeFills(m, readFills({ cursor: -4, snapshot: false, fills: [] }));
  assert.equal(m.fillCursor, 5, 'a cursor that makes no sense is not taken');
  mergeFills(m, readFills({ cursor: 2000, snapshot: false, fills: Array.from({ length: 1500 }, (_, i) => f(100 + i)) }));
  assert.equal(m.recentFills.length, MAX_RECENT_FILLS);
  assert.equal(m.recentFills.at(-1)?.id, 'f1599');
  // A new session: the box sends a snapshot and the old list goes.
  mergeFills(m, readFills({ cursor: 1, snapshot: true, fills: [f(9000)] }));
  assert.deepEqual(m.recentFills.map((x) => x.id), ['f9000']);
  assert.equal(readFills({ fills: [{ fill_id: 'x' }, { fill_id: 'y', instrument_id: 1, qty: 1, timestamp: 'not a time' }, 5] }).fills.length, 0);
});

// ------------------------------------------------------------------ the live estate on the sample

class Watch implements Transport {
  /** Every login call, by its address; and every GET with whether the token was on it. */
  readonly logins: string[] = [];
  readonly calls: { url: string; bearer: boolean }[] = [];
  login(url: string, body: LoginBody, o: TransportOptions): Promise<RawResponse> { this.logins.push(url); return this.inner.login(url, body, o); }
  readonly urls: string[] = [];
  /** Answers that stand in for the fixture's, by URL without its query. */
  readonly instead = new Map<string, () => Partial<RawResponse> | Error>();
  constructor(private readonly inner: Transport) {}
  async get(url: string, o: TransportOptions): Promise<RawResponse> {
    this.urls.push(url);
    this.calls.push({ url, bearer: o.bearer !== undefined });
    const other = this.instead.get(url.split('?')[0] as string)?.();
    if (other instanceof Error) throw other;
    if (other) return { status: 200, contentType: 'application/json', body: '{}', ms: 1, ...other };
    return this.inner.get(url, o);
  }
}
interface Inner { collector: { tick: () => void; tasks: (s: Site) => { id: string; state: string; what: string }[] }; store: Store }
const inner = (l: LiveEstate): Inner => l as unknown as Inner;

async function sample(seconds = 130): Promise<{ live: LiveEstate; watch: Watch; clock: { now: number }; run: (s: number) => Promise<void> }> {
  const clock = { now: Date.parse('2026-12-14T18:00:30Z') };
  const fx = loadFixture(SAMPLE);
  const watch = new Watch(new ReplayTransport(fx));
  const live = new LiveEstate({ source: { kind: 'replay', file: SAMPLE }, now: () => clock.now, transport: watch, runner: new ReplayBoxRunner(fx) });
  // The login is looked after every five seconds by the live estate's own timer; here the test's clock does it.
  const run = async (s: number): Promise<void> => { for (let i = 0; i < s * 4; i++) { if (i % 20 === 0) { live.loginTick(); await flush(); } inner(live).collector.tick(); await flush(); clock.now += 250; } };
  await run(seconds);
  return { live, watch, clock, run };
}

/** What collection asks a site for. A new read means a new line here, after the route was checked for side effects. */
const PLAN = [
  'conduitAdmin /health', 'conduitAdmin /metrics', 'engineMetrics /metrics', 'meridian /api/v1/build-info', 'meridian /api/v1/fills/today', 'meridian /api/v1/gateway',
  'meridian /api/v1/gateway/group/CREDIT_FUTURES', 'meridian /api/v1/gateway/group/CRYPTO_CFE', 'meridian /api/v1/gateway/group/MM', 'meridian /api/v1/gateway/group/ROLL', 'meridian /api/v1/gateway/group/SP_SECTORS',
  'meridian /api/v1/market/quotes', 'meridian /api/v1/orders/outstanding-count', 'meridian /api/v1/orders/working-top', 'meridian /api/v1/pnl/summary', 'meridian /api/v1/positions',
  'meridian /api/v1/positions/allocations', 'meridian /api/v1/risk/last-prices', 'meridian /api/v1/unhedged-lots', 'meridian /health', 'oracle /health', 'prism /health',
  'pulse /api/v1/build-info', 'pulse /api/v1/eco/status', 'pulse /health', 'pulse /health.dealerweb', 'sentinel /api/v1/build-info', 'sentinel /health', 'sentinelMetrics /metrics',
];

/** What it asks with the read-only login (iteration 4). Each was read in the MarketMaking source: none writes for this role. */
const PLAN_LOGIN = [
  'meridian /api/v1/audit/messages', 'meridian /api/v1/credit-line', 'meridian /api/v1/deals/otc', 'meridian /api/v1/forward', 'meridian /api/v1/guardian/sessions',
  'meridian /api/v1/hunter/hedge-auto/state', 'meridian /api/v1/hunter/state', 'meridian /api/v1/position-check/latest', 'meridian /api/v1/positions/breakdown',
  'meridian /api/v1/quoter/auto-center/state', 'meridian /api/v1/regulation/state', 'meridian /api/v1/roll-hedge/state', 'meridian /api/v1/roll-hunter/state', 'meridian /api/v1/volbot/state',
  'sentinel /api/v1/blackout/calendar', 'sentinel /api/v1/blackout/seat-states', 'sentinel /api/v1/carry', 'sentinel /api/v1/carry/checks', 'sentinel /api/v1/carry/daily',
  'sentinel /api/v1/guards/stock', 'sentinel /api/v1/hunters/auto-state', 'sentinel /api/v1/instruments', 'sentinel /api/v1/ma-int/state', 'sentinel /api/v1/quoters/configs',
  'sentinel /api/v1/roll/checks', 'sentinel /api/v1/roll/pairs', 'sentinel /api/v1/seat-groups', 'sentinel /api/v1/trader/state',
];
/** The login itself: the one call that is not a GET, once per site. And the named reads of the database. */
const PLAN_CALLS = ['sentinel /api/auth/login'];
const PLAN_DB = ['configVersions', 'huntEvents'];

test('the plan: exactly the listed reads, all allowed, none refused, none of the named dangers', async () => {
  const { live, watch } = await sample();
  const store = inner(live).store;
  const rows = store.accessByRoute(0);
  const asked = (site: string): string[] => [...new Set(rows.filter((r) => r.service !== 'box' && r.service !== 'db' && r.site === site).map((r) => `${r.service} ${r.path}`))].sort();
  assert.deepEqual(asked('aur'), [...PLAN, ...PLAN_LOGIN, ...PLAN_CALLS].sort());
  assert.deepEqual(asked('ny51'), [...PLAN, ...PLAN_LOGIN, ...PLAN_CALLS].sort());
  assert.deepEqual([...new Set(rows.filter((r) => r.service === 'db').map((r) => r.path))].sort(), PLAN_DB);
  assert.deepEqual(Object.keys(DB_QUERIES).sort(), PLAN_DB, 'a named database read that the plan does not use, or the other way round');
  // Every route that needs the login is in the plan, and the other way round: the allow-list holds no unused token route.
  assert.deepEqual(ALLOW.filter((a) => a.needsToken).map((a) => `${a.service} ${a.path}`).sort(), PLAN_LOGIN);
  // The login was made once per site with a stack, in 130 seconds; the site with none was not asked.
  for (const site of ['aur', 'ny51']) assert.equal(rows.filter((r) => r.site === site && r.path === '/api/auth/login').reduce((a, r) => a + r.sent, 0), 1);
  assert.equal(rows.filter((r) => r.site === 'ny5' && (r.path.startsWith('/api/auth') || r.service === 'db')).length, 0);
  assert.equal(watch.logins.length, 2);
  assert.ok(watch.logins.every((l) => /^http:\/\/127\.0\.0\.1:46[12]81\/api\/auth\/login$/.test(l)));
  assert.deepEqual([...new Set(rows.filter((r) => r.service === 'box').map((r) => r.path))].sort(), ['clockStatus', 'engineProcs', 'hostUptime', 'newestSession']);
  assert.equal(rows.reduce((a, r) => a + r.refused, 0), 0);
  assert.equal(store.access({ kind: 'refused' }).length, 0);
  for (const line of PLAN) {
    const [service, path] = line.split(' ') as [string, string];
    assert.ok(ALLOW.some((a) => a.service === service && (a.path === path || (a.path.includes(':') && path.startsWith(a.path.slice(0, a.path.indexOf(':')))))), `${line} is not on the allow-list`);
    assert.ok(!ALLOW.find((a) => a.service === service && a.path === path)?.needsToken, `${line} needs the login`);
  }
  for (const line of PLAN_LOGIN) {
    const [service, path] = line.split(' ') as [string, string];
    assert.ok(service === 'sentinel' || service === 'meridian');
    // The token went on these and on nothing else.
    const port = service === 'sentinel' ? 81 : 80;
    const sent = watch.calls.filter((c) => c.url.includes(`${port}${path}`) && new URL(c.url).pathname === path);
    assert.ok(sent.length >= 1 && sent.every((c) => c.bearer), `${line} was asked without the token`);
  }
  for (const c of watch.calls) {
    const u = new URL(c.url);
    const needs = ALLOW.some((a) => a.needsToken && a.path === u.pathname && lanePort('aur', a.service) % 100 === Number(u.port) % 100);
    assert.equal(c.bearer, needs, `${c.url}: the token is sent exactly where the rule says`);
  }
  assert.ok(NEVER.length > 0);
  for (const url of new Set(watch.urls)) {
    const u = assertLaneUrl(url);
    assert.ok(!/outstanding(\/|$|\?)|probe|download|templates|\/ws|admin|reports|\/quoters\/\d|\/quoters$|versions/.test(u.pathname), `${url} was asked for`);
    // A book is always asked for by name: with no book Meridian answers for one seat only.
    if (/\/(positions|fills\/today|forward|deals\/otc)$/.test(u.pathname)) assert.equal(u.searchParams.get('book'), 'physical', url);
    // P&L is asked for the desk, and for each seat the site carries (its own book, iteration 4): never without a book, never split by strategy.
    if (u.pathname.endsWith('/pnl/summary')) { assert.deepEqual([...u.searchParams.keys()], ['book']); assert.ok(['physical', 'MM', 'SP_SECTORS', 'CREDIT_FUTURES', 'ROLL', 'CRYPTO_CFE'].includes(u.searchParams.get('book') ?? ''), url); }
    if (u.pathname.endsWith('/deals/otc')) assert.equal(u.searchParams.get('session'), 'current');
    // Operator messages: always from a recent time, never the 30 days Meridian reads without one.
    if (u.pathname.endsWith('/audit/messages')) { assert.ok(Number(u.searchParams.get('since')) >= Date.parse('2026-12-14T18:00:30Z') - 25 * 3_600_000, url); assert.equal(u.searchParams.get('limit'), '500'); }
    if (u.pathname.endsWith('/blackout/calendar')) { const span = Date.parse(u.searchParams.get('to') ?? '') - Date.parse(u.searchParams.get('from') ?? ''); assert.ok(span > 0 && span <= 3 * 86_400_000, `${url} asks for a long window`); }
    assert.ok(!u.search.includes('strategy_split') && !u.search.includes('rows='), url);
  }
  // A seat's own book is asked only where the seat is: CRYPTO_CFE is not at AUR in the sample.
  assert.ok(!watch.urls.some((u) => u.includes(':46180/') && u.includes('book=CRYPTO_CFE')));
  assert.ok(watch.urls.some((u) => u.includes(':46280/') && u.includes('pnl/summary?book=CRYPTO_CFE')));
  // Today's fills: the first call asks from the start, every later one only for what is new.
  const fills = watch.urls.filter((u) => u.includes(':46180/') && u.includes('/fills/today'));
  assert.equal(new URL(fills[0] as string).searchParams.get('since'), '0');
  assert.ok(fills.length > 10 && fills.slice(3).every((u) => new URL(u).searchParams.get('since') === '1061'), 'the cursor did not advance');
  // ny5 has no stack in the sample: health and the box, nothing else.
  assert.deepEqual([...new Set(rows.filter((r) => r.site === 'ny5' && r.service !== 'box').map((r) => r.path))], ['/health']);
  // Rates held: in 130 seconds no read was sent more often than its tier allows.
  const perRoute = rows.filter((r) => r.site === 'aur').map((r) => [`${r.service} ${r.path}`, r.sent] as const);
  for (const [route, sent] of perRoute) {
    const max = /working-top|\/gateway$|outstanding-count/.test(route) ? 66 : /pnl\/summary/.test(route) ? 27 + 4 * 14
      : /health$|gateway\/group|trader\/state|seat-states|quoters\/configs|guardian|hunter\/|auto-center|volbot|roll-hunter|regulation/.test(route) ? 14 : /audit\/messages/.test(route) ? 7
        : /positions$|fills|quotes/.test(route) ? 27 : /conduitAdmin \/metrics|engineMetrics/.test(route) ? 10 : /carry\/daily|auth\/login/.test(route) ? 1 : 3;
    assert.ok(sent <= max, `${route} was sent ${sent} times in 130 s`);
    assert.ok(sent >= 1, `${route} was never sent`);
  }
  live.stop();
});

test('the views: what the sample holds, by site, seat and book', async () => {
  const { live } = await sample();
  const o = live.overview() as { source: string; paused: boolean; sites: Record<string, unknown>[]; lastMinute: Record<string, { sent: number; refused: number }> };
  assert.deepEqual(o.sites.map((s) => [s['site'], s['verdict']]), [['aur', 'up'], ['ny51', 'up'], ['ny5', 'no stack']]);
  const aur = o.sites[0] as Record<string, unknown> & { seats: { group: string; windows: number; pnl: { total: number } | null; fills: number }[]; collectors: Record<string, number>; pnl: { total: number }; quoting: { both: number; one: number } };
  assert.equal(aur['host'], 'sample-aur');
  assert.equal(aur['engine'], 'running');
  assert.equal(aur['gateway'], 'open');
  assert.equal(aur['build'], '012345678');
  assert.equal(aur['buildsDiffer'], false);
  assert.equal(aur['fillsToday'], 61);
  assert.deepEqual(aur.seats.map((s) => s.group), ['MM', 'SP_SECTORS', 'CREDIT_FUTURES', 'ROLL']);
  assert.ok(aur.seats.every((s) => s.windows > 0 && s.pnl !== null));
  assert.equal(aur.collectors['stopped'], 0);
  assert.equal(aur.collectors['waiting'], 0);
  assert.equal(aur.collectors['failing'], 0);
  assert.ok(o.lastMinute['aur'] !== undefined && o.lastMinute['aur'].refused === 0);
  // A seat's P&L is the sum of its own positions, and the seats add up to the desk.
  const all = live.positions('aur', 'physical') as { rows: { seat: string; total: number; instrumentId: number; symbol: string }[]; totals: { total: number }; books: string[] };
  assert.deepEqual(all.books, ['physical', 'MM', 'SP_SECTORS', 'CREDIT_FUTURES', 'ROLL']);
  let bySeat = 0;
  for (const book of all.books.slice(1)) {
    const b = live.positions('aur', book) as { rows: { seat: string }[]; totals: { total: number } };
    assert.ok(b.rows.length > 0 && b.rows.every((r) => r.seat === book));
    bySeat += b.totals.total;
  }
  assert.ok(Math.abs(bySeat - all.totals.total) < 0.01);
  assert.ok(Math.abs(all.totals.total - aur.pnl.total) < 0.01, 'the page\'s total and Meridian\'s own differ');
  assert.ok(all.rows.every((r) => /^SX\d\dZ6$/.test(r.symbol)));
  const pnl = live.pnl() as { sites: { site: string; bySeat: { group: string; total: number }[]; series: unknown[] }[] };
  assert.deepEqual(pnl.sites[1]?.bySeat.map((s) => s.group), ['MM', 'CRYPTO_CFE']);
  assert.ok((pnl.sites[0]?.series.length ?? 0) >= 2);
  // Fills: both sites, newest first, filtered by seat and strategy, a page at a time.
  const fills = live.fills({}) as { rows: { ts: number; site: string; id: string }[]; more: boolean; strategies: string[] };
  assert.equal(fills.rows.length, 71);
  assert.ok(fills.rows.every((f, i, a) => i === 0 || (a[i - 1] as { ts: number }).ts >= f.ts));
  assert.equal(new Set(fills.rows.map((f) => `${f.site} ${f.id}`)).size, 71, 'a fill is listed twice');
  const page = live.fills({ limit: 10 }) as { rows: { ts: number }[]; more: boolean };
  assert.ok(page.rows.length === 10 && page.more);
  const next = live.fills({ limit: 10, beforeTs: page.rows[9]?.ts }) as { rows: { ts: number }[] };
  assert.ok((next.rows[0]?.ts ?? Infinity) < (page.rows[9]?.ts ?? 0));
  const strategy = fills.strategies[0] as string;
  assert.ok((live.fills({ site: 'aur', seat: 'MM', strategy }) as { rows: { seat: string; strategy: string; site: string }[] }).rows.every((f) => f.seat === 'MM' && f.strategy === strategy && f.site === 'aur'));
  // A site page.
  const d = live.siteDetail('ny51') as { services: { service: string; state: string; build: { sha: string } | null }[]; dealerweb: { state: string }; tasks: { state: string; id: string }[]; processes: string[] };
  assert.deepEqual(d.services.map((s) => s.state), ['200', '200', '200', '200', '200', '200']);
  assert.equal(d.dealerweb.state, 'status 503');
  // Every read answered; a seat the site does not carry is in the plan and not asked for.
  assert.deepEqual(d.tasks.filter((t) => t.state !== 'ok').map((t) => `${t.id} ${t.state}`), ['book:SP_SECTORS not asked', 'book:CREDIT_FUTURES not asked', 'book:ROLL not asked']);
  const ny5 = live.siteDetail('ny5') as { services: { state: string }[]; tasks: { state: string; id: string }[] };
  assert.ok(ny5.services.every((s) => s.state === 'no answer'));
  assert.ok(ny5.tasks.filter((t) => !t.id.startsWith('health:') && !t.id.startsWith('box:')).every((t) => t.state === 'waiting' || t.state === 'not asked'));
  // No login is tried at a site where Sentinel does not answer, so its login reads are not asked and say so.
  assert.ok(ny5.tasks.filter((t) => t.state === 'not asked').length >= 25);
  // Bad arguments are refused, whatever they are.
  for (const bad of [undefined, null, 'nowhere', 'aur-trader-01', 'ny-trader-01', '__proto__', ['aur'], { toString: () => 'aur' }]) {
    assert.throws(() => live.siteDetail(bad), ViewError);
    assert.throws(() => live.positions(bad, 'physical'), ViewError);
  }
  for (const bad of [undefined, 'mm', 'ALL', '__proto__', 5]) assert.throws(() => live.positions('aur', bad), ViewError);
  assert.throws(() => live.fills({ seat: 'x' }), ViewError);
  assert.throws(() => live.fills({ strategy: 'a b' }), ViewError);
  assert.throws(() => live.fills({ beforeTs: Number.NaN }), ViewError);
  assert.throws(() => live.access({ site: 'x' }), ViewError);
  live.stop();
});

test('nothing non-display and no market price is in any view or any stored row', async () => {
  const { live } = await sample();
  // The sample does hold them: a crude position, quote and metric line, priced 71.23.
  const raw = JSON.stringify(loadFixture(SAMPLE));
  assert.ok(raw.includes('71.23') && raw.includes('"instrument_id\\":276') && raw.includes('CLF7'));
  const views = [live.overview(), live.seats(), live.pnl(), live.fills({ limit: 500 }), live.access({ limit: 500 }), live.settings(),
    ...SITES.flatMap((s) => [live.siteDetail(s), ...['physical', 'MM', 'SP_SECTORS', 'CREDIT_FUTURES', 'ROLL', 'CRYPTO_CFE'].map((b) => live.positions(s, b))])];
  const store = inner(live).store;
  const stored = JSON.stringify([store.access({ limit: 500 }), store.fills({ limit: 1000 }), store.metricSeries('aur', 'pnl.total', 0), store.accessByRoute(0)]);
  const model = JSON.stringify((live as unknown as { model: unknown }).model, (_k, v: unknown) => (v instanceof Map ? [...v.values()] : v));
  for (const [name, text] of [['a view', JSON.stringify(views)], ['the database', stored], ['the model', model]] as const) {
    assert.ok(!text.includes('71.23'), `the non-display price is in ${name}`);
    assert.ok(!/"instrumentId":27[67]\b/.test(text), `a non-display instrument is in ${name}`);
    for (const key of ['"bid"', '"ask"', '"mid"', '"mark"', '"last_price"', '"lastPrice"', '"bidPrice"', '"askPrice"', '"bid_price"', '"notional"', '"raw"', '"body"', '"stdout"']) assert.ok(!text.includes(key), `${key} is in ${name}`);
  }
  // Settings names the ids that are scrubbed, so a person can check the list.
  assert.deepEqual((live.settings() as { nonDisplay: { ids: number[] }[] }).nonDisplay[0]?.ids, [276, 277]);
  assert.ok(((store.access({ limit: 500 }) as { dropped: number | null }[]).reduce((a, r) => a + (r.dropped ?? 0), 0)) > 0, 'the scrub removed nothing: the sample no longer exercises it');
  live.stop();
});

test('a value that was not read again is shown as stale, and a site not heard from is "not read"', async () => {
  const { live, clock } = await sample(60);
  const fresh = (live.overview() as { sites: { verdict: string; pnlStamp: { stale: boolean }; gatewayStamp: { stale: boolean }; flags: unknown }[] }).sites[0];
  assert.deepEqual([fresh?.verdict, fresh?.pnlStamp.stale, fresh?.gatewayStamp.stale], ['up', false, false]);
  assert.ok(fresh?.flags !== null);
  clock.now += 12_000; // no tick: the fast tier (2 s) is now three rates and five seconds behind
  const a = (live.overview() as { sites: { verdict: string; pnlStamp: { stale: boolean; at: number }; gatewayStamp: { stale: boolean } }[] }).sites[0];
  assert.deepEqual([a?.verdict, a?.gatewayStamp.stale, a?.pnlStamp.stale], ['up', true, false]);
  clock.now += 120_000;
  const b = (live.overview() as { sites: { verdict: string; pnlStamp: { stale: boolean; at: number | null }; flags: unknown }[] }).sites[0];
  assert.equal(b?.verdict, 'not read', 'health older than 90 seconds still counted');
  assert.equal(b?.pnlStamp.stale, true);
  assert.ok(b?.pnlStamp.at !== null, 'the time of the last reading is kept, so the page can say how old it is');
  assert.equal(b?.flags, null, 'engine flags older than their time were still shown as current');
  live.stop();
});

test('pause all collection: nothing is sent, every link is closed, and it stays paused across a restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mmctl-live-'));
  const dbFile = join(dir, 'control.db');
  const fx = loadFixture(SAMPLE);
  const clock = { now: Date.parse('2026-12-14T18:00:30Z') };
  const make = (): { live: LiveEstate; watch: Watch; calls: string[]; run: (s: number) => Promise<void> } => {
    const watch = new Watch(new ReplayTransport(fx)); const calls: string[] = []; const state = new Map<Site, 'up' | 'down'>();
    const links = {
      up: async (site: Site) => { calls.push(`up ${site}`); state.set(site, 'up'); return { site, state: 'up' as const, detail: 'up', ms: 1 }; },
      status: (site: Site) => ({ site, state: state.get(site) ?? ('down' as const), detail: '', ms: 0 }),
      down: (site: Site) => { calls.push(`down ${site}`); state.set(site, 'down'); },
      downAll: () => { calls.push('downAll'); state.clear(); },
    };
    const live = new LiveEstate({ source: { kind: 'live' }, dbFile, now: () => clock.now, transport: watch, runner: new ReplayBoxRunner(fx), links: links });
    const run = async (s: number): Promise<void> => { for (let i = 0; i < s * 4; i++) { inner(live).collector.tick(); await flush(); clock.now += 250; } };
    return { live, watch, calls, run };
  };
  const a = make();
  await a.run(20);
  assert.deepEqual(a.calls, ['up aur', 'up ny51', 'up ny5']);
  assert.equal((a.live.overview() as { sites: { verdict: string }[] }).sites[0]?.verdict, 'up');
  const sent = a.watch.urls.length;
  assert.ok(sent > 50);
  a.live.setPaused(true, 'ohad <script>');
  assert.equal(a.calls.at(-1), 'downAll', 'the links were not closed in the same call');
  await a.run(120);
  assert.equal(a.watch.urls.length, sent, 'a read was sent while paused');
  assert.deepEqual(a.calls.filter((c) => c.startsWith('up')).length, 3, 'a link was opened while paused');
  const o = a.live.overview() as { paused: boolean; pausedBy: string; sites: { verdict: string; link: { phase: string } }[] };
  assert.deepEqual([o.paused, o.pausedBy], [true, 'ohadscript']);
  assert.ok(o.sites.every((s) => s.verdict === 'paused' && s.link.phase === 'off'));
  assert.equal(statSync(dbFile).mode & 0o077, 0);
  a.live.stop();
  // A restart of the Core does not start reading again by itself.
  const b = make();
  assert.equal(b.live.paused, true);
  assert.equal((b.live.overview() as { pausedBy: string }).pausedBy, 'ohadscript');
  await b.run(60);
  assert.equal(b.watch.urls.length, 0);
  assert.deepEqual(b.calls, ['downAll']);
  assert.ok((b.live.access({}) as { rows: unknown[] }).rows.length > 50, 'the access log of the earlier run is still there');
  // Only a person's resume starts it.
  b.live.setPaused(false, 'ohad');
  await b.run(20);
  assert.ok(b.watch.urls.length > 50);
  assert.deepEqual(b.calls.filter((c) => c.startsWith('up')), ['up aur', 'up ny51', 'up ny5']);
  assert.equal((b.live.access({ kind: 'refused' }) as { rows: unknown[] }).rows.length, 0);
  // Rates are kept too, inside their bounds.
  assert.equal(b.live.setRates({ fast: 1, slow: 20_000 }).fast, 1000);
  b.live.stop();
  const c = make();
  const rates = Object.fromEntries((c.live.settings() as { rates: { tier: string; ms: number }[] }).rates.map((r) => [r.tier, r.ms]));
  assert.deepEqual([rates['fast'], rates['slow'], rates['normal']], [1000, 20_000, 5000]);
  assert.equal(c.live.paused, false);
  c.live.stop();
});

test('with no source nothing is read and every view still answers', () => {
  const live = new LiveEstate({ source: { kind: 'off' } });
  live.start();
  const o = live.overview() as { source: string; sites: { verdict: string; seats: unknown[] }[] };
  assert.equal(o.source, 'off');
  assert.ok(o.sites.every((s) => s.verdict === 'not read'));
  live.setPaused(true, 'x');
  assert.equal(live.paused, false);
  assert.deepEqual((live.fills({}) as { rows: unknown[] }).rows, []);
  assert.deepEqual((live.access({}) as { rows: unknown[] }).rows, []);
  assert.equal((live.positions('aur', 'MM') as { rows: unknown[] }).rows.length, 0);
  assert.ok((live.settings() as { sites: { reads: number }[] }).sites.every((s) => s.reads === 0));
  live.stop();
});

// ------------------------------------------------------------------ found by the audit of 2026-12-14

test('audit: back-off never makes a read more frequent than its own rate', async () => {
  const r = rig(() => [
    { kind: 'box', id: 'box', tier: 'box', template: 'hostUptime', whenDown: true, done: () => { /* nothing kept */ } },
    http('slowpage', 'slow', '/api/v1/unhedged-lots'),
  ]);
  r.c.setStack('aur', true);
  r.c.setRates({ ...DEFAULT_RATES, slow: 300_000, box: 600_000 });
  r.runner.result = { code: 255, stdout: '', ms: 5 };
  r.t.answer = () => ({ ms: 4000 });
  for (let i = 0; i < 7200; i++) await r.step(1000); // two hours of failing
  assert.ok(r.runner.runs.length <= 13, `${r.runner.runs.length} box reads in two hours at one every ten minutes`);
  assert.ok(r.t.urls.length <= 25, `${r.t.urls.length} slow reads in two hours at one every five minutes`);
  for (const t of r.c.tasks('aur')) { assert.ok(t.intervalMs >= t.baseMs, `${t.id} runs every ${t.intervalMs} ms, quicker than its rate`); assert.notEqual(t.state, 'ok'); }
});

test('audit: health keeps its own allowance when a service hangs', async () => {
  const paths = ['/api/v1/gateway', '/api/v1/positions/summary', '/api/v1/fills/sessions', '/api/v1/market/quotes', '/api/v1/unhedged-lots'];
  const r = rig(() => [...paths.map((p, i) => http(`t${i}`, 'fast', p)), http('h', 'health', '/health', { service: 'pulse', whenDown: true })]);
  r.c.setStack('aur', true);
  r.t.answer = (url) => (url.includes(':46182/') ? {} : new Promise(() => { /* Meridian hangs */ }));
  for (let i = 0; i < 100; i++) await r.step(1000);
  const health = r.t.urls.filter((u) => u.includes(':46182/health')).length;
  assert.ok(health >= 10, `health was asked ${health} times in 100 s behind a hanging service`);
  assert.equal(r.c.runtime()[0]?.inFlight, MAX_IN_FLIGHT_PER_SITE);
});

test('audit: rates: only the tiers named change, a bad value is an error, and a quicker rate applies at once', async () => {
  assert.deepEqual(mergeRates(DEFAULT_RATES, { fast: 1000 }), { ...DEFAULT_RATES, fast: 1000 });
  assert.deepEqual(mergeRates({ ...DEFAULT_RATES, slow: 30_000 }, { fast: 1 }), { ...DEFAULT_RATES, slow: 30_000, fast: 1000 });
  for (const bad of [null, undefined, 'fast', 5, [1], { fast: '1000' }, { fast: Number.NaN }, { everything: 1000 }, { fast: null }]) assert.throws(() => mergeRates(DEFAULT_RATES, bad), /tier|rate|object/);
  const r = rig(() => [http('page', 'slow', '/api/v1/unhedged-lots'), http('gw', 'fast', '/api/v1/gateway')]);
  r.c.setStack('aur', true);
  r.c.setRates({ ...DEFAULT_RATES, slow: 300_000 });
  for (let i = 0; i < 10; i++) await r.step(1000);
  const slowSent = (): number => r.t.urls.filter((u) => u.endsWith('unhedged-lots')).length;
  assert.equal(slowSent(), 1);
  r.c.setRates({ ...DEFAULT_RATES, slow: 15_000 });
  for (let i = 0; i < 16; i++) await r.step(1000);
  assert.equal(slowSent(), 2, 'the quicker rate waited for the old one to run out');
  // A change of one tier leaves another tier's back-off alone.
  r.t.answer = (url) => (url.endsWith('/gateway') ? { ms: 3000 } : {});
  for (let i = 0; i < 30; i++) await r.step(1000);
  const backed = r.c.tasks('aur').find((t) => t.id === 'gw')?.intervalMs ?? 0;
  assert.ok(backed > 2000);
  r.c.setRates({ ...DEFAULT_RATES, slow: 20_000 });
  assert.equal(r.c.tasks('aur').find((t) => t.id === 'gw')?.intervalMs, backed);
});

test('audit: a step back of the clock does not stop the reads, and old readings are not shown as fresh', async () => {
  const { live, watch, clock, run } = await sample(40);
  const sent = watch.urls.length;
  clock.now -= 3_600_000;
  // Before anything is read again: every stamp is from "the future", so nothing counts as fresh.
  const frozen = (live.overview() as { sites: { verdict: string; pnlStamp: { stale: boolean }; gatewayStamp: { stale: boolean } }[] }).sites[0];
  assert.deepEqual([frozen?.verdict, frozen?.pnlStamp.stale, frozen?.gatewayStamp.stale], ['not read', true, true]);
  await run(40);
  assert.ok(watch.urls.length - sent > 150, `only ${watch.urls.length - sent} reads in 40 s after the clock went back an hour`);
  const o = (live.overview() as { sites: { verdict: string; pnlStamp: { stale: boolean }; gatewayStamp: { stale: boolean } }[] }).sites[0];
  assert.deepEqual([o?.verdict, o?.pnlStamp.stale, o?.gatewayStamp.stale], ['up', false, false]);
  live.stop();
});

test('audit: the dead-man is "armed" only when it is, and an old reading of it is shown as old', async () => {
  const { live, watch, clock, run } = await sample(30);
  type O = { sites: { deadman: { enabled: boolean; armed: boolean; disableAll: boolean } | null; deadmanStamp: { stale: boolean; at: number | null }; windows: number | null; windowsStamp: { stale: boolean } }[] };
  const first = (live.overview() as O).sites[0];
  assert.deepEqual([first?.deadman, first?.deadmanStamp.stale, first?.windowsStamp.stale], [{ enabled: true, armed: true, disableAll: true }, false, false]);
  // Conduit now says: enabled, with the second action (disabling every quoter) not configured. It is still armed.
  watch.instead.set('http://127.0.0.1:46191/health', () => ({ contentType: 'application/json', body: JSON.stringify({ checks: { gui_loss_deadman: { enabled: true, disable_all_armed: false } }, status: 'ok' }) }));
  await run(25);
  assert.deepEqual((live.overview() as O).sites[0]?.deadman, { enabled: true, armed: true, disableAll: false });
  assert.deepEqual((live.seats() as { sites: { deadman: { armed: boolean } }[] }).sites[0]?.deadman.armed, true);
  // Conduit's admin port stops answering. An hour later the last reading is still there, marked stale.
  const at = (live.overview() as O).sites[0]?.deadmanStamp.at;
  watch.instead.set('http://127.0.0.1:46191/health', () => ({ status: 503, body: '' }));
  watch.instead.set('http://127.0.0.1:46191/metrics', () => new TransportError('timeout', 'x'));
  await run(120);
  clock.now += 3_600_000;
  const late = (live.overview() as O).sites[0];
  assert.deepEqual([late?.deadmanStamp.stale, late?.deadmanStamp.at, late?.windowsStamp.stale], [true, at, true]);
  const d = live.siteDetail('aur') as { deadmanStamp: { stale: boolean }; conduitStamp: { stale: boolean } };
  assert.deepEqual([d.deadmanStamp.stale, d.conduitStamp.stale], [true, true]);
  assert.equal((live.seats() as { sites: { deadmanStamp: { stale: boolean } }[] }).sites[0]?.deadmanStamp.stale, true);
  live.stop();
});

test('audit: a link that is still opening does not outlive a pause or a stop', async () => {
  const tick = (): Promise<void> => new Promise((r) => setImmediate(r));
  const made: { killed: boolean }[] = [];
  let hold = true; let listening = false;
  const lm = new LinkManager({
    spawn: () => { const c = { killed: false, pid: 1, kill() { c.killed = true; }, onExit() { /* never exits by itself */ } }; made.push(c); listening = true; return c; },
    probe: async () => { while (hold) await tick(); return listening; }, sleep: tick,
  });
  // Closed while the lanes are still being checked, before any ssh exists: none is started.
  const a = lm.up('aur');
  await tick();
  lm.downAll();
  hold = false;
  assert.equal((await a).state, 'down');
  assert.equal(made.length, 0, 'an ssh was started after the links were closed');
  assert.equal(lm.status('aur').state, 'down');
  // Closed after the ssh started but before the link was up: that ssh is killed.
  let probes = 0;
  const lm2 = new LinkManager({
    spawn: () => { const c = { killed: false, pid: 1, kill() { c.killed = true; }, onExit() { /* stays */ } }; made.push(c); return c; },
    probe: async () => { probes += 1; await tick(); return false; }, sleep: tick,
  });
  const b = lm2.up('ny51');
  while (made.length === 0) await tick();
  lm2.down('ny51');
  assert.equal((await b).state, 'down');
  assert.equal(made[0]?.killed, true);
  assert.ok(probes > 0);
  // Opening again afterwards works: the close is not remembered against the next attempt.
  listening = false; hold = false;
  assert.equal((await lm.up('aur')).state, 'up');
  lm.downAll();
  assert.ok(made.every((c) => c.killed));
  // The collector: a pause and a resume while a link opens leave one attempt counted once.
  let finish: (v: { up: boolean; detail: string }) => void = () => { /* set below */ }; let opens = 0;
  const p = rig(() => [http('h', 'health', '/health', { whenDown: true })], { link: { open: () => { opens += 1; return new Promise((res) => { finish = res; }); }, alive: () => true } });
  await p.step(0);
  const old = finish;
  p.c.setPaused(true); p.c.setPaused(false);
  await p.step(250);
  assert.equal(opens, 2);
  old({ up: true, detail: 'the attempt the pause overtook' });
  await flush();
  assert.equal(p.c.runtime()[0]?.link, 'opening', 'an attempt that a pause overtook was taken as the link');
  finish({ up: false, detail: 'no route' });
  await flush();
  assert.equal(p.c.runtime()[0]?.link, 'failed');
  const retry = (p.c.runtime()[0]?.linkRetryAt ?? 0) - p.clock.now;
  assert.equal(retry, 5000, 'one failure was counted twice');
});

const liveRig = (dbFile: string, clock: { now: number }): { live: LiveEstate; watch: Watch; calls: string[]; run: (s: number) => Promise<void> } => {
  const fx = loadFixture(SAMPLE);
  const watch = new Watch(new ReplayTransport(fx)); const calls: string[] = []; const state = new Map<Site, 'up' | 'down'>();
  const links = {
    up: async (site: Site) => { calls.push(`up ${site}`); state.set(site, 'up'); return { site, state: 'up' as const, detail: 'up', ms: 1 }; },
    status: (site: Site) => ({ site, state: state.get(site) ?? ('down' as const), detail: '', ms: 0 }),
    down: (site: Site) => { calls.push(`down ${site}`); state.set(site, 'down'); },
    downAll: () => { calls.push('downAll'); state.clear(); },
  };
  const live = new LiveEstate({ source: { kind: 'live' }, dbFile, now: () => clock.now, transport: watch, runner: new ReplayBoxRunner(fx), links: links });
  const run = async (s: number): Promise<void> => { for (let i = 0; i < s * 4; i++) { inner(live).collector.tick(); await flush(); clock.now += 250; } };
  return { live, watch, calls, run };
};

test('audit: when the database cannot be written, reading stops: a read that cannot be logged is not made', async () => {
  // The store itself: a failed write is counted and reported, never thrown at the Guard.
  const s = new Store(':memory:', MIN_CAP_BYTES);
  const faults: string[] = [];
  s.onFault = (w) => { faults.push(w); };
  (s as unknown as { db: { exec: (sql: string) => void } }).db.exec('PRAGMA query_only = ON');
  s.write(entry()); s.link('aur', true, 1); s.metric('aur', 'x', 1); s.keepFills('aur', [{ id: 'a', ts: 1 }]);
  assert.equal(s.setSetting('paused', '1'), false);
  assert.equal(s.maintain().deleted, 0);
  assert.ok(faults.length >= 5 && faults.every((f) => /readonly/.test(f)));
  assert.ok(s.stats().faults >= 5 && s.stats().lastFault !== null);
  s.close();
  assert.deepEqual([s.access(), s.fills(), s.setting('x'), s.accessTotals(0), s.stats().rows], [[], [], null, [], {}], 'a closed store answers with nothing');
  // The live estate: the first failed write pauses collection, in the name of the Core.
  const clock = { now: Date.parse('2026-12-14T18:00:30Z') };
  const dir = mkdtempSync(join(tmpdir(), 'mmctl-fault-'));
  const a = liveRig(join(dir, 'control.db'), clock);
  await a.run(15);
  assert.equal(a.live.paused, false);
  (inner(a.live).store as unknown as { db: { exec: (sql: string) => void } }).db.exec('PRAGMA query_only = ON');
  const before = a.watch.urls.length;
  await a.run(60);
  const o = a.live.overview() as { paused: boolean; pausedBy: string; fault: string; pauseSaved: boolean; sites: { verdict: string }[] };
  assert.deepEqual([o.paused, o.pausedBy, o.pauseSaved], [true, 'the Core', false]);
  assert.match(o.fault, /database failed/);
  assert.ok(a.watch.urls.length - before <= 8, `${a.watch.urls.length - before} reads were sent after the database stopped taking the log`);
  assert.equal(a.calls.at(-1), 'downAll');
  assert.ok(o.sites.every((x) => x.verdict === 'paused'), 'a failing database was shown as a failing box');
  // A person's pause in that state does not throw; the page is told it could not be saved.
  a.live.setPaused(true, 'ohad');
  assert.equal((a.live.overview() as { pauseSaved: boolean }).pauseSaved, false);
  // A resume while the database still fails pauses again at the first read.
  a.live.setPaused(false, 'ohad');
  const again = a.watch.urls.length;
  await a.run(30);
  assert.equal(a.live.paused, true);
  assert.ok(a.watch.urls.length - again <= 8);
  a.live.stop();
});

test('audit: a database file that cannot be opened is put aside, and collection starts paused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mmctl-damaged-'));
  const dbFile = join(dir, 'control.db');
  writeFileSync(dbFile, 'this is not a database, it is a damaged file. '.repeat(200));
  const clock = { now: Date.parse('2026-12-14T18:00:30Z') };
  const a = liveRig(dbFile, clock);
  const o = a.live.overview() as { paused: boolean; pausedBy: string; fault: string };
  assert.deepEqual([o.paused, o.pausedBy], [true, 'the Core']);
  assert.match(o.fault, /put aside/);
  await a.run(30);
  assert.equal(a.watch.urls.length, 0);
  assert.equal(readdirSync(dir).filter((f) => f.startsWith('control.db.damaged-')).length, 1);
  // A person looks, resumes, and it works on the new file.
  a.live.setPaused(false, 'ohad');
  await a.run(15);
  assert.ok(a.watch.urls.length > 50);
  assert.equal((a.live.overview() as { fault: string | null; pauseSaved: boolean }).fault, null);
  assert.equal(statSync(dbFile).mode & 0o077, 0);
  a.live.stop();
  // A recording is private too: it holds what the boxes sent.
  const rec = join(dir, 'rec.json');
  saveFixture(rec, emptyFixture('test', new Date(clock.now).toISOString()));
  assert.equal(statSync(rec).mode & 0o077, 0);
});

test('audit: pause reaches the Guard and the box reader, and after stop nothing is read, opened or written', async () => {
  const clock = { now: Date.parse('2026-12-14T18:00:30Z') };
  const a = liveRig(join(mkdtempSync(join(tmpdir(), 'mmctl-stop-')), 'control.db'), clock);
  await a.run(10);
  const parts = a.live as unknown as { guard: Guard; box: BoxReader };
  a.live.setPaused(true, 'ohad');
  await assert.rejects(parts.guard.get({ site: 'aur', service: 'meridian', path: '/health' }), GuardRefusal);
  await assert.rejects(parts.box.read('aur', 'hostUptime'), BoxRefusal);
  a.live.setPaused(false, 'ohad');
  await a.run(10);
  // Rates a person sets reach the schedule, not only the database.
  a.live.setRates({ fast: 1000 });
  assert.equal((inner(a.live).collector as unknown as { tasks: (s: Site) => { id: string; baseMs: number }[] }).tasks('aur').find((t) => t.id === 'gateway')?.baseMs, 1000);
  assert.throws(() => a.live.setRates('fast'), ViewError);
  assert.throws(() => a.live.setRates({ fast: 'quick' }), ViewError);
  // Stop with answers still in flight.
  const sent = a.watch.urls.length;
  a.calls.length = 0;
  a.live.stop();
  assert.deepEqual(a.calls, ['downAll'], 'stop did not close the links');
  await a.run(30);
  assert.equal(a.watch.urls.length, sent, 'a read was sent after stop');
  assert.deepEqual(a.calls, ['downAll'], 'a link was opened after stop');
  await assert.rejects(parts.guard.get({ site: 'aur', service: 'meridian', path: '/health' }), GuardRefusal);
  // The views answer, with nothing from the closed database, instead of failing the page.
  assert.deepEqual((a.live.access({}) as { rows: unknown[] }).rows, []);
  assert.ok((a.live.overview() as { sites: unknown[] }).sites.length === 3);
  a.live.setPaused(false, 'late');
  await a.run(10);
  assert.equal(a.watch.urls.length, sent, 'a resume after stop took effect');
  assert.deepEqual(a.calls, ['downAll']);
});

test('audit: the fills cursor: an odd one is not taken, and a box without a cursor is asked rarely', async () => {
  for (const cursor of [Number.MAX_SAFE_INTEGER, MAX_CURSOR, -1, 1.5, '12', null]) assert.equal(readFills({ cursor, fills: [] }).cursor, null, String(cursor));
  assert.equal(readFills({ cursor: MAX_CURSOR - 1, fills: [] }).cursor, MAX_CURSOR - 1);
  assert.ok(decide({ site: 'aur', service: 'meridian', path: '/api/v1/fills/today', query: { since: String(MAX_CURSOR - 1), book: 'physical' } }, st()).ok, 'the largest cursor the reader takes is one the Guard sends');
  const fill = (i: number): Record<string, unknown> => ({ fill_id: `w${i}`, instrument_id: 5, qty: 1, side: 'BUY', price: 10, timestamp: new Date(Date.parse('2026-12-14T17:00:00Z') + i * 1000).toISOString(), seat_group: 'MM', ingest_seq: i });
  // One answer with an impossible cursor: the read goes on, from the cursor it had.
  const a = await sample(20);
  a.watch.instead.set('http://127.0.0.1:46180/api/v1/fills/today', () => ({ body: JSON.stringify({ cursor: Number.MAX_SAFE_INTEGER, snapshot: false, total: 61, fills: [] }) }));
  await a.run(30);
  const t = inner(a.live).collector.tasks('aur').find((x) => x.id === 'fills');
  assert.equal(t?.state, 'ok');
  assert.equal((a.live.access({ kind: 'refused' }) as { rows: unknown[] }).rows.length, 0);
  assert.equal(new URL(a.watch.urls.filter((u) => u.includes(':46180/') && u.includes('fills/today')).at(-1) as string).searchParams.get('since'), '1061');
  a.live.stop();
  // A Meridian with no cursor: cursor 0 and the whole session every time. Asked at the slow rate.
  const b = await sample(0);
  b.watch.instead.set('http://127.0.0.1:46180/api/v1/fills/today', () => ({ body: JSON.stringify({ session_date: '2026-12-14', cursor: 0, snapshot: true, total: 300, fills: Array.from({ length: 300 }, (_, i) => fill(i)) }) }));
  await b.run(300);
  const asked = b.watch.urls.filter((u) => u.includes(':46180/') && u.includes('fills/today'));
  assert.ok(asked.length >= 4 && asked.length <= 7, `the whole session was read ${asked.length} times in five minutes`);
  assert.ok(asked.every((u) => new URL(u).searchParams.get('since') === '0'));
  assert.equal((b.live.fills({ site: 'aur', limit: 500 }) as { rows: unknown[] }).rows.length, 300, 'the same fills were kept more than once');
  // The other site, which has a cursor, is still asked every few seconds.
  assert.ok(b.watch.urls.filter((u) => u.includes(':46280/') && u.includes('fills/today')).length > 40);
  b.live.stop();
});

test('audit: fills: filters reach old fills, a page loses none, and a seat\'s count is the day\'s', async () => {
  const { live, clock } = await sample(20);
  const store = inner(live).store;
  const t0 = clock.now - 3 * 3_600_000;
  const mk = (i: number, seat: string, ts: number): { id: string; ts: number; seat: string; strategy: string; instrumentId: number; side: string; qty: number; price: number; venue: null; seq: number } =>
    ({ id: `x${String(i).padStart(5, '0')}`, ts, seat, strategy: i % 2 ? 'odd' : 'even', instrumentId: 5, side: 'BUY', qty: 1, price: 10, venue: null, seq: i });
  // 100 old CRYPTO_CFE fills, then 1200 newer ROLL fills, eight to a millisecond.
  store.keepFills('ny5', [...Array.from({ length: 100 }, (_, i) => mk(i, 'CRYPTO_CFE', t0 + i)), ...Array.from({ length: 1200 }, (_, i) => mk(100 + i, 'ROLL', t0 + 1000 + Math.floor(i / 8)))]);
  store.keepFills('ny5', [mk(9999, 'ROLL', clock.now - 2 * 86_400_000)]); // two days old
  const old = live.fills({ site: 'ny5', seat: 'CRYPTO_CFE', limit: 500 }) as { rows: { seat: string }[]; more: boolean };
  assert.deepEqual([old.rows.length, old.more, old.rows.every((r) => r.seat === 'CRYPTO_CFE')], [100, false, true]);
  assert.equal((live.fills({ site: 'ny5', seat: 'ROLL', strategy: 'odd', limit: 500 }) as { rows: unknown[]; more: boolean }).more, true);
  // Page through everything, 200 at a time, by the last row's time and id.
  const seen = new Set<string>(); let before: { beforeTs?: number; beforeId?: string } = {}; let pages = 0;
  for (;;) {
    const p = live.fills({ site: 'ny5', limit: 200, ...before }) as { rows: { id: string; ts: number }[]; more: boolean };
    for (const r of p.rows) { assert.ok(!seen.has(r.id), `${r.id} came twice`); seen.add(r.id); }
    pages += 1;
    const last = p.rows.at(-1);
    if (!p.more || !last || pages > 20) break;
    before = { beforeTs: last.ts, beforeId: last.id };
  }
  assert.equal(seen.size, 1301, 'paging lost fills that share a millisecond');
  assert.throws(() => live.fills({ beforeId: 'x1' }), ViewError);
  assert.throws(() => live.fills({ beforeTs: 5, beforeId: "x' OR 1=1" }), ViewError);
  assert.deepEqual((live.fills({ site: 'ny5' }) as { strategies: string[] }).strategies, ['even', 'odd']);
  // The seat card counts the last day in the database, not the short list in memory.
  assert.deepEqual(store.fillsBySeat('ny5', clock.now - 86_400_000).map((r) => [r.seat, r.n]).sort(), [['CRYPTO_CFE', 100], ['ROLL', 1200]]);
  const seats = (live.seats() as { seats: { site: string; group: string; fills: number; lastFillAt: number }[] }).seats;
  const aurMm = seats.find((s) => s.site === 'aur' && s.group === 'MM');
  assert.equal(aurMm?.fills, (live.fills({ site: 'aur', seat: 'MM', limit: 500 }) as { rows: unknown[] }).rows.length);
  assert.ok((aurMm?.fills ?? 0) > 0 && (aurMm?.lastFillAt ?? 0) > 0);
  live.stop();
});

test('audit: free text from a box keeps no number, and a lot with no instrument keeps no price', () => {
  const lots = readUnhedged([
    { id: 1, traded_instrument_id: null, quoter_id: 'CL', price: 71.23, qty: 2, reason_text: 'cover of instrument_id=276 rejected at 71.23, retry 3' },
    { id: 2, traded_instrument_id: 5, price: 101.5, qty: 1, reason_text: 'no liquidity' },
  ]);
  assert.deepEqual([lots[0]?.price, lots[0]?.reason], [null, 'cover of instrument_id=# rejected at #, retry 3']);
  assert.deepEqual([lots[1]?.price, lots[1]?.reason], [101.5, 'no liquidity']);
  assert.ok(!JSON.stringify(lots[0]).includes('71'));
  assert.deepEqual(readHealthChecks('{"feed":"inst 276 px 71.23","db":"ok","sessions":21}'), { feed: 'inst # px #', db: 'ok', sessions: '21' });
  assert.equal(readDealerweb({ state: 'DOWN', last_error: 'reject 71.23 on 276' }).lastError, 'reject # on #');
  // Our own orders: sizes and count, no price. Side and other short words are cut to length.
  const w = readWorking({ rows: [{ instrument_id: 5, bid_price: 500.25, bid_qty: 2, ask_price: 500.5, ask_qty: 1, orders: 2 }] });
  assert.deepEqual(w.rows, [{ instrumentId: 5, bidQty: 2, askQty: 1, orders: 2, ageMs: null }]);
  const f = readFills({ fills: [{ fill_id: 'a', instrument_id: 5, qty: 1, side: 'BUY-AND-MUCH-MORE-TEXT', timestamp: '2026-12-14T17:00:00Z', strategy_tag: 'x'.repeat(99), venue: 'y'.repeat(99) }] }).fills[0];
  assert.deepEqual([f?.side.length, f?.strategy?.length, f?.venue?.length], [8, 40, 24]);
});

test('audit: upkeep works in slices, and over the cap the record of problems and the fills go last', () => {
  let now = 1_800_000_000_000;
  const s = new Store(':memory:', MIN_CAP_BYTES, () => now);
  // Ten days of single requests, one a minute, written long ago.
  for (let i = 0; i < 14_400; i++) s.write(entry({ ts: new Date(now + i * 60_000).toISOString() }));
  now += 20 * 86_400_000;
  const first = s.maintain();
  assert.equal(first.more, true, 'ten days of history went in one pass');
  assert.ok(first.deleted > 0 && first.deleted <= 1600, `${first.deleted} rows in one pass`);
  let passes = 1;
  while (s.maintain().more && passes < 2000) passes += 1;
  assert.ok(passes > 100 && passes < 400, `${passes} passes`);
  assert.equal(s.stats().rows['access_log'], 0);
  assert.equal(s.stats().rows['access_minute'], 14_400, 'per-minute counts are kept for thirty days');
  s.close();
  // Over the cap: plain rows go, refusals and fills stay while there is anything else to drop.
  now = 1_800_000_000_000;
  const c = new Store(':memory:', MIN_CAP_BYTES, () => now);
  const long = `/api/v1/${'x'.repeat(220)}`;
  c.keepFills('aur', Array.from({ length: 500 }, (_, i) => ({ id: `f${i}`, ts: now + i })));
  for (let i = 0; i < 500; i++) c.write(entry({ ts: new Date(now).toISOString(), decision: 'refused', code: 'never' }));
  for (let i = 0; i < 70_000; i++) { now += 10; c.write(entry({ ts: new Date(now).toISOString(), path: long })); }
  assert.ok(c.stats().bytes > MIN_CAP_BYTES);
  let rounds = 0;
  while (c.maintain().more && rounds < 50) rounds += 1;
  assert.ok(c.stats().bytes <= MIN_CAP_BYTES);
  assert.equal(c.access({ kind: 'refused', limit: 500 }).length, 500, 'refusals were dropped before plain rows');
  assert.equal(c.stats().rows['fill_cache'], 500, 'fills were dropped before plain rows');
  c.close();
});

test('audit 2: a seat\'s gateway follows the site gateway; a stale mark gives realised P&L only; a service reading says when it is old', async () => {
  const { live, watch, clock, run } = await sample(30);
  type S = { group: string; gateway: { open: boolean | null; siteDisabled: boolean; siteOpen: boolean | null } | null; pnl: { realised: number; unrealised: number; total: number } | null };
  const seats = (): S[] => ((live.overview() as { sites: { seats: S[] }[] }).sites[0]?.seats ?? []);
  assert.deepEqual(seats().find((s) => s.group === 'MM')?.gateway, { open: true, siteDisabled: false, siteOpen: true });
  // The site gateway closes: every seat is closed, whatever its own group says.
  watch.instead.set('http://127.0.0.1:46180/api/v1/gateway', () => ({ contentType: 'application/json', body: '{"open":false}' }));
  await run(15);
  assert.ok(seats().length >= 4 && seats().every((s) => s.gateway?.open === false && s.gateway.siteOpen === false));
  // A site with no gateway per seat answers "open" for every group: only the site gateway counts there.
  for (const g of ['MM', 'SP_SECTORS', 'CREDIT_FUTURES', 'ROLL', 'CRYPTO_CFE']) watch.instead.set(`http://127.0.0.1:46180/api/v1/gateway/group/${g}`, () => ({ contentType: 'application/json', body: JSON.stringify({ group: g, open: true, site_disabled: true }) }));
  await run(15);
  assert.ok(seats().every((s) => s.gateway?.open === false && s.gateway.siteDisabled));
  watch.instead.set('http://127.0.0.1:46180/api/v1/gateway', () => ({ contentType: 'application/json', body: '{"open":true}' }));
  await run(15);
  assert.ok(seats().every((s) => s.gateway?.open === true));
  // A row whose mark is stale: its open P&L was valued against a mark that is not current. Meridian leaves it out of its total, and so do the pages.
  const row = (id: number, more: Record<string, unknown>): Record<string, unknown> => ({ instrument_id: id, instrument_type: 'FUTURE', net_futures: 5, net_etf: 0, net_revcon: 0, net_revcon_stock: 0, avg_entry_price: 1, realised_pnl: 100, unrealised_pnl: 50, basis_pnl: 0, total_pnl: 150, timestamp: '2026-12-14T18:00:00Z', seat_group: 'MM', ...more });
  watch.instead.set('http://127.0.0.1:46180/api/v1/positions', () => ({ contentType: 'application/json', body: JSON.stringify([row(101, {}), row(102, { unrealised_pnl: -250_000, total_pnl: -249_900, mark_stale: true })]) }));
  await run(15);
  const p = live.positions('aur', 'physical') as { totals: { realised: number; unrealised: number; total: number }; staleMarks: number };
  assert.deepEqual([p.totals.realised, p.totals.unrealised, p.totals.total, p.staleMarks], [200, 50, 250, 1]);
  assert.deepEqual(seats().find((s) => s.group === 'MM')?.pnl, { realised: 200, unrealised: 50, basis: 0, total: 250 });
  const bySeat = (live.pnl() as { sites: { bySeat: { group: string; total: number }[] }[] }).sites[0]?.bySeat.find((s) => s.group === 'MM');
  assert.equal(bySeat?.total, 250);
  // Services: fresh now; an hour without a read later they say they are old.
  type H = { state: string; stale: boolean };
  const health = (): H[] => ((live.overview() as { sites: { health: H[] }[] }).sites[0]?.health ?? []);
  assert.ok(health().length >= 6 && health().every((h) => h.state === '200' && h.stale === false));
  clock.now += 3_600_000;
  assert.ok(health().every((h) => h.stale === true));
});

test('audit 4: a database read whose plan was refused is asked again, rarely; it is not stopped for good and not hammered', async () => {
  const clock = { now: 1_800_000_000_000 };
  const t = new Scripted();
  const store = new Store(':memory:', MIN_CAP_BYTES, () => clock.now);
  let plan: 'bad' | 'good' = 'bad';
  let asked = 0;
  const runner: DbRunner = { run: async () => { asked++; if (plan === 'bad') throw new DbRefusal('plan-reads-a-whole-table', true); return { columns: ['version_id'], rows: [['7']], more: false }; }, close: () => undefined };
  const db = new DbReader(runner, fixedCredentials({ aur: { db: 'a-password-of-the-test' } }), store, () => clock.now);
  const got: (string | null)[] = [];
  const c = new Collector({
    guard: new Guard({ transport: t, log: store, now: () => clock.now }), box: new BoxReader(new Runner(), store, () => clock.now), db, sites: ['aur'], now: () => clock.now,
    tasks: () => [http('h', 'health', '/health', { whenDown: true }), { kind: 'db', id: 'db:configVersions', tier: 'slow', name: 'configVersions', param: () => '0', done: (r, f) => { got.push(r ? 'rows' : f); } }],
  });
  const step = async (ms: number): Promise<void> => { clock.now += ms; c.tick(); await flush(); };
  await step(0);
  c.setStack('aur', true);
  for (let i = 0; i < 4 * 60 * 30; i++) await step(250); // half an hour of a refused plan
  assert.ok(asked >= 2 && asked <= 4, `the plan was asked for ${asked} times in half an hour`);
  assert.ok(got.every((x) => x === 'refused: plan-reads-a-whole-table'));
  assert.notEqual(c.tasks('aur').find((x) => x.id === 'db:configVersions')?.state, 'stopped');
  // A refused plan is a read that fails, and is counted as one: it is not "not asked" (that is a read the Guard would not send).
  assert.ok(['failing', 'backed off'].includes(c.tasks('aur').find((x) => x.id === 'db:configVersions')?.state ?? ''), c.tasks('aur').find((x) => x.id === 'db:configVersions')?.state);
  assert.ok(PLAN_HOLD_MS >= 300_000);
  // The table changed (an index, fewer rows): the read comes back by itself.
  plan = 'good';
  for (let i = 0; i < 4 * 60 * 11; i++) await step(250);
  assert.equal(got.at(-1), 'rows');
  c.stop();
});

test('what the live audit of 2026-12-15 found: a lot with instrument 0 keeps no price, a never-ticked instrument has no tick time, old lots are a backlog', () => {
  // Meridian writes instrument 0 on a venue fill it could not match: which instrument it was is not told, so its price is not kept (L5, C6).
  const lots = readUnhedged([
    { id: 1, opened_at: '2026-08-25T15:35:48Z', traded_instrument_id: 0, quoter_id: 'RSGU6', qty: 2, price: 71.25, status: 'OPEN', reason_code: 'UNMATCHED_VENUE_FILL', session_date: '2026-08-25T00:00:00Z' },
    { id: 2, opened_at: '2026-12-15T15:00:00Z', traded_instrument_id: 7, quoter_id: 'SX01Z6', qty: 1, price: 512.5, status: 'OPEN' },
  ]);
  assert.equal(lots[0]?.price, null);
  assert.equal(lots[0]?.instrumentId, null);
  assert.equal(lots[0]?.reasonCode, 'UNMATCHED_VENUE_FILL');
  assert.equal(lots[0]?.sessionDate, Date.parse('2026-08-25T00:00:00Z'));
  assert.equal(lots[1]?.price, 512.5);
  // -1 is Meridian's "never ticked": an age of nothing, so the feed-stale rule takes the instrument as late.
  const q = readInstruments({ quotes: [{ instrument_id: 5, symbol: 'ESZ6', is_stale: true, real_tick_age_ms: -1 }, { instrument_id: 6, symbol: 'NQZ6', is_stale: false, real_tick_age_ms: 120 }] });
  assert.equal(q[0]?.tickAgeMs, null);
  assert.equal(q[1]?.tickAgeMs, 120);
  // The Watcher is told of the lots of the last day; the older ones are counted beside them.
  const readAt = Date.parse('2026-12-15T18:00:00Z');
  const f = unhedgedFact(lots, readAt);
  assert.deepEqual(f, { count: 1, readAt, backlog: 1, oldestAt: Date.parse('2026-12-15T15:00:00Z') });
  assert.deepEqual(unhedgedFact([lots[0]], readAt), { count: 0, readAt, backlog: 1, oldestAt: null });
  assert.equal(unhedgedFact([{ ...lots[0], openedAt: null }], readAt).count, 1, 'a lot with no time is taken as new');
  assert.equal(unhedgedFact([{ ...lots[1], openedAt: readAt - LOT_RECENT_MS - 1 }], readAt).count, 0);
});

// ------------------------------------------------------------------ the audit of 2026-12-16

test('audit 2026-12-16: a hold is not a rate: a new rate does not send a held read; a refusal is neither a failure nor a good answer', async () => {
  // A read held for ten minutes (an error of Sentinel, L4): a person changes the tier's rate a minute later.
  const r = rig(() => [http('held', 'slow', '/api/v1/gateway', { atLeastMs: () => 600_000 })]);
  r.c.setStack('aur', true);
  await r.step(1000); await r.step(1000);
  const first = r.t.urls.length;
  assert.equal(first, 1);
  await r.step(70_000);
  r.c.setRates({ ...DEFAULT_RATES, slow: 30_000 });
  for (let i = 0; i < 60; i++) await r.step(5000);
  assert.equal(r.t.urls.length, first, 'a changed rate sent a read that was held');
  for (let i = 0; i < 60; i++) await r.step(5000);
  assert.equal(r.t.urls.length, first + 1, 'the hold never ended');
  // Two failures, a refusal for want of the login, two failures: that is four strikes in a row, not two and two.
  const p = rig(() => [http('x', 'fast', '/api/v1/guardian/sessions')]);
  p.c.setStack('aur', true);
  for (let i = 0; i < 30; i++) await p.step(2000);
  const task = p.c.tasks('aur')[0];
  assert.ok(task);
  assert.notEqual(task.state, 'ok', 'a read that was refused every time is shown as answered');
  assert.equal(p.t.urls.length, 0);
});

test('audit 2026-12-16: a link that comes up and falls again within a minute keeps its growing waits', async () => {
  const opened: number[] = []; let alive = true;
  const r = rig(() => [http('h', 'health', '/health', { whenDown: true })], { link: { open: async () => { opened.push(r.clock.now); alive = true; return { up: true, detail: 'up' }; }, alive: () => alive } });
  // Up, then gone two seconds later, again and again: a box that takes the forward and drops it.
  for (let i = 0; i < 300; i++) { await r.step(1000); if (r.c.runtime()[0]?.link === 'up' && i % 2 === 0) alive = false; }
  const gaps = opened.slice(1).map((t, i) => t - (opened[i] as number));
  assert.ok(opened.length >= 4 && opened.length <= 12, `the link was opened ${opened.length} times in five minutes`);
  assert.ok(Math.max(...gaps) >= 60_000, `the waits did not grow: ${gaps.join(', ')}`);
});
