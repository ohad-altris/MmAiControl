/**
 * The Watcher of iteration 6: fixed rules over what the Core already read, incidents that open and close on
 * fresh readings only, and a first diagnosis that is the one-shot answer with no tool.
 *
 * Three parts. The rules alone, on facts written here. The life of an incident, with the real database and a
 * stand-in for the live estate. And each rule on an event: the invented sample is read through the real
 * readers, the answer of a "box" is changed in the middle of the run, and the incident must open and close.
 * No recording of a real past event exists (the estate was never read from this PC), so the events are invented
 * in the real shapes.
 */
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { reading } from '../src/ask/engine.js';
import { LiveEstate, ViewError, seatSessions } from '../src/collect/live.js';
import { readGuardian } from '../src/collect/trading.js';
import { REPLAY_TOKEN, ReplayBoxRunner, ReplayTransport, loadFixture, type Fixture } from '../src/fixtures/fixture.js';
import { SITE_BASE, type Site } from '../src/sites.js';
import { Knowledge } from '../src/store/knowledge.js';
import { Store } from '../src/store/db.js';
import { NOT_WATCHED, RULES, cleanRuleSetting, evaluate, isOn, limitOf, type Finding, type RuleId, type SeatFacts, type SiteFacts, type WatchFacts } from '../src/watch/rules.js';
import { AUTO_PER_HOUR, CLEAR_MS, DIAGNOSIS_WAIT_MS, MAX_NOTES, WATCHER, Watcher, type Diagnoser, type WatchStore } from '../src/watch/watcher.js';

const SAMPLE = join(process.cwd(), 'fixtures', 'live-sample.json');
const T0 = Date.parse('2026-12-14T18:00:30Z');
type J = Record<string, unknown>;
const obj = (v: unknown): J => v as J;
const rowsOf = (v: unknown): J[] => obj(v)['rows'] as J[];

// ------------------------------------------------------------------ facts written here

const seat = (over: Partial<SeatFacts> = {}): SeatFacts => ({
  group: 'MM', label: 'MM', gatewayOpen: true, traderOn: true, blackout: false, held: [], resting: 6,
  guardian: { sees: true, killed: false, quoteStop: false, heartbeatAgeMs: 900 }, ...over,
});
const site = (name: Site, over: Partial<SiteFacts> = {}): SiteFacts => ({
  site: name, reached: true, link: { phase: 'up', detail: '', failedSince: null },
  services: ['Meridian', 'Sentinel', 'Pulse'].map((l) => ({ service: l.toLowerCase(), label: l, state: '200', fresh: true })),
  builds: ['meridian', 'sentinel', 'pulse'].map((s) => ({ service: s, sha: 'a'.repeat(40), dirty: false, fresh: true })),
  clockLocked: { value: true, fresh: true },
  engine: { value: { coverHalt: 0, tpsHeld: 0, relay: name === 'aur' ? { srcP99Ms: 14, clockLocked: true, fed: 24 } : null }, fresh: true },
  staleQuoted: [], unhedged: { count: 0, oldestAt: null, readAt: T0 }, critical: [], login: { state: 'logged in', hasPassword: true },
  collectors: { total: 60, failing: 0, backedOff: 0 }, seats: [seat()], ...over,
});
const facts = (aur: Partial<SiteFacts> = {}, over: Partial<WatchFacts> = {}): WatchFacts => ({
  now: T0, source: 'live', paused: false, fault: null, master: 'a'.repeat(40), sites: [site('aur', aur), site('ny51')], accounts: { connected: 5, usable: 3, checked: 5, ended: 0, ends: [T0 + 30 * 86_400_000, T0 + 20 * 86_400_000] }, ...over,
});
const of = (fs: readonly Finding[], rule: RuleId, subject = 'aur'): Finding => {
  const f = fs.find((x) => x.rule === rule && x.subject === subject);
  assert.ok(f, `no finding of ${rule} for ${subject}`);
  return f;
};
const ALL_ON = Object.fromEntries(RULES.map((r) => [r.id, { on: true, limit: null }]));
const stateOf = (aur: Partial<SiteFacts>, rule: RuleId, subject = 'aur', over: Partial<WatchFacts> = {}): string => of(evaluate(facts(aur, over), ALL_ON), rule, subject).state;

test('a healthy estate: every rule is clear, for every subject', () => {
  const fs = evaluate(facts(), ALL_ON);
  assert.deepEqual(fs.filter((f) => f.state !== 'clear').map((f) => `${f.rule} ${f.subject} ${f.state}`), ['relay ny51 clear'].filter(() => false));
  // One finding per site for a site rule, one per seat for a seat rule, one for this PC.
  for (const r of RULES) assert.ok(fs.some((f) => f.rule === r.id), `${r.id} gave no finding`);
  assert.equal(of(fs, 'presence', 'aur/MM').seat, 'MM');
  assert.equal(of(fs, 'core-fault', 'control').site, null);
  for (const f of fs) { assert.equal(f.title, ''); assert.deepEqual(f.evidence, []); }
});

test('each rule: the condition fires, its absence clears, and a reading that was not made is neither', () => {
  const down = [{ service: 'meridian', label: 'Meridian', state: '200', fresh: true }, { service: 'pulse', label: 'Pulse', state: 'no answer', fresh: true }];
  // Service down.
  assert.equal(stateOf({ services: down }, 'service-down'), 'firing');
  assert.match(of(evaluate(facts({ services: down })), 'service-down').title, /^AUR: Pulse does not answer$/);
  assert.equal(stateOf({ services: down.map((s) => ({ ...s, fresh: false })) }, 'service-down'), 'unknown', 'an old health reading fires nothing');
  assert.equal(stateOf({ services: down, link: { phase: 'failed', detail: 'x', failedSince: T0 - 1000 } }, 'service-down'), 'unknown', 'without the link it is the link that is down');
  assert.equal(stateOf({ services: down, reached: false }, 'service-down'), 'unknown', 'a box never reached is not read');
  assert.equal(stateOf({ services: [] }, 'service-down'), 'unknown');
  // Build drift.
  const b = (sha: string | null, dirty = false, fresh = true) => ({ service: `s${sha}${dirty}`, sha, dirty, fresh });
  assert.equal(stateOf({ builds: [b('a'), b('b')] }, 'build-drift'), 'firing');
  assert.equal(stateOf({ builds: [b('a'), b('a', true)] }, 'build-drift'), 'firing');
  assert.equal(stateOf({ builds: [b('a'), b('a')] }, 'build-drift'), 'clear');
  assert.equal(stateOf({ builds: [b('a'), b('b', false, false)] }, 'build-drift'), 'unknown', 'one fresh build cannot differ from itself');
  assert.equal(stateOf({ builds: [b('a'), b(null)] }, 'build-drift'), 'unknown');
  assert.equal(stateOf({ builds: [b('a'), b('a'), b(null)] }, 'build-drift'), 'unknown', 'two that agree say nothing about a third that was not read');
  assert.equal(stateOf({ builds: [b('a'), b('b'), b(null)] }, 'build-drift'), 'firing', 'two that differ do');
  // Build is not master.
  assert.equal(stateOf({ builds: [b('abc')] }, 'build-behind', 'aur', { master: 'abcdef' }), 'clear', 'a short hash of master is master');
  assert.equal(stateOf({ builds: [b('abd')] }, 'build-behind', 'aur', { master: 'abcdef' }), 'firing');
  assert.equal(stateOf({ builds: [b('abd')] }, 'build-behind', 'aur', { master: null }), 'unknown');
  // Quoter dark: only a seat that is meant to quote.
  const dark = (o: Partial<SeatFacts>): string => stateOf({ seats: [seat({ held: ['SX01Z6'], ...o })] }, 'quoter-dark', 'aur/MM');
  assert.equal(dark({}), 'firing');
  assert.equal(dark({ traderOn: false }), 'clear', 'TRADER off is dark on purpose');
  assert.equal(dark({ gatewayOpen: false }), 'clear');
  assert.equal(dark({ blackout: true }), 'clear');
  assert.equal(dark({ held: [] }), 'clear');
  assert.equal(dark({ guardian: { sees: true, killed: true, quoteStop: false, heartbeatAgeMs: 900 } }), 'clear', 'a seat whose Guardian fired is dark because of that: one incident, not two');
  assert.equal(dark({ guardian: { sees: true, killed: false, quoteStop: true, heartbeatAgeMs: 900 } }), 'clear');
  assert.equal(dark({ guardian: null }), 'firing', 'a seat without a watchdog is judged all the same');
  for (const o of [{ held: null }, { traderOn: null }, { gatewayOpen: null }, { blackout: null }] as Partial<SeatFacts>[]) assert.equal(dark(o), 'unknown', JSON.stringify(o));
  // Feed stale, with its limit.
  assert.equal(stateOf({ staleQuoted: [{ name: 'SX01Z6', ageS: 95 }] }, 'feed-stale'), 'firing');
  assert.equal(stateOf({ staleQuoted: [{ name: 'SX01Z6', ageS: 30 }] }, 'feed-stale'), 'clear', 'under the limit of 60 s');
  assert.equal(stateOf({ staleQuoted: [{ name: 'SX01Z6', ageS: null }] }, 'feed-stale'), 'firing');
  assert.equal(stateOf({ staleQuoted: null }, 'feed-stale'), 'unknown');
  assert.equal(of(evaluate(facts({ staleQuoted: [{ name: 'SX01Z6', ageS: 95 }] }), { 'feed-stale': { on: true, limit: 120 } }), 'feed-stale').state, 'clear', 'a person raised the limit');
  // Relay: AUR only.
  const eng = (relay: { srcP99Ms: number; clockLocked: boolean | null; fed: number } | null, fresh = true, coverHalt: number | null = 0, tpsHeld: number | null = 0) => ({ engine: { value: { coverHalt, tpsHeld, relay }, fresh } });
  assert.equal(stateOf(eng({ srcP99Ms: 400, clockLocked: true, fed: 3 }), 'relay'), 'firing');
  assert.equal(stateOf(eng({ srcP99Ms: 10, clockLocked: false, fed: 3 }), 'relay'), 'firing');
  assert.equal(stateOf(eng({ srcP99Ms: 249, clockLocked: true, fed: 3 }), 'relay'), 'clear');
  assert.equal(stateOf(eng({ srcP99Ms: 249, clockLocked: null, fed: 3 }), 'relay'), 'unknown', 'on time by a clock nobody vouched for is not clear');
  assert.equal(stateOf(eng({ srcP99Ms: 400, clockLocked: null, fed: 3 }), 'relay'), 'firing');
  assert.equal(stateOf(eng(null), 'relay'), 'unknown', 'no relay reported: a relay that stopped and a site that takes none look the same');
  assert.equal(stateOf(eng({ srcP99Ms: 400, clockLocked: true, fed: 3 }, false), 'relay'), 'unknown');
  assert.equal(of(evaluate(facts()), 'relay', 'ny51').state, 'clear');
  // Presence and the Guardian.
  const g = (o: Partial<NonNullable<SeatFacts['guardian']>>, s: Partial<SeatFacts> = {}) => ({ seats: [seat({ guardian: { sees: true, killed: false, quoteStop: false, heartbeatAgeMs: 900, ...o }, ...s })] });
  assert.equal(stateOf(g({ sees: false }), 'presence', 'aur/MM'), 'firing');
  assert.equal(stateOf(g({ sees: false }, { gatewayOpen: false }), 'presence', 'aur/MM'), 'clear', 'an empty seat with a closed gateway is in order');
  assert.equal(stateOf({ seats: [seat({ guardian: null })] }, 'presence', 'aur/MM'), 'unknown');
  assert.equal(stateOf(g({ sees: false }, { gatewayOpen: null }), 'presence', 'aur/MM'), 'unknown');
  assert.equal(stateOf(g({ sees: null }), 'presence', 'aur/MM'), 'unknown', 'a watchdog that did not say whether its heartbeat is fresh is not "absent"');
  assert.equal(stateOf(g({ killed: true }), 'guardian-fired', 'aur/MM'), 'firing');
  assert.equal(stateOf(g({ quoteStop: true }), 'guardian-fired', 'aur/MM'), 'firing');
  assert.equal(stateOf(g({}), 'guardian-fired', 'aur/MM'), 'clear');
  assert.equal(stateOf({ seats: [seat({ guardian: null })] }, 'guardian-fired', 'aur/MM'), 'unknown');
  // The engine.
  assert.equal(stateOf(eng(null, true, 2), 'cover-halt'), 'firing');
  assert.equal(stateOf(eng(null, true, null), 'cover-halt'), 'unknown');
  assert.equal(stateOf(eng(null, false, 2), 'cover-halt'), 'unknown');
  assert.equal(stateOf(eng(null, true, 0, 4), 'tps-hold'), 'firing');
  assert.equal(stateOf(eng(null, true, 0, null), 'tps-hold'), 'unknown');
  // An unhedged lot, older than the limit.
  assert.equal(stateOf({ unhedged: { count: 1, oldestAt: T0 - 61_000, readAt: T0 } }, 'naked-lot'), 'firing');
  assert.equal(stateOf({ unhedged: { count: 1, oldestAt: T0 - 20_000, readAt: T0 } }, 'naked-lot'), 'clear', 'a lot is hedged within moments: a young one is not a fault yet');
  assert.equal(stateOf({ unhedged: { count: 2, oldestAt: null, readAt: T0 } }, 'naked-lot'), 'firing');
  assert.equal(stateOf({ unhedged: null }, 'naked-lot'), 'unknown');
  // The age of a lot is its age when it was read: a reading that only got older opens nothing.
  assert.equal(stateOf({ unhedged: { count: 1, oldestAt: T0 - 130_000, readAt: T0 - 120_000 } }, 'naked-lot'), 'clear', 'ten seconds old when it was read, two minutes ago');
  assert.equal(stateOf({ unhedged: { count: 1, oldestAt: T0 - 190_000, readAt: T0 - 120_000 } }, 'naked-lot'), 'firing');
  // The clock.
  assert.equal(stateOf({ clockLocked: { value: false, fresh: true } }, 'clock'), 'firing');
  assert.equal(stateOf({ clockLocked: { value: false, fresh: false } }, 'clock'), 'unknown');
  assert.equal(stateOf({ clockLocked: { value: null, fresh: true } }, 'clock'), 'unknown');
  // A CRITICAL message: ten minutes, and never one from the future.
  const msg = (ago: number) => ({ critical: [{ type: 'GUARDIAN_KILL_DEADMAN', ts: T0 - ago, seat: 'ROLL' as const }] });
  assert.equal(stateOf(msg(599_000), 'critical-message'), 'firing');
  assert.equal(stateOf(msg(601_000), 'critical-message'), 'clear');
  assert.equal(stateOf(msg(-60_000), 'critical-message'), 'clear');
  assert.equal(stateOf({ critical: null }, 'critical-message'), 'unknown');
  // The link.
  assert.equal(stateOf({ link: { phase: 'failed', detail: 'timeout', failedSince: T0 - 5000 } }, 'link-down'), 'firing');
  assert.equal(stateOf({ link: { phase: 'failed', detail: 'timeout', failedSince: T0 - 5000 }, reached: false }, 'link-down'), 'unknown', 'a box never reached (ny5 from this PC) is not read');
  assert.equal(stateOf({ link: { phase: 'opening', detail: '', failedSince: null } }, 'link-down'), 'unknown', 'a first opening is not a failure');
  assert.equal(stateOf({ link: { phase: 'opening', detail: 'timeout', failedSince: T0 - 40_000 } }, 'link-down'), 'firing', 'a retry does not end a failure: only the link being up does');
  assert.equal(stateOf({ link: { phase: 'off', detail: 'collection is paused', failedSince: null } }, 'link-down'), 'unknown');
  // This PC's reads.
  assert.equal(stateOf({ collectors: { total: 60, failing: 2, backedOff: 1 } }, 'collectors'), 'firing');
  assert.equal(stateOf({ collectors: { total: 60, failing: 2, backedOff: 0 } }, 'collectors'), 'clear');
  assert.equal(stateOf({ collectors: { total: 0, failing: 0, backedOff: 0 } }, 'collectors'), 'unknown');
  // The read-only login.
  assert.equal(stateOf({ login: { state: 'refused', hasPassword: true } }, 'login-refused'), 'firing');
  assert.equal(stateOf({ login: { state: 'no password', hasPassword: false } }, 'login-refused'), 'clear', 'no password is a choice, not a fault');
  assert.equal(stateOf({ login: { state: 'waiting', hasPassword: true } }, 'login-refused'), 'unknown');
  // This PC.
  assert.equal(stateOf({}, 'core-fault', 'control', { fault: 'the database failed' }), 'firing');
  assert.equal(stateOf({}, 'accounts', 'control', { accounts: { connected: 5, usable: 0 } }), 'firing');
  assert.equal(stateOf({}, 'accounts', 'control', { accounts: { connected: 0, usable: 0 } }), 'clear', 'no account connected: nothing to run out');
  assert.equal(stateOf({}, 'accounts', 'control', { accounts: null }), 'unknown');
  // The logins of the accounts: what Claude Code answered, as counts and days.
  const logins = (over: { checked?: number; ended?: number; ends?: number[]; connected?: number }, limit: number | null = null): Finding => of(evaluate(facts({}, { accounts: { connected: 2, usable: 2, checked: 2, ended: 0, ends: [], ...over } }), { ...ALL_ON, 'claude-login': { on: true, limit } }), 'claude-login', 'control');
  assert.equal(logins({ ends: [T0 + 8 * 86_400_000, T0 + 40 * 86_400_000] }).state, 'clear');
  const soon = logins({ ends: [T0 + 6 * 86_400_000 + 3_600_000, T0 + 40 * 86_400_000] });
  assert.deepEqual([soon.state, soon.title, soon.evidence[1]], ['firing', '1 Claude login ends within 7 days', '1 ending within 7 days; the first in 6 days']);
  assert.equal(logins({ ends: [T0 + 6 * 86_400_000] }, 3).state, 'clear', 'a person set the limit to three days');
  const ended = logins({ ended: 1, ends: [T0 + 40 * 86_400_000] });
  assert.deepEqual([ended.state, ended.title], ['firing', '1 Claude login ended: log in again on the Accounts page']);
  assert.equal(logins({ ends: [] }).state, 'clear', 'a login whose end Claude Code does not give is not called ending');
  assert.equal(logins({ checked: 0 }).state, 'unknown', 'Claude Code answered for none of them');
  assert.equal(logins({ connected: 0, checked: 0 }).state, 'clear', 'no account connected: no login to end');
  assert.equal(stateOf({}, 'claude-login', 'control', { accounts: { connected: 2, usable: 2 } }), 'unknown', 'the logins were not asked');
  assert.equal(stateOf({}, 'claude-login', 'control', { accounts: null }), 'unknown');
  // Like the other rules about this PC, it is judged while collection is paused.
  assert.equal(of(evaluate(facts({}, { paused: true, accounts: { connected: 1, usable: 1, checked: 1, ended: 1, ends: [] } }), ALL_ON), 'claude-login', 'control').state, 'firing');
});

test('while nothing is read the estate is not judged: paused or without a source, only what is about this PC is', () => {
  const bad: Partial<SiteFacts> = { services: [{ service: 'pulse', label: 'Pulse', state: 'no answer', fresh: true }], clockLocked: { value: false, fresh: true }, seats: [seat({ guardian: { sees: false, killed: true, quoteStop: true, heartbeatAgeMs: null } })] };
  for (const over of [{ paused: true }, { source: 'off' }] as Partial<WatchFacts>[]) {
    const fs = evaluate(facts(bad, { ...over, fault: 'the database failed', accounts: { connected: 2, usable: 0 } }), ALL_ON);
    for (const f of fs) {
      if (f.rule === 'core-fault' || f.rule === 'accounts') assert.equal(f.state, 'firing');
      else { assert.equal(f.state, 'unknown', `${f.rule} ${f.subject} was judged while blind`); assert.equal(f.title, ''); assert.deepEqual(f.evidence, []); }
    }
  }
});

test('a rule setting: on or off and a limit inside the bounds; anything else is refused; one rule is off until a person wants it', () => {
  assert.deepEqual(RULES.filter((r) => !r.on).map((r) => r.id), ['build-behind']);
  assert.ok(!evaluate(facts()).some((f) => f.rule === 'build-behind'), 'a rule that is off gives no finding');
  assert.ok(!evaluate(facts(), { clock: { on: false, limit: null } }).some((f) => f.rule === 'clock'));
  assert.deepEqual(cleanRuleSetting('feed-stale', { on: true, limit: 5 }), { on: true, limit: 10 });
  assert.deepEqual(cleanRuleSetting('feed-stale', { on: false, limit: 99_999 }), { on: false, limit: 3600 });
  assert.deepEqual(cleanRuleSetting('feed-stale', { on: true, limit: 61.4 }), { on: true, limit: 61 });
  assert.deepEqual(cleanRuleSetting('clock', { on: false }), { on: false, limit: null });
  for (const [id, raw] of [['clock', { on: true, limit: 5 }], ['nope', { on: true }], ['clock', { on: 'yes' }], ['clock', null], ['feed-stale', { on: true, limit: '60' }], ['feed-stale', { on: true, limit: Number.NaN }], [7, { on: true }], ['__proto__', { on: true }]] as [unknown, unknown][]) {
    assert.equal(cleanRuleSetting(id, raw), null, JSON.stringify([id, raw]));
  }
  assert.equal(limitOf('feed-stale', {}), 60);
  assert.equal(limitOf('feed-stale', { 'feed-stale': { on: true, limit: 999_999 } }), 3600, 'a limit from a damaged setting is still inside the bounds');
  assert.equal(isOn('build-behind', { 'build-behind': { on: true, limit: null } }), true);
  // Every rule says what it is, and what it cannot see is said in words. What is not built is named.
  for (const r of RULES) { assert.ok(r.name.length > 3 && r.when.length > 20, r.id); assert.ok(/^[a-z-]+$/.test(r.id)); }
  assert.equal(new Set(RULES.map((r) => r.id)).size, RULES.length);
  assert.ok(NOT_WATCHED.length >= 3 && NOT_WATCHED.every((n) => n.why.length > 20));
});

test('the words of a finding hold names, counts and times: never a price, and nothing the facts do not hold', () => {
  const bad = facts({
    services: [{ service: 'pulse', label: 'Pulse', state: 'no answer', fresh: true }, { service: 'm', label: 'Meridian', state: '200', fresh: true }], builds: [{ service: 'a', sha: 'a'.repeat(40), dirty: true, fresh: true }, { service: 'b', sha: 'b'.repeat(40), dirty: false, fresh: true }],
    clockLocked: { value: false, fresh: true }, engine: { value: { coverHalt: 2, tpsHeld: 3, relay: { srcP99Ms: 900, clockLocked: false, fed: 4 } }, fresh: true },
    staleQuoted: [{ name: 'SX01Z6', ageS: 95.2 }], unhedged: { count: 2, oldestAt: T0 - 3_600_000, readAt: T0 }, critical: [{ type: 'WARDEN_ROW_TRIP', ts: T0 - 5000, seat: null }],
    login: { state: 'refused', hasPassword: true }, collectors: { total: 60, failing: 9, backedOff: 1 },
    seats: [seat({ held: ['SX01Z6', 'SX05Z6'], guardian: { sees: false, killed: true, quoteStop: true, heartbeatAgeMs: 400_000 } })],
  }, { fault: 'the database failed (disk full); reads cannot be logged, so none are made', accounts: { connected: 5, usable: 0, checked: 5, ended: 1, ends: [T0 + 3 * 86_400_000] }, master: 'c'.repeat(40) });
  // The link cannot be down while the rest is read, and a seat whose Guardian fired is not "dark" as well: their words are taken from other facts.
  const fs = [...evaluate(bad, ALL_ON).filter((f) => (f.subject.startsWith('aur') || f.subject === 'control') && f.rule !== 'link-down' && f.rule !== 'quoter-dark'),
    of(evaluate(facts({ seats: [seat({ held: ['SX01Z6', 'SX05Z6'] })] }), ALL_ON), 'quoter-dark', 'aur/MM'),
    of(evaluate(facts({ link: { phase: 'failed', detail: 'the forward ended (exit 255)', failedSince: T0 - 1000 } }), ALL_ON), 'link-down')];
  assert.deepEqual(fs.filter((f) => f.state !== 'firing').map((f) => f.rule), [], 'every rule fires on the event made for it');
  assert.equal(new Set(fs.map((f) => f.rule)).size, RULES.length);
  for (const f of fs) {
    assert.ok(f.title.length > 10 && f.title.length < 200 && f.evidence.length >= 1, f.rule);
    // A number in a finding is a count, a time or a build: no decimal figure appears, so no price can.
    for (const line of [f.title, ...f.evidence]) assert.ok(!/\d\.\d/.test(line), `${f.rule}: "${line}" holds a decimal figure`);
  }
});

// ------------------------------------------------------------------ the life of an incident

const adapter = (s: Store): WatchStore => ({
  incidentOpen: (i) => s.incidentOpen(i), incidentSeen: (id, ts, title, ev) => s.incidentSeen(id, ts, title, ev), incidentUnknown: (id, since) => s.incidentUnknown(id, since),
  incidentClose: (id, ts, by) => s.incidentClose(id, ts, by), incidentAck: (id, ts, by) => s.incidentAck(id, ts, by), incidentDiagnosis: (id, json) => s.incidentDiagnosis(id, json),
  incidentNote: (id, ts, by, text) => s.incidentNote(id, ts, by, text), incidentNotes: (id) => s.incidentNotes(id), incident: (id) => s.incident(id), incidents: (f) => s.incidents(f),
  incidentNoteCounts: (ids, at) => s.incidentNoteCounts(ids, at), getSetting: (key) => s.setting(key), setSetting: (key, value) => s.setSetting(key, value),
});
class FakeAsk implements Diagnoser {
  readonly asked: { question: string; by: string }[] = [];
  readonly items = new Map<string, ReturnType<Diagnoser['item']>>();
  refuse: string | null = null;
  ask(question: string, by: string): { id: string } {
    if (this.refuse !== null) throw new Error(this.refuse);
    this.asked.push({ question, by });
    const id = `q${this.asked.length}`;
    this.items.set(id, { state: 'thinking', answer: null, warnings: [], error: null, cards: [], model: 'fable', accountLabel: 'Account 1', paused: false });
    return { id };
  }
  item(id: string): ReturnType<Diagnoser['item']> { const x = this.items.get(id); if (!x) throw new Error('no such question'); return x; }
  finish(id: string, over: Partial<ReturnType<Diagnoser['item']>>): void { this.items.set(id, { ...this.item(id), ...over }); }
}
interface Bench { w: Watcher; store: Store; clock: { now: number }; state: { f: WatchFacts; source: string; paused: boolean; looking: boolean }; live: LiveEstate; ask: FakeAsk; step: (seconds: number) => void; open: () => J[]; all: () => J[] }
function bench(o: { store?: Store; ask?: boolean; f?: WatchFacts; at?: number; wrap?: (s: WatchStore) => WatchStore } = {}): Bench {
  const clock = { now: o.at ?? T0 };
  const store = o.store ?? new Store(':memory:', undefined, () => clock.now);
  const state = { f: o.f ?? facts(), source: 'live', paused: false, looking: true };
  const ask = new FakeAsk();
  const live = { get source() { return state.source; }, get paused() { return state.paused; }, wasLooking: () => state.looking, watchFacts: () => ({ ...state.f, now: clock.now, source: state.source, paused: state.paused }) } as unknown as LiveEstate;
  const w = new Watcher({ live, store: (o.wrap ?? ((x) => x))(adapter(store)), now: () => clock.now, ...(o.ask === false ? {} : { diagnoser: ask }) });
  const step = (seconds: number): void => { for (let i = 0; i < seconds; i++) { clock.now += 1000; w.tick(); } };
  return { w, store, clock, state, live, ask, step, open: () => rowsOf(w.list({ open: true })), all: () => rowsOf(w.list()) };
}
const CLOCK_OFF: Partial<SiteFacts> = { clockLocked: { value: false, fresh: true } };
const HALT: Partial<SiteFacts> = { engine: { value: { coverHalt: 2, tpsHeld: 0, relay: null }, fresh: true } };

test('an incident opens when its condition has held for the rule\'s time without a break, and not before', () => {
  const b = bench();
  b.w.tick();
  assert.deepEqual(b.open(), []);
  b.state.f = facts(HALT);                       // cover halt: critical, holds 10 s
  b.step(9);
  assert.deepEqual(b.open(), [], 'nine seconds are not ten');
  b.step(2);
  const [inc] = b.open();
  assert.ok(inc);
  assert.equal(inc['rule'], 'cover-halt'); assert.equal(inc['severity'], 'critical'); assert.equal(inc['site'], 'aur'); assert.equal(inc['seat'], null);
  assert.equal(inc['title'], 'AUR: covering is held on 2 instruments');
  assert.deepEqual(inc['evidence'], ['the engine reports a cover halt on 2 instruments']);
  assert.equal(inc['closed'], null); assert.equal(inc['acked'], null); assert.equal(inc['unknownSince'], null);
  // One incident, however long it holds; what it says follows the readings.
  b.state.f = facts({ engine: { value: { coverHalt: 5, tpsHeld: 0, relay: null }, fresh: true } });
  b.step(30);
  assert.equal(b.all().length, 1);
  assert.equal(b.open()[0]?.['title'], 'AUR: covering is held on 5 instruments');
  assert.equal(b.open()[0]?.['lastSeen'], b.clock.now);
  // A hold that is broken starts again: 8 s, one clear reading, 8 s is not 10 s. An unknown reading breaks it too.
  const c = bench();
  for (const gap of [facts(), facts({ engine: { value: null, fresh: false } })]) {
    c.state.f = facts(HALT); c.step(8);
    c.state.f = gap; c.step(1);
    c.state.f = facts(HALT); c.step(8);
    assert.deepEqual(c.open(), []);
    c.state.f = facts(); c.step(1);
  }
  // A rule with no hold opens at the first reading.
  const d = bench({ f: facts({ seats: [seat({ guardian: { sees: true, killed: true, quoteStop: false, heartbeatAgeMs: 1 } })] }) });
  d.w.tick();
  assert.equal(d.open()[0]?.['rule'], 'guardian-fired');
  assert.equal(d.open()[0]?.['seat'], 'MM');
});

test('an incident closes only after twenty seconds of clear, fresh readings; an old reading neither closes nor keeps it "seen"', () => {
  const b = bench({ f: facts(CLOCK_OFF) });
  b.step(61);
  const id = b.open()[0]?.['id'] as number;
  assert.ok(id > 0);
  b.state.f = facts();
  b.step(CLEAR_MS / 1000 - 1);
  assert.equal(b.open().length, 1, 'nineteen clear seconds are not twenty');
  // It comes back: the clear count starts again.
  b.state.f = facts(CLOCK_OFF); b.step(1);
  b.state.f = facts(); b.step(CLEAR_MS / 1000 - 1);
  assert.equal(b.open().length, 1);
  // The reading goes old: it stays open and says since when it cannot be checked.
  b.state.f = facts({ clockLocked: { value: true, fresh: false } });
  const before = b.open()[0]?.['lastSeen'];
  b.step(1);
  const since = b.clock.now;
  b.step(300);
  assert.equal(b.open().length, 1);
  assert.equal(b.open()[0]?.['unknownSince'], since);
  assert.equal(b.open()[0]?.['lastSeen'], before, 'an incident is not "seen" while its reading is old');
  // Fresh and clear again: twenty seconds from now, not from before.
  b.state.f = facts(); b.step(1);
  assert.equal(b.open()[0]?.['unknownSince'], null);
  b.step(CLEAR_MS / 1000 - 2);
  assert.equal(b.open().length, 1);
  b.step(2);
  assert.deepEqual(b.open(), []);
  const closed = b.all()[0] as J;
  assert.equal(closed['id'], id); assert.equal(closed['closedBy'], WATCHER); assert.equal(typeof closed['closed'], 'number');
  // The next occurrence is a new incident.
  b.state.f = facts(CLOCK_OFF); b.step(61);
  assert.equal(b.all().length, 2);
  assert.notEqual(b.open()[0]?.['id'], id);
});

test('paused, or with no source: nothing opens, nothing closes, and what is open says it is not being checked', () => {
  const b = bench({ f: facts(CLOCK_OFF) });
  b.step(61);
  assert.equal(b.open().length, 1);
  // The condition clears while collection is paused: the Watcher cannot know, so it does not close.
  b.state.paused = true; b.state.f = facts();
  b.step(120);
  assert.equal(b.open().length, 1);
  assert.equal(typeof b.open()[0]?.['unknownSince'], 'number');
  assert.equal(obj(b.w.summary())['blind'], 'collection is paused');
  // A new condition while paused opens nothing, however long.
  b.state.f = facts(HALT);
  b.step(120);
  assert.equal(b.all().length, 1);
  // The same without a source.
  b.state.paused = false; b.state.source = 'off';
  b.step(120);
  assert.equal(b.all().length, 1);
  assert.equal(obj(b.w.summary())['blind'], 'nothing is read');
  // Resumed: the halt has to hold its ten seconds from now, the clock its twenty clear seconds.
  b.state.source = 'live';
  b.step(5);
  assert.equal(b.all().length, 1);
  b.step(20);
  assert.deepEqual(b.open().map((r) => r['rule']), ['cover-halt']);
  // What is about this PC is judged even while paused: the Core's own fault is why it is paused.
  const c = bench({ f: facts({}, { fault: 'the database failed' }) });
  c.state.paused = true;
  c.w.tick();
  assert.deepEqual(c.open().map((r) => r['rule']), ['core-fault']);
});

test('a person: acknowledge keeps it open; a note is kept clean; closing by hand holds until the condition has cleared once', () => {
  const b = bench({ f: facts(CLOCK_OFF) });
  b.step(61);
  const id = b.open()[0]?.['id'] as number;
  const acked = b.w.ack(id, 'ohad');
  assert.equal(acked['ackedBy'], 'ohad'); assert.equal(acked['closed'], null);
  const first = acked['acked'];
  b.clock.now += 5000;
  assert.equal(b.w.ack(id, 'someone else')['acked'], first, 'the first acknowledgement stands');
  assert.equal(obj(b.w.summary())['unacked'], 0); assert.equal(obj(b.w.summary())['open'], 1);
  // Notes.
  const noted = b.w.note(id, '  checked with the desk\u0007: chrony restarted by ops  ', 'ohad');
  assert.deepEqual((noted['noteList'] as J[]).map((n) => [n['by'], n['text']]), [['ohad', 'checked with the desk : chrony restarted by ops']]);
  const crude = b.w.note(id, 'fine\nCL crude traded at 71.23 today\nend', 'ohad');
  assert.ok(!JSON.stringify(crude).includes('71.23'), 'a line that names crude with a number is not kept');
  assert.equal((crude['noteList'] as J[]).length, 2);
  for (const bad of ['', '   ', 'x'.repeat(1001), 7, null, undefined, ['a']]) assert.throws(() => b.w.note(id, bad, 'ohad'), ViewError);
  for (const bad of [0, -1, 1.5, '1', null, 99_999, Number.NaN]) { assert.throws(() => b.w.ack(bad, 'x'), ViewError); assert.throws(() => b.w.note(bad, 'a', 'x'), ViewError); assert.throws(() => b.w.close(bad, 'x'), ViewError); assert.throws(() => b.w.item(bad), ViewError); assert.throws(() => b.w.diagnose(bad, 'x'), ViewError); }
  assert.equal(rowsOf(b.w.list())[0]?.['notes'], 2);
  // Closed by hand while the clock is still unlocked: it is not opened again...
  const closed = b.w.close(id, 'ohad');
  assert.equal(closed['closedBy'], 'ohad');
  assert.throws(() => b.w.close(id, 'ohad'), /closed already/);
  b.step(600);
  assert.deepEqual(b.open(), []);
  assert.equal(b.all().length, 1);
  // ...until the condition has cleared once. Then a new occurrence is a new incident, after its hold.
  b.state.f = facts(); b.step(1);
  b.state.f = facts(CLOCK_OFF); b.step(59);
  assert.deepEqual(b.open(), []);
  b.step(2);
  assert.equal(b.open().length, 1);
  assert.equal(b.all().length, 2);
  // A note can still be added to a closed incident; it cannot be acknowledged into being open.
  assert.equal((b.w.note(id, 'closed by hand: known work on the box', 'ohad')['noteList'] as J[]).length, 3);
  assert.equal(b.w.item(id)['closedBy'], 'ohad');
});

test('a rule switched off closes its incidents and says why; a limit a person sets is used; both survive a restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mmctl-watch-'));
  const file = join(dir, 'w.db');
  const clock = { now: T0 };
  const store = new Store(file, undefined, () => clock.now);
  const b = bench({ store, f: facts({ ...CLOCK_OFF, staleQuoted: [{ name: 'SX01Z6', ageS: 95 }] }) });
  b.step(61);
  assert.deepEqual(b.open().map((r) => r['rule']).sort(), ['clock', 'feed-stale']);
  // The limit of the feed rule is raised above the age: the condition is clear from now on.
  const view = b.w.setRule('feed-stale', { on: true, limit: 120 });
  assert.equal(obj((view['rules'] as J[]).find((r) => r['id'] === 'feed-stale'))['on'], true);
  assert.equal(obj(obj((view['rules'] as J[]).find((r) => r['id'] === 'feed-stale'))['limit'])['value'], 120);
  b.step(21);
  assert.deepEqual(b.open().map((r) => r['rule']), ['clock']);
  for (const bad of [['feed-stale', { on: 1 }], ['nope', { on: true }], ['clock', { on: true, limit: 3 }]] as [unknown, unknown][]) assert.throws(() => b.w.setRule(bad[0], bad[1]), ViewError);
  // A restart of the Core: the open incident is still open, the settings are still set, and it closes by its condition.
  b.w.stop(); store.close();
  const store2 = new Store(file, undefined, () => clock.now);
  const c = bench({ store: store2, f: facts(CLOCK_OFF) });
  c.clock.now = b.clock.now;
  assert.deepEqual(c.open().map((r) => r['rule']), ['clock']);
  assert.equal(obj(obj((c.w.rulesView()['rules'] as J[]).find((r) => r['id'] === 'feed-stale'))['limit'])['value'], 120);
  c.step(5);
  assert.equal(c.all().length, 2, 'a restart opened nothing twice');
  // Switched off: closed at once, by the rule being off, and never judged again.
  c.w.setRule('clock', { on: false });
  c.step(1);
  assert.deepEqual(c.open(), []);
  assert.equal(c.all()[0]?.['closedBy'], 'rule switched off');
  c.step(120);
  assert.equal(c.all().length, 2);
  // Switched on again: the hold counts from now.
  c.w.setRule('clock', { on: true });
  c.step(59); assert.deepEqual(c.open(), []);
  c.step(2); assert.equal(c.open().length, 1);
  // A damaged setting in the database is not believed.
  store2.setSetting('watch.rules', '{"clock":{"on":"no"},"feed-stale":{"on":true,"limit":1e9},"x":1,"__proto__":{"on":false}}');
  store2.setSetting('watch.diagnosis', '{"auto":"yes"}');
  const d = bench({ store: store2 });
  const rules = d.w.rulesView()['rules'] as J[];
  assert.equal(obj(rules.find((r) => r['id'] === 'clock'))['on'], true);
  assert.equal(obj(obj(rules.find((r) => r['id'] === 'feed-stale'))['limit'])['value'], 3600);
  assert.equal(obj(d.w.rulesView()['diagnosis'])['auto'], false);
  d.w.stop(); c.w.stop(); store2.close();
});

test('an open incident whose subject is no longer judged stays open as not checked; it never closes by silence', () => {
  const b = bench({ f: facts({ seats: [seat({ guardian: { sees: true, killed: true, quoteStop: false, heartbeatAgeMs: 1 } })] }) });
  b.w.tick();
  assert.equal(b.open().length, 1);
  b.state.f = facts({ seats: [] });   // the seat is no longer listed at the site
  b.step(120);
  assert.equal(b.open().length, 1);
  assert.equal(typeof b.open()[0]?.['unknownSince'], 'number');
});

// ------------------------------------------------------------------ first diagnosis

test('first diagnosis: never by itself unless a person switched it on; a person can ask; the answer is kept with the incident', () => {
  const b = bench({ f: facts(HALT) });
  b.step(11);
  const id = b.open()[0]?.['id'] as number;
  assert.equal(b.ask.asked.length, 0, 'automatic diagnosis is off until a person switches it on');
  assert.equal(b.open()[0]?.['diagnosis'], null);
  assert.equal(b.w.item(id)['canDiagnose'], true);
  const asked = b.w.diagnose(id, 'ohad');
  assert.equal(obj(asked['diagnosis'])['state'], 'asked'); assert.equal(obj(asked['diagnosis'])['by'], 'ohad');
  assert.equal(b.ask.asked.length, 1);
  // The question is the Watcher's own words about what it read: the rule, the site, the evidence. Nothing a person typed.
  const q = b.ask.asked[0]?.question ?? '';
  assert.match(q, /^Incident at AUR: AUR: covering is held on 2 instruments\. The Watcher read: the engine reports a cover halt on 2 instruments\./);
  assert.ok(q.length <= 990);
  assert.throws(() => b.w.diagnose(id, 'ohad'), /already awaited/);
  b.step(3);
  assert.equal(obj(b.w.item(id)['diagnosis'])['state'], 'asked');
  b.ask.finish('q1', { state: 'done', answer: 'The engine holds covering on two instruments [E1].\nCL crude was at 71.23\nCheck the cover log first.', warnings: ['one mark had no card'], cards: [{ id: 'E1', title: 'AUR engine' }] });
  b.step(1);
  const d = obj(b.w.item(id)['diagnosis']);
  assert.equal(d['state'], 'done'); assert.equal(d['model'], 'fable'); assert.equal(d['account'], 'Account 1'); assert.equal(d['doneAt'], b.clock.now);
  assert.match(String(d['answer']), /holds covering on two instruments \[E1\]/);
  assert.ok(!String(d['answer']).includes('71.23'), 'a line that names crude with a number is not kept');
  assert.deepEqual(d['warnings'], ['one mark had no card']); assert.deepEqual(d['cards'], [{ id: 'E1', title: 'AUR engine' }]);
  // Asked again after it is done: allowed, and the new one replaces it.
  b.w.diagnose(id, 'ohad');
  b.ask.finish('q2', { state: 'failed', error: 'the run ended with an error' });
  b.step(1);
  assert.equal(obj(b.w.item(id)['diagnosis'])['state'], 'failed'); assert.equal(obj(b.w.item(id)['diagnosis'])['error'], 'the run ended with an error');
  // The AI is busy: a person is told now, and nothing is left waiting in their name.
  b.ask.refuse = 'another question is being answered';
  assert.throws(() => b.w.diagnose(id, 'ohad'), /cannot be asked now: another question/);
  assert.equal(obj(b.w.item(id)['diagnosis'])['state'], 'not asked');
  b.step(30);
  assert.equal(b.ask.asked.length, 2);
  // An answer made while collection was paused says so.
  b.ask.refuse = null;
  b.w.diagnose(id, 'ohad');
  b.ask.finish('q3', { state: 'done', answer: 'Nothing fresh.', paused: true });
  b.step(1);
  assert.match((obj(b.w.item(id)['diagnosis'])['warnings'] as string[]).join(' '), /Collection was paused/);
  // Without an AI wired, the page is told so.
  const c = bench({ f: facts(HALT), ask: false });
  c.step(11);
  assert.equal(c.w.item(c.open()[0]?.['id'])['canDiagnose'], false);
  assert.throws(() => c.w.diagnose(c.open()[0]?.['id'], 'ohad'), /no AI is wired/);
});

test('automatic first diagnosis: only the severities chosen, six an hour at most, a busy AI is tried again for ten minutes and then given up', () => {
  const b = bench();
  for (const bad of [{ auto: 'yes', severities: [] }, { auto: true }, { auto: true, severities: ['urgent'] }, null, 7]) assert.throws(() => b.w.setDiagnosis(bad), ViewError);
  const set = b.w.setDiagnosis({ auto: true, severities: ['high', 'critical', 'critical'] });
  assert.deepEqual(obj(set['diagnosis'])['severities'], ['critical', 'high']);
  // A medium incident (two builds) is not asked about; a critical one is, in the Watcher's name.
  b.state.f = facts({ builds: [{ service: 'a', sha: 'a', dirty: false, fresh: true }, { service: 'b', sha: 'b', dirty: false, fresh: true }] });
  b.step(61);
  assert.equal(b.open().length, 1); assert.equal(b.ask.asked.length, 0);
  b.state.f = facts(HALT); b.step(11);
  assert.equal(b.ask.asked.length, 1); assert.equal(b.ask.asked[0]?.by, WATCHER);
  // Six an hour: the seventh incident is not asked about, and says why; a person still can.
  const seats = ['MM', 'SP_SECTORS', 'CREDIT_FUTURES', 'ROLL', 'CRYPTO_CFE'] as const;
  b.state.f = facts({ ...HALT, seats: seats.map((g2) => seat({ group: g2, label: g2, guardian: { sees: true, killed: true, quoteStop: false, heartbeatAgeMs: 1 } })) });
  b.step(1);
  assert.equal(b.ask.asked.length, AUTO_PER_HOUR);
  b.state.f = { ...b.state.f, sites: [b.state.f.sites[0] as SiteFacts, site('ny51', { engine: { value: { coverHalt: 1, tpsHeld: 0, relay: null }, fresh: true } })] };
  b.step(11);
  assert.equal(b.ask.asked.length, AUTO_PER_HOUR);
  const seventh = b.open().find((r) => r['subject'] === 'ny51' && r['rule'] === 'cover-halt') as J;
  assert.equal(obj(seventh['diagnosis'])['state'], 'not asked');
  assert.match(String(obj(seventh['diagnosis'])['error']), /at most 6 first diagnoses an hour/);
  b.w.diagnose(seventh['id'], 'ohad');
  assert.equal(b.ask.asked.length, AUTO_PER_HOUR + 1);
  // An hour later the Watcher may ask again. The AI is busy: it waits and tries again, then gives up after ten minutes.
  b.clock.now += 3_600_000;
  const c = bench();
  c.w.setDiagnosis({ auto: true, severities: ['critical'] });
  c.ask.refuse = 'another question is being answered';
  c.state.f = facts(HALT); c.step(11);
  const id = c.open()[0]?.['id'] as number;
  assert.equal(obj(c.w.item(id)['diagnosis'])['state'], 'waiting');
  c.step(60);
  assert.equal(obj(c.w.item(id)['diagnosis'])['state'], 'waiting');
  c.ask.refuse = null; c.step(1);
  assert.equal(obj(c.w.item(id)['diagnosis'])['state'], 'asked'); assert.equal(c.ask.asked.length, 1);
  const e = bench();
  e.w.setDiagnosis({ auto: true, severities: ['critical'] });
  e.ask.refuse = 'no account has room';
  e.state.f = facts(HALT); e.step(11 + DIAGNOSIS_WAIT_MS / 1000 + 2);
  const d = obj(e.w.item(e.open()[0]?.['id'])['diagnosis']);
  assert.equal(d['state'], 'not asked'); assert.match(String(d['error']), /could not be asked: no account has room/);
  e.ask.refuse = null; e.step(60);
  assert.equal(e.ask.asked.length, 0, 'given up is given up: it is not asked an hour later, out of the blue');
  // An incident that closed while its diagnosis waited is not asked about afterwards.
  const g = bench();
  g.w.setDiagnosis({ auto: true, severities: ['critical'] });
  g.ask.refuse = 'busy'; g.state.f = facts(HALT); g.step(11);
  g.state.f = facts(); g.step(21); g.ask.refuse = null; g.step(5);
  assert.equal(g.ask.asked.length, 0);
  assert.equal(obj(g.all()[0]?.['diagnosis'])['state'], 'not asked');
});

// ------------------------------------------------------------------ the views

test('the lists: filters, pages, the summary worst first, marks for the scrubber, and a moment shown as it stood', () => {
  const b = bench({ f: facts({ ...HALT, ...CLOCK_OFF }) });
  b.step(11);
  const tHalt = b.clock.now;
  b.step(50);
  const tClock = b.clock.now;
  const ny = site('ny51', { engine: { value: { coverHalt: 0, tpsHeld: 2, relay: null }, fresh: true } });
  b.state.f = { ...facts(CLOCK_OFF), sites: [site('aur', CLOCK_OFF), ny] };
  b.step(31);
  const tAll = b.clock.now;
  const haltId = b.all().find((r) => r['rule'] === 'cover-halt')?.['id'] as number;
  b.w.ack(haltId, 'ohad'); b.w.note(haltId, 'seen', 'ohad');
  assert.deepEqual(b.all().map((r) => [r['rule'], r['site'], r['closed'] === null]), [['tps-hold', 'ny51', true], ['clock', 'aur', true], ['cover-halt', 'aur', false]]);
  assert.deepEqual(rowsOf(b.w.list({ open: false })).map((r) => r['rule']), ['cover-halt']);
  assert.deepEqual(rowsOf(b.w.list({ site: 'ny51' })).map((r) => r['rule']), ['tps-hold']);
  assert.deepEqual(rowsOf(b.w.list({ rule: 'clock' })).map((r) => r['rule']), ['clock']);
  assert.deepEqual(rowsOf(b.w.list({ severity: 'critical' })).map((r) => r['rule']), ['cover-halt']);
  const page = b.w.list({ limit: 2 });
  assert.equal(rowsOf(page).length, 2); assert.equal(page['more'], true);
  assert.deepEqual(rowsOf(b.w.list({ limit: 2, beforeId: rowsOf(page)[1]?.['id'] })).map((r) => r['rule']), ['cover-halt']);
  for (const bad of [{ open: 'yes' }, { site: 'nowhere' }, { rule: 'x' }, { severity: 'urgent' }, { beforeId: 0 }, { beforeId: 1.5 }]) assert.throws(() => b.w.list(bad), ViewError, JSON.stringify(bad));
  // The summary: what is open now, the worst first.
  const s = obj(b.w.summary());
  assert.equal(s['open'], 2); assert.equal(s['worst'], 'high'); assert.equal(s['unacked'], 2);
  assert.deepEqual(s['bySeverity'], { critical: 0, high: 1, medium: 1, low: 0 });
  assert.deepEqual((s['top'] as J[]).map((r) => r['rule']), ['clock', 'tps-hold']);
  // Marks: when each opened and closed.
  const marks = rowsOf(b.w.marks(T0));
  assert.equal(marks.length, 3);
  assert.deepEqual(Object.keys(marks[0] as J).sort(), ['closed', 'id', 'opened', 'severity', 'title']);
  assert.equal(rowsOf(b.w.marks(tAll + 1)).length, 2, 'only what was still open, or closed since');
  // A moment: what was open then, as it stood then. What happened to it afterwards is not shown.
  const then = b.w.list({ open: true }, tClock - 5000);
  assert.deepEqual(rowsOf(then).map((r) => r['rule']), ['cover-halt'], 'the clock incident had not opened, the halt had not closed');
  assert.deepEqual(then['replay'], { at: tClock - 5000, covered: true });
  const halt = rowsOf(then)[0] as J;
  assert.equal(halt['closed'], null); assert.equal(halt['closedBy'], null); assert.equal(halt['acked'], null, 'the acknowledgement came later');
  assert.deepEqual(rowsOf(b.w.list({}, tHalt - 1)), []);
  assert.deepEqual(rowsOf(b.w.list({ open: false }, tClock)).map((r) => r['rule']), []);
  assert.deepEqual(rowsOf(b.w.list({ open: false }, tAll)).map((r) => r['rule']), ['cover-halt']);
  assert.throws(() => b.w.item(haltId, tHalt - 1), /no such incident at that moment/);
  const item = b.w.item(haltId, tClock);
  assert.deepEqual(item['noteList'], [], 'the note came later'); assert.equal(item['notes'], 0); assert.deepEqual(item['replay'], { at: tClock, covered: true });
  assert.equal(rowsOf(b.w.list({}, tClock)).find((r) => r['id'] === haltId)?.['notes'], 0, 'the list counts the notes of the moment, not those written later');
  assert.equal(rowsOf(b.w.list({})).find((r) => r['id'] === haltId)?.['notes'], 1);
  // A moment the application was not looking at: the list says so, because nothing was judged then.
  b.state.looking = false;
  assert.deepEqual(b.w.list({ open: true }, tClock - 5000)['replay'], { at: tClock - 5000, covered: false });
  assert.deepEqual(b.w.item(haltId, tClock)['replay'], { at: tClock, covered: false });
  b.state.looking = true;
  assert.equal(typeof item['wordsAt'], 'number');
  assert.equal((b.w.item(haltId)['noteList'] as J[]).length, 1);
  // A diagnosis at a moment before its answer: it had only been asked. Before it was asked: nothing.
  const clockId = b.open().find((r) => r['rule'] === 'clock')?.['id'] as number;
  b.w.diagnose(clockId, 'ohad'); const tAsked = b.clock.now;
  b.step(10);
  b.ask.finish('q1', { state: 'done', answer: 'The clock is not locked.' }); b.step(1);
  assert.equal(obj(b.w.item(clockId)['diagnosis'])['state'], 'done');
  const mid = obj(b.w.item(clockId, tAsked + 5000)['diagnosis']);
  assert.equal(mid['state'], 'asked'); assert.equal(mid['answer'], null);
  assert.equal(b.w.item(clockId, tAsked - 1)['diagnosis'], null);
  // The rules as the page shows them: each with how many subjects it holds for now.
  const rv = b.w.rulesView();
  const rule = (id: string): J => obj((rv['rules'] as J[]).find((r) => r['id'] === id));
  assert.equal(rule('clock')['firing'], 1); assert.equal(rule('tps-hold')['firing'], 1); assert.equal(rule('cover-halt')['firing'], 0);
  assert.equal(rule('build-behind')['on'], false);
  assert.deepEqual(rule('feed-stale')['limit'], { name: 'No tick for', unit: 's', dflt: 60, min: 10, max: 3600, value: 60 });
  assert.equal(rv['clearS'], 20); assert.equal((rv['notWatched'] as unknown[]).length, NOT_WATCHED.length);
});

test('what the audit found: a hand-close holds across a restart, one incident per condition, a clock set back, the count of what was not judged', () => {
  // Closed by hand while the clock is still unlocked; then the Core restarts. The condition has not cleared: nothing opens.
  const a = bench({ f: facts(CLOCK_OFF) });
  a.step(61);
  a.w.close(a.open()[0]?.['id'], 'ohad');
  const a2 = bench({ store: a.store, f: facts(CLOCK_OFF), at: a.clock.now });
  a2.step(600);
  assert.deepEqual(a2.open(), [], 'the restart forgot that a person closed it');
  assert.equal(a2.all().length, 1);
  // Once it has cleared, a new occurrence is a new incident, and the next restart remembers that too.
  a2.state.f = facts(); a2.step(1);
  const a3 = bench({ store: a.store, f: facts(CLOCK_OFF), at: a2.clock.now });
  a3.step(62);
  assert.equal(a3.open().length, 1);
  // Two open rows for one condition (a start whose read of the database failed) become one; the oldest stays.
  const store = new Store(':memory:', undefined, () => T0);
  const row = { rule: 'clock', subject: 'aur', site: 'aur', seat: null, severity: 'high', title: 'AUR: the clock is not locked', opened: T0 - 5000, evidence: ['x'] };
  const first = store.incidentOpen(row); const second = store.incidentOpen({ ...row, opened: T0 - 1000 });
  const d = bench({ store, f: facts(CLOCK_OFF) });
  assert.deepEqual(d.open().map((r) => r['id']), [first]);
  assert.equal(d.w.item(second)['closedBy'], 'a duplicate of an open incident');
  // A start that could not read what is open does not open it a second time: the row that is there is taken up.
  const store2 = new Store(':memory:', undefined, () => T0);
  const there = store2.incidentOpen(row);
  let failing = true;
  const e = bench({ store: store2, f: facts(CLOCK_OFF), wrap: (x) => ({ ...x, incidents: (f) => (failing && f?.rule === undefined ? [] : x.incidents(f)) }) });
  failing = false;
  e.step(70);
  assert.deepEqual(store2.incidents({ open: true }).map((r) => r.id), [there]);
  assert.equal(store2.incidents({}).length, 1);
  // The PC's clock is set back ten minutes in the middle of a hold: the hold starts again, it does not become ten minutes longer.
  const c = bench({ f: facts(HALT) });
  c.step(5);
  c.clock.now -= 600_000;
  c.step(12);
  assert.deepEqual(c.open().map((r) => r['rule']), ['cover-halt']);
  // ...and in the middle of the twenty clear seconds: the same.
  c.state.f = facts(); c.step(5);
  c.clock.now -= 600_000;
  c.step(22);
  assert.deepEqual(c.open(), []);
  // What was not judged is counted, so that "no incident is open" is never said alone: here the Guardian of one seat was not read.
  const n = bench({ f: facts({ seats: [seat({ guardian: null })] }) });
  n.step(1);
  assert.deepEqual(n.open(), []);
  assert.equal(obj(n.w.summary())['notJudged'], 2, 'presence and guardian-fired of that seat');
  assert.equal(n.w.list({ open: true })['notJudged'], 2);
  const pres = (obj(n.w.rulesView())['rules'] as J[]).find((r) => r['id'] === 'presence') as J;
  assert.deepEqual([pres['firing'], pres['notJudged'], pres['clear']], [0, 1, 1]);
  n.state.paused = true; n.step(1);
  assert.equal(obj(n.w.summary())['notJudged'], 0, 'while paused the page says "not judging", not a count');
  // One finding that cannot be written does not end the round for the others.
  let broke = 0;
  const f = bench({ f: facts({ ...HALT, ...CLOCK_OFF }), wrap: (x) => ({ ...x, incidentOpen: (i) => { if (i.rule === 'cover-halt') { broke++; throw new Error('disk'); } return x.incidentOpen(i); } }) });
  f.step(62);
  assert.ok(broke > 0);
  assert.deepEqual(f.open().map((r) => r['rule']), ['clock']);
});

test('what the audit found: an awaited diagnosis is always collected or given up; what is kept and sent is cleaned like an evidence card; notes have an end', () => {
  // An incident that closed three hours ago: a person asks, the answer comes, and it is collected.
  const b = bench({ f: facts(CLOCK_OFF) });
  b.step(61);
  const id = b.open()[0]?.['id'] as number;
  b.state.f = facts(); b.step(25);
  assert.deepEqual(b.open(), []);
  b.clock.now += 3 * 3_600_000;
  b.w.diagnose(id, 'ohad');
  b.ask.finish('q1', { state: 'done', answer: 'The clock \u0000was not locked.' });
  b.step(1);
  const d = obj(b.w.item(id)['diagnosis']);
  assert.equal(d['state'], 'done'); assert.equal(d['answer'], 'The clock  was not locked.');
  // One that never answers is given up after an hour, and can be asked again.
  b.w.diagnose(id, 'ohad');
  assert.throws(() => b.w.diagnose(id, 'ohad'), /already awaited/);
  b.clock.now += 3_600_000 + 5000; b.step(1);
  const gone = obj(b.w.item(id)['diagnosis']);
  assert.equal(gone['state'], 'failed'); assert.match(String(gone['error']), /No answer came within an hour/);
  b.w.diagnose(id, 'ohad');
  assert.equal(b.ask.asked.length, 3);
  // The words of the link and of a fault come from programs: an address or a host name in them is not kept, and not sent to the AI.
  const c = bench({ f: facts({ link: { phase: 'failed', detail: 'ssh: connect to host 10.20.30.40 port 22: Connection timed out', failedSince: T0 } }, { fault: 'the database failed (open /mnt/c/Users/x: password=hunter2hunter2)' }) });
  c.step(31);
  const link = c.open().find((r) => r['rule'] === 'link-down') as J; const fault = c.open().find((r) => r['rule'] === 'core-fault') as J;
  assert.ok(link && fault);
  c.w.diagnose(link['id'], 'ohad');
  c.w.note(link['id'], 'called ops\nthe box is 10.20.30.40, token=abcdef0123456789abcdef0123456789\nback at ten', 'ohad');
  const kept = JSON.stringify([c.all(), c.w.item(link['id']), c.w.item(fault['id']), c.ask.asked]);
  for (const bad of ['10.20.30.40', 'hunter2hunter2', 'abcdef0123456789abcdef0123456789']) assert.ok(!kept.includes(bad), `${bad} was kept or sent`);
  assert.match(kept, /called ops/); assert.match(kept, /back at ten/);
  // A note that only fits after cleaning is still too long; an incident holds two hundred notes, all of them shown.
  assert.throws(() => c.w.note(link['id'], `password=${'x'.repeat(1000)}`, 'ohad'), /1 to 1000 characters/);
  for (let i = 1; i < MAX_NOTES; i++) c.w.note(link['id'], `note ${i}`, 'ohad');
  assert.equal((c.w.item(link['id'])['noteList'] as J[]).length, MAX_NOTES);
  assert.throws(() => c.w.note(link['id'], 'one more', 'ohad'), /200 notes at most/);
});

// ------------------------------------------------------------------ events, through the real readers

const flush = async (): Promise<void> => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
interface Rig { live: LiveEstate; w: Watcher; fx: Fixture; clock: { now: number }; run: (seconds: number) => Promise<void>; open: (rule?: string) => J[]; all: () => J[] }
async function rig(seconds: number, before: (fx: Fixture) => void = () => undefined): Promise<Rig> {
  const clock = { now: T0 };
  const fx = loadFixture(SAMPLE);
  before(fx);
  const live = new LiveEstate({ source: { kind: 'replay', file: SAMPLE }, now: () => clock.now, transport: new ReplayTransport(fx), runner: new ReplayBoxRunner(fx) });
  const w = new Watcher({ live, store: live.watchStore(), now: () => clock.now });
  const inner = live as unknown as { collector: { tick: () => void } };
  const run = async (s: number): Promise<void> => {
    for (let i = 0; i < s * 4; i++) {
      if (i % 20 === 0) { live.loginTick(); await flush(); }
      inner.collector.tick(); await flush();
      clock.now += 250;
      if (i % 4 === 3) w.tick();
    }
  };
  await run(seconds);
  return { live, w, fx, clock, run, open: (rule) => rowsOf(w.list({ open: true, limit: 500 })).filter((r) => rule === undefined || r['rule'] === rule), all: () => rowsOf(w.list({ limit: 500 })) };
}
/** Changes what a "box" of the sample answers on one route, from now on. */
function answer(fx: Fixture, s: Site, port: number, path: string, edit: (body: string) => string | null): number {
  let n = 0;
  for (const r of fx.http) {
    if (r.url !== `http://127.0.0.1:${SITE_BASE[s] + port}${path}`) continue;
    const next = edit(r.body ?? '');
    const rec = r as { error?: string; body?: string };
    if (next === null) { rec.error = 'unreachable'; } else { delete rec.error; rec.body = next; }
    n++;
  }
  assert.ok(n > 0, `the sample has no answer for ${s} ${port}${path}`);
  return n;
}
const json = (edit: (v: J) => void) => (body: string): string => { const v = JSON.parse(body) as J; edit(v); return JSON.stringify(v); };
const metric = (name: string, value: number) => (body: string): string => { const re = new RegExp(`^${name.replace(/[{}"]/g, '\\$&')} .*$`, 'm'); assert.ok(re.test(body), `the sample has no line ${name}`); return body.replace(re, `${name} ${value}`); };
const MERIDIAN = 80; const SENTINEL = 81; const PULSE = 82; const ENGINE = 94;

test('the sample as it is: the Watcher opens what the sample was made to show, and nothing about a box never reached', async () => {
  const r = await rig(180);
  const open = r.open().map((x) => `${String(x['rule'])} ${String(x['subject'])}`).sort();
  // Made into the sample on purpose: a Guardian that fired on the Roll seat with a CRITICAL message, a lot without its hedge, a dark card in New York.
  assert.deepEqual(open, ['critical-message aur', 'critical-message ny51', 'guardian-fired aur/ROLL', 'naked-lot aur', 'naked-lot ny51', 'quoter-dark ny51/CRYPTO_CFE']);
  // NY5 answers nothing in the sample, as it does from this PC: it is "not read", and no incident says it went down.
  assert.ok(!r.all().some((x) => x['site'] === 'ny5'));
  const roll = r.open('guardian-fired')[0] as J;
  assert.equal(roll['title'], 'Roll at AUR: its Guardian watchdog fired and was not re-armed'); assert.equal(roll['seat'], 'ROLL'); assert.equal(roll['severity'], 'high');
  assert.deepEqual(roll['evidence'], ['watchdog state: killed', 'a quote-stop was sent', 'gateway closed']);
  // The Roll seat is dark on purpose (TRADER off, gateway closed): no "quoter dark", no "presence".
  assert.deepEqual(r.open('quoter-dark').map((x) => x['subject']), ['ny51/CRYPTO_CFE']);
  assert.deepEqual(r.open('presence'), []);
  // Nothing the views may not hold is in an incident: no market price, no crude, no account, no host, no token.
  const text = JSON.stringify([r.all(), r.w.summary(), r.w.marks(0), ...r.all().map((x) => r.w.item(x['id']))]);
  for (const bad of ['987.65', '71.23', 'CLF7', 'ACC-SAMPLE', 'sample-ledger-host', REPLAY_TOKEN, 'Bearer ', '512.5', '127.0.0.1']) assert.ok(!text.includes(bad), `an incident holds ${bad}`);
  // The same incidents are a reading on the menu of Ask and the chats: a card made by the Core, cleaned like every card.
  const card = reading({ tool: 'incidents' }, r.live, new Knowledge({ file: ':memory:', roots: {} }));
  assert.match(card.text, /incidents the Watcher's fixed rules opened: 6 open now, 0 closed in the last 24 hours/);
  assert.match(card.text, /OPEN \[high\] Roll at AUR: its Guardian watchdog fired and was not re-armed \(rule guardian-fired; opened 2026-12-14 18:0\d:\d\d UTC\)/);
  assert.match(card.text, /read: watchdog state: killed/);
  assert.equal(card.ok, true);
  assert.ok(!/\bOLD\b|old reading/i.test(card.text.split('\n').slice(1).join('\n')), 'a fresh incidents reading is marked old');
  for (const bad of ['987.65', '71.23', 'CLF7', 'ACC-SAMPLE', 'sample-ledger-host', REPLAY_TOKEN, '512.5']) assert.ok(!card.text.includes(bad), `the incidents reading holds ${bad}`);
  // The CRITICAL message of 17:54 is ten minutes old at 18:04: its incident closes by itself, twenty seconds later.
  await r.run(150);
  assert.deepEqual(r.open('critical-message'), []);
  const closed = r.all().filter((x) => x['rule'] === 'critical-message');
  assert.equal(closed.length, 2);
  for (const c of closed) { assert.equal(c['closedBy'], WATCHER); assert.ok((c['closed'] as number) >= Date.parse('2026-12-14T18:04:20Z') && (c['closed'] as number) <= Date.parse('2026-12-14T18:04:45Z')); }
});

/** One event: the box's answer changes, the incident must open (after the rule's hold) with these words; the answer goes back, it must close. */
async function event(o: { rule: RuleId; subject: string; apply: (fx: Fixture) => void; undo: (fx: Fixture) => void; title: RegExp; evidence?: RegExp; openWithin: number; closeWithin: number; r?: Rig }): Promise<Rig> {
  const r = o.r ?? await rig(45);
  const mine = (): J[] => r.open(o.rule).filter((x) => x['subject'] === o.subject);
  assert.deepEqual(mine(), [], `${o.rule} is open before its event`);
  const others = r.open().map((x) => x['id']);
  const t = r.clock.now;
  o.apply(r.fx);
  await r.run(o.openWithin);
  const inc = mine()[0];
  assert.ok(inc, `${o.rule} did not open within ${o.openWithin} s of its event`);
  assert.match(String(inc['title']), o.title);
  if (o.evidence) assert.match((inc['evidence'] as string[]).join(' ; '), o.evidence);
  const def = RULES.find((x) => x.id === o.rule);
  assert.ok((inc['opened'] as number) - t >= (def?.holdMs ?? 0), `${o.rule} opened before its hold of ${(def?.holdMs ?? 0) / 1000} s`);
  assert.equal(inc['severity'], def?.severity);
  // The event of one rule opens that rule's incident for that subject, and no other of the same rule.
  assert.deepEqual(r.open(o.rule).map((x) => x['subject']).filter((s) => s !== o.subject && !others.includes(r.open(o.rule).find((x) => x['subject'] === s)?.['id'])), []);
  const t2 = r.clock.now;
  o.undo(r.fx);
  await r.run(o.closeWithin);
  assert.deepEqual(mine(), [], `${o.rule} did not close within ${o.closeWithin} s of the end of its event`);
  const row = r.all().find((x) => x['id'] === inc['id']) as J;
  assert.equal(row['closedBy'], WATCHER);
  assert.ok((row['closed'] as number) - t2 >= CLEAR_MS, `${o.rule} closed before twenty clear seconds`);
  return r;
}

test('event: a service stops answering its health check, then answers again', async () => {
  let saved = '';
  await event({
    rule: 'service-down', subject: 'aur', openWithin: 75, closeWithin: 60, title: /^AUR: Pulse does not answer$/, evidence: /Meridian: answers ; Sentinel: answers ; Pulse: health says no answer/,
    apply: (fx) => { answer(fx, 'aur', PULSE, '/health', (b) => { saved = b; return null; }); },
    undo: (fx) => { answer(fx, 'aur', PULSE, '/health', () => saved); },
  });
});

test('event: one service of a box runs another build, then the same again', async () => {
  const other = 'f'.repeat(40);
  await event({
    rule: 'build-drift', subject: 'ny51', openWithin: 200, closeWithin: 200, title: /^NY51: services run 2 different builds$/, evidence: /sentinel: fffffffff/,
    apply: (fx) => { answer(fx, 'ny51', SENTINEL, '/api/v1/build-info', json((v) => { v['git_sha'] = other; })); },
    undo: (fx) => { answer(fx, 'ny51', SENTINEL, '/api/v1/build-info', json((v) => { v['git_sha'] = '0123456789abcdef0123456789abcdef01234567'; })); },
  });
});

test('event: a seat with TRADER on and an open gateway stops resting orders on an enabled card', async () => {
  let saved: unknown[] = [];
  await event({
    r: await rig(150), rule: 'quoter-dark', subject: 'aur/MM', openWithin: 150, closeWithin: 45, title: /^MM at AUR: 1 enabled card rests no order$/, evidence: /TRADER is on, the gateway is open, no blackout window is on ; enabled and resting nothing: SX01Z6 ;/,
    apply: (fx) => { answer(fx, 'aur', MERIDIAN, '/api/v1/orders/working-top', json((v) => { saved = v['rows'] as unknown[]; v['rows'] = saved.filter((x) => obj(x)['instrument_id'] !== 101); })); },
    undo: (fx) => { answer(fx, 'aur', MERIDIAN, '/api/v1/orders/working-top', json((v) => { v['rows'] = saved; })); },
  });
});

test('event: the feed of an instrument our orders rest on stops ticking', async () => {
  const quote = (stale: boolean, age: number) => json((v) => { for (const q of v['quotes'] as J[]) if (q['instrument_id'] === 102) { q['is_stale'] = stale; q['real_tick_age_ms'] = age; } });
  const r = await event({
    rule: 'feed-stale', subject: 'aur', openWithin: 90, closeWithin: 60, title: /^AUR: 1 quoted instrument without a market-data tick$/, evidence: /^SX02Z6: no tick for \d+ s, and our orders rest on it$/,
    apply: (fx) => { answer(fx, 'aur', MERIDIAN, '/api/v1/market/quotes', quote(true, 95_000)); },
    undo: (fx) => { answer(fx, 'aur', MERIDIAN, '/api/v1/market/quotes', quote(false, 600)); },
  });
  // The sample also holds an instrument with no tick for 95 s that we rest nothing on (a closed market looks like that): never flagged.
  assert.ok(!r.all().some((x) => x['rule'] === 'feed-stale' && (x['evidence'] as string[]).some((l) => l.startsWith('SX08Z6'))));
});

test('events at the engine: the relay runs late, covering is held, orders are held at the rate limit', async () => {
  let r = await event({
    rule: 'relay', subject: 'aur', openWithin: 90, closeWithin: 60, title: /^AUR: the relay of New York books runs 900 ms late$/, evidence: /lag at the source 900 ms \(p99\), limit 250 ms ; clock locked ; \d+ books fed/,
    apply: (fx) => { answer(fx, 'aur', ENGINE, '/metrics', metric('apex_relay_src_lag_p99_ms', 900)); },
    undo: (fx) => { answer(fx, 'aur', ENGINE, '/metrics', metric('apex_relay_src_lag_p99_ms', 14)); },
  });
  r = await event({
    r, rule: 'relay', subject: 'aur', openWithin: 90, closeWithin: 60, title: /^AUR: the relay of New York books has no locked clock$/, evidence: /clock not locked: the lag cannot be measured across hosts/,
    apply: (fx) => { answer(fx, 'aur', ENGINE, '/metrics', metric('apex_relay_clock_locked', 0)); },
    undo: (fx) => { answer(fx, 'aur', ENGINE, '/metrics', metric('apex_relay_clock_locked', 1)); },
  });
  r = await event({
    r, rule: 'cover-halt', subject: 'aur', openWithin: 60, closeWithin: 60, title: /^AUR: covering is held on 2 instruments$/,
    apply: (fx) => { answer(fx, 'aur', ENGINE, '/metrics', metric('apex_cover_halt_local_instruments', 2)); },
    undo: (fx) => { answer(fx, 'aur', ENGINE, '/metrics', metric('apex_cover_halt_local_instruments', 0)); },
  });
  await event({
    r, rule: 'tps-hold', subject: 'aur', openWithin: 90, closeWithin: 60, title: /^AUR: the engine is holding orders at its rate limit$/, evidence: /^3 orders held now$/,
    apply: (fx) => { answer(fx, 'aur', ENGINE, '/metrics', metric('apex_tps_held_now', 3)); },
    undo: (fx) => { answer(fx, 'aur', ENGINE, '/metrics', metric('apex_tps_held_now', 0)); },
  });
});

test('events at a seat: the Guardian stops seeing the operator while the gateway is open; a Guardian fires', async () => {
  const session = (edit: (s: J) => void) => json((v) => { for (const s of v['sessions'] as J[]) if (s['seat'] === 'MM') edit(s); });
  let r = await event({
    rule: 'presence', subject: 'aur/MM', openWithin: 75, closeWithin: 60, title: /^MM at AUR: the Guardian does not see the seat, and its gateway is open$/, evidence: /gateway open ; the watchdog's last heartbeat: 95 s ago/,
    apply: (fx) => { answer(fx, 'aur', MERIDIAN, '/api/v1/guardian/sessions', session((s) => { s['heartbeat_fresh'] = false; s['heartbeat_age_ms'] = 95_000; s['last_presence'] = 'absent'; })); },
    undo: (fx) => { answer(fx, 'aur', MERIDIAN, '/api/v1/guardian/sessions', session((s) => { s['heartbeat_fresh'] = true; s['heartbeat_age_ms'] = 900; s['last_presence'] = 'present'; })); },
  });
  r = await event({
    r, rule: 'guardian-fired', subject: 'aur/MM', openWithin: 45, closeWithin: 60, title: /^MM at AUR: its Guardian watchdog fired and was not re-armed$/, evidence: /watchdog state: killed ; no quote-stop was sent ; gateway open/,
    apply: (fx) => { answer(fx, 'aur', MERIDIAN, '/api/v1/guardian/sessions', session((s) => { s['state'] = 'killed'; })); },
    undo: (fx) => { answer(fx, 'aur', MERIDIAN, '/api/v1/guardian/sessions', session((s) => { s['state'] = 'armed'; })); },
  });
  // The Roll seat's own incident was open all along and is still the one it was.
  assert.equal(r.open('guardian-fired').length, 1);
  assert.equal(r.open('guardian-fired')[0]?.['subject'], 'aur/ROLL');
});

test('events: a lot stays open without its hedge; the clock of a box loses its lock', async () => {
  // The sample's own lot is hedged first, so that the event is its opening.
  let saved = '';
  const first = await rig(0, (fx) => { answer(fx, 'ny51', MERIDIAN, '/api/v1/unhedged-lots', (b) => { saved = b; return '[]'; }); });
  await first.run(45);
  const lot = (ageS: number) => (fx: Fixture): void => { answer(fx, 'ny51', MERIDIAN, '/api/v1/unhedged-lots', () => JSON.stringify((JSON.parse(saved) as J[]).map((l) => ({ ...l, opened_at: new Date(first.clock.now - ageS * 1000).toISOString() })))); };
  // A lot opened five seconds ago is not yet a fault: nothing opens until it is a minute old.
  lot(5)(first.fx);
  await first.run(40);
  assert.deepEqual(first.open('naked-lot').filter((x) => x['subject'] === 'ny51'), []);
  await first.run(60);
  const inc = first.open('naked-lot').find((x) => x['subject'] === 'ny51') as J;
  assert.ok(inc, 'a lot a minute old opened nothing');
  assert.equal(inc['title'], 'NY51: 1 lot open without its hedge');
  assert.match((inc['evidence'] as string[]).join(' ; '), /^1 unhedged lot ; the oldest had been open \d+ s when it was read, limit 60 s ; read \d+ s ago$/);
  assert.ok((inc['opened'] as number) - (first.clock.now - 100_000 - 5000) >= 60_000);
  answer(first.fx, 'ny51', MERIDIAN, '/api/v1/unhedged-lots', () => '[]');
  await first.run(150);
  assert.deepEqual(first.open('naked-lot').filter((x) => x['subject'] === 'ny51'), []);
  // The clock.
  const box = (locked: boolean) => (fx: Fixture): void => { let n = 0; for (const b of fx.box) if (b.alias === 'aur' && b.command.includes('clock_status')) { (b as { stdout: string }).stdout = JSON.stringify({ locked, offset_ns: 12 }); n++; } assert.ok(n > 0); };
  await event({ r: first, rule: 'clock', subject: 'aur', openWithin: 200, closeWithin: 200, title: /^AUR: the clock is not locked$/, apply: box(false), undo: box(true) });
});

test('events: a CRITICAL message arrives; several reads of a box fail', async () => {
  const r = await rig(240);   // past 18:04, when the sample's own message is ten minutes old
  assert.deepEqual(r.open('critical-message'), []);
  const add = json((v) => { (v['messages'] as J[]).push({ id: '00046100-aaaa-4000-8000-0000000000ff', timestamp: new Date(r.clock.now - 3000).toISOString(), severity: 'CRITICAL', source: 'APEX', type: 'COVER_HALT_LOCAL', instrument: 'SX01Z6', message: 'Cover halted on SX01Z6 at 987.65 (seat MM)' }); });
  answer(r.fx, 'aur', MERIDIAN, '/api/v1/audit/messages?since=*&limit=500', add);
  await r.run(60);
  const inc = r.open('critical-message').find((x) => x['subject'] === 'aur') as J;
  assert.ok(inc, 'a new CRITICAL message opened nothing');
  assert.match(String(inc['title']), /^AUR: 1 CRITICAL message \(COVER_HALT_LOCAL\)$/);
  assert.ok(!JSON.stringify(r.w.item(inc['id'])).includes('987.65'), 'the text of a message is not in an incident: its type and seat are');
  // Reads failing: four routes of one box stop answering. The services still answer their health checks.
  const routes: [number, string][] = [[MERIDIAN, '/api/v1/positions/allocations'], [MERIDIAN, '/api/v1/risk/last-prices'], [PULSE, '/api/v1/eco/status'], [PULSE, '/health.dealerweb']];
  const saved = new Map<string, string>();
  await event({
    r, rule: 'collectors', subject: 'aur', openWithin: 400, closeWithin: 700, title: /^AUR: \d+ of this PC's \d+ reads are failing or slowed down$/,
    apply: (fx) => { for (const [p, path] of routes) answer(fx, 'aur', p, path, (b) => { saved.set(path, b); return null; }); },
    undo: (fx) => { for (const [p, path] of routes) answer(fx, 'aur', p, path, () => saved.get(path) ?? ''); },
  });
  assert.deepEqual(r.open('service-down'), []);
});

test('what the audit found, through the real readers: a card that rests orders is never dark; a retry does not end a link failure; a slowed read is still judged, a read that stopped is not', async () => {
  // Instrument 101 rests orders at AUR but has no position and no fill yet (a card enabled this morning): the site's own
  // data does not say whose it is, Sentinel's card does. It quotes: no "quoter dark".
  const without = (body: string): string => { const v = JSON.parse(body) as unknown; if (Array.isArray(v)) return JSON.stringify(v.filter((x) => obj(x)['instrument_id'] !== 101)); const o = obj(v); o['fills'] = (o['fills'] as J[]).filter((x) => x['instrument_id'] !== 101); return JSON.stringify(o); };
  const r = await rig(180, (fx) => {
    let n = 0;
    for (const h of fx.http) if (h.url.startsWith(`http://127.0.0.1:${SITE_BASE.aur + MERIDIAN}/api/v1/positions?`) || h.url.startsWith(`http://127.0.0.1:${SITE_BASE.aur + MERIDIAN}/api/v1/fills/today`)) { (h as { body?: string }).body = without(h.body ?? ''); n++; }
    assert.ok(n >= 4);
  });
  assert.deepEqual(r.open('quoter-dark').map((x) => x['subject']), ['ny51/CRYPTO_CFE']);
  const mm = r.live.watchFacts().sites.find((s) => s.site === 'aur')?.seats.find((s) => s.group === 'MM');
  assert.ok(mm); assert.deepEqual(mm.held, []); assert.ok((mm.resting ?? 0) > 0);
  // The link of a box that was reached fails; the collector retries (the phase is "opening" in between). The failure is one
  // failure since its first moment, so the incident opens after its 30 s whatever the retries do.
  const inner = r.live as unknown as { collector: { o: { onLink: (site: Site, phase: string, detail: string) => void } }; linkOf: (site: Site) => { phase: string; detail: string; rttMs: number | null; retryInS: number | null } };
  const linkFact = (): unknown => r.live.watchFacts().sites.find((s) => s.site === 'ny51')?.link;
  const realLinkOf = inner.linkOf.bind(r.live);
  const t = r.clock.now;
  inner.collector.o.onLink('ny51', 'failed', 'the forward ended (exit 255)');
  assert.equal(obj(linkFact())['failedSince'], null, 'a link that is up has not failed, whatever was noted');
  let phase = 'failed';
  inner.linkOf = (site) => (site === 'ny51' ? { phase, detail: phase === 'failed' ? 'the forward ended (exit 255)' : 'opening', rttMs: null, retryInS: 5 } : realLinkOf(site));
  assert.deepEqual(linkFact(), { phase: 'failed', detail: 'the forward ended (exit 255)', failedSince: t });
  await r.run(10);
  phase = 'opening';                                             // the retry
  assert.deepEqual(linkFact(), { phase: 'opening', detail: 'the forward ended (exit 255)', failedSince: t });
  await r.run(12);
  phase = 'failed'; inner.collector.o.onLink('ny51', 'failed', 'the forward ended (exit 255)');   // it failed again: still the failure of `t`
  await r.run(12);
  const gone = r.open('link-down').find((x) => x['subject'] === 'ny51') as J;
  assert.ok(gone, 'the retries kept the link incident from opening');
  assert.ok((gone['opened'] as number) - t >= 30_000 && (gone['opened'] as number) - t <= 36_000);
  assert.deepEqual(gone['evidence'], ['the link says: the forward ended (exit 255)', 'nothing of this box is read while it is down']);
  // A pause closes the links on purpose: that is not a failure. And up again is the end of one.
  inner.collector.o.onLink('ny51', 'off', 'collection is paused');
  phase = 'off';
  assert.equal(obj(linkFact())['failedSince'], null);
  inner.collector.o.onLink('ny51', 'failed', 'x'); inner.collector.o.onLink('ny51', 'up', '');
  inner.linkOf = realLinkOf;
  assert.equal(obj(linkFact())['failedSince'], null);
  await r.run(40);
  assert.deepEqual(r.open('link-down'), []);
  // A read the collector slowed down: Pulse stops answering its health check at AUR and stays away. The incident opens and
  // stays checked all along: the slowed read arrives once a minute, and that is on time for a read that was slowed.
  let saved = '';
  answer(r.fx, 'aur', PULSE, '/health', (b) => { saved = b; return null; });
  await r.run(60);
  const down = r.open('service-down').find((x) => x['subject'] === 'aur') as J;
  assert.ok(down, 'a service that stopped answering opened nothing');
  let unchecked = 0;
  for (let i = 0; i < 30; i++) { await r.run(10); const now = r.open('service-down').find((x) => x['subject'] === 'aur'); assert.ok(now, 'the incident closed while the service was away'); if (now['unknownSince'] !== null) unchecked++; }
  assert.equal(unchecked, 0, 'the incident went "not checked" while its read was only slowed down');
  answer(r.fx, 'aur', PULSE, '/health', () => saved);
  await r.run(120);
  assert.deepEqual(r.open('service-down'), []);
});

test('what the audit found, through the real readers: a lot that was young when it was read opens nothing while its reading only gets older', async () => {
  let saved = '';
  const r = await rig(0, (fx) => { answer(fx, 'ny51', MERIDIAN, '/api/v1/unhedged-lots', (b) => { saved = b; return '[]'; }); });
  await r.run(45);
  // A lot ten seconds old is read once; then the route stops answering, so that reading is never replaced.
  answer(r.fx, 'ny51', MERIDIAN, '/api/v1/unhedged-lots', () => JSON.stringify((JSON.parse(saved) as J[]).map((l) => ({ ...l, opened_at: new Date(r.clock.now - 10_000).toISOString() }))));
  let read = false;
  for (let i = 0; i < 80 && !read; i++) { await r.run(1); read = (r.live.watchFacts().sites.find((s) => s.site === 'ny51')?.unhedged?.count ?? 0) > 0; }
  assert.ok(read, 'the lot was never read');
  answer(r.fx, 'ny51', MERIDIAN, '/api/v1/unhedged-lots', () => null);
  // While the reading is on time the lot is "young when read": clear. When it is old: not judged. Never an incident.
  let sawClear = false; let sawUnknown = false;
  for (let i = 0; i < 60; i++) {
    await r.run(5);
    assert.deepEqual(r.open('naked-lot').filter((x) => x['subject'] === 'ny51'), [], 'a reading that only got older opened an incident');
    const u = r.live.watchFacts().sites.find((s) => s.site === 'ny51')?.unhedged;
    if (u === null) sawUnknown = true; else if (u) sawClear = true;
  }
  assert.ok(sawClear && sawUnknown, 'the reading was never on time, or never became old');
});

test('audit 2026-12-16: a list Meridian calls dead is not a reading; a box never reached is named apart, not counted as not judged', async () => {
  // Meridian lost its view of the engine and answers its resting orders with an empty list and `feed_alive` false.
  const r = await rig(60);
  assert.ok(answer(r.fx, 'aur', MERIDIAN, '/api/v1/orders/working-top', json((v) => { v['feed_alive'] = false; v['rows'] = []; })) > 0);
  await r.run(200);
  // No seat of AUR is "dark" on that: the cards are not known to rest nothing.
  assert.deepEqual(r.open('quoter-dark').map((x) => x['subject']).filter((s) => String(s).startsWith('aur')), []);
  const aur = r.live.watchFacts().sites.find((s) => s.site === 'aur');
  assert.ok(aur); assert.equal(aur.staleQuoted, null);
  for (const seat of aur.seats) { assert.equal(seat.held, null, `${seat.group} held`); assert.equal(seat.resting, null, `${seat.group} resting`); }
  // NY5 answers nothing in the sample: its findings are "not read", said by name, and are not in the count.
  const s = r.w.summary();
  assert.deepEqual(s['notReached'], ['ny5']);
  assert.ok((s['judged'] as number) > 20, `judged ${String(s['judged'])}`);
  const unknownRead = (r.w as unknown as { lastFindings: { state: string; site: string | null }[] }).lastFindings.filter((f) => f.state === 'unknown' && f.site !== 'ny5').length;
  assert.equal(s['notJudged'], unknownRead);
  assert.ok(unknownRead >= 4, 'the seats of AUR are not judged while the list is dead');
});

test('post-audit 2026-12-16: a Guardian session that names no seat stands for a seat only where no session of the site names one', () => {
  const S = (id: string, seat: 'MM' | 'ROLL' | null): { id: string; seat: 'MM' | 'ROLL' | null } => ({ id, seat });
  // NY51: one session of the site, no name: it watches every seat.
  assert.deepEqual(seatSessions([S('site', null)], 'MM').map((x) => x.id), ['site']);
  // AUR: each seat has its own. A session without a name does not make ROLL look watched when ROLL's own is gone.
  assert.deepEqual(seatSessions([S('mm', 'MM'), S('odd', null)], 'ROLL'), []);
  assert.deepEqual(seatSessions([S('mm', 'MM'), S('odd', null)], 'MM').map((x) => x.id), ['mm']);
  // A label that is no seat of ours is another desk's session: it is left out when read, never taken for the site's own.
  const g = readGuardian({ gate: {}, sessions: [{ guardian_id: 'a', seat: 'MM' }, { guardian_id: 'b', seat: 'SOMEONE_ELSE' }, { guardian_id: 'c' }, { guardian_id: 'd', seat: '' }] });
  assert.deepEqual(g.sessions.map((x) => [x.id, x.seat]), [['a', 'MM'], ['c', null], ['d', null]]);
});
