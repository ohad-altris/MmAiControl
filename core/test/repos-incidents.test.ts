/**
 * What the mutation run of iteration 6 found untested: the clone reader of the Development page (D1) and the
 * incident store's own guards (W6, W10, W12). Each case here failed to fail when the line it names was taken out.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrations, repoState } from '../src/local/repos.js';
import { RETENTION, Store } from '../src/store/db.js';

const A = 'a'.repeat(40); const B = 'b'.repeat(40); const C = 'c'.repeat(40); const D = 'd'.repeat(40);

function clone(): { dir: string; git: string; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'mmctl-repo-'));
  const git = join(dir, '.git');
  mkdirSync(join(git, 'refs', 'heads'), { recursive: true });
  mkdirSync(join(git, 'refs', 'remotes', 'origin'), { recursive: true });
  writeFileSync(join(git, 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(git, 'refs', 'heads', 'main'), `${A}\n`);
  writeFileSync(join(git, 'refs', 'remotes', 'origin', 'master'), `${A}\n`);
  writeFileSync(join(git, 'refs', 'remotes', 'origin', 'feature-a'), `${B}\n`);
  return { dir, git, done: () => { rmSync(dir, { recursive: true, force: true }); } };
}

test('the clone reader: a plain clone is read from its files', () => {
  const c = clone();
  try {
    const r = repoState('X', c.dir);
    assert.equal(r.present, true); assert.equal(r.branch, 'main'); assert.equal(r.head, A); assert.equal(r.master, A); assert.equal(r.headAtMaster, true);
    assert.deepEqual(r.branches, [{ name: 'feature-a', sha: B, atMaster: false }]); assert.equal(r.branchesLeftOut, 0);
  } finally { c.done(); }
});

test('the clone reader follows no link: a ref that is a link is not read, whatever it points at', () => {
  const c = clone();
  try {
    const outside = join(c.dir, 'outside'); writeFileSync(outside, `${C}\n`);
    symlinkSync(outside, join(c.git, 'refs', 'remotes', 'origin', 'linked'));
    const r = repoState('X', c.dir);
    assert.ok(!r.branches.some((b) => b.name === 'linked' || b.sha === C), 'a branch that is a link was read');
    assert.ok(!JSON.stringify(r).includes(C));
    assert.equal(r.branchesLeftOut, 1, 'and it is counted as left out');
    // HEAD itself a link: nothing is taken from it.
    rmSync(join(c.git, 'HEAD')); symlinkSync(outside, join(c.git, 'HEAD'));
    assert.equal(repoState('X', c.dir).head, null);
  } finally { c.done(); }
});

test('the clone reader does not leave the refs folder: a HEAD that points out of it resolves to nothing', () => {
  const c = clone();
  try {
    writeFileSync(join(c.dir, 'x'), `${D}\n`);
    writeFileSync(join(c.git, 'HEAD'), 'ref: refs/heads/../../../x\n');
    const r = repoState('X', c.dir);
    assert.equal(r.head, null); assert.ok(!JSON.stringify(r).includes(D));
  } finally { c.done(); }
});

test('the clone reader: a branch whose name is not a plain name is left out and counted; a file is read up to its size limit only', () => {
  const c = clone();
  try {
    writeFileSync(join(c.git, 'refs', 'remotes', 'origin', 'odd name!'), `${C}\n`);
    mkdirSync(join(c.git, 'refs', 'remotes', 'origin', 'backup'));
    const r = repoState('X', c.dir);
    assert.deepEqual(r.branches.map((b) => b.name), ['feature-a']);
    assert.equal(r.branchesLeftOut, 2, 'the odd name and the folder');
    // The same in the packed list: a branch in a folder is counted, not listed.
    writeFileSync(join(c.git, 'packed-refs'), `${C} refs/remotes/origin/backup/old\n${C} refs/remotes/origin/packed-one\n`);
    const p = repoState('X', c.dir);
    assert.deepEqual(p.branches.map((b) => b.name), ['feature-a', 'packed-one']); assert.equal(p.branchesLeftOut, 3);
    // HEAD is read up to 300 bytes: a commit that begins beyond that is not found, because the rest is not read.
    writeFileSync(join(c.git, 'HEAD'), `${' '.repeat(290)}${D}\n`);
    assert.equal(repoState('X', c.dir).head, null);
    writeFileSync(join(c.git, 'HEAD'), `${D}\n`);
    assert.equal(repoState('X', c.dir).head, D);
  } finally { c.done(); }
});

test('the migrations of a clone are counted from file names: a folder with the name of a migration is not one', () => {
  const c = clone();
  try {
    const at = join(c.dir, 'db', 'migrations'); mkdirSync(at, { recursive: true });
    writeFileSync(join(at, '0001_first.sql'), ''); writeFileSync(join(at, '0002_second.sql'), ''); writeFileSync(join(at, 'notes.txt'), '');
    mkdirSync(join(at, '0009_a_folder.sql'));
    const m = migrations(c.dir);
    assert.equal(m.count, 2); assert.equal(m.highest, 2); assert.deepEqual(m.newest.map((x) => x.name), ['second', 'first']);
  } finally { c.done(); }
});

test('the incident store: a close and an acknowledgement happen once, a note needs its incident, evidence is capped', () => {
  const clock = { now: 1_800_000_000_000 };
  const s = new Store(':memory:', undefined, () => clock.now);
  const open = (subject: string): number => { const id = s.incidentOpen({ rule: 'service-down', subject, site: 'aur', seat: null, severity: 'high', title: 't', opened: clock.now, evidence: ['e'] }); assert.ok(id !== null); return id; };
  const id = open('aur/meridian');
  // Closed by a person at one time: a second close (the Watcher's, a moment later) changes neither who nor when.
  assert.equal(s.incidentClose(id, clock.now + 1000, 'ohad'), true);
  s.incidentClose(id, clock.now + 9000, 'the Watcher');
  assert.deepEqual([s.incident(id)?.closed, s.incident(id)?.closedBy], [clock.now + 1000, 'ohad']);
  // The first acknowledgement stands.
  s.incidentAck(id, clock.now + 2000, 'ohad'); s.incidentAck(id, clock.now + 7000, 'dana');
  assert.deepEqual([s.incident(id)?.acked, s.incident(id)?.ackedBy], [clock.now + 2000, 'ohad']);
  // A note on an incident that does not exist is not kept.
  s.incidentNote(987_654, clock.now, 'ohad', 'to nobody');
  assert.deepEqual(s.incidentNotes(987_654), []);
  s.incidentNote(id, clock.now, 'ohad', 'seen'); assert.equal(s.incidentNotes(id).length, 1);
  // What an incident says: at most 20 lines of 300 characters, when it opens and each time it is seen again.
  const big = Array.from({ length: 30 }, (_, i) => `${i} ${'x'.repeat(500)}`);
  const id2 = open('aur/pulse');
  assert.equal(s.incidentSeen(id2, clock.now + 5000, 'again', big), true);
  const ev = s.incident(id2)?.evidence ?? [];
  assert.equal(ev.length, 20); assert.ok(ev.every((l) => l.length <= 300));
  // A diagnosis that would not fit is not written at all: cut, it would no longer be readable.
  assert.equal(s.incidentDiagnosis(id2, JSON.stringify({ answer: 'x'.repeat(61_000) })), false);
  assert.equal(s.incident(id2)?.diagnosis ?? null, null);
  assert.equal(s.incidentDiagnosis(id2, JSON.stringify({ answer: 'short' })), true);
  const id3 = s.incidentOpen({ rule: 'clock', subject: 'aur', site: 'aur', seat: null, severity: 'high', title: 't', opened: clock.now, evidence: big });
  assert.ok(id3 !== null); assert.equal(s.incident(id3)?.evidence.length, 20);
  s.close();
});

test('the incident store keeps a closed incident and its notes for 90 days, and an open one for as long as it is open', () => {
  const clock = { now: 1_800_000_000_000 };
  const s = new Store(':memory:', undefined, () => clock.now);
  const mk = (subject: string): number => { const id = s.incidentOpen({ rule: 'service-down', subject, site: 'aur', seat: null, severity: 'high', title: 't', opened: clock.now, evidence: [] }); assert.ok(id !== null); return id; };
  const closed = mk('a'); const stillOpen = mk('b');
  s.incidentNote(closed, clock.now, 'ohad', 'one'); s.incidentNote(stillOpen, clock.now, 'ohad', 'two');
  s.incidentClose(closed, clock.now + 1000, 'ohad');
  clock.now += RETENTION.incidentMs - 60_000; s.maintain();
  assert.ok(s.incident(closed), 'a closed incident is kept until 90 days after its close');
  assert.equal(s.incidentNotes(closed).length, 1);
  clock.now += 120_000; s.maintain();
  assert.equal(s.incident(closed), null, 'and goes after them');
  assert.deepEqual(s.incidentNotes(closed), [], 'with its notes');
  assert.ok(s.incident(stillOpen), 'an incident that is still open is never dropped for its age');
  assert.equal(s.incidentNotes(stillOpen).length, 1);
  s.close();
});
