/**
 * The trading views of iteration 4: what the read-only login and the named database reads add.
 *
 * They run the live estate against the invented sample, with the test's own clock. The sample holds,
 * on purpose, what must never be shown: a marker price (987.65) in every field that is a market or
 * reference price, a crude instrument priced 71.23, clearing account names and a ledger host name.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { READINGS, SITE_TOOLS, TOOLS, reading } from '../src/ask/engine.js';
import { LiveEstate, ViewError } from '../src/collect/live.js';
import * as trading from '../src/collect/trading.js';
import { REPLAY_TOKEN, ReplayBoxRunner, ReplayTransport, loadFixture } from '../src/fixtures/fixture.js';
import { TransportError, type LoginBody, type RawResponse, type Transport, type TransportOptions } from '../src/guard/transport.js';
import { SITES, type Site } from '../src/sites.js';
import { RETENTION, Store } from '../src/store/db.js';
import type { Knowledge } from '../src/store/knowledge.js';

const SAMPLE = join(process.cwd(), 'fixtures', 'live-sample.json');
const T0 = Date.parse('2026-12-14T18:00:30Z');
const flush = async (): Promise<void> => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };

class Watch implements Transport {
  readonly logins: string[] = [];
  readonly calls: { url: string; bearer: string | undefined; at: number }[] = [];
  /** Answers that stand in for the fixture's, by URL without its query. */
  readonly instead = new Map<string, () => Partial<RawResponse> | Error>();
  loginInstead: (() => Partial<RawResponse> | Error) | null = null;
  constructor(private readonly inner: Transport, private readonly clock: { now: number }) {}
  async login(url: string, body: LoginBody, o: TransportOptions): Promise<RawResponse> {
    this.logins.push(url);
    const other = this.loginInstead?.();
    if (other instanceof Error) throw other;
    if (other) return { status: 200, contentType: 'application/json', body: '{}', ms: 1, ...other };
    return this.inner.login(url, body, o);
  }
  async get(url: string, o: TransportOptions): Promise<RawResponse> {
    this.calls.push({ url, bearer: o.bearer, at: this.clock.now });
    const other = this.instead.get(url.split('?')[0] as string)?.();
    if (other instanceof Error) throw other;
    if (other) return { status: 200, contentType: 'application/json', body: '{}', ms: 1, ...other };
    return this.inner.get(url, o);
  }
}
interface Inner { collector: { tick: () => void; tasks: (s: Site) => { id: string; state: string; what: string; lastResult: string | null }[] }; store: Store }
const inner = (l: LiveEstate): Inner => l as unknown as Inner;

interface Rig { live: LiveEstate; watch: Watch; clock: { now: number }; run: (s: number) => Promise<void> }
async function sample(seconds = 130, prepare?: (w: Watch) => void): Promise<Rig> {
  const clock = { now: T0 };
  const fx = loadFixture(SAMPLE);
  const watch = new Watch(new ReplayTransport(fx), clock);
  prepare?.(watch);
  const live = new LiveEstate({ source: { kind: 'replay', file: SAMPLE }, now: () => clock.now, transport: watch, runner: new ReplayBoxRunner(fx) });
  const run = async (s: number): Promise<void> => { for (let i = 0; i < s * 4; i++) { if (i % 20 === 0) { live.loginTick(); await flush(); } inner(live).collector.tick(); await flush(); clock.now += 250; } };
  await run(seconds);
  return { live, watch, clock, run };
}
type J = Record<string, unknown>;
const obj = (v: unknown): J => v as J;
const rows = (v: unknown): J[] => (obj(v)['rows'] ?? []) as J[];

/** What the sample plants and no view, stored row or log line may hold. */
const NEVER_SHOWN = ['987.65', '71.23', 'CLF7', 'ACC-SAMPLE', 'sample-ledger-host', REPLAY_TOKEN, 'replay-stand-in', 'Bearer '];

test('the sample holds what must not be shown, so that its absence from the views means something', () => {
  const raw = JSON.stringify(loadFixture(SAMPLE));
  for (const word of ['987.65', '71.23', 'CLF7', 'ACC-SAMPLE', 'sample-ledger-host']) assert.ok(raw.includes(word), `the sample no longer holds ${word}`);
  assert.ok((raw.match(/987\.65/g)?.length ?? 0) > 200, 'the marker price is in few fields');
  assert.ok(!raw.includes(REPLAY_TOKEN) && !/"token"|password|authorization/i.test(raw), 'a fixture holds a login answer or a secret');
});

test('no market or reference price, crude instrument, account, host name or token is in any view or stored row', async () => {
  const { live } = await sample();
  const views: unknown[] = [live.overview(), live.seats(), live.pnl(), live.logins(), live.settings(), live.timeline({ hours: 2000, limit: 500 }), live.fills({ limit: 500 }), live.access({ limit: 500 }),
    ...SITES.flatMap((s) => [live.siteDetail(s), live.books(s), live.hunters(s), live.rolls(s), live.volbot(s), live.reference(s)])];
  const store = inner(live).store;
  const stored = JSON.stringify([store.events({ limit: 5000 }), store.access({ limit: 500 }), store.accessByRoute(0), store.eventCounts(0)]);
  const text = JSON.stringify(views);
  assert.ok(text.length > 100_000, 'the views are nearly empty: the reads were not made');
  for (const word of NEVER_SHOWN) {
    assert.ok(!text.includes(word), `${word} is in a view`);
    assert.ok(!stored.includes(word), `${word} is in the database`);
  }
  // No key of any view is the name of a market price. (Distances, quantities, thresholds and the desk's own fill prices are not.)
  const keys = new Set<string>();
  const walk = (v: unknown): void => { if (Array.isArray(v)) v.forEach(walk); else if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) { keys.add(k); walk(x); } };
  walk(views);
  const priceKeys = [...keys].filter((k) => /^(bid|ask|mid|mark|last|nav|base|spot|fv|price|px)$|(^|_)(bid|ask|mid|mark|last)_?(price|px)$|Price$|Px$|^nav|Nav$|^base[A-Z_]|[Ss]pot$|^fv[A-Z_]|Fv$|pureNav|spxBase|baseIndex|baseFuture/.test(k) && !/^(lastFillAt|lastAt|lastMs|lastResult|lastFired|lastImport|lastMinute|lastHeartbeat|lastSeen|lastFill|lastRead|baseMs|baseDate|navDate|lastKnown|lastOk|lastError|lastRun|lastSavedAt|lastEvent|lastChange|lastChecked)/.test(k));
  // The desk's own prices are kept, as since iteration 2: what it was filled at, and what it booked an OTC deal at.
  assert.deepEqual(priceKeys.filter((k) => !['price', 'etfPrice', 'futuresPrice'].includes(k)), [], 'a view names a market or reference price');
  for (const s of SITES) for (const name of ['hunters', 'rolls', 'volbot', 'reference'] as const) assert.ok(!/etfPrice|futuresPrice/.test(JSON.stringify(live[name](s))), `${name} holds a deal price`);
  // `price` exists once, as the desk's own fill price, and nowhere in the new views.
  const fresh = JSON.stringify(SITES.flatMap((s) => [live.books(s), live.hunters(s), live.rolls(s), live.volbot(s), live.reference(s)]).concat([live.timeline({ hours: 2000, limit: 500 })]));
  assert.ok(!/"price"|"px"|"bid"|"ask"|"mid"|"mark"|"last"|"nav"|"fv"|"spot"/.test(fresh), 'a new view holds a price field');
  // The non-display instrument is in no table of any view, by id or by name.
  assert.ok(!/"instrumentId":27[67]\b|"instrument_id":27[67]\b|"id":"?27[67]"?[,}]/.test(text), 'a non-display instrument is listed');
  // A login view says whether there is a login, never with what.
  for (const l of obj(live.logins())['sites'] as J[]) assert.deepEqual(Object.keys(l).sort(), ['database', 'detail', 'meridian', 'problem', 'since', 'site', 'state', 'until', 'user', 'verdict']);
  live.stop();
});

test('the views: books, hunters, rolls, VolBot, reference, as the sample holds them', async () => {
  const { live } = await sample();
  // Books: each seat's own book beside the slice of the desk's positions that the page computed before.
  const books = obj(live.books('aur'));
  const seats = books['seats'] as J[];
  assert.deepEqual(seats.map((s) => s['group']), ['MM', 'SP_SECTORS', 'CREDIT_FUTURES', 'ROLL']);
  for (const s of seats) {
    // The seat's own book, as Meridian keeps it, beside the slice of the desk's positions the page computed before: the same in the sample.
    const own = obj(s['pnl']);
    const slice = obj(obj(live.positions('aur', s['group']))['totals']);
    assert.ok(typeof own['total'] === 'number' && typeof slice['total'] === 'number', `${String(s['group'])} has no book or no slice`);
    assert.ok(Math.abs((own['total']) - (slice['total'])) < 0.01, `${String(s['group'])}: its own book and its slice of the desk differ in the sample`);
    assert.equal(s['error'], null);
    assert.ok((s['rows'] as J[]).length > 0 && (s['rows'] as J[]).every((r) => typeof r['symbol'] === 'string' && /^SX\d\dZ6$/.test(r['symbol'])));
  }
  assert.ok(rows(books['breakdown']).length > 0);
  assert.ok(rows(books['forward']).length > 0);
  assert.equal(obj(books['credit'])['error'], null);
  assert.equal(obj(books['posCheck'])['error'], null);
  assert.deepEqual((obj(live.books('ny51'))['seats'] as J[]).map((s) => s['group']), ['MM', 'CRYPTO_CFE']);
  // Hunters: the engine's state, the automatic thresholds, and the executed hunts from the database.
  const h = obj(live.hunters('aur'));
  assert.ok(rows(h['hunter']).length > 0 && rows(h['auto']).length > 0);
  const hunts = rows(h['hunts']);
  assert.ok(hunts.length > 0 && hunts.every((x) => x['kind'] === 'hunt' && typeof x['ts'] === 'number' && /^hunt (buy|sell) \d+ lots$/.test(String(x['text']))));
  assert.equal(obj(h['hunts'])['database'], 'reading');
  // Rolls and VolBot.
  const r = obj(live.rolls('aur'));
  assert.ok(rows(r['pairs']).length > 0);
  assert.equal(obj(r['hunter'])['error'], null);
  assert.equal(obj(r['hedge'])['error'], null);
  const v = obj(live.volbot('ny51'));
  assert.ok(rows(v['volbot']).length > 0 && rows(v['autoCenter']).length > 0);
  // Reference: the quoter cards with their owner, the instrument table without the non-display one.
  const ref = obj(live.reference('aur'));
  const cards = rows(ref['quoters']);
  assert.ok(cards.length >= 20 && cards.every((c) => typeof c['id'] === 'string' && ['MM', 'SP_SECTORS', 'CREDIT_FUTURES', 'ROLL', null].includes(c['seat'] as string | null)));
  assert.equal(obj(ref['quoters'])['pending'], 1);
  const table = rows(ref['catalogue']);
  assert.equal(table.length, 24);
  assert.ok(table.every((x) => x['instrumentId'] !== 276 && x['symbol'] !== 'CLF7'));
  assert.deepEqual(Object.keys(table[0] as J).sort(), ['active', 'coverId', 'etfSymbol', 'exchange', 'expiry', 'instrumentId', 'isSpread', 'multiplier', 'referenceId', 'referenceOnly', 'role', 'seat', 'symbol', 'tickSize', 'type']);
  // A site with no stack answers every view, empty, and says that nothing was read.
  for (const name of ['books', 'hunters', 'rolls', 'volbot', 'reference'] as const) {
    const empty = obj(live[name]('ny5'));
    assert.equal(obj(empty['login'])['state'], 'not tried', name);
    assert.ok(JSON.stringify(empty).length < 6000, `${name} of a site that was not read holds data`);
  }
  // Bad arguments are refused, whatever they are.
  for (const bad of [undefined, null, 'nowhere', 'aur-trader-01', 'ny-trader-01', '__proto__', ['aur'], { toString: () => 'aur' }, 5]) {
    for (const name of ['books', 'hunters', 'rolls', 'volbot', 'reference'] as const) assert.throws(() => live[name](bad), ViewError, `${name}(${String(bad)})`);
  }
  live.stop();
});

test('the seats: TRADER, blackout, Guardian presence, the seat\'s own book, and why a seat is dark, from facts that were read', async () => {
  const { live } = await sample();
  const seats = obj(live.seats())['seats'] as J[];
  // The name a Guardian gives itself is the name of a seat PC (seen on the first real login, 2026-12-16): the view does not carry it.
  assert.ok(!/controller|seat-\d/.test(JSON.stringify(seats.map((x) => x['guardian']))), 'no controller name in the seats view');
  const of = (site: string, group: string): J => seats.find((s) => s['site'] === site && s['group'] === group) as J;
  const mm = of('aur', 'MM');
  assert.deepEqual(obj(mm['trader']), { site: true, seat: true, by: 'op.one', at: Date.parse('2026-12-14T07:25:00Z') });
  assert.equal(obj(mm['blackout'])['enabled'], true);
  assert.equal(obj(mm['guardian'])['present'], true);
  assert.deepEqual(mm['reasons'], []);
  assert.ok(typeof obj(mm['book'])['total'] === 'number');
  // ROLL is dark in the sample, and every reason given is one the readings hold.
  const roll = of('aur', 'ROLL');
  assert.deepEqual(obj(roll['quoting']), { both: 0, one: 0 });
  assert.deepEqual(roll['reasons'], ['the gateway is closed', 'TRADER is off for this seat', 'its Guardian watchdog fired and was not re-armed', 'a quote-stop was sent for this seat']);
  assert.equal(obj(of('aur', 'CREDIT_FUTURES')['blackout'])['enabled'], false);
  assert.deepEqual(of('aur', 'CREDIT_FUTURES')['reasons'], [], 'a seat that quotes is given a reason to be dark');
  live.stop();
  // Without the login the same seats are shown with what the open routes give, and no reason is invented.
  const open = await sample(130, (w) => { w.loginInstead = () => new TransportError('unreachable', 'ECONNREFUSED'); });
  const plain = (obj(open.live.seats())['seats'] as J[]).find((s) => s['site'] === 'aur' && s['group'] === 'ROLL') as J;
  assert.equal(plain['trader'], null);
  assert.equal(plain['blackout'], null);
  assert.equal(plain['guardian'], null);
  assert.ok(typeof obj(plain['book'])['total'] === 'number', 'a seat\'s own book is an open route: it needs no login');
  assert.deepEqual(plain['reasons'], ['the gateway is closed']);
  assert.equal(open.watch.calls.filter((c) => c.bearer !== undefined).length, 0);
  open.live.stop();
});

test('the timeline: one stream from every site, kept once, filtered and paged; bad arguments are refused', async () => {
  const { live, run } = await sample();
  const all = obj(live.timeline({ hours: 48, limit: 500 }));
  const list = all['rows'] as { site: string; kind: string; id: string; ts: number; seat: string | null; severity: string | null; text: string | null; type: string }[];
  assert.equal(list.length, 22);
  assert.deepEqual([...new Set(list.map((r) => `${r.site} ${r.kind}`))].sort(), ['aur config', 'aur hunt', 'aur message', 'ny51 config', 'ny51 hunt', 'ny51 message']);
  assert.ok(list.every((r, i, a) => i === 0 || (a[i - 1] as { ts: number }).ts >= r.ts), 'not newest first');
  // Reading on for five more minutes brings the same events again and stores none twice.
  await run(300);
  assert.equal((obj(live.timeline({ hours: 48, limit: 500 }))['rows'] as unknown[]).length, 22);
  assert.equal(inner(live).store.stats().rows['event'], 22);
  // An operator's message is shown as words: a number in it is masked, so no price can pass in a sentence.
  assert.ok(list.filter((r) => r.kind === 'message').every((r) => !/\d{3}/.test(r.text ?? '')));
  // Filters.
  assert.ok((obj(live.timeline({ site: 'aur', hours: 48 }))['rows'] as { site: string }[]).every((r) => r.site === 'aur'));
  assert.ok((obj(live.timeline({ kind: 'hunt', hours: 48 }))['rows'] as { kind: string }[]).every((r) => r.kind === 'hunt'));
  const roll = obj(live.timeline({ seat: 'ROLL', hours: 48 }))['rows'] as { seat: string }[];
  assert.ok(roll.length > 0 && roll.every((r) => r.seat === 'ROLL'));
  const critical = obj(live.timeline({ severity: 'CRITICAL', hours: 48 }))['rows'] as { severity: string }[];
  assert.ok(critical.length > 0 && critical.every((r) => r.severity === 'CRITICAL'));
  assert.equal((obj(live.timeline({ hours: 1 }))['rows'] as unknown[]).length < 22, true);
  // Pages: no event twice, none lost, even where two share a time.
  const seen: string[] = [];
  let before: { beforeTs?: number; beforeId?: string; beforeSite?: string; beforeKind?: string } = {};
  for (let i = 0; i < 12; i++) {
    const page = obj(live.timeline({ hours: 48, limit: 5, ...before }));
    const pr = page['rows'] as { site: string; kind: string; id: string; ts: number }[];
    seen.push(...pr.map((r) => `${r.site} ${r.kind} ${r.id}`));
    if (page['more'] !== true) break;
    const last = pr.at(-1) as { ts: number; id: string; site: string; kind: string };
    before = { beforeTs: last.ts, beforeId: last.id, beforeSite: last.site, beforeKind: last.kind };
  }
  assert.equal(seen.length, 22);
  assert.equal(new Set(seen).size, 22, 'an event is on two pages');
  // Limits are clamped; bad arguments are refused.
  assert.ok((obj(live.timeline({ limit: 999_999, hours: 999_999 }))['rows'] as unknown[]).length <= 500);
  for (const bad of [{ site: 'x' }, { site: 'aur-trader-01' }, { kind: 'audit' }, { kind: '__proto__' }, { seat: 'mm' }, { seat: 5 }, { severity: 'bad one' }, { severity: 'x' }, { beforeTs: Number.NaN }, { beforeTs: '5' }, { beforeId: 'abc' }, { beforeTs: 5, beforeId: 'a b' }, { beforeTs: 5, beforeId: "x' OR 1=1" }, { beforeTs: 5, beforeId: 'abc' }, { beforeTs: 5, beforeId: 'abc', beforeSite: 'aur' }, { beforeTs: 5, beforeId: 'abc', beforeSite: 'x', beforeKind: 'hunt' }, { beforeTs: 5, beforeId: 'abc', beforeSite: 'aur', beforeKind: "x' OR 1=1" }, { beforeTs: 5, beforeSite: 'aur', beforeKind: 'hunt' }]) {
    assert.throws(() => live.timeline(bad), ViewError, JSON.stringify(bad));
  }
  live.stop();
});

test('an error status on a Sentinel route of the login holds that route back ten minutes: each one is an audit row there', async () => {
  const carry = 'http://127.0.0.1:46181/api/v1/carry';
  const { live, watch, run } = await sample(130, (w) => { w.instead.set(carry, () => ({ status: 400, body: '{"error":"bad request"}' })); });
  await run(1200); // twenty more minutes
  const asked = watch.calls.filter((c) => c.url === carry).map((c) => c.at);
  assert.ok(asked.length >= 2 && asked.length <= 3, `${asked.length} calls of a route that answers an error, in 22 minutes`);
  for (let i = 1; i < asked.length; i++) assert.ok((asked[i] as number) - (asked[i - 1] as number) >= 600_000, 'asked again inside ten minutes');
  // The other routes went on at their own rate, and the page says what happened to this one.
  assert.ok(watch.calls.filter((c) => c.url === 'http://127.0.0.1:46181/api/v1/carry/checks').length >= 10);
  assert.equal(obj(obj(live.reference('aur'))['carry'])['error'], 'status 400');
  live.stop();
});

test('when Sentinel stops taking the token every read of the login stops; one login is made after the gap', async () => {
  const state = 'http://127.0.0.1:46181/api/v1/trader/state';
  let refuse = false;
  const { live, watch, run, clock } = await sample(60, (w) => { w.instead.set(state, () => (refuse ? { status: 401, body: '' } : { status: 200, body: JSON.stringify({ enabled: true, groups: {} }) })); });
  assert.equal(watch.logins.filter((u) => u.includes(':46181/')).length, 1);
  refuse = true;
  const from = clock.now;
  await run(20);
  // One 401 was enough: nothing with the token went to AUR after it until the new login.
  const refusedAt = watch.calls.find((c) => c.url === state && c.at >= from)?.at as number;
  const second = watch.logins.filter((u) => u.includes(':46181/')).length;
  assert.ok(second <= 2);
  refuse = false;
  await run(60);
  assert.equal(watch.logins.filter((u) => u.includes(':46181/')).length, 2, 'more than one new login');
  const gap = watch.calls.filter((c) => c.url.includes(':4618') && c.bearer !== undefined && c.at > refusedAt && c.at < refusedAt + 25_000);
  assert.deepEqual(gap.map((c) => c.url), [], 'a read went out with a token Sentinel had refused');
  assert.equal(obj((obj(live.logins())['sites'] as J[])[0])['state'], 'logged in');
  // NY was never touched by any of it.
  assert.equal(watch.logins.filter((u) => u.includes(':46281/')).length, 1);
  live.stop();
});

test('paused: no login is made and no database read; resuming makes them', async () => {
  const clock = { now: T0 };
  const fx = loadFixture(SAMPLE);
  const watch = new Watch(new ReplayTransport(fx), clock);
  const live = new LiveEstate({ source: { kind: 'replay', file: SAMPLE }, now: () => clock.now, transport: watch, runner: new ReplayBoxRunner(fx) });
  live.setPaused(true, 'a test');
  const run = async (s: number): Promise<void> => { for (let i = 0; i < s * 4; i++) { if (i % 20 === 0) { live.loginTick(); await flush(); } inner(live).collector.tick(); await flush(); clock.now += 250; } };
  await run(60);
  assert.equal(watch.logins.length, 0);
  assert.equal(watch.calls.length, 0);
  assert.equal(inner(live).store.accessByRoute(0).filter((r) => r.service === 'db').length, 0);
  for (const l of obj(live.logins())['sites'] as J[]) assert.notEqual(l['state'], 'logged in');
  live.setPaused(false, 'a test');
  await run(130);
  assert.equal(watch.logins.length, 2);
  assert.ok(inner(live).store.accessByRoute(0).some((r) => r.service === 'db' && r.sent > 0));
  // Pausing again: the token routes stop with everything else, and the views say the readings are old.
  const n = watch.calls.length;
  live.setPaused(true, 'a test');
  await run(60);
  assert.equal(watch.calls.length, n);
  assert.equal(watch.logins.length, 2);
  live.stop();
});

test('the readers of the login\'s routes take what is not the expected shape without keeping any of it', () => {
  const readers = Object.entries(trading).filter(([name, f]) => name.startsWith('read') && typeof f === 'function') as [string, (j: unknown, extra?: unknown) => unknown][];
  assert.ok(readers.length >= 28, `${readers.length} readers`);
  const hostile: unknown[] = [null, undefined, 5, 'text', true, [], {}, [null], [5, 'x', [], {}], { rows: 'x' }, { groups: [] }, { messages: {} }, { sessions: 5 }, { instruments: null },
    { price: 987.65, bid: 987.65, ask: 987.65, nav: 987.65, base: 987.65, mid: 987.65, symbol: 'CLF7', instrument_id: 276, clearing_account: 'ACC-SAMPLE', writer: 'sample-ledger-host' },
    [{ price: 987.65, bid: 987.65, ask: 987.65, nav: 987.65, base: 987.65, id: 'x', instrument_id: 101, quoter_id: 'Q', message: 'price 987.65 at sample-ledger-host' }],
    JSON.parse('{"__proto__":{"x":1},"constructor":{"prototype":{"y":2}}}')];
  for (const [name, read] of readers) {
    for (const input of hostile) {
      let out: unknown;
      try { out = read(input, new Map()); } catch (e) { assert.ok(e instanceof Error, `${name} threw something that is not an error`); continue; }
      const text = JSON.stringify(out) ?? '';
      assert.ok(!text.includes('987.65') && !text.includes('ACC-SAMPLE') && !text.includes('sample-ledger-host'), `${name} kept a price, an account or a host name from an answer of the wrong shape`);
    }
  }
  assert.equal(({} as J)['x'], undefined, 'a reader changed the prototype of every object');
  assert.equal(({} as J)['y'], undefined);
});

test('the store keeps an event once, finds it by site, kind, seat and severity, and lets it go after ninety days', () => {
  const clock = { now: T0 };
  const store = new Store(':memory:', undefined, () => clock.now);
  const ev = (id: string, ts: number, over: Partial<{ kind: string; seat: string | null; severity: string | null }> = {}): { kind: string; id: string; ts: number; type: string; seat: string | null; severity: string | null; text: string } =>
    ({ kind: 'message', id, ts, type: 'T', seat: 'MM', severity: 'INFO', text: `event ${id}`, ...over });
  assert.equal(store.keepEvents('aur', [ev('a', T0 - 1000), ev('b', T0 - 2000, { seat: 'ROLL', severity: 'CRITICAL' }), ev('c', T0 - 3000, { kind: 'hunt', seat: null })]), 3);
  assert.equal(store.keepEvents('aur', [ev('a', T0 - 1000), ev('d', T0 - 500)]), 1, 'an event already kept was counted as new');
  assert.equal(store.keepEvents('ny51', [ev('a', T0 - 1000)]), 1, 'the same id at another site is another event');
  assert.equal(store.keepEvents('aur', []), 0);
  assert.deepEqual(store.events({}).map((r) => `${r.site} ${(r.event as { id: string }).id}`), ['aur d', 'ny51 a', 'aur a', 'aur b', 'aur c'].sort((x, y) => 0 * x.length * y.length));
  assert.deepEqual(store.events({ site: 'aur', kind: 'message' }).map((r) => (r.event as { id: string }).id), ['d', 'a', 'b']);
  assert.deepEqual(store.events({ seat: 'ROLL' }).map((r) => (r.event as { id: string }).id), ['b']);
  assert.deepEqual(store.events({ severity: 'CRITICAL' }).map((r) => (r.event as { id: string }).id), ['b']);
  assert.deepEqual(store.events({ kind: 'hunt' }).map((r) => (r.event as { id: string }).id), ['c']);
  assert.deepEqual(store.events({ sinceTs: T0 - 1500, site: 'aur' }).map((r) => (r.event as { id: string }).id), ['d', 'a']);
  assert.equal(store.events({ limit: 2 }).length, 2);
  // A filter is a value, never a piece of a statement.
  assert.deepEqual(store.events({ site: "aur' OR '1'='1" }), []);
  assert.deepEqual(store.events({ seat: 'MM"; DROP TABLE event; --' }), []);
  assert.equal(store.stats().rows['event'], 5);
  // Ninety days on, they are gone.
  store.keepEvents('aur', [ev('new', T0 + RETENTION.eventMs)]);
  clock.now = T0 + RETENTION.eventMs + 86_400_000;
  for (let i = 0; i < 40 && store.maintain().more; i++) { /* in slices */ }
  assert.deepEqual(store.events({}).map((r) => (r.event as { id: string }).id), ['new']);
  store.close();
});

test('the readings a chat may ask for: the new ones say what the pages say, cleaned, and say so when the login is missing', async () => {
  const none = {} as Knowledge; // no reading below searches the records
  const { live } = await sample();
  const fresh = ['books', 'hunters', 'rolls', 'volbot', 'reference', 'timeline', 'login'] as const;
  for (const t of fresh) { assert.ok((TOOLS as readonly string[]).includes(t)); assert.ok(READINGS[t].length > 30); }
  assert.deepEqual([...SITE_TOOLS], ['site', 'positions', 'fills', 'activity', 'books', 'hunters', 'rolls', 'volbot', 'reference', 'changes']);
  const text = (tool: string, site?: string, extra: Record<string, unknown> = {}): string => { const r = reading(site ? { tool, site, ...extra } : { tool, ...extra }, live, none); assert.equal(r.ok, true, `${tool}: ${r.text}`); return r.text; };
  const books = text('books', 'aur');
  assert.match(books, /== Books at aur: .* == read 2026-12-14 18:0\d:\d\d UTC; fresh/);
  assert.match(books, /seat MM, its own book: total 17223\.19 \(realised 18249\.05, unrealised -1025\.86\); 4 open positions/);
  assert.match(books, /position check against the clearer: DOES NOT match; 1 of 40 rows differ; made by op\.ledger/);
  assert.match(books, /credit line: ok, level ok, 20% used/);
  assert.match(books, /1 instruments where the seats' books do not add up/);
  const hunters = text('hunters', 'aur');
  assert.match(hunters, /hunters: 20 instruments, 7 armed, 1 halted, 1 with uncovered lots/);
  assert.match(hunters, /HALTED/);
  assert.match(hunters, /executed hunts, from the database \(reading\): the latest \d+/);
  assert.match(hunters, /hunt (buy|sell) \d+ lots/);
  const rolls = text('rolls', 'aur');
  assert.match(rolls, /SAMPLE-Z6H7: roll SX01Z6, near SX02Z6 .* saved version 12 by op\.three .* applied version 11 \(a saved change is NOT applied yet\)/);
  const volbot = text('volbot', 'ny51');
  assert.match(volbot, /VolBot: \d+ instruments/);
  assert.match(volbot, /quoting obligation: \d+ instruments watched, \d+ NOT compliant now/);
  const ref = text('reference', 'aur');
  assert.match(ref, /quoter configurations: 20, 15 enabled, 1 with a saved version the engine has NOT acknowledged/);
  assert.match(ref, /TRADER: site on; MM on, SP_SECTORS on, CREDIT_FUTURES on, ROLL OFF, CRYPTO_CFE on/);
  assert.match(ref, /carry reference: 6 instruments, 1 with a date mismatch/);
  assert.match(ref, /Sample Rate Decision/);
  const timeline = text('timeline');
  assert.match(timeline, /Guardian dead-man fired for seat ROLL/);
  assert.match(timeline, /aur hunt HUNT_EXECUTED/);
  const login = text('login');
  assert.match(login, /aur: login logged in.*; database: reading/);
  assert.match(login, /ny5: login not tried/);
  const seats = text('seats');
  assert.match(seats, /seat ROLL at aur: .*\n {2}TRADER site on, seat OFF \(set by op\.one at 2026-12-14 07:25:00 UTC\); blackout switch on, no window is on; Guardian watchdog does NOT see the seat/);
  assert.match(seats, /not quoting; what was read that explains it: the gateway is closed; TRADER is off for this seat; its Guardian watchdog fired and was not re-armed; a quote-stop was sent for this seat/);
  assert.match(seats, /the seat's own book \(the P&L of its own executions\): total 17223\.19/);
  // Nothing that must not be shown is in any of them, and none is longer than a reading may be.
  const all = [books, hunters, rolls, volbot, ref, timeline, login, seats, ...SITES.flatMap((s) => SITE_TOOLS.filter((t) => t !== 'changes' && (t !== 'activity' || s === 'aur')).map((t) => text(t, s, t === 'activity' ? { instrument: 'SX01Z6' } : {})))];
  for (const t of all) {
    for (const word of NEVER_SHOWN) assert.ok(!t.includes(word), `${word} is in a reading`);
    assert.ok(t.length <= 24_100 && t.split('\n').length <= 222);
  }
  // A site reading needs its site; a made-up site or tool is not on the menu.
  for (const t of ['books', 'hunters', 'rolls', 'volbot', 'reference']) {
    assert.equal(reading({ tool: t }, live, none).ok, false);
    assert.equal(reading({ tool: t, site: 'aur-trader-01' }, live, none).ok, false);
  }
  for (const t of ['audit', 'database', 'sql', 'token', 'password', 'credentials', 'logins', '__proto__']) assert.equal(reading({ tool: t, site: 'aur' }, live, none).ok, false, t);
  live.stop();
  // Without the login the cards say that they are not read, and give no figure in its place.
  const open = await sample(130, (w) => { w.loginInstead = () => ({ status: 401, body: '' }); });
  const t2 = (tool: string, site?: string): string => reading(site ? { tool, site } : { tool }, open.live, none).text;
  assert.match(t2('login'), /aur: login REFUSED by Sentinel; it is not tried again until a person sets it anew/);
  for (const t of ['hunters', 'rolls', 'volbot', 'reference']) {
    const r = t2(t, 'aur');
    assert.match(r, /the read-only login at aur: REFUSED by Sentinel/, t);
    // A card with nothing read is not fresh. (The hunters card still holds the hunts, which come from the database.)
    if (t !== 'hunters') assert.match(r, /OLD READING/, `${t}: a card with nothing read is shown as fresh`);
    // And a part that was not read gives no count: "0 halted" would be a statement about the desk.
    assert.ok(!/\(not read\)[^\n]*: \d/.test(r), `${t}: a figure stands beside a part that was not read:\n${r}`);
  }
  assert.match(t2('hunters', 'aur'), /hunters \(not read\): not read\n/);
  assert.match(t2('reference', 'aur'), /TRADER \(not read\): not read/);
  assert.match(t2('seats'), /TRADER not read; blackout switch not read; Guardian watchdog not read/);
  // The seats' own books are an open route: they are read without the login.
  assert.match(t2('books', 'aur'), /seat MM, its own book: total 17223\.19/);
  assert.match(t2('books', 'aur'), /credit line \(not read\): not read/);
  assert.equal(open.watch.logins.length, 2, 'a refused login was tried again');
  open.live.stop();
});

test('audit 4: a reason for a dark seat is built only on what was read just now; an old or missing reading explains nothing', async () => {
  const { live, clock, run, watch } = await sample();
  type M = { model: Record<string, { conduit: { value: { bySeat: Record<string, number> } | null }; working: { value: unknown; at: number | null } }> };
  const model = (live as unknown as M).model['aur'] as M['model'][string];
  const roll = (): J => (obj(live.seats())['seats'] as J[]).find((s) => s['site'] === 'aur' && s['group'] === 'ROLL') as J;
  assert.ok((roll()['reasons'] as string[]).includes('the gateway is closed'));
  // No window carries the seat's label and none is unlabelled: "no trading window" is a fact.
  const kept = model.conduit.value as { bySeat: Record<string, number> };
  model.conduit.value = { ...kept, bySeat: { MM: 6 } };
  assert.ok((roll()['reasons'] as string[]).includes('no trading window is logged in'));
  // Windows with no seat label could be this seat's: then it is not known, and not said.
  model.conduit.value = { ...kept, bySeat: { unlabeled: 6 } };
  assert.ok(!(roll()['reasons'] as string[]).includes('no trading window is logged in'), 'six windows are logged in and the seat is told it has none');
  model.conduit.value = kept;
  // The watchdog fired and the operator is back: it sees the seat, and it is still not re-armed. Both are said.
  watch.instead.set('http://127.0.0.1:46180/api/v1/guardian/sessions', () => ({ body: JSON.stringify({ sessions: [{ guardian_id: 'guardian-roll', state: 'killed', seat: 'ROLL', kill_only: false, heartbeat_age_ms: 800, heartbeat_fresh: true, last_presence: 'present', quote_stop_fired: false }] }) }));
  await run(20);
  assert.equal(obj(roll()['guardian'])['present'], true, 'a watchdog that sees the seat is shown as not seeing it');
  assert.ok((roll()['reasons'] as string[]).includes('its Guardian watchdog fired and was not re-armed'));
  assert.ok(!(roll()['reasons'] as string[]).includes('its Guardian watchdog does not see the seat'));
  // The orders were never read: nothing says the seat is not quoting, so nothing explains it.
  const working = model.working.value; const at = model.working.at;
  model.working.value = null; model.working.at = null;
  assert.deepEqual(roll()['reasons'], [], 'a reason was given with no reading of the orders');
  model.working.value = working; model.working.at = at;
  assert.ok((roll()['reasons'] as string[]).length > 0);
  // Three hours into a pause every reading is old: no reason is given for now.
  live.setPaused(true, 'a test');
  clock.now += 3 * 3_600_000;
  assert.deepEqual(roll()['reasons'], [], 'a three-hour-old gateway reading is given as the reason the seat is dark now');
  live.stop();
});

test('audit 4: a card does not turn "not known" into a statement', async () => {
  const none = { search: () => [], documents: () => [], document: () => null, stats: () => ({ documents: 0, passages: 0, builtAt: null }) } as unknown as Knowledge;
  const { live, run, watch } = await sample();
  const text = (tool: string, site: string): string => { const r = reading({ tool, site }, live, none); assert.equal(r.ok, true, r.text); return r.text; };
  // No position check was ever run: that is not "does not match".
  watch.instead.set('http://127.0.0.1:46180/api/v1/position-check/latest', () => ({ body: JSON.stringify({ enabled: true, available: true, reason: '', ok: false, rows: [], rows_total: 0, rows_not_match: 0 }) }));
  // The engine has not reported its hunters yet: a hunter that is not armed is not "out of step with the engine".
  watch.instead.set('http://127.0.0.1:46180/api/v1/hunter/state', () => ({ body: JSON.stringify({ instruments: { 101: { instrument_id: '101', armed: false, stack_max: 4, sell_stack_max: 4, uncovered_now: 0 }, 102: { instrument_id: '102', armed: false, uncovered_now: 4 }, 103: { instrument_id: '103', armed: true, uncovered_now: 8 } } }) }));
  // Sentinel could not read its calendar: it does not say whether a window is on.
  watch.instead.set('http://127.0.0.1:46181/api/v1/blackout/seat-states', () => ({ body: JSON.stringify({ seat_states: [{ seat_group: 'MM', enabled: true }] }) }));
  watch.instead.set('http://127.0.0.1:46181/api/v1/blackout/calendar', () => ({ body: JSON.stringify({ events: [
    { event_id: 1, event_time_utc: '2026-12-14T17:00:00Z', country: 'US', event_name: 'Already Over', relevance: 90 },
    { event_id: 2, event_time_utc: '2026-12-14T23:00:00Z', country: 'US', event_name: 'Forced Off', relevance: 90, enabled_override: false },
    { event_id: 3, event_time_utc: '2026-12-15T01:00:00Z', country: 'US', event_name: 'Forced On', relevance: 10, enabled_override: true },
  ] }) }));
  await run(130);
  const books = text('books', 'aur');
  assert.match(books, /position check against the clearer: no check has been run/);
  assert.ok(!/DOES NOT match/.test(books), books);
  const hunters = text('hunters', 'aur');
  assert.match(hunters, /hunters: 3 instruments, 1 armed, 0 halted, 2 with uncovered lots \(12 lots in all\)/);
  assert.ok(!/engine not armed/.test(hunters), 'an engine that has not reported is said to be not armed');
  assert.match(hunters, /engine has not reported/);
  assert.ok(!/SX01Z6 \(seat \w+\): set/.test(hunters), 'a hunter that is simply off is listed as notable because the engine has not reported');
  const ref = text('reference', 'aur');
  assert.match(ref, /blackout: whether a window is on was not read/);
  assert.ok(!/blackout: no window is on/.test(ref));
  assert.ok(!ref.includes('Already Over'), 'an event that is over is listed as to come');
  assert.match(ref, /Forced Off .*forced OFF by a person: it will not cause a blackout/);
  assert.match(ref, /Forced On .*FORCED ON by a person/);
  const cal = obj(obj(live.reference('aur'))['calendar'])['value'] as { events: { name: string; override: boolean | null }[] };
  assert.deepEqual(cal.events.map((e) => e.override), [null, false, true]);
  const seats = reading({ tool: 'seats' }, live, none).text;
  assert.match(seats, /seat MM at aur: .*\n.*blackout switch on, whether a window is on was not read/);
  live.stop();
});

test('audit 4: what could give a reference price back is not kept: the legs\' realised P&L of an OTC deal, a one-symbol credit group, a number in a name', async () => {
  const { live } = await sample();
  const otc = obj(obj(live.books('aur'))['otc'])['value'] as J[];
  assert.ok(otc.length > 0);
  // The anchor is (leg P&L / quantity) + the deal's own price: with the P&L kept, the planted price comes straight back.
  for (const d of otc) {
    assert.deepEqual(Object.keys(d).sort(), ['bookedAt', 'bookedBy', 'countsInPnl', 'engineAck', 'etfPrice', 'etfQty', 'futuresPrice', 'futuresQty', 'id', 'kind', 'seat', 'sessionDate', 'symbol', 'voided']);
    const numbers = Object.values(d).filter((x): x is number => typeof x === 'number');
    for (const a of numbers) for (const b of numbers) for (const c of numbers) if (b !== 0) assert.ok(Math.abs(a / b + c - 987.65) > 0.01 && Math.abs(a / (b * 50) + c - 987.65) > 0.01, 'the planted anchor can be worked out of the deal as it is kept');
  }
  const raw = { booking_id: 1, instrument_id: 'SX01Z6', etf_price: 412.5, etf_qty: -300, futures_price: 4120.25, futures_qty: 1, nav: 987.65, base_future: 987.65, etf_realised_pnl: (987.65 - 412.5) * -300, fut_realised_pnl: (987.65 - 4120.25) * 50 };
  assert.ok(!JSON.stringify(trading.readOtc([raw])).includes('172545'));
  // A credit group of one symbol: its total over the position is the clearer's price.
  const cl = trading.readCreditLine({ enabled: true, available: true, result: { state: 'ok', firm: { long: 5, short: 5, total: 10 }, groups: [{ name: 'one', total: 98765, util_pct: 9.8765, limit_usd: 1_000_000, level: 'ok', symbols: 1 }, { name: 'many', total: 500, util_pct: 5, limit_usd: 10_000, level: 'ok', symbols: 2 }, { name: 'unknown', total: 98765, util_pct: 9.8765, limit_usd: 1_000_000, level: 'warn' }] } });
  assert.deepEqual(cl.groups, [{ name: 'one', total: null, limitUsd: 1_000_000, utilPct: null, level: 'ok' }, { name: 'many', total: 500, limitUsd: 10_000, utilPct: 5, level: 'ok' }, { name: 'unknown', total: null, limitUsd: 1_000_000, utilPct: null, level: 'warn' }]);
  // A message whose kind, severity, source or instrument is not a name: the number does not pass as one.
  const msg = (over: J): J => ({ id: 'm-1', timestamp: '2026-12-14T17:00:00Z', type: 'ORDER_REJECT', severity: 'WARNING', source: 'meridian', instrument: 'SX01Z6', message: 'rejected', ...over });
  assert.equal(trading.readMessages({ messages: [msg({})] }).length, 1);
  assert.deepEqual(trading.readMessages({ messages: [msg({ type: '987.65' }), msg({ type: 'px 987.65' }), msg({ type: 'A;B' })] }), [], 'an event whose kind is not a name was kept');
  const odd = trading.readMessages({ messages: [msg({ severity: '987.65', source: 'at 71.23', instrument: '987.65' }), msg({ id: 'm-2', instrument: '98765' }), msg({ id: 'm-3', instrument: 'SX 987.65' })] });
  assert.deepEqual(odd.map((e) => [e.severity, e.source, e.instrument]), [[null, null, null], ['WARNING', 'meridian', null], ['WARNING', 'meridian', null]]);
  assert.ok(!JSON.stringify(odd).includes('987') && !JSON.stringify(odd).includes('71.23'));
  // An id longer than the page can send back for the next page is not kept: paging could not get past it.
  assert.deepEqual(trading.readMessages({ messages: [msg({ id: 'x'.repeat(41) })] }), []);
  live.stop();
});

test('audit 4: the timeline is paged by time, site, kind and id together: events that share a time and an id are all given', () => {
  const store = new Store(':memory:', undefined, () => T0);
  const ev = (kind: string): { kind: string; id: string; ts: number; type: string; seat: string | null; severity: string | null; text: string } => ({ kind, id: '5001', ts: T0 - 1000, type: 'T', seat: null, severity: null, text: kind });
  store.keepEvents('aur', [ev('hunt'), ev('config')]);
  store.keepEvents('ny51', [ev('hunt'), ev('config')]);
  store.keepEvents('aur', [{ ...ev('message'), id: '4000', ts: T0 - 5000 }]);
  const seen: string[] = [];
  let before: { beforeTs?: number; beforeId?: string; beforeSite?: string; beforeKind?: string } = {};
  for (let i = 0; i < 10; i++) {
    const page = store.events({ limit: 1, ...before });
    if (page.length === 0) break;
    const r = page[0] as { site: string; event: unknown }; const e = r.event as { kind: string; id: string; ts: number };
    seen.push(`${r.site} ${e.kind} ${e.id}`);
    before = { beforeTs: e.ts, beforeId: e.id, beforeSite: r.site, beforeKind: e.kind };
  }
  assert.deepEqual(seen, ['ny51 hunt 5001', 'ny51 config 5001', 'aur hunt 5001', 'aur config 5001', 'aur message 4000']);
});

test('what the live audit of 2026-12-15 found: the hunter, roll hunter and VolBot readers take what the operators\' panels show, and no price', () => {
  // The shapes are Meridian's and Sentinel's own (store.go, quoter_config.go, roll_hunter.go), with the prices a frame carries planted in them.
  const vb = trading.readVolbot({ instruments: { 5: {
    instrument_id: '5', symbol: 'SX01Z6', seq: 9, timestamp_ns: 1_797_358_000_000_000_000, state: 'participating', ladder_mode: 'Directional', starting_side_mode: 'Aggressor', active: true,
    cancel_pending: true, exec_gate_blocked: true, tape_dormant: false, closing: true, params_forced_off: false, session_count_discrepancy: true, manual_fv_set: true, resting_order: true,
    event_price: 5123.25, resting_price: 5123.5, net_position: -3, total_volume: 120, iterations: 4, timeout_count: 1, resting_side: 'BUY', resting_qty: 5, dir_changes: 7, volume_in_window: 900, unknown_side_pct: 12,
    orphan_remaining: 2, cancel_attempts: 3, participation_count: 6, config_version: 41, session_volume: 300,
    applied: { min_volume: 500, min_direction_changes: 3, time_window_sec: 60, size_per_iteration: 5, max_volume: 200, event_timeout_sec: 30, max_net_position: 0, starting_side_mode: 'Aggressor', fv_tie_break_side: 'BUY', ladder_mode: 'Directional', manual_fv_price: 5123.75 },
  } } });
  const v = vb[0]!;
  assert.deepEqual([v.ladderMode, v.startingSideMode, v.orphanRemaining, v.cancelAttempts, v.configVersion, v.iterations, v.participation, v.totalVolume], ['Directional', 'Aggressor', 2, 3, 41, 4, 6, 120]);
  assert.deepEqual(v.flags, ['cancel pending', 'execution gate blocked', 'closing', 'session count discrepancy', 'manual fair value set', 'order resting']);
  assert.deepEqual(v.applied, { minVolume: 500, minDirectionChanges: 3, timeWindowSec: 60, sizePerIteration: 5, maxVolume: 200, eventTimeoutSec: 30, maxNetPosition: 0, startingSideMode: 'Aggressor', tieBreakSide: 'BUY', ladderMode: 'Directional' });
  const rh = trading.readRollHunter({ instruments: { 8: { instrument_id: '8', symbol: 'RSGH7', timestamp_ns: 1_797_358_000_000_000_000, state: 'armed', rates_valid: true, two_sided: true, stale: false, own_at_touch: true, unbound: false, r_bid: 4.125, r_ask: 4.375, buy_avail: 2, sell_avail: 3, buy_cap: 4, sell_cap: 4, applied_version: 17 } } });
  assert.deepEqual([rh[0]?.ownAtTouch, rh[0]?.unbound, rh[0]?.at, rh[0]?.appliedVersion], [true, false, 1_797_358_000_000, 17]);
  const cards = trading.readQuoterConfigs({ configs: [{ quoter_id: 'SX01Z6', enabled: true, trading_instrument_id: 5,
    hunter: { hunter_armed: true, buy_steps: 2, sell_steps: 3, stack: 4, order_amount: 1, alarm_buy_threshold: 6, alarm_sell_threshold: 7, alarm_buy_armed: true, base_future: 5123.25, nav: 51.2 },
    roll_hunter: { armed: true, buy_rate_threshold: 0.5, sell_rate_threshold: 0.75, order_amount: 2, buy_stack: 3, sell_stack: 3, alarm_buy_rate: 0.25, alarm_sell_armed: true },
    volbot: { active: true, size_per_iteration: 5, max_volume: 200, max_net_position: 10, session_max_volume: 1000, min_volume: 500, min_direction_changes: 3, time_window_sec: 60, event_timeout_sec: 30, starting_side_mode: 2, ladder_mode: 'a free text <b>', manual_fv_price: 5123.75 } }] });
  const c = cards[0]!;
  assert.deepEqual([c.hunter?.alarmBuy, c.hunter?.alarmSell, c.hunter?.alarmBuyArmed, c.hunter?.alarmSellArmed], [6, 7, true, false]);
  assert.deepEqual([c.rollHunter?.alarmBuyRate, c.rollHunter?.alarmSellRate, c.rollHunter?.alarmBuyArmed, c.rollHunter?.alarmSellArmed], [0.25, null, false, true]);
  assert.deepEqual([c.volbot?.minVolume, c.volbot?.timeWindowSec, c.volbot?.startingSideMode, c.volbot?.ladderMode], [500, 60, '2', null], 'a mode is a word or an enum number, never free text');
  const hedge = trading.readRollHedge({ pairs: [{ pair_id: 'P1', etf_per_future: 10, etf_per_roll: 2.5, roll_days: 91, roll_bid: 4.1, roll_ask: 4.3, roll_mid: 4.2, implied_financing: 0.031, base: 5100.5, state: 'OK', age_ms: 1200 }] });
  assert.deepEqual([hedge[0]?.etfPerRoll, hedge[0]?.rollDays], [2.5, 91]);
  // None of the prices planted above is anywhere in what was kept.
  const kept = JSON.stringify([vb, rh, cards, hedge]);
  for (const p of ['5123', '4.125', '4.375', '51.2', '4.1,', '4.3,', '4.2,', '0.031', '5100.5']) assert.ok(!kept.includes(p), `a price was kept: ${p}`);
});

test('what the live audit found: a card that is configured and has no frame is listed as such, never with a state it did not report', async () => {
  const h = await sample();
  try {
    for (const site of ['aur', 'ny51'] as const) {
      const hunters = (h.live.hunters(site)['hunter'] as { rows: { frame: boolean; engineArmed: boolean | null; usedBuy: number | null; uncoveredNow: number | null; symbol: string; set: unknown }[]; noFrame: number });
      const bare = hunters.rows.filter((r) => !r.frame);
      assert.equal(bare.length, hunters.noFrame);
      assert.ok(hunters.rows.some((r) => r.frame), 'the sample has frames');
      for (const r of bare) { assert.deepEqual([r.engineArmed, r.usedBuy, r.uncoveredNow], [null, null, null], r.symbol); assert.ok(r.set !== null); }
      assert.equal(new Set(hunters.rows.map((r) => r.symbol)).size, hunters.rows.length, 'a card is listed once');
      const vol = (h.live.volbot(site)['volbot'] as { rows: { frame: boolean; state: string | null; symbol: string }[] }).rows;
      for (const r of vol.filter((x) => !x.frame)) assert.equal(r.state, null, r.symbol);
      assert.equal(new Set(vol.map((r) => r.symbol)).size, vol.length);
    }
  } finally { h.live.stop(); }
});
