/**
 * The time scrubber of iteration 5: what the views said is written down as changes, and a moment is
 * shown again from what was written, never from the model of now.
 *
 * The live estate runs against the invented sample with the test's own clock. The sample holds, on
 * purpose, what must never be shown (a marker price, a crude instrument, account names, a host name):
 * none of it may be in a row of the history or in a view that is shown again.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { apply, compact, diff, expand, isOps, type Json, type Op } from '../src/collect/history.js';
import { LiveEstate, SNAP_EVERY_MS, ViewError } from '../src/collect/live.js';
import { readEngine } from '../src/collect/model.js';
import { REPLAY_TOKEN, ReplayBoxRunner, ReplayTransport, loadFixture } from '../src/fixtures/fixture.js';
import { SITES, type Site } from '../src/sites.js';
import { MIN_CAP_BYTES, RETENTION, SNAPSHOT_KEY_MS, Store } from '../src/store/db.js';

const SAMPLE = join(process.cwd(), 'fixtures', 'live-sample.json');
const T0 = Date.parse('2026-12-14T18:00:30Z');
const flush = async (): Promise<void> => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
type J = Record<string, unknown>;
const obj = (v: unknown): J => v as J;
const NEVER_SHOWN = ['987.65', '71.23', 'CLF7', 'ACC-SAMPLE', 'sample-ledger-host', REPLAY_TOKEN, 'replay-stand-in', 'Bearer '];

interface Inner { collector: { tick: () => void }; store: Store; model: Record<Site, { recentFills: unknown[]; working: { at: number | null } }> }
const inner = (l: LiveEstate): Inner => l as unknown as Inner;
interface Rig { live: LiveEstate; clock: { now: number }; run: (s: number, snap?: boolean) => Promise<void> }
/** The sample, read for `seconds`, with the views written down every ten seconds as the Core does. */
async function rig(seconds = 60): Promise<Rig> {
  const clock = { now: T0 };
  const fx = loadFixture(SAMPLE);
  const live = new LiveEstate({ source: { kind: 'replay', file: SAMPLE }, now: () => clock.now, transport: new ReplayTransport(fx), runner: new ReplayBoxRunner(fx) });
  const run = async (s: number, snap = true): Promise<void> => {
    for (let i = 0; i < s * 4; i++) {
      if (i % 20 === 0) { live.loginTick(); await flush(); }
      inner(live).collector.tick(); await flush();
      clock.now += 250;
      if (snap && (clock.now - T0) % SNAP_EVERY_MS === 0) live.snapshot();
    }
  };
  await run(seconds);
  return { live, clock, run };
}
/** Every stamp in a view. */
function stamps(v: unknown, out: { at: number | null; stale: boolean }[] = []): { at: number | null; stale: boolean }[] {
  if (Array.isArray(v)) for (const x of v) stamps(x, out);
  else if (typeof v === 'object' && v !== null) {
    const k = Object.keys(v);
    if (k.length === 2 && 'at' in v && 'stale' in v) out.push(v as { at: number | null; stale: boolean });
    else for (const x of Object.values(v)) stamps(x, out);
  }
  return out;
}
const DROP = new Set(['series', 'latency', 'linkSeries', 'tasks', 'pulses', 'display', 'replay']);

// ------------------------------------------------------------------ the functions

test('a view is kept small: an on-time stamp becomes a mark, an old one keeps its time, clocks are not kept', () => {
  const kept = compact({ now: 5, a: { stamp: { at: 100, stale: false }, old: { at: 40, stale: true }, never: { at: null, stale: true } }, link: { rttMs: 3, retryInS: 9 }, series: [1, 2], n: Number.NaN, u: undefined, f: () => 1 }, new Set(['series']));
  assert.deepEqual(kept, { now: null, a: { stamp: { '~': 1 }, old: { at: 40, stale: true }, never: { at: null, stale: true } }, link: { rttMs: 3, retryInS: null }, n: null, f: null });
  // Shown again: the mark gets the time the application last looked, and is on time only if it was looking then.
  assert.deepEqual(obj(obj(expand(kept, 777, true))['a'])['stamp'], { at: 777, stale: false });
  assert.deepEqual(obj(obj(expand(kept, 777, false))['a'])['stamp'], { at: 777, stale: true });
  assert.deepEqual(obj(obj(expand(kept, 777, true))['a'])['old'], { at: 40, stale: true });
  // A view cannot plant a mark of its own: a key with the mark's name is not kept.
  assert.deepEqual(compact({ x: { '~': 1 } }), { x: {} });
  // The time of an on-time reading that stands beside a flag (a service's health) is a mark too: it would be a change at every look.
  const h = compact({ health: [{ service: 'a', state: '200', at: 500, stale: false, ms: 3 }, { service: 'b', state: '200', at: 90, stale: true, ms: null }, { service: 'c', at: null, stale: false }] });
  assert.deepEqual(h, { health: [{ service: 'a', state: '200', at: { '~': 2 }, stale: false, ms: 3 }, { service: 'b', state: '200', at: 90, stale: true, ms: null }, { service: 'c', at: null, stale: false }] });
  assert.deepEqual(expand(h, 777, true), { health: [{ service: 'a', state: '200', at: 777, stale: false, ms: 3 }, { service: 'b', state: '200', at: 90, stale: true, ms: null }, { service: 'c', at: null, stale: false }] });
  assert.deepEqual((obj(expand(h, 777, false))['health'] as J[])[0], { service: 'a', state: '200', at: 777, stale: true, ms: 3 });
  // Lists of another length are replaced whole: nothing of the longer one is lost or left over.
  for (const [a, b] of [[{ l: [1, 2] }, { l: [1, 2, 3] }], [{ l: [1, 2, 3] }, { l: [1] }], [{ l: [{ a: 1 }] }, { l: [{ a: 1 }, { a: 2 }] }], [[1], [1, 2]]] as [Json, Json][]) assert.deepEqual(apply(a, diff(a, b)), b);
  // A key a change may not go through never enters a copy: a box cannot name a check so that its site is lost to the history.
  const odd = compact(JSON.parse('{"checks":{"constructor":"ok","prototype":1,"fine":2}}'));
  assert.deepEqual(odd, { checks: { fine: 2 } });
  assert.ok(isOps(diff({ checks: {} }, odd)));
});

test('the changes between two copies, applied to the first, give the second: for any two values', () => {
  let seed = 7;
  const rnd = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const value = (depth: number): Json => {
    const kind = rnd(depth > 3 ? 4 : 7);
    if (kind === 0) return null; if (kind === 1) return rnd(5); if (kind === 2) return ['a', 'b', 'c'][rnd(3)] as string; if (kind === 3) return rnd(2) === 0;
    if (kind === 4) return Array.from({ length: rnd(4) }, () => value(depth + 1));
    const o: { [k: string]: Json } = {};
    for (let i = rnd(5); i > 0; i--) o[['p', 'q', 'r', 's', 't', 'u'][rnd(6)] as string] = value(depth + 1);
    return o;
  };
  for (let i = 0; i < 600; i++) {
    const a = value(0); const b = value(0);
    const before = JSON.stringify(a);
    const ops = diff(a, b);
    assert.deepEqual(apply(a, ops), b, `case ${i}`);
    assert.equal(JSON.stringify(a), before, 'the first copy was changed');
    assert.ok(isOps(JSON.parse(JSON.stringify(ops))), 'the changes do not survive being written and read');
    if (JSON.stringify(a) === JSON.stringify(b)) assert.equal(ops.length, 0);
  }
  // One number among many is one small change, not the whole list again.
  const rowsA = Array.from({ length: 200 }, (_, i) => ({ id: i, total: i * 2 }));
  const rowsB = rowsA.map((r) => (r.id === 77 ? { ...r, total: -5 } : r));
  assert.deepEqual(diff({ rows: rowsA }, { rows: rowsB }), [[['rows', 77, 'total'], -5]]);
});

test('a row of changes that is not one is refused, and a change that does not fit throws: a moment is never shown wrong', () => {
  for (const bad of [null, {}, [[]], [['a', 1]], [[['__proto__', 'x'], 1]], [[['constructor'], 1]], [[['a', -1], 1]], [[['a', 1.5], 1]], [[['a'], 1, 2]], 'x']) assert.equal(isOps(bad), false, JSON.stringify(bad));
  assert.ok(isOps([[['a', 0, 'b'], 1], [['c']]]));
  assert.throws(() => apply({ a: 1 }, [[['a', 'b'], 2]] as Op[]), /does not fit/);
  assert.throws(() => apply({ a: [1] }, [[['a', 3], 2]] as Op[]), /does not fit/);
  assert.throws(() => apply({ a: {} }, [[['a', '__proto__'], { polluted: true }]] as Op[]), /does not fit/);
  assert.equal(({} as J)['polluted'], undefined);
});

// ------------------------------------------------------------------ the table

test('the store gives back a whole copy and the changes after it, keeps seven days, and gives the history up first when it is full', () => {
  let now = T0;
  const store = new Store(':memory:', MIN_CAP_BYTES, () => now);
  assert.deepEqual(store.snapAt('v', now), []);
  store.snapKeep('v', now, true, '{"a":1}');
  store.snapKeep('v', now + 10_000, false, '[[["a"],2]]');
  store.snapKeep('v', now + 20_000, true, '{"a":3}');
  store.snapKeep('v', now + 30_000, false, '[[["a"],4]]');
  store.snapKeep('other', now + 5000, true, '{}');
  assert.deepEqual(store.snapAt('v', now + 15_000).map((r) => [r.ts - now, r.whole]), [[0, true], [10_000, false]]);
  assert.deepEqual(store.snapAt('v', now + 30_000).map((r) => [r.ts - now, r.whole]), [[20_000, true], [30_000, false]]);
  assert.deepEqual(store.snapAt('v', now - 1), [], 'a moment before the first copy');
  store.snapBeat(now, now + 30_000);
  store.snapBeat(now, now + 40_000);
  assert.deepEqual(store.snapRuns(0), [{ from: now, to: now + 40_000 }]);
  // Changes with no whole copy before them cannot be shown.
  store.snapKeep('orphan', now, false, '[[["a"],2]]');
  assert.deepEqual(store.snapAt('orphan', now + 1), []);
  // Retention: after seven days and the life of a whole copy, the rows are gone.
  now += RETENTION.snapshotMs + SNAPSHOT_KEY_MS + 60_000;
  for (let i = 0; i < 80 && store.maintain().more; i++) { /* upkeep works in slices */ }
  assert.equal(store.stats().rows['snapshot'], 0);
  assert.deepEqual(store.snapRuns(0), []);
  // Over the cap: the history goes before the record of what was read.
  const big = JSON.stringify({ pad: 'x'.repeat(60_000) });
  for (let i = 0; i < 400; i++) store.snapKeep('v', now + i * 10_000, true, big);
  store.write({ ts: now, site: 'aur', service: 'meridian', path: '/health', decision: 'refused', code: 'paused' } as never);
  const before = store.stats().rows['snapshot'] ?? 0;
  for (let i = 0; i < 40 && store.maintain().more; i++) { /* slices */ }
  const after = store.stats();
  assert.ok((after.rows['snapshot'] ?? 0) < before, 'no history was given up');
  assert.ok(after.bytes <= MIN_CAP_BYTES, `still ${after.bytes} bytes`);
  assert.equal(after.rows['access_log'], 1, 'the access log was cut before the history');
  store.close();
});

// ------------------------------------------------------------------ the live estate

test('a moment is shown again as it was, from what was written down, while the model has moved on', async () => {
  const { live, clock, run } = await rig(60);
  const t1 = clock.now;
  const then = { overview: live.overview(), seats: live.seats(), pnl: live.pnl(), positions: live.positions('aur', 'physical'), books: live.books('aur'), reference: live.reference('aur'), site: live.siteDetail('aur'), rolls: live.rolls('aur'), volbot: live.volbot('aur'), hunters: live.hunters('aur') };
  // The estate changes: collection is paused by a person, and time passes.
  await run(20);
  live.setPaused(true, 'tester');
  await run(40);
  const t2 = clock.now;
  assert.equal(obj(live.overview())['paused'], true);
  const q = { site: 'aur' };
  for (const [name, was] of Object.entries(then)) {
    const again = live.replay(name, q, t1);
    assert.equal(again['now'], t1, name);
    assert.deepEqual(obj(again['replay']), { at: t1, covered: true, lookedAt: t1, keptAt: obj(again['replay'])['keptAt'] }, name);
    assert.ok((obj(again['replay'])['keptAt'] as number) <= t1, name);
    // The same view, but for what a copy never keeps: the exact second of an on-time reading, clocks, charts.
    const strip = (v: unknown): Json => { const c = compact(v, DROP) as { [k: string]: Json }; if (name === 'hunters') (c['hunts'] as { [k: string]: Json })['rows'] = []; return c; };
    assert.deepEqual(strip(again), strip(was), `${name} at the moment is not what it was`);
    for (const st of stamps(again)) assert.ok(st.at === null || st.at <= t1, `${name} carries a time after the moment`);
  }
  // At the first moment collection was running; at the second it was paused. The answer for then does not say what is so now.
  assert.equal(live.replay('overview', {}, t1)['paused'], false);
  assert.equal(live.replay('overview', {}, t2)['paused'], true);
  assert.equal(live.replay('overview', {}, t2)['pausedBy'], 'tester');
  // A moment between two looks is the look before it.
  assert.equal(obj(live.replay('seats', {}, t1 + 3000)['replay'])['keptAt'], obj(live.replay('seats', {}, t1)['replay'])['keptAt']);
  live.stop();
});

test('a seat book at a moment is the desk at that moment, filtered: rows and totals agree', async () => {
  const { live, clock } = await rig(60);
  const whole = live.replay('positions', { site: 'aur' }, clock.now);
  const seat = live.replay('positions', { site: 'aur', book: 'MM' }, clock.now);
  const mine = (whole['rows'] as J[]).filter((r) => r['seat'] === 'MM');
  assert.ok(mine.length > 0 && mine.length < (whole['rows'] as J[]).length, 'the sample has no MM positions beside others');
  assert.deepEqual(seat['rows'], mine);
  assert.equal(seat['book'], 'MM');
  assert.equal(Math.round(obj(seat['totals'])['total'] as number), Math.round(mine.reduce((a, r) => a + (r['total'] as number), 0)));
  assert.throws(() => live.replay('positions', { site: 'aur', book: 'EVERYTHING' }, clock.now), ViewError);
  assert.throws(() => live.replay('positions', { site: 'mars' }, clock.now), ViewError);
  assert.throws(() => live.replay('settings', {}, clock.now), /no history/);
  live.stop();
});

test('where the application was not looking, no state of the estate is shown: between two runs, and inside one', async () => {
  const { live, clock, run } = await rig(40);
  const lastLook = clock.now;
  // The Core is off (or frozen, or its writes failed) for an hour: the clock moves, nothing is read and nothing is written down.
  clock.now += 3_600_000;
  const gap = lastLook + 1_800_000;
  const refused = (at: number): void => { for (const [name, q] of [['overview', {}], ['seats', {}], ['pnl', {}], ['site', { site: 'aur' }], ['positions', { site: 'aur' }], ['books', { site: 'aur' }]] as const) assert.throws(() => live.replay(name, q, at), /not looking at that moment/, name); };
  refused(gap);
  // A look counts for one and a half paces after it, and no longer.
  assert.equal(obj(live.replay('overview', {}, lastLook + 1.5 * SNAP_EVERY_MS)['replay'])['covered'], true);
  refused(lastLook + 1.5 * SNAP_EVERY_MS + 1);
  // The lists are records with times of their own: they are shown up to the moment, and say that nobody was looking then.
  assert.deepEqual(obj(live.replay('access', {}, gap)['replay']), { at: gap, covered: false, lookedAt: lastLook, keptAt: null });
  // The same process looks again. The hour stays a gap: it is not joined to the looks after it.
  await run(20);
  assert.equal(obj(live.replay('overview', {}, clock.now)['replay'])['covered'], true);
  refused(gap);
  refused(clock.now - 20_000 - 60_000);
  const h = live.history();
  const runs = h['runs'] as { from: number; to: number }[];
  assert.equal(runs.length, 2);
  assert.ok((runs[0] as { to: number }).to <= lastLook && (runs[1] as { from: number }).from > gap);
  assert.equal(h['every'], SNAP_EVERY_MS);
  const heat = live.heat('aur', gap, 10);
  assert.ok((heat['read'] as boolean[]).every((b) => !b), 'the heat-map shows sizes for a stretch nobody was looking in');
  // The new stretch began with whole copies: it does not rest on the changes of the one before.
  const db = (inner(live).store as unknown as { db: { prepare: (sql: string) => { all: (...a: unknown[]) => { view: string; whole: number }[] } } }).db;
  const first = db.prepare('SELECT view, whole FROM snapshot WHERE ts = (SELECT min(ts) FROM snapshot WHERE ts > ?)').all(gap);
  assert.ok(first.length >= 10 && first.every((r) => r.whole === 1));
  live.stop();
});

test('a look that could not be written is a look that did not happen; a row that cannot be read hides its moment and no other', async () => {
  const { live, clock, run } = await rig(40);
  const good = clock.now;
  const store = inner(live).store as unknown as { snapKeep: (...a: unknown[]) => boolean; db: { prepare: (sql: string) => { run: (...a: unknown[]) => unknown; get: (...a: unknown[]) => unknown } } };
  // The database refuses the history for a minute.
  const keep = store.snapKeep.bind(store);
  store.snapKeep = () => false;
  await run(60);
  const dark = clock.now - 20_000;
  store.snapKeep = keep;
  await run(30);
  assert.throws(() => live.replay('overview', {}, dark), /not looking at that moment/);
  assert.equal(obj(live.replay('overview', {}, good)['replay'])['covered'], true);
  assert.equal(obj(live.replay('overview', {}, clock.now)['replay'])['covered'], true);
  assert.equal((live.history()['runs'] as unknown[]).length, 2);
  // One row of changes is damaged on the disk.
  // Something of the site's view changes: the box read of the engine's processes (asked every two minutes) is forgotten.
  (inner(live).model.aur as unknown as { engineProcs: { value: unknown } }).engineProcs.value = null;
  await run(20);
  const row = db1(store).prepare("SELECT ts FROM snapshot WHERE view = 'site:aur' AND whole = 0 ORDER BY ts DESC LIMIT 1").get() as { ts: number } | undefined;
  assert.ok(row, 'the sample wrote no change to damage');
  db1(store).prepare("UPDATE snapshot SET json = '[[[\"__proto__\",\"x\"],1]]' WHERE view = 'site:aur' AND ts = ?").run(row.ts);
  // A new Core over the same rows would rebuild from them; this one is asked for a moment it has not rebuilt yet.
  assert.throws(() => live.replay('site', { site: 'aur' }, row.ts + 1), /nothing is kept for that moment/);
  assert.equal(obj(live.replay('site', { site: 'ny51' }, row.ts + 1)['replay'])['covered'], true);
  assert.equal(({} as Record<string, unknown>)['x'], undefined);
  live.stop();
});
function db1(store: unknown): { prepare: (sql: string) => { run: (...a: unknown[]) => unknown; get: (...a: unknown[]) => unknown } } { return (store as { db: { prepare: (sql: string) => { run: (...a: unknown[]) => unknown; get: (...a: unknown[]) => unknown } } }).db; }

test('a view that keeps changing is written whole again after 400 rows of changes, and every moment across that is shown as it was', async () => {
  const clock = { now: T0 };
  const fx = loadFixture(SAMPLE);
  const live = new LiveEstate({ source: { kind: 'replay', file: SAMPLE }, now: () => clock.now, transport: new ReplayTransport(fx), runner: new ReplayBoxRunner(fx) });
  inner(live).collector.tick(); await flush();
  const said = new Map<number, string>();
  const strip = (v: unknown): string => JSON.stringify(v, (k, x: unknown) => (DROP.has(k) || k === 'now' || k === 'retryInS' ? undefined : x));
  for (let i = 0; i < 430; i++) {
    clock.now += SNAP_EVERY_MS;
    live.setDisplay({ motion: i % 2 === 0, fps: 30, density: 'normal' });
    // Something of the view changes at every look: who paused, which the overview says.
    live.setPaused(true, `p${i}`);
    live.snapshot();
    if (i % 37 === 0 || i > 395) said.set(clock.now, strip(live.overview()));
  }
  const db = db1(inner(live).store) as unknown as { prepare: (sql: string) => { all: () => { whole: number; n: number }[] } };
  const rows = db.prepare("SELECT whole, count(*) AS n FROM snapshot WHERE view = 'overview' GROUP BY whole ORDER BY whole").all();
  assert.deepEqual(rows.map((r) => [r.whole, r.n]), [[0, 428], [1, 2]]);
  for (const [at, text] of said) assert.equal(strip(live.replay('overview', {}, at)), text, `the moment ${(at - T0) / 1000} s`);
  live.stop();
});

test('a clock that is behind rows already written writes nothing until it has passed them', async () => {
  const { live, clock, run } = await rig(30);
  const db = db1(inner(live).store) as unknown as { prepare: (sql: string) => { get: () => { n: number } } };
  const count = (): number => db.prepare('SELECT count(*) AS n FROM snapshot').get().n;
  const before = count(); const top = clock.now;
  clock.now -= 600_000;
  inner(live).model.aur.working.at = null;
  await run(20);
  assert.equal(count(), before, 'a row was written before rows that are already there');
  clock.now = top + 60_000;
  await run(10);
  assert.ok(count() > before);
  live.stop();
});

test('a moment that is not kept is refused: the future, more than seven days back, or not a time', async () => {
  const { live, clock } = await rig(20);
  for (const at of [clock.now + 60_000, clock.now - RETENTION.snapshotMs - 1, 1.5, Number.NaN, '5', null, undefined, -1]) assert.throws(() => live.replay('overview', {}, at), ViewError, String(at));
  // Inside the seven days but before anything was written down: said so, not an empty estate.
  assert.throws(() => live.replay('overview', {}, T0 - 3_600_000), /nothing is kept/);
  // A clock that went back writes nothing: a row with an earlier time would be applied in the wrong place.
  const rowsBefore = inner(live).store.stats().rows['snapshot'];
  clock.now -= 30_000;
  live.snapshot();
  assert.equal(inner(live).store.stats().rows['snapshot'], rowsBefore);
  live.stop();
});

test('the history holds no market price, no crude, no account name, no host name and no secret', async () => {
  const { live, clock, run } = await rig(60);
  live.setPaused(true, 'tester'); await run(15); live.setPaused(false, 'tester'); await run(25);
  const db = (inner(live).store as unknown as { db: { prepare: (sql: string) => { all: () => { view: string; json: string }[] } } }).db;
  const rows = db.prepare('SELECT view, json FROM snapshot').all();
  assert.ok(rows.length > 40, `only ${rows.length} rows were written`);
  assert.ok(new Set(rows.map((r) => r.view)).size >= 3 + SITES.length * 8);
  for (const r of rows) for (const word of NEVER_SHOWN) assert.ok(!r.json.includes(word), `${r.view} holds ${word}`);
  for (const r of rows) assert.ok(!/"(bid|ask|mid|mark|last)(Price|Px)?":\s*\d/.test(r.json), `${r.view} holds a market price field`);
  for (const name of ['overview', 'seats', 'pnl', 'site', 'positions', 'books', 'hunters', 'rolls', 'volbot', 'reference', 'fills', 'timeline', 'access']) {
    const text = JSON.stringify(live.replay(name, { site: 'aur' }, clock.now - 20_000));
    for (const word of NEVER_SHOWN) assert.ok(!text.includes(word), `${name} shown again holds ${word}`);
  }
  for (const word of NEVER_SHOWN) assert.ok(!JSON.stringify(live.heat('aur')).includes(word));
  live.stop();
});

test('a still estate costs almost nothing: changes are small, and a whole copy is written again only when due', async () => {
  const { live, clock, run } = await rig(120);
  const db = (inner(live).store as unknown as { db: { prepare: (sql: string) => { all: () => { view: string; whole: number; n: number; bytes: number }[] } } }).db;
  const by = (): { view: string; whole: number; n: number; bytes: number }[] => db.prepare('SELECT view, whole, count(*) AS n, sum(length(json)) AS bytes FROM snapshot GROUP BY view, whole').all();
  const first = by();
  // One whole copy of each view, the first time.
  for (const r of first.filter((x) => x.whole === 1)) assert.equal(r.n, 1, r.view);
  // The sample does not change: over two minutes the changes of all views together stay far under one whole copy of them.
  const whole = first.filter((x) => x.whole === 1).reduce((a, x) => a + x.bytes, 0);
  const changes = first.filter((x) => x.whole === 0).reduce((a, x) => a + x.bytes, 0);
  assert.ok(changes < whole / 4, `changes ${changes} bytes against ${whole} for the copies`);
  // A look at which a view says what it said before writes no row for it.
  assert.equal((db.prepare("SELECT view, whole, count(*) AS n, 0 AS bytes FROM snapshot WHERE json = '[]' GROUP BY view, whole").all()).length, 0);
  // What the scrubber offers begins where the history begins, not seven days back.
  assert.equal(live.history()['from'], T0 + SNAP_EVERY_MS);
  assert.equal(live.history()['keptMs'], RETENTION.snapshotMs);
  // After the life of a whole copy, the next look writes each view whole again.
  clock.now += SNAPSHOT_KEY_MS;
  await run(10);
  for (const r of by().filter((x) => x.whole === 1)) assert.equal(r.n, 2, r.view);
  live.stop();
});

test('the quote heat-map is the desk\'s own resting size over time: a gap is a gap, an instrument that rests nothing is a zero', async () => {
  const { live, clock, run } = await rig(90);
  let h = live.heat('aur', undefined, 5);
  assert.equal((h['columns'] as number[]).length, 10);
  assert.equal(h['stepMs'], 30_000);
  const read = h['read'] as boolean[];
  // Only the last 90 seconds were watched: the columns before are not read, and say so in every row.
  assert.deepEqual(read.slice(0, 6), [false, false, false, false, false, false]);
  assert.ok(read[9]);
  const rows = h['rows'] as { symbol: string; seat: string | null; max: number; sizes: (number | null)[] }[];
  assert.ok(rows.length > 3, 'the sample rests orders on several instruments');
  for (const r of rows) { assert.equal(r.sizes.length, 10); r.sizes.forEach((v, i) => { assert.equal(v === null, !read[i], `${r.symbol} column ${i}`); }); assert.ok(r.max > 0); }
  assert.equal(h['replay'], undefined);
  // The orders are no longer read (collection paused): from then on the columns are gaps, not zeros and not the last sizes.
  live.setPaused(true, 'tester');
  await run(120);
  h = live.heat('aur', undefined, 5);
  assert.deepEqual((h['read'] as boolean[]).slice(-3), [false, false, false]);
  for (const r of h['rows'] as { sizes: (number | null)[] }[]) assert.deepEqual(r.sizes.slice(-3), [null, null, null]);
  // More instruments rest orders than are written down: one that is not in the list is then not known to rest nothing.
  {
    const st = inner(live).store as unknown as { db: { prepare: (sql: string) => { run: (...a: unknown[]) => unknown; get: (...a: unknown[]) => unknown } } };
    const first = st.db.prepare("SELECT ts, json FROM snapshot WHERE view = 'resting:aur' AND whole = 1 ORDER BY ts LIMIT 1").get() as { ts: number; json: string };
    const copy = JSON.parse(first.json) as { rows: { id: number }[]; leftOut: number };
    assert.equal(copy.leftOut, 0);
    const gone = (copy.rows.pop() as { id: number }).id;
    st.db.prepare("UPDATE snapshot SET json = ? WHERE view = 'resting:aur' AND ts = ?").run(JSON.stringify({ ...copy, leftOut: 1 }), first.ts);
    // From one minute on the list is whole again.
    const whole = JSON.parse(first.json) as { rows: unknown[] };
    st.db.prepare("INSERT OR REPLACE INTO snapshot (view, ts, whole, json) VALUES ('resting:aur', ?, 0, ?)").run(T0 + 60_000, JSON.stringify([[['rows'], whole.rows], [['leftOut'], 0]]));
    const cutHeat = live.heat('aur', T0 + 90_000, 5);
    const cutRead = cutHeat['read'] as boolean[];
    const row = (cutHeat['rows'] as { id: number; sizes: (number | null)[] }[]).find((r) => r.id === gone);
    assert.ok(row, 'the instrument is in the picture once the list is whole');
    const early = (cutHeat['columns'] as number[]).map((c, i) => (c < T0 + 60_000 && cutRead[i] ? i : -1)).filter((i) => i >= 0);
    assert.ok(early.length > 0);
    for (const i of early) assert.equal(row.sizes[i], null, 'an instrument that was cut from the list is shown as resting nothing');
    assert.ok((row.sizes[9] ?? 0) > 0);
    st.db.prepare("DELETE FROM snapshot WHERE view = 'resting:aur' AND ts = ? AND whole = 0").run(T0 + 60_000);
    st.db.prepare("UPDATE snapshot SET json = ? WHERE view = 'resting:aur' AND ts = ?").run(first.json, first.ts);
  }
  // Collection is resumed: the columns after it are read again, and the gap stays a gap.
  live.setPaused(false, 'tester');
  await run(90);
  h = live.heat('aur', undefined, 5);
  const again = h['read'] as boolean[];
  assert.deepEqual(again.slice(-2), [true, true]);
  assert.ok(again.slice(0, 7).some((b) => !b), 'the pause is still a gap');
  for (const r of h['rows'] as { sizes: (number | null)[] }[]) r.sizes.forEach((v, i) => { assert.equal(v === null, !again[i]); });
  // At a moment: the window ends there.
  const at = T0 + 90_000;
  const past = live.heat('aur', at, 5);
  assert.equal(past['to'], at);
  assert.equal(obj(past['replay'])['covered'], true);
  assert.ok((past['read'] as boolean[])[9]);
  assert.throws(() => live.heat('mars'), ViewError);
  assert.throws(() => live.heat('aur', clock.now + 3_600_000), ViewError);
  assert.equal(((live.heat('aur', undefined, 100_000))['columns'] as number[]).length, 240, 'the window is not capped');
  live.stop();
});

test('the map gets fills without a price, the cards of each seat, the venues and the relay; the display setting is checked', async () => {
  const { live, clock } = await rig(40);
  const o = live.overview();
  const aur = (o['sites'] as J[]).find((s) => s['site'] === 'aur') as J;
  // Fills: only who, which side, how many, where and when.
  const fills = inner(live).model.aur.recentFills as { ts: number }[];
  assert.ok(fills.length > 0);
  (fills[fills.length - 1] as { ts: number }).ts = clock.now - 5000;
  const pulses = live.overview()['pulses'] as J[];
  assert.ok(pulses.length >= 1);
  for (const p of pulses) assert.deepEqual(Object.keys(p).sort(), ['id', 'qty', 'seat', 'side', 'site', 'ts', 'venue']);
  assert.ok(pulses.every((p) => (p['ts'] as number) > clock.now - 60_000));
  // Cards: what each seat rests, by size; with the login's cards, also those that rest nothing.
  const seats = aur['seats'] as J[];
  const cards = seats.flatMap((s) => (s['cards'] as J[] | null) ?? []);
  assert.ok(cards.length > 0);
  assert.ok(cards.every((c) => ['both', 'one', 'held', 'off'].includes(c['state'] as string) && typeof c['size'] === 'number' && typeof c['name'] === 'string'));
  assert.ok(cards.some((c) => c['state'] === 'both' && (c['size'] as number) > 0));
  assert.ok(seats.every((s) => (s['cards'] as J[]).length <= 24));
  // The relay, as the engine at AUR reports it; a site that takes none says null, not zero.
  assert.deepEqual(aur['relay'], { srcP99Ms: 14, transportP99Ms: 6, clockLocked: true, fed: 5 });
  assert.equal(((o['sites'] as J[]).find((s) => s['site'] === 'ny51') as J)['relay'], null);
  assert.equal(readEngine('apex_gateway_open 1\n').relay, null);
  assert.equal(readEngine('apex_relay_src_lag_p99_ms -1\n').relay, null);
  assert.deepEqual(readEngine('apex_relay_src_lag_p99_ms 250.4\napex_relay_clock_locked 0\n').relay, { srcP99Ms: 250, transportP99Ms: null, clockLocked: false, fed: 0 });
  assert.ok(Array.isArray(aur['venues']) && (aur['venues'] as string[]).every((v) => /^[A-Za-z0-9_. -]{1,24}$/.test(v)));
  // Display: a fixed set of choices and nothing else.
  assert.deepEqual(live.display(), { motion: true, fps: 30, density: 'normal' });
  assert.deepEqual(live.setDisplay({ motion: false, fps: 15, density: 'low', extra: 'ignored' }), { motion: false, fps: 15, density: 'low' });
  assert.deepEqual(obj(live.overview()['display']), { motion: false, fps: 15, density: 'low' });
  for (const bad of [null, {}, { motion: true, fps: 60, density: 'normal' }, { motion: 'yes', fps: 30, density: 'normal' }, { motion: true, fps: 30, density: 'max' }, { motion: true, fps: '30', density: 'low' }]) assert.throws(() => live.setDisplay(bad), ViewError);
  assert.deepEqual(live.display(), { motion: false, fps: 15, density: 'low' });
  live.stop();
});

test('lists at a moment end at that moment: fills, the timeline and the access log', async () => {
  const { live, clock, run } = await rig(60);
  const t1 = clock.now;
  await run(30);
  const access = live.replay('access', {}, t1);
  assert.ok((access['rows'] as { ts: number }[]).length > 0);
  assert.ok((access['rows'] as { ts: number }[]).every((r) => r.ts <= t1), 'the access log at a moment shows a later request');
  assert.ok((live.access({})['rows'] as { ts: number }[]).some((r) => r.ts > t1));
  // An event and a fill arrive after the moment.
  inner(live).store.keepEvents('aur', [{ kind: 'message', id: 'late-1', ts: t1 + 5000, type: 'LATE', seat: 'MM', severity: 'WARNING' }]);
  inner(live).store.keepFills('aur', [{ id: 'late-fill', ts: t1 + 5000, seat: 'MM', strategy: 'late_strategy' }]);
  assert.ok((live.timeline({})['rows'] as { ts: number }[]).some((r) => r.ts > t1));
  assert.ok((live.fills({})['rows'] as { ts: number }[]).some((r) => r.ts > t1));
  assert.ok((live.fills({})['strategies'] as string[]).includes('late_strategy'));
  const tl = live.replay('timeline', {}, t1);
  assert.equal(tl['now'], t1);
  assert.ok((tl['rows'] as { ts: number }[]).length > 0 && (tl['rows'] as { ts: number }[]).every((r) => r.ts <= t1));
  // The state of a site and of the login beside the list are those of now: they are not given for another moment.
  assert.deepEqual(tl['sites'], []);
  assert.ok(!JSON.stringify(tl).includes('"login"'));
  const fills = live.replay('fills', {}, t1);
  assert.ok((fills['rows'] as { ts: number }[]).length > 0 && (fills['rows'] as { ts: number }[]).every((r) => r.ts <= t1));
  assert.ok(!(fills['strategies'] as string[]).includes('late_strategy'));
  // A place in the list after the moment does not open what came after it.
  for (const q of [{ beforeTs: t1 + 60_000 }, { beforeTs: t1 + 60_000, beforeId: 'zzz' }]) {
    assert.ok((live.replay('fills', q, t1)['rows'] as { ts: number }[]).every((r) => r.ts <= t1));
    assert.ok((live.replay('timeline', { beforeTs: t1 + 60_000 }, t1)['rows'] as { ts: number }[]).every((r) => r.ts <= t1));
  }
  // How fresh the read of the list was then is not kept, and is not made up; nor is the session of now.
  for (const s of fills['sites'] as J[]) { assert.deepEqual(s['stamp'], { at: null, stale: true }); assert.equal(s['sessionDate'], null); assert.equal(s['total'], null); }
  live.stop();
});

test('the quote ribbon of one instrument: our own size on each side every ten seconds, our fills by time, side and quantity, and no price', async () => {
  const { live, clock, run } = await rig(90);
  type Col = { bidQty: number | null; askQty: number | null; sides: boolean } | null;
  let r = live.ribbon('aur', 101, undefined, 5);
  assert.equal(r['symbol'], 'SX01Z6'); assert.equal(r['stepMs'], 10_000); assert.equal(r['known'], true);
  let cols = r['cols'] as Col[];
  assert.equal(cols.length, 30); assert.equal((r['columns'] as number[]).length, 30);
  // Only the last 90 seconds were watched: before that nothing is drawn, and it is not a zero.
  assert.deepEqual(cols.slice(0, 20), Array.from({ length: 20 }, () => null));
  assert.deepEqual(cols[29], { bidQty: 1, askQty: 1, sides: true }, 'the sample rests one lot on each side of SX01Z6');
  // The box sends the price of each resting order (400 and 400.6 here) and of each fill: neither is on the ribbon.
  for (const id of [101, 110]) {
    const text = JSON.stringify(live.ribbon('aur', id, undefined, 5));
    for (const bad of ['400.6', '301.79', 'price', ...NEVER_SHOWN]) assert.ok(!text.includes(bad), `the ribbon of ${id} holds ${bad}`);
  }
  // A fill of the desk in the window: when, which side, how many.
  const sold = live.ribbon('aur', 110, undefined, 5);
  const fills = sold['fills'] as J[];
  assert.equal(fills.length, 1);
  assert.deepEqual(Object.keys(fills[0] as J).sort(), ['qty', 'seat', 'side', 'strategy', 'ts']);
  assert.deepEqual([fills[0]?.['side'], fills[0]?.['qty'], fills[0]?.['ts'], fills[0]?.['strategy']], ['SELL', 1, T0, 'cover']);
  assert.equal(sold['fillsLeftOut'], 0);
  assert.deepEqual((r['fills'] as J[]), [], 'a fill of another instrument is not on this ribbon');
  // An instrument the desk rests nothing on: a zero on both sides where the orders were read, and the page can say it is not one of ours.
  const none = live.ribbon('aur', 987_654, undefined, 5);
  assert.equal(none['known'], false);
  assert.deepEqual((none['cols'] as Col[])[29], { bidQty: 0, askQty: 0, sides: true });
  assert.equal((none['cols'] as Col[])[0], null);
  // Written down before each side was kept by itself: the sides are not known, and are not shown as zero.
  {
    const st = inner(live).store as unknown as { db: { prepare: (sql: string) => { run: (...a: unknown[]) => unknown; all: (...a: unknown[]) => unknown } } };
    const whole = st.db.prepare("SELECT ts, json FROM snapshot WHERE view = 'resting:aur' AND whole = 1 ORDER BY ts").all() as { ts: number; json: string }[];
    assert.ok(whole.length > 0);
    for (const w of whole) {
      const v = JSON.parse(w.json) as { rows: Record<string, unknown>[] };
      st.db.prepare("UPDATE snapshot SET json = ? WHERE view = 'resting:aur' AND ts = ?").run(JSON.stringify({ ...v, rows: v.rows.map(({ bidQty: _b, askQty: _a, ...rest }) => rest) }), w.ts);
    }
    const old = (live.ribbon('aur', 101, undefined, 5)['cols'] as Col[])[29];
    assert.deepEqual(old, { bidQty: null, askQty: null, sides: false });
    for (const w of whole) st.db.prepare("UPDATE snapshot SET json = ? WHERE view = 'resting:aur' AND ts = ?").run(w.json, w.ts);
  }
  // Collection paused: from then on the columns are gaps.
  live.setPaused(true, 'tester');
  await run(60);
  r = live.ribbon('aur', 101, undefined, 5);
  cols = r['cols'] as Col[];
  assert.deepEqual(cols.slice(-3), [null, null, null]);
  assert.ok(cols.some((c) => c !== null), 'what was read before the pause is still drawn');
  // At a moment: the window ends there, and a fill after it is not on it.
  const at = T0 + 60_000;
  const past = live.ribbon('aur', 110, at, 5);
  assert.equal(past['to'], at); assert.equal(obj(past['replay'])['covered'], true);
  assert.equal((past['fills'] as J[]).length, 1);
  assert.deepEqual(live.ribbon('aur', 110, T0 - 1000, 5)['fills'], [], 'a fill that came after the moment shown');
  // The window: 5 to 60 minutes, 15 unless said.
  assert.equal((live.ribbon('aur', 101)['columns'] as number[]).length, 90);
  assert.equal((live.ribbon('aur', 101, undefined, 100_000)['columns'] as number[]).length, 360);
  for (const bad of ['101', -1, 1.5, null, undefined, Number.NaN, 2 ** 60]) assert.throws(() => live.ribbon('aur', bad), ViewError, String(bad));
  assert.throws(() => live.ribbon('mars', 101), ViewError);
  assert.throws(() => live.ribbon('aur', 101, clock.now + 3_600_000), ViewError);
  live.stop();
});

test('the quote ribbon says what it does not know: a list Meridian calls dead, a withheld instrument, a side that is no side, a strategy that is no name, more fills than a page', async () => {
  const { live, clock } = await rig(60);
  type Col = { bidQty: number | null; askQty: number | null; sides: boolean } | null;
  const st = inner(live).store as unknown as { db: { prepare: (sql: string) => { run: (...a: unknown[]) => unknown; all: (...a: unknown[]) => unknown } } };
  const last = (id: number): Col => { const c = live.ribbon('aur', id, undefined, 5)['cols'] as Col[]; return c[c.length - 1] ?? null; };
  assert.deepEqual(last(101), { bidQty: 1, askQty: 1, sides: true });

  // An instrument the Guard removes from every answer: nothing is known of it, and that is not a zero.
  const hidden = live.ribbon('aur', 276, undefined, 5);
  assert.equal(hidden['withheld'], true); assert.equal(hidden['known'], false);
  assert.deepEqual(hidden['cols'], []); assert.deepEqual(hidden['fills'], []);
  assert.equal(live.ribbon('aur', 101, undefined, 5)['withheld'], false);

  // Fills of the window written straight into the cache: 2,300 of this instrument and 400 of another, several in one millisecond.
  const ins = st.db.prepare('INSERT INTO fill_cache (site, fill_id, ts, seat, strategy, json) VALUES (?, ?, ?, ?, ?, ?)');
  const put = (id: string, ts: number, instrumentId: number, side: string, strategy: string | null): void => { ins.run('aur', id, ts, 'MM', strategy, JSON.stringify({ id, ts, instrumentId, side, qty: 2, price: 400.6, strategy, seat: 'MM' })); };
  const base = clock.now - 200_000;
  for (let i = 0; i < 2300; i++) put(`t${String(i).padStart(5, '0')}`, base + Math.floor(i / 4) * 100, 101, i % 2 ? 'BUY' : 'SELL', 'quote');
  for (let i = 0; i < 400; i++) put(`o${String(i).padStart(5, '0')}`, base + i * 100, 102, 'BUY', 'quote');
  put('odd1', base + 10, 101, 'buy', 'quote');          // a side in small letters is the same side
  put('odd2', base + 20, 101, '?', 'quote');            // no side at all: counted, not drawn
  put('odd3', clock.now - 5, 101, 'SELL', 'px 400.6');  // a "strategy" that carries a figure: the newest fill, so it is among those sent
  put('old1', clock.now - 400_000, 101, 'BUY', 'quote'); // before the window
  const r = live.ribbon('aur', 101, undefined, 5);
  const fills = r['fills'] as { ts: number; side: string; strategy: string | null }[];
  assert.equal(fills.length, 300, 'the newest 300 are sent');
  assert.equal(r['fillsLeftOut'], 2302 - 300, 'and the rest of what was found is counted: 2,300, the small-letter buy and the odd strategy');
  assert.equal(r['fillsCut'], false); assert.equal(r['fillsOtherSide'], 1);
  assert.ok(fills.every((f) => f.side === 'BUY' || f.side === 'SELL'));
  assert.ok(fills.every((f, i) => i === 0 || (fills[i - 1]?.ts ?? 0) <= f.ts), 'in order of time');
  assert.ok(!JSON.stringify(r).includes('400.6'), 'neither the price of a fill nor a figure in a strategy');
  assert.deepEqual([fills.at(-1)?.side, fills.at(-1)?.strategy], ['SELL', null], 'the fill is drawn, its odd strategy is not said');
  // The whole window, read in pages, loses and doubles nothing: seen through a window that holds fewer than 300.
  const few = live.ribbon('aur', 102, undefined, 5);
  assert.equal((few['fills'] as unknown[]).length, 300); assert.equal(few['fillsLeftOut'], 100);
  // More than five pages of the site's fills in the window: the search stops and says so.
  for (let i = 0; i < 5200; i++) put(`z${String(i).padStart(5, '0')}`, clock.now - 1000 + (i % 900), 103, 'BUY', 'quote');
  assert.equal(live.ribbon('aur', 101, undefined, 5)['fillsCut'], true);
  st.db.prepare("DELETE FROM fill_cache WHERE fill_id LIKE 'z%'").run();
  assert.equal(live.ribbon('aur', 101, undefined, 5)['fillsCut'], false);

  // A fill in the first second of the window is on the ribbon: the search starts at the window's start, not after it.
  put('edge1', clock.now - 300_000 + 1000, 104, 'BUY', 'quote');
  assert.equal((live.ribbon('aur', 104, undefined, 5)['fills'] as unknown[]).length, 1);
  // Each side is its own: three lots on the bid and nothing on the ask is not the other way round.
  const mm = (inner(live) as unknown as { model: Record<string, { working: { value: { rows: Record<string, unknown>[] } | null } }> }).model['aur'];
  assert.ok(mm?.working.value);
  const keep = mm.working.value;
  mm.working.value = { ...keep, rows: keep.rows.map((x) => (x['instrumentId'] === 101 ? { ...x, bidQty: 3, askQty: null } : x)) };
  const one = (live.resting('aur')['rows'] as J[]).find((x) => x['id'] === 101) as J;
  assert.deepEqual([one['bidQty'], one['askQty'], one['size'], one['sides']], [3, null, 3, 1]);
  mm.working.value = keep;
  // A list that was cut short when it was written down: an instrument that is not on it is not known to rest nothing.
  {
    const whole = st.db.prepare("SELECT ts, json FROM snapshot WHERE view = 'resting:aur' AND whole = 1 ORDER BY ts").all() as { ts: number; json: string }[];
    assert.deepEqual(last(987_654), { bidQty: 0, askQty: 0, sides: true });
    for (const w of whole) st.db.prepare("UPDATE snapshot SET json = ? WHERE view = 'resting:aur' AND ts = ?").run(JSON.stringify({ ...(JSON.parse(w.json) as object), leftOut: 4 }), w.ts);
    assert.equal(last(987_654), null, 'not on a list that was cut: not known');
    assert.deepEqual(last(101), { bidQty: 1, askQty: 1, sides: true }, 'one that is on the list is still drawn');
    for (const w of whole) st.db.prepare("UPDATE snapshot SET json = ? WHERE view = 'resting:aur' AND ts = ?").run(w.json, w.ts);
  }

  // Meridian answers, and says its own view of the engine is dead: the rows are its last ones, so the reading is old.
  const m = (inner(live) as unknown as { model: Record<string, { working: { value: Record<string, unknown> | null } }> }).model['aur'];
  assert.ok(m?.working.value);
  m.working.value = { ...m.working.value, feedAlive: false };
  assert.equal(obj(live.resting('aur')['stamp'])['stale'], true);
  const seat = ((live.seats()['seats'] as J[]).find((x) => x['site'] === 'aur' && x['group'] === 'MM')) as J;
  assert.equal(obj(seat['quotingStamp'])['stale'], true, 'the Seats page says the quoting of the seat is old');
  assert.equal(obj(seat['positionsStamp'])['stale'], false, 'while its positions are fresh');
  clock.now += 10_000; live.snapshot();
  assert.equal(last(101), null, 'a look at a dead list is a gap on the ribbon, not "both sides quoted"');
  const heat = live.heat('aur', undefined, 30);
  assert.equal((heat['read'] as boolean[]).at(-1), false, 'and on the heat-map');
  live.stop();
});
