import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MemoryAccessLog } from '../src/guard/access-log.js';
import { BOX_TEMPLATES, BoxReader, BoxRefusal, trimBoxOutput, type BoxResult, type BoxRunner, type BoxTemplate } from '../src/guard/boxread.js';
import { LinkManager, forwardsFor, settingsProblem, sshArgs, type LinkChild } from '../src/link/manager.js';
import { FORBIDDEN_REMOTE_PORTS, LANE_MAX, LANE_MIN, SITES, allLanePorts, type Site } from '../src/sites.js';

class FakeRunner implements BoxRunner {
  readonly calls: Array<[string, string]> = [];
  constructor(private readonly out: (command: string) => BoxResult = () => ({ code: 0, stdout: 'ok\n', ms: 1 })) {}
  async run(alias: string, command: string): Promise<BoxResult> { this.calls.push([alias, command]); return this.out(command); }
}

test('box reads: only the fixed commands run, only on the three boxes', async () => {
  const runner = new FakeRunner();
  const log = new MemoryAccessLog();
  const box = new BoxReader(runner, log);
  for (const site of SITES) for (const t of Object.keys(BOX_TEMPLATES) as BoxTemplate[]) await box.read(site, t);
  const allowed = new Set<string>(Object.values(BOX_TEMPLATES).map((t) => t.command));
  for (const [alias, command] of runner.calls) {
    assert.ok(['aur', 'ny51', 'ny5'].includes(alias), alias);
    assert.ok(allowed.has(command), command);
  }
  const before = runner.calls.length;
  for (const bad of ['rm -rf /', 'hostUptime; reboot', '', 'constructor', '__proto__', 'toString', 'cat /opt/trading/.env']) {
    await assert.rejects(box.read('aur', bad as BoxTemplate), BoxRefusal, bad);
  }
  for (const bad of ['aur-trader-01', 'ny-trader-01', 'nbvk', 'bloomberg', 'constructor', '-oProxyCommand=x', 'aur; id']) {
    await assert.rejects(box.read(bad as Site, 'hostUptime'), BoxRefusal, bad);
  }
  assert.equal(runner.calls.length, before, 'a refused read must not reach ssh');
  assert.equal(log.entries.filter((e) => e.decision === 'refused').length, 14);
  box.pause();
  await assert.rejects(box.read('aur', 'hostUptime'), BoxRefusal);
  assert.equal(runner.calls.length, before);
});

test('box reads: no command can write, start, stop or read a secret', () => {
  const forbidden = /(^|[\s;|&])(rm|mv|cp|tee|dd|kill|pkill|killall|sudo|su|chmod|chown|touch|mkdir|ln|sed|truncate|systemctl|service|reboot|shutdown|curl|wget|nc|ssh|scp|bash|sh|python\d?|perl|echo|printf|deploy\.sh|full_cycle\.sh)(\s|$)|>|<|`|\$\(|\.env|\.dxoeg|id_ed25519|authorized_keys/;
  for (const [name, t] of Object.entries(BOX_TEMPLATES)) assert.equal(forbidden.test(t.command), false, `${name}: ${t.command}`);
});

test('box reads: process arguments are dropped and crude lines scrubbed before anything is returned or logged', async () => {
  const procs = '1040336 /opt/trading/bin/apex --config /opt/trading/config/x.json --token=SECRET\n2648264 apex_md_distributor --key abc\n';
  assert.equal(trimBoxOutput(BOX_TEMPLATES.engineProcs.command, procs), '1040336 apex\n2648264 apex_md_distributor');
  const runner = new FakeRunner((c) => ({ code: 0, stdout: c.startsWith('pgrep') ? procs : 'line one\ntick inst=276 px=71.2\nline three\n', ms: 2 }));
  const log = new MemoryAccessLog();
  const box = new BoxReader(runner, log);
  const p = await box.read('aur', 'engineProcs');
  assert.ok(!p.stdout.includes('SECRET') && !p.stdout.includes('--'));
  const c = await box.read('aur', 'clockStatus');
  assert.equal(c.stdout, 'line one\nline three\n');
  assert.equal(log.entries[1]?.dropped, 1);
  assert.ok(!JSON.stringify(log.entries).includes('71.2'));
});

/** Seat and estate loopback ports from the connectivity reference, section 11.1. */
const SEAT_PORTS = [
  8180, 8181, 8182, 8183, 8190, 9190, 9191, 9300, 25432, 8080, 8081, 8082, 8083, 8090, 9090, 9091, 9200,
  18080, 18081, 18082, 18083, 18090, 19090, 19091, 19200, 15432, 14222, 28080, 28081, 28082, 28083, 28090, 29090, 29091, 29200,
  26432, 24222, 20022, 20023, 20024, 20025, 20026, 20027, 20028, 20029, 35432, 34222, 30022, 30023, 38080, 36432, 38180,
  8194, 8311, 8312, 1080, 2222, 2223, 47800, 47801, 47802, 47803, 47804, 47805, 8085, 9085, 8600,
];

test('lanes: every local port is in the 46xxx range, unique, and collides with no seat port', () => {
  const ports = allLanePorts();
  assert.equal(new Set(ports).size, ports.length);
  for (const p of ports) {
    assert.ok(p >= LANE_MIN && p <= LANE_MAX, String(p));
    assert.ok(!SEAT_PORTS.includes(p), `lane ${p} is a seat port`);
  }
  for (const p of SEAT_PORTS) assert.ok(p < LANE_MIN || p > LANE_MAX);
});

test('links: ssh only forwards, to allowed loopback ports, on its own connection', () => {
  for (const site of SITES) {
    // Without a password for the site's database there is no lane to it.
    assert.equal(sshArgs(site).filter((x) => x.endsWith(':5432')).length, 0, 'the database lane is opened without being asked for');
    assert.equal(forwardsFor(site).length + 1, forwardsFor(site, true).length);
    const args = sshArgs(site, true);
    assert.equal(args[0], '-N');
    assert.equal(args.at(-1), site === 'aur' ? 'aur' : site);
    assert.equal(args.at(-2), '--');
    assert.ok(args.includes('BatchMode=yes') && args.includes('ExitOnForwardFailure=yes') && args.includes('ControlMaster=no') && args.includes('ControlPath=none'));
    for (const flag of ['-R', '-D', '-A', '-X', '-Y', '-f', '-t', '-g', '-W', '-J']) assert.ok(!args.includes(flag), `${site} uses ${flag}`);
    const specs = args.filter((_, i) => args[i - 1] === '-L');
    assert.equal(specs.length, forwardsFor(site, true).length);
    assert.equal(specs.filter((x) => x.endsWith(':127.0.0.1:5432')).length, 1, 'one database lane per site');
    for (const spec of specs) {
      const m = /^127\.0\.0\.1:(\d+):127\.0\.0\.1:(\d+)$/.exec(spec);
      assert.ok(m, spec);
      assert.ok(Number(m[1]) >= LANE_MIN && Number(m[1]) <= LANE_MAX);
      assert.ok(!FORBIDDEN_REMOTE_PORTS.includes(Number(m[2])), `${spec} forwards a forbidden port`);
      // Since iteration 4 the database lane is opened (named reads only, guard/dbread.ts). The bus and the cache are not.
      assert.ok(![4222, 6379, 8222].includes(Number(m[2])), `${spec}: no lane is opened to the bus or the cache`);
    }
    const nonForward = args.filter((a, i) => args[i - 1] !== '-L' && args[i - 1] !== '-o' && !a.startsWith('-') && a !== args.at(-1));
    assert.deepEqual(nonForward, [], 'ssh must be given no remote command');
  }
});

function fakeChild(): LinkChild & { killed: boolean; exit(code: number): void } {
  let cb: ((code: number | null) => void) | undefined;
  return {
    pid: 4242, killed: false,
    kill() { this.killed = true; },
    onExit(f) { cb = f; },
    exit(code: number) { cb?.(code); },
  };
}

test('links: comes up when its lane answers, and stops only its own process', async () => {
  const child = fakeChild();
  let spawned = 0;
  let listening = false;
  const lm = new LinkManager({
    spawn: () => { spawned++; listening = true; return child; },
    probe: async () => listening,
    sleep: async () => undefined,
  });
  assert.equal(lm.status('aur').state, 'down');
  const st = await lm.up('aur');
  assert.equal(st.state, 'up');
  assert.equal(spawned, 1);
  await lm.up('aur');
  assert.equal(spawned, 1, 'a second up must not start a second ssh');
  lm.down('ny51');
  assert.equal(child.killed, false);
  lm.downAll();
  assert.equal(child.killed, true);
  assert.equal(lm.status('aur').state, 'down');
});

test('links: refuses when a lane port is already in use, without starting ssh', async () => {
  let spawned = 0;
  const lm = new LinkManager({ spawn: () => { spawned++; return fakeChild(); }, probe: async () => true, sleep: async () => undefined });
  const st = await lm.up('ny51');
  assert.equal(st.state, 'failed');
  assert.match(st.detail, /already in use/);
  assert.equal(spawned, 0);
});

test('links: an ssh that exits early, or never comes up, is reported as failed', async () => {
  const child = fakeChild();
  const lm = new LinkManager({ spawn: () => { queueMicrotask(() => child.exit(255)); return child; }, probe: async () => false, sleep: async () => { await Promise.resolve(); } });
  const st = await lm.up('ny5');
  assert.equal(st.state, 'failed');
  assert.match(st.detail, /exited/);
  const slow = fakeChild();
  const lm2 = new LinkManager({ spawn: () => slow, probe: async () => false, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), upTimeoutMs: 400 });
  const st2 = await lm2.up('aur');
  assert.equal(st2.state, 'failed');
  assert.equal(slow.killed, true);
});

test('audit 4: the database lane is opened only for a site whose database a person set a password for', async () => {
  const made: string[][] = [];
  let want = false;
  let listening = false;
  const lm = new LinkManager({
    spawn: (args) => { made.push([...args]); listening = true; const c = fakeChild(); return { ...c, kill: () => { listening = false; c.kill(); } }; },
    probe: async () => listening, sleep: async () => undefined, withDatabase: () => want,
  });
  assert.equal((await lm.up('aur')).state, 'up');
  assert.equal(made[0]?.some((a) => a.endsWith(':5432')), false, 'the database of a box was put on this PC without a password for it');
  assert.equal(lm.carriesDatabase('aur'), false);
  lm.down('aur');
  assert.equal(lm.carriesDatabase('aur'), false);
  want = true;
  assert.equal((await lm.up('aur')).state, 'up');
  assert.equal(made[1]?.filter((a) => a.endsWith(':127.0.0.1:5432')).length, 1);
  assert.equal(lm.carriesDatabase('aur'), true);
  assert.equal(lm.carriesDatabase('ny51'), false);
  lm.down('aur');
  assert.equal(lm.carriesDatabase('aur'), false);
  // A question that cannot be answered is "no"; and the default is "no".
  const odd = new LinkManager({ spawn: (args) => { made.push([...args]); listening = true; return fakeChild(); }, probe: async () => listening, sleep: async () => undefined, withDatabase: () => { throw new Error('x'); } });
  listening = false;
  await odd.up('ny51');
  assert.equal(made[2]?.some((a) => a.endsWith(':5432')), false);
  listening = false;
  const plain = new LinkManager({ spawn: (args) => { made.push([...args]); listening = true; return fakeChild(); }, probe: async () => listening, sleep: async () => undefined });
  await plain.up('ny5');
  assert.equal(made[3]?.some((a) => a.endsWith(':5432')), false);
});

test('audit 2026-12-16: a pause ends a box read that is out, and nothing of its answer is kept', async () => {
  let give: (r: BoxResult) => void = () => { /* set below */ }; let stopped = 0;
  const runner: BoxRunner = { run: () => new Promise((res) => { give = res; }), stop: () => { stopped += 1; } };
  const log = new MemoryAccessLog();
  const box = new BoxReader(runner, log);
  const read = box.read('aur', 'hostUptime');
  await new Promise((r) => setImmediate(r));
  box.pause();
  assert.equal(stopped, 1, 'the runner was not told to end its reads');
  // Resumed before the answer comes back: the read was still out during a pause.
  box.resume();
  give({ code: 0, stdout: 'up 12 days\n', ms: 9 });
  await assert.rejects(read, BoxRefusal);
  const last = log.entries.at(-1);
  assert.ok(last && last.decision === 'sent' && last.bytes === 0, 'the read that reached the box is not logged as sent, or something of it was kept');
});

test('audit 2026-12-16: a forward in this seat\'s ssh settings for a box stops its link; a jump host does not', async () => {
  assert.deepEqual(settingsProblem('hostname box\nproxyjump relay\npermitremoteopen any\nremotecommand none\n'), []);
  assert.deepEqual(settingsProblem('hostname box\nlocalforward 9200 [127.0.0.1]:9200\nRemoteForward 2222 [x]:22\ndynamicforward 1080\nremotecommand tmux\n'), ['dynamicforward', 'localforward', 'remotecommand', 'remoteforward']);
  const started: string[][] = [];
  const spawn = (args: readonly string[]): LinkChild => { started.push([...args]); return { pid: 1, kill: () => undefined, onExit: () => undefined }; };
  const bad = new LinkManager({ spawn, probe: async () => false, settings: async () => 'localforward 9200 [127.0.0.1]:9200\n', upTimeoutMs: 200 });
  const st = await bad.up('aur');
  assert.equal(st.state, 'failed'); assert.match(st.detail, /ssh settings add localforward/);
  assert.deepEqual(started, [], 'ssh was started with a forward that is not the application\'s');
  // Settings that could not be asked: no link either.
  const blind = new LinkManager({ spawn, probe: async () => false, settings: async () => null, upTimeoutMs: 200 });
  assert.equal((await blind.up('aur')).state, 'failed');
  assert.deepEqual(started, []);
});
