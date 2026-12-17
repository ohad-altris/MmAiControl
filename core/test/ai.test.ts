/**
 * The AI enhancement of 2026-12-16: the readings added to the menu (past moments, filters, parts), the
 * references the Core writes from the MarketMaking source, the desk skills it installs for the accounts,
 * and what the trading chats remember.
 *
 * The estate is the invented sample, read through the real readers with the test's own clock. The sample
 * holds what must never be shown: a marker price (987.65), a crude instrument priced 71.23, clearing
 * account names and a ledger host name.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AT_TOOLS, READINGS, SITE_TOOLS, TOOLS, moment, parseRequest, reading } from '../src/ask/engine.js';
import { LiveEstate } from '../src/collect/live.js';
import { REPLAY_TOKEN, ReplayBoxRunner, ReplayTransport, loadFixture } from '../src/fixtures/fixture.js';
import { BRIEF } from '../src/local/brief.js';
import { AccountManager, parseAuthStatus, parseReset, parseUsageReport } from '../src/local/accounts.js';
import { Knowledge } from '../src/store/knowledge.js';
import { alertCatalogue, alertEntries, apiList, parameterDictionary, subjectMatches, tableGuide, writeReferences } from '../src/store/references.js';

const SAMPLE = join(process.cwd(), 'fixtures', 'live-sample.json');
const T0 = Date.parse('2026-12-14T18:00:30Z');
const SNAP_MS = 10_000;
const NEVER_SHOWN = ['987.65', '71.23', 'CLF7', 'ACC-SAMPLE', 'sample-ledger-host', REPLAY_TOKEN, 'replay-stand-in', 'Bearer '];
const flush = async (): Promise<void> => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
const tmp = (): string => mkdtempSync(join(tmpdir(), 'mmctl-ai-'));
const iso = (ms: number): string => `${new Date(ms).toISOString().slice(0, 19)}Z`;

interface Rig { live: LiveEstate; clock: { now: number }; run: (s: number, snap?: boolean) => Promise<void> }
/** The sample, read for `seconds`, with the views written down every ten seconds as the Core does. */
async function rig(seconds = 60): Promise<Rig> {
  const clock = { now: T0 };
  const fx = loadFixture(SAMPLE);
  const live = new LiveEstate({ source: { kind: 'replay', file: SAMPLE }, now: () => clock.now, transport: new ReplayTransport(fx), runner: new ReplayBoxRunner(fx) });
  const tick = (live as unknown as { collector: { tick: () => void } }).collector;
  const run = async (s: number, snap = true): Promise<void> => {
    for (let i = 0; i < s * 4; i++) {
      if (i % 20 === 0) { live.loginTick(); await flush(); }
      tick.tick(); await flush();
      clock.now += 250;
      if (snap && (clock.now - T0) % SNAP_MS === 0) live.snapshot();
    }
  };
  await run(seconds);
  return { live, clock, run };
}
const none = new Knowledge({ file: ':memory:', roots: {} });

test('a moment is a whole UTC time in one form; anything else is not a moment', () => {
  assert.equal(moment('2026-12-16T14:30Z'), Date.UTC(2026, 11, 16, 14, 30));
  assert.equal(moment('2026-12-16T14:30:05Z'), Date.UTC(2026, 11, 16, 14, 30, 5));
  assert.equal(moment('2026-12-16 14:30 UTC'), Date.UTC(2026, 11, 16, 14, 30));
  for (const bad of ['yesterday', '14:30', '2026-12-16', '2026-02-31T10:00Z', '2026-12-16T24:00Z', '2026-12-16T10:61Z', '2026-12-16T10:00+02:00', '', 5, null, {}, '2026-12-16T10:00Z; rm']) assert.equal(moment(bad), null, JSON.stringify(bad));
});

test('the menu: every reading has its words; a request outside its form is refused, and a moment that cannot be read never becomes a reading of now', () => {
  assert.equal(TOOLS.length, 25);
  for (const t of TOOLS) assert.ok(READINGS[t].length > 30, t);
  for (const t of SITE_TOOLS) assert.ok(TOOLS.includes(t));
  for (const t of AT_TOOLS) assert.ok(TOOLS.includes(t));
  // What is about this PC, the records or a list of its own has no past moment.
  for (const t of ['knowledge', 'glossary', 'document', 'accounts', 'collection', 'problems', 'builds', 'incident', 'changes'] as const) assert.ok(!AT_TOOLS.includes(t), t);
  assert.deepEqual(parseRequest({ tool: 'positions', site: 'AUR', at: '2026-12-16T14:30Z' }), { tool: 'positions', site: 'aur', at: Date.UTC(2026, 11, 16, 14, 30) });
  assert.equal(parseRequest({ tool: 'positions', site: 'aur', at: 'an hour ago' }), null);
  assert.equal(parseRequest({ tool: 'pnl', at: '14:30' }), null);
  assert.equal(parseRequest({ tool: 'positions' }), null);
  assert.equal(parseRequest({ tool: 'positions', site: 'aur-trader-01' }), null);
  // Filters are names in a fixed form, never a piece of anything.
  assert.deepEqual(parseRequest({ tool: 'fills', site: 'aur', seat: 'mm', strategy: 'HUNT.one', instrument: 'SX01Z6' }), { tool: 'fills', site: 'aur', seat: 'MM', strategy: 'HUNT.one', instrument: 'SX01Z6' });
  assert.equal(parseRequest({ tool: 'fills', site: 'aur', seat: 'NOBODY' }), null);
  assert.equal(parseRequest({ tool: 'fills', site: 'aur', strategy: "x' OR 1=1" }), null);
  assert.equal(parseRequest({ tool: 'fills', site: 'aur', instrument: '../../etc' }), null);
  assert.equal(parseRequest({ tool: 'activity', site: 'aur' }), null);
  assert.equal(parseRequest({ tool: 'activity', site: 'aur', instrument: '12345' }), null);
  assert.deepEqual(parseRequest({ tool: 'activity', site: 'aur', instrument: 'SX01Z6', minutes: 999 }), { tool: 'activity', site: 'aur', instrument: 'SX01Z6' });
  assert.equal(parseRequest({ tool: 'changes', site: 'aur' }), null);
  assert.equal(parseRequest({ tool: 'changes', site: 'aur', from: '2026-12-16T14:30Z', to: '2026-12-16T14:00Z' }), null);
  assert.equal(parseRequest({ tool: 'changes', site: 'aur', from: '2026-12-16T14:30Z', to: 'later' }), null);
  // A document is a number the index gave, never a path.
  assert.equal(parseRequest({ tool: 'document', id: '/etc/passwd' }), null);
  assert.equal(parseRequest({ tool: 'document', path: 'docs/x.md' }), null);
  assert.deepEqual(parseRequest({ tool: 'document', id: 7, line: 161 }), { tool: 'document', id: 7, line: 161 });
  assert.equal(parseRequest({ tool: 'incident', id: -1 }), null);
  assert.equal(parseRequest({ tool: 'glossary', query: '?' }), null);
  for (const t of ['sql', 'shell', 'file', 'read', 'orders', '__proto__', 'constructor']) assert.equal(parseRequest({ tool: t, site: 'aur' }), null, t);
});

test('readings of now: the day\'s P&L, the activity of an instrument without a price, builds, accounts, fills by seat', async () => {
  const { live } = await rig(130);
  const text = (r: Record<string, unknown>, more = {}): string => { const x = reading(r, live, none, more); assert.equal(x.ok, true, `${String(r['tool'])}: ${x.text}`); return x.text; };
  const all: string[] = [];

  const hist = text({ tool: 'pnl_history' }); all.push(hist);
  assert.match(hist, /== P&L through the day == read /);
  assert.match(hist, /site aur: (\d+ samples from |fewer than two samples are kept)/);
  assert.match(hist, /A seat has no series of its own/);
  all.push(text({ tool: 'pnl_history', site: 'aur' }));

  const act = text({ tool: 'activity', site: 'aur', instrument: 'sx01z6' }); all.push(act);
  assert.match(act, /== Activity of SX01Z6 at aur == read /);
  assert.match(act, /No price is part of this reading/);
  assert.match(act, /fills of the desk in the window: \d+/);
  // Quantities, times, seats and strategies: no figure with a decimal part stands in it.
  for (const l of act.split('\n').slice(2)) assert.ok(!/\d\.\d/.test(l), `a decimal figure in the activity reading: ${l}`);
  assert.equal(reading({ tool: 'activity', site: 'aur', instrument: 'NOSUCH' }, live, none).ok, false);
  // The withheld instrument is said to be withheld, or is not known at all: never drawn as figures.
  const crude = reading({ tool: 'activity', site: 'aur', instrument: 'CLF7' }, live, none);
  assert.ok(!crude.ok || /withheld/.test(crude.text), crude.text);

  const builds = text({ tool: 'builds' }); all.push(builds);
  assert.match(builds, /== Builds: what each box runs == read /);
  assert.match(builds, /A box takes master only at a launch/);
  assert.match(builds, /site aur: /);

  const acc = text({ tool: 'accounts' }, { accounts: () => ['a1 (Max): 5-hour 12% used, week 30% used', 'a2: not connected'] }); all.push(acc);
  assert.match(acc, /== Claude accounts: usage and room == read .*; fresh/);
  assert.match(acc, /a1 \(Max\): 5-hour 12% used/);
  assert.match(text({ tool: 'accounts' }), /the accounts are not known to this reading/);

  const fills = text({ tool: 'fills', site: 'aur' }); all.push(fills);
  assert.match(fills, /by side: /); assert.match(fills, /by seat: /); assert.match(fills, /by strategy: /); assert.match(fills, /by instrument: /);
  const mm = text({ tool: 'fills', site: 'aur', seat: 'MM' }); all.push(mm);
  assert.match(mm, /== Fills at aur: seat MM == /);
  for (const l of mm.split('\n').filter((x) => /; seat /.test(x))) assert.match(l, /; seat MM;/);
  const one = text({ tool: 'fills', site: 'aur', instrument: 'SX01Z6' }); all.push(one);
  assert.ok(!/by instrument:/.test(one));

  const pnl = text({ tool: 'pnl' }); all.push(pnl);
  assert.match(pnl, /by the seat that owns the instrument/);

  const inc = reading({ tool: 'incident', id: 999_999 }, live, none);
  assert.equal(inc.ok, false);

  for (const t of all) for (const w of NEVER_SHOWN) assert.ok(!t.includes(w), `${w} is in a reading`);
});

test('a past moment: read from what the application wrote down, marked PAST MOMENT, refused where it was not looking; changes between two moments', async () => {
  const { live, clock, run } = await rig(60);
  const then = T0 + 40_000;
  const past = reading({ tool: 'positions', site: 'aur', at: iso(then) }, live, none);
  assert.equal(past.ok, true, past.text);
  assert.match(past.text.split('\n')[0] as string, /a reading of the past: the estate as this application wrote it down at .*It is not the state now/);
  assert.match(past.text, /== .* == read 2026-12-14 18:01:10 UTC; PAST MOMENT/);
  assert.ok(!/; fresh/.test(past.text));
  for (const t of ['estate', 'site', 'seats', 'pnl', 'fills', 'books', 'hunters', 'rolls', 'volbot', 'reference', 'timeline'] as const) {
    const r = reading({ tool: t, ...(SITE_TOOLS.includes(t) ? { site: 'aur' } : {}), at: iso(then) }, live, none);
    assert.equal(r.ok, true, `${t}: ${r.text}`);
    assert.match(r.text, /PAST MOMENT|Nothing was found/, t);
    assert.ok(!/; (fresh|OLD READING)$/m.test(r.text), t);
    for (const w of NEVER_SHOWN) assert.ok(!r.text.includes(w), `${w} is in the past reading ${t}`);
  }
  // Before the application looked, and long after it stopped: not a reading.
  for (const at of [T0 - 3_600_000, T0 - 8 * 86_400_000]) {
    const r = reading({ tool: 'positions', site: 'aur', at: iso(at) }, live, none);
    assert.equal(r.ok, false, r.text);
    assert.ok(!/PAST MOMENT/.test(r.text));
  }
  // A stretch nobody wrote down, then the application looks again: the moment inside the gap is refused.
  clock.now += 600_000;
  await run(20);
  const gap = reading({ tool: 'site', site: 'aur', at: iso(T0 + 60_000 + 300_000) }, live, none);
  assert.equal(gap.ok, false, gap.text);
  assert.match(gap.text, /not looking/);
  // The lists (fills, the timeline, the activity of an instrument) have no kept view to refuse them: they are refused in
  // the same words, never answered as an empty list of a past moment.
  for (const t of ['fills', 'timeline', 'activity'] as const) {
    const r = reading({ tool: t, ...(SITE_TOOLS.includes(t) ? { site: 'aur' } : {}), ...(t === 'activity' ? { instrument: 'SX01Z6' } : {}), at: iso(T0 + 60_000 + 300_000) }, live, none);
    assert.equal(r.ok, false, `${t}: ${r.text}`);
    assert.match(r.text, /the application was not looking at that moment/, t);
    assert.ok(!/PAST MOMENT|listed/.test(r.text), t);
  }
  const act = reading({ tool: 'activity', site: 'aur', instrument: 'SX01Z6', at: iso(then) }, live, none);
  assert.equal(act.ok, true, act.text);
  assert.match(act.text, /== Activity of SX01Z6 at aur == read 2026-12-14 18:01:10 UTC; PAST MOMENT/);
  // A reading that is always about now takes no moment.
  for (const t of ['builds', 'incidents', 'accounts', 'collection', 'knowledge'] as const) assert.equal(reading({ tool: t, query: 'cover', at: iso(then) }, live, none).ok, false, t);

  const ch = reading({ tool: 'changes', site: 'aur', from: iso(then) }, live, none);
  assert.equal(ch.ok, true, ch.text);
  assert.match(ch.text, /== Changes at aur == /);
  assert.match(ch.text, /what the readings said at 2026-12-14 18:01:10 UTC and now\. Only lines that differ are listed/);
  const two = reading({ tool: 'changes', site: 'aur', from: iso(T0 + 20_000), to: iso(then) }, live, none);
  assert.equal(two.ok, true, two.text);
  assert.match(two.text, /and at 2026-12-14 18:01:10 UTC/);
  for (const w of NEVER_SHOWN) { assert.ok(!ch.text.includes(w)); assert.ok(!two.text.includes(w)); }
  assert.equal(reading({ tool: 'changes', site: 'aur', from: iso(T0 - 3_600_000) }, live, none).ok, false);
  // Changes against now rest on the readings of now. While they are fresh the card is fresh; when collection is paused
  // they are old, the card says OLD READING, and a line that is shown keeps its own mark. Between two moments of the
  // history nothing of now is read, so a pause does not make that card old.
  assert.match(ch.text, /== Changes at aur == read [^;]+; fresh$/m);
  live.setPaused(true, 'dev');
  clock.now += 120_000;
  const paused = reading({ tool: 'changes', site: 'aur', from: iso(then) }, live, none);
  assert.equal(paused.ok, true, paused.text);
  assert.match(paused.text, /== Changes at aur == read [^;]+; OLD READING$/m);
  assert.ok(!/== Changes at aur == .*; fresh$/m.test(paused.text));
  assert.match(paused.text, /^ {2}now: .*\(OLD, read [^)]*\)$/m, 'a line of now that is old no longer says so');
  const between = reading({ tool: 'changes', site: 'aur', from: iso(T0 + 20_000), to: iso(then) }, live, none);
  assert.match(between.text, /== Changes at aur == read 2026-12-14 18:01:10 UTC; fresh$/m);
});

/** A small MarketMaking clone in the real shapes, with what must never reach the index planted in it. */
function clone(): string {
  const d = tmp();
  const put = (p: string, t: string): void => { mkdirSync(join(d, p, '..'), { recursive: true }); writeFileSync(join(d, p), t); };
  put('nexus/src/lib/alertLabels.ts', `export const ALERT_LABELS = {\n  'alert.mm.cover.halt': { short: 'Cover halted', long: 'Covering was halted for the group; quotes are pulled until a person resumes it.' },\n  'alert.guardian.fired': { short: 'Guardian fired', long: 'The dead-man of a seat fired.' },\n};\n`);
  put('proto/quoter_config.proto', `syntax = "proto3";\nmessage QuoterConfig {\n  // Half the quoted spread, in ticks.\n  double half_spread_ticks = 1;\n  // The size shown on each side.\n  int32 quote_size = 2;\n}\n`);
  put('db/migrations/001_init.sql', `CREATE TABLE fills (\n  id BIGSERIAL PRIMARY KEY,\n  instrument_id INT NOT NULL,\n  qty NUMERIC NOT NULL\n);\nCOMMENT ON TABLE fills IS 'One row for each execution of the desk.';\n`);
  put('meridian/internal/handler/routes.go', `package handler\nfunc Register(r *gin.Engine) {\n  api := r.Group("/api/v1")\n  api.GET("/positions", h.Positions)\n  api.POST("/orders", h.NewOrder)\n}\n`);
  put('notify/internal/rules/notify_rules.json', JSON.stringify({ rules: [{ subject: 'alert.guardian.*', severity: 'critical' }] }));
  return d;
}

test('the references: made from the source by fixed rules, the same text on every run, nothing but a plain file read', () => {
  const entries = alertEntries(`export const X = {\n  'alert.a.b': { short: 'A', long: 'Long text of A.' },\n  "alert.c": { short: "C", long: "Long of C" },\n};`, 'x.ts');
  assert.deepEqual(entries.map((e) => e.subject), ['alert.a.b', 'alert.c']);
  assert.equal(entries[0]?.long, 'Long text of A.');
  assert.equal(subjectMatches('alert.guardian.*', 'alert.guardian.fired'), true);
  assert.equal(subjectMatches('alert.guardian.*', 'alert.mm.cover.halt'), false);
  assert.equal(subjectMatches('alert.>', 'alert.mm.cover.halt'), true);

  const d = clone();
  const out = join(tmp(), 'generated');
  const first = writeReferences(d, out);
  assert.ok(first.written.length >= 3, JSON.stringify(first));
  const texts = first.written.map((f) => readFileSync(join(out, f), 'utf8'));
  const joined = texts.join('\n');
  assert.match(joined, /alert\.mm\.cover\.halt/); assert.match(joined, /Cover halted/);
  assert.match(joined, /half_spread_ticks/); assert.match(joined, /Half the quoted spread, in ticks/);
  assert.match(joined, /fills/); assert.match(joined, /One row for each execution of the desk/);
  assert.match(joined, /GET\s+\/api\/v1\/positions/);
  // Every file says it was made by the application from which source, and is private to this user.
  for (const [i, f] of first.written.entries()) {
    assert.match(texts[i] as string, /Made (from|by) /, f);
    assert.equal(statSync(join(out, f)).mode & 0o077, 0, f);
  }
  // The same source gives the same files, byte for byte.
  const second = writeReferences(d, out);
  assert.deepEqual(second.written, first.written);
  assert.deepEqual(second.written.map((f) => readFileSync(join(out, f), 'utf8')), texts);
  // A source that is a link is not followed; a clone that is not there writes nothing and does not throw.
  const linked = tmp();
  mkdirSync(join(linked, 'proto'));
  const secret = join(tmp(), 'secret.proto'); writeFileSync(secret, 'message Stolen {\n  string stolen_field = 1;\n}\n');
  symlinkSync(secret, join(linked, 'proto', 'quoter_config.proto'));
  const again = join(tmp(), 'generated');
  const viaLink = writeReferences(linked, again);
  assert.deepEqual(viaLink.written, []);
  assert.ok(viaLink.skipped.includes('quoter_parameter_dictionary.md'));
  assert.deepEqual(writeReferences(join(tmp(), 'nowhere'), join(tmp(), 'g')).written, []);

  // The parts, on their own.
  assert.match(alertCatalogue([{ file: 'a.ts', text: `export const A = { 'alert.x': { short: 'X', long: 'Long X' } };` }], null), /alert\.x/);
  assert.match(parameterDictionary('message M {\n  // What it is.\n  int32 a_field = 1;\n}\n', 'm.proto'), /a_field/);
  assert.match(tableGuide([{ file: '1.sql', text: 'CREATE TABLE t (\n  a INT\n);' }]), /\bt\b/);
  assert.match(apiList('Meridian', [{ file: 'r.go', text: 'r.GET("/health", h)' }]), /GET\s+\/health/);
});

test('the references in the index: a kind of their own, found by the glossary reading, read on by number, cleaned like every indexed line', async () => {
  const d = clone();
  const refs = tmp();
  writeReferences(d, join(refs, 'generated'));
  // What a source file may hold and the index may not: a secret, an address, a crude figure.
  writeFileSync(join(refs, 'generated', 'planted.md'), ['# Planted', '', 'The cover halt is explained here.', 'password = hunter2-sample-secret', 'the box is at 10.20.30.40 on the desk network', 'CLF7 settled at 71.23 yesterday', ...Array.from({ length: 400 }, (_, i) => `filler line ${i + 1} about the cover halt`)].join('\n'));
  const k = new Knowledge({ file: ':memory:', roots: { References: refs } });
  await k.build();
  const st = k.status();
  assert.ok(((st.byKind as Record<string, number>)["reference"] ?? 0) > 0, JSON.stringify(st.byKind));
  const live = (await rig(20)).live;
  const g = reading({ tool: 'glossary', query: 'cover halted' }, live, k);
  assert.equal(g.ok, true, g.text);
  assert.match(g.text, /== Reference: .* == from a file on this PC; document \d+ line \d+/);
  assert.match(g.text, /References\/generated\//);
  const id = Number(/document (\d+) line/.exec(g.text)?.[1]);
  const doc = reading({ tool: 'document', id }, live, k);
  assert.equal(doc.ok, true, doc.text);
  assert.match(doc.text, /lines 1 to \d+ of \d+/);
  // The planted document: read on by line, and nothing planted comes out of any part of it.
  const p = reading({ tool: 'knowledge', query: 'planted filler cover halt' }, live, k);
  assert.equal(p.ok, true, p.text);
  const pid = Number(/document (\d+) line/.exec(p.text)?.[1]);
  const part1 = reading({ tool: 'document', id: pid }, live, k);
  assert.match(part1.text, /ask for line 161 to read on/);
  const part2 = reading({ tool: 'document', id: pid, line: 161 }, live, k);
  assert.match(part2.text, /lines 161 to 320 of/);
  for (const t of [g.text, doc.text, p.text, part1.text, part2.text]) for (const w of ['hunter2-sample-secret', '10.20.30.40', '71.23']) assert.ok(!t.includes(w), `${w} came out of the index`);
  assert.equal(reading({ tool: 'document', id: 999_999 }, live, k).ok, false);
  // A word of the desk finds its other name: the file says "unhedged" and "realized", the question "naked" and "realised".
  writeFileSync(join(refs, 'generated', 'names.md'), '# Other names\n\nAn unhedged lot is one whose cover has no execution.\n\nThe realized result of the zebra book.\n');
  await k.build();
  for (const q of ['naked lot', 'realised zebra']) {
    const f = k.search({ q });
    assert.equal(f.mode, 'all', q);
    assert.ok(f.hits.some((h) => h.path.endsWith('names.md')), q);
  }
  assert.equal(k.search({ q: 'giraffe lot' }).hits.some((h) => h.path.endsWith('names.md') && h.matched === 2), false);
  k.close();
});

test('the desk skills and agents: copied for the accounts from plain files only; what the trading chats remember is shown and forgotten by name', () => {
  const root = tmp();
  const src = tmp();
  const put = (p: string, t: string): void => { mkdirSync(join(src, p, '..'), { recursive: true }); writeFileSync(join(src, p), t); };
  put('skills/brief/SKILL.md', '---\nname: brief\ndescription: The desk now.\n---\nRead the estate.');
  put('skills/Bad Name/SKILL.md', 'no');
  put('skills/huge/SKILL.md', 'x'.repeat(50_000));
  put('agents/records-researcher.md', '---\nname: records-researcher\n---\nSearch the records.');
  put('agents/notes.txt', 'not an agent');
  const outside = join(tmp(), 'outside.md'); writeFileSync(outside, 'SECRET OUTSIDE');
  mkdirSync(join(src, 'skills', 'linked'), { recursive: true }); symlinkSync(outside, join(src, 'skills', 'linked', 'SKILL.md'));
  symlinkSync(outside, join(src, 'agents', 'linked.md'));
  const accounts = new AccountManager(root);
  const got = accounts.installDesk(src);
  assert.deepEqual(got.skills, ['brief']);
  assert.deepEqual(got.agents, ['records-researcher']);
  const skill = join(root, 'shared', 'skills', 'brief', 'SKILL.md');
  assert.equal(readFileSync(skill, 'utf8'), '---\nname: brief\ndescription: The desk now.\n---\nRead the estate.');
  assert.equal(statSync(skill).mode & 0o077, 0);
  assert.ok(existsSync(join(root, 'shared', 'agents', 'records-researcher.md')));
  assert.ok(!existsSync(join(root, 'shared', 'skills', 'linked')));
  assert.ok(!existsSync(join(root, 'shared', 'agents', 'linked.md')));
  assert.ok(!existsSync(join(root, 'shared', 'skills', 'huge')));
  // A folder that is not there installs nothing and does not throw.
  assert.deepEqual(accounts.installDesk(join(src, 'nowhere')), { skills: [], agents: [] });

  // Memory: the files Claude Code keeps for the desk folder, under the accounts' shared projects.
  assert.deepEqual(accounts.deskMemory(), []);
  const mem = join(root, 'shared', 'projects', accounts.deskDir().replace(/[^A-Za-z0-9]/g, '-'), 'memory');
  mkdirSync(mem, { recursive: true });
  writeFileSync(join(mem, 'MEMORY.md'), '- [Desk](desk.md)');
  writeFileSync(join(mem, 'desk.md'), 'The desk prefers tables.');
  writeFileSync(join(mem, 'notes.txt'), 'not shown');
  symlinkSync(outside, join(mem, 'linked.md'));
  const shown = accounts.deskMemory();
  assert.deepEqual(shown.map((m) => m.name), ['MEMORY.md', 'desk.md']);
  assert.equal(shown[1]?.text, 'The desk prefers tables.');
  for (const bad of ['../../outside.md', 'linked.md', 'notes.txt', '', 7, null, 'desk.md/..', '/etc/passwd']) assert.equal(accounts.forgetDeskMemory(bad), false, String(bad));
  assert.equal(readFileSync(outside, 'utf8'), 'SECRET OUTSIDE');
  assert.equal(accounts.forgetDeskMemory('desk.md'), true);
  assert.equal(accounts.forgetDeskMemory('desk.md'), false);
  assert.deepEqual(accounts.deskMemory().map((m) => m.name), ['MEMORY.md']);
});

test('the briefing of a chat is fixed text: the rules, the primer and the form of an answer, with no address, host, account or figure of the market in it', () => {
  for (const mode of ['trading', 'dev'] as const) {
    const b = BRIEF[mode];
    assert.ok(b.length > 500 && b.length < 14_000, `${mode}: ${b.length}`);
    assert.ok(!/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/.test(b), 'an address');
    assert.ok(!/password|token\s*[:=]|Bearer /i.test(b) || /never|not|no /i.test(b));
    assert.ok(!/\.altris\.|\.local\b|aur-trader|ny-trader/i.test(b), 'a host name');
  }
  const t = BRIEF.trading;
  assert.match(t, /read-only|never act|cannot act/i);
  assert.match(t, /\[!WARNING\]/); assert.match(t, /\[!ACTION\]/);
  assert.match(t, /instruments owned by seat/);
  assert.match(t, /PAST MOMENT/);
});

test('what Claude Code says about an account is read by its form only: the login status, a reset time, the usage report', () => {
  const now = Date.parse('2026-12-16T12:00:00Z');
  const auth = parseAuthStatus('\u001b[2K{\n "loggedIn": true, "email": "x@y.example", "orgName": "Org", "loginExpiresAt": "2027-01-11T20:26:44.646Z", "subscriptionType": "max", "planTier": "max_20x"\n}\r\n');
  assert.deepEqual(auth, { loggedIn: true, expiresAt: Date.parse('2027-01-11T20:26:44.646Z'), plan: 'max', tier: 'max_20x' });
  assert.deepEqual(parseAuthStatus('{"loggedIn":false}'), { loggedIn: false, expiresAt: null, plan: null, tier: null });
  for (const bad of ['', 'Not logged in', '{"loggedIn":"yes"}', '[true]', '{"loggedIn": tru']) assert.equal(parseAuthStatus(bad), null, bad);
  // A tier that is not a plain name is not taken.
  assert.equal(parseAuthStatus('{"loggedIn":true,"planTier":"<b>max</b>"}')?.tier, null);

  assert.equal(new Date(parseReset('Dec 21, 3am (America/Los_Angeles)', now) ?? 0).toISOString(), '2026-12-21T11:00:00.000Z');
  assert.equal(new Date(parseReset('Jul 4, 3:30pm (America/Los_Angeles)', Date.parse('2026-07-01T00:00:00Z')) ?? 0).toISOString(), '2026-07-04T22:30:00.000Z', 'summer time');
  assert.equal(new Date(parseReset('3pm (Asia/Jerusalem)', now) ?? 0).toISOString(), '2026-12-16T13:00:00.000Z');
  assert.equal(new Date(parseReset('9am (UTC)', now) ?? 0).toISOString(), '2026-12-17T09:00:00.000Z', 'a time that has passed today is tomorrow');
  assert.equal(new Date(parseReset('Jan 2, 12am (UTC)', now) ?? 0).toISOString(), '2027-01-02T00:00:00.000Z', 'a date that has passed is next year');
  for (const bad of ['soon', 'Dec 21', '25pm (UTC)', '3am (Not/AZone)', '3am', 'Foo 3, 3am (UTC)', '3:75am (UTC)']) assert.equal(parseReset(bad, now), null, bad);

  const report = ['You are currently using your subscription', '', 'Current session: 41% used · resets 3pm (Asia/Jerusalem)', 'Current week (all models): 37% used · day 3 of 7 · resets Dec 21, 3am (America/Los_Angeles)', 'Current week (Fable): 72% used · resets Dec 21, 3am (America/Los_Angeles)', 'Current week (Sonnet only): 5% used', 'Current week (<script>): 9% used', 'Current week (Opus): 250% used', '', 'Last 24h · 1453 requests'].join('\n');
  const r = parseUsageReport(report, now);
  assert.deepEqual([r?.fiveHour?.usedPct, r?.sevenDay?.usedPct, r?.models.map((m) => `${m.name} ${m.usedPct} ${m.resetsAt === null ? 'no time' : 'time'}`)], [41, 37, ['Fable 72 time', 'Sonnet 5 no time']]);
  assert.equal(new Date(r?.sevenDay?.resetsAt ?? 0).toISOString(), '2026-12-21T11:00:00.000Z');
  // The real report of 2026-12-16 had no session line: the 5-hour window is then not in the report, never zero by a guess.
  assert.equal(parseUsageReport('Current week (all models): 37% used · day 3 of 7 · resets Dec 21, 3am (America/Los_Angeles)', now)?.fiveHour, null);
  for (const bad of ['', 'Not logged in · Please run /login', 'usage is fine', 'Current week: lots used']) assert.equal(parseUsageReport(bad, now), null, bad);

  // What the accounts keep of a check: a failed one keeps the last answer and says why; a report replaces the windows.
  const accounts = new AccountManager(tmp(), null, () => now);
  accounts.ensure();
  writeFileSync(join(accounts.dir('a1'), '.credentials.json'), '{}', { mode: 0o600 });
  assert.deepEqual([accounts.get('a1').login.state, accounts.get('a1').reportAt], ['unknown', null]);
  accounts.noteCheck('a1', { auth: '{"loggedIn":true,"planTier":"max_5x"}', report, error: null });
  assert.deepEqual([accounts.get('a1').login.state, accounts.get('a1').login.tier, accounts.get('a1').usage.fiveHour.usedPct, accounts.get('a1').models.length], ['ok', 'max_5x', 41, 2]);
  accounts.noteCheck('a1', { auth: null, report: null, error: 'Claude Code did not answer in time\u001b[31m <x>' });
  const kept = accounts.get('a1');
  assert.deepEqual([kept.login.state, kept.login.tier, kept.models.length, kept.usage.sevenDay.usedPct], ['ok', 'max_5x', 2, 37]);
  assert.match(String(kept.login.error), /^Claude Code did not answer in time[\w ]*$/);
  accounts.noteCheck('a1', { auth: '{"loggedIn":true}', report: 'Current week (all models): 12% used', error: null });
  assert.deepEqual([accounts.get('a1').usage.fiveHour.usedPct, accounts.get('a1').usage.sevenDay.usedPct, accounts.get('a1').models], [null, 12, []]);
  // A turn the limit refused says the 5-hour window is full until its reset. A report with no session line says nothing
  // about that window, so the account is not offered again before the reset; once the reset has passed, the reading goes.
  const clock = { now };
  const refused = new AccountManager(tmp(), null, () => clock.now);
  refused.ensure();
  writeFileSync(join(refused.dir('a1'), '.credentials.json'), '{}', { mode: 0o600 });
  refused.noteLimits('a1', { status: 'rejected', rateLimitType: 'five_hour', resetsAt: Math.floor(now / 1000) + 1800 });
  assert.equal(refused.fit('a1'), false);
  refused.noteCheck('a1', { auth: '{"loggedIn":true}', report: 'Current week (all models): 12% used', error: null });
  assert.deepEqual([refused.get('a1').usage.fiveHour.usedPct, refused.get('a1').usage.sevenDay.usedPct, refused.fit('a1')], [100, 12, false]);
  clock.now += 1_801_000;
  refused.noteCheck('a1', { auth: '{"loggedIn":true}', report: 'Current week (all models): 12% used', error: null });
  assert.deepEqual([refused.get('a1').usage.fiveHour.usedPct, refused.fit('a1')], [null, true]);
  // An account that is not connected shows nothing of an earlier check.
  assert.equal(accounts.get('a2').login.state, 'unknown');
});

test('audit 2026-12-16: a reset on a day the clocks change is read at that day\'s own offset', () => {
  // 2027-03-14 is the day Los Angeles goes to summer time (02:00 becomes 03:00): 3am is 10:00 UTC, not 11:00.
  const now = Date.UTC(2027, 2, 13, 20, 0);
  assert.equal(parseReset('Mar 14, 3am (America/Los_Angeles)', now), Date.UTC(2027, 2, 14, 10, 0));
  assert.equal(parseReset('Mar 14, 1am (America/Los_Angeles)', now), Date.UTC(2027, 2, 14, 9, 0));
  // 2027-11-07 goes back to winter time: 3am is 11:00 UTC.
  assert.equal(parseReset('Nov 7, 3am (America/Los_Angeles)', Date.UTC(2027, 10, 6, 20, 0)), Date.UTC(2027, 10, 7, 11, 0));
});
