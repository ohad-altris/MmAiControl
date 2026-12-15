#!/usr/bin/env node
/**
 * Runs the collectors for a short time and prints what they read. For checking collection without
 * the interface, and for recording a fixture.
 *
 *   node core/dist/src/cli/collect.js --replay fixtures/live-sample.json     from a fixture, no connection
 *   node core/dist/src/cli/collect.js --live --seconds 20                    LIVE, through the Guard
 *   ... --live --record var/fixtures/x.json                                  LIVE, and save the answers
 *   ... --json                                                               the overview as JSON
 *
 * A recording holds the desk's real positions and fills. Keep it under var/, which git ignores.
 * History is kept in memory only: this command never touches the interface's database.
 */
import { LiveEstate } from '../collect/live.js';
import { RecordingBoxRunner, RecordingTransport, emptyFixture, saveFixture } from '../fixtures/fixture.js';
import { SshBoxRunner } from '../guard/boxread.js';
import { LiveTransport } from '../guard/transport.js';
import { windowsListeners } from '../local/portcheck.js';
import { SITES, allLanePorts } from '../sites.js';

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  let live = false; let replay = ''; let record = ''; let seconds = 15; let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === '--live') live = true;
    else if (a === '--json') json = true;
    else if (a === '--replay' || a === '--record' || a === '--seconds') {
      const v = argv[++i];
      if (v === undefined || v === '' || v.startsWith('--')) { console.error(`${a} needs a value`); return 2; }
      if (a === '--replay') replay = v; else if (a === '--record') record = v; else seconds = Number(v);
    } else { console.error(`unknown argument ${a}`); return 2; }
  }
  if (live === (replay !== '')) { console.error('give --live or --replay <fixture>'); return 2; }
  if (record && !live) { console.error('--record needs --live'); return 2; }
  if (!Number.isInteger(seconds) || seconds < 3 || seconds > 600) { console.error('--seconds takes 3 to 600'); return 2; }

  if (live) {
    // The lanes are on this PC's loopback, which every Windows user shares: they are opened only when Windows says they are free.
    const taken = await windowsListeners();
    if (taken === null) { console.error('Windows could not be asked which ports are in use, so the lane ports are not known to be free on this PC. Not starting.'); return 2; }
    const lanes = allLanePorts().filter((p) => taken.includes(p));
    if (lanes.length) { console.error(`Lane port ${lanes.join(', ')} is already in use on this PC. Not starting.`); return 2; }
  }
  const fixture = record ? emptyFixture('collectors', new Date().toISOString()) : null;
  const estate = new LiveEstate(live
    ? { source: { kind: 'live' }, ...(fixture ? { transport: new RecordingTransport(new LiveTransport(), fixture), runner: new RecordingBoxRunner(new SshBoxRunner(), fixture) } : {}) }
    : { source: { kind: 'replay', file: replay } });
  let stopped = false;
  const stop = (): void => { if (!stopped) { stopped = true; estate.stop(); } };
  for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]] as const) process.once(sig, () => { stop(); process.exit(code); });
  // A recording must not carry an earlier run's pause into this one.
  if (estate.paused) estate.setPaused(false, 'collect');
  estate.start();
  await new Promise((r) => setTimeout(r, seconds * 1000));
  const overview = estate.overview();
  const details = SITES.map((s) => estate.siteDetail(s));
  const access = estate.access({ kind: 'problem', limit: 50 });
  const routes = (estate.access({ limit: 1 })['routes'] as { site: string; service: string; path: string; sent: number; failed: number; refused: number; msAvg: number; msMax: number }[]);
  stop();
  if (fixture && record) saveFixture(record, fixture);

  if (json) { console.log(JSON.stringify({ overview, details }, null, 1)); return 0; }
  for (const d of details) {
    const o = d;
    const link = o['link'] as { phase: string; detail: string; rttMs: number | null };
    console.log(`${String(o['site']).toUpperCase().padEnd(5)} ${String(o['verdict']).toUpperCase()}   link ${link.phase}${link.rttMs === null ? '' : ` ${link.rttMs} ms`}${link.phase === 'up' ? '' : ` (${link.detail})`}`);
    if (link.phase !== 'up') { console.log(''); continue; }
    const pnl = o['pnl'] as { total: number } | null; const q = o['quoting'] as { both: number; one: number; orders: number };
    console.log(`  host ${String(o['host'])} | engine ${String(o['engine'])} | gateway ${String(o['gateway'])} | build ${String(o['build'])}${o['buildsDiffer'] ? ' (services differ)' : ''} | clock ${String(o['clock'])}`);
    console.log(`  open positions ${String(o['openPositions'])} | P&L ${pnl ? pnl.total.toFixed(0) : 'not read'} | fills today ${String(o['fillsToday'])} | outstanding orders ${String(o['outstanding'])} | quoting both sides ${q.both}, one side ${q.one} | windows ${String(o['windows'])} | seats ${(o['seats'] as { group: string }[]).map((s) => s.group).join(', ') || 'none seen'}`);
    for (const t of o['tasks'] as { id: string; tier: string; state: string; runs: number; failures: number; lastMs: number | null; lastResult: string | null; intervalMs: number }[]) {
      console.log(`    ${t.id.padEnd(24)} ${t.tier.padEnd(8)} ${t.state.padEnd(11)} runs ${String(t.runs).padStart(3)}  failed ${String(t.failures).padStart(2)}  every ${String(t.intervalMs / 1000).padStart(4)} s  last ${t.lastMs === null ? '   -' : String(t.lastMs).padStart(4)} ms  ${t.lastResult ?? ''}`);
    }
    console.log('');
  }
  const sent = routes.reduce((a, r) => a + r.sent, 0); const refused = routes.reduce((a, r) => a + r.refused, 0); const failed = routes.reduce((a, r) => a + r.failed, 0);
  console.log(`${live ? 'live' : `replayed from ${replay}`}, ${seconds} s: ${sent} reads sent (${failed} failed), ${refused} refused; ${(access['rows'] as unknown[]).length} problem rows in the access log`);
  if (record) console.log(`fixture saved: ${record}`);
  return 0;
}

main().then((code) => { process.exitCode = code; }, (e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 2; });
