#!/usr/bin/env node
/**
 * Prints live health and build of the three boxes.
 *
 *   node core/dist/src/cli/estate-status.js                    live, through the Guard
 *   ... --record fixtures/x.json                               live, and save the answers as a fixture
 *   ... --replay fixtures/x.json                               from a fixture, no connection
 *   ... --sites aur,ny51      --json
 */
import { renderStatus } from '../estate.js';
import { closeAllLinks, runEstateStatus } from '../estate-run.js';
import { parseStatusArgs } from './args.js';
import { windowsListeners } from '../local/portcheck.js';
import { allLanePorts } from '../sites.js';

async function main(): Promise<number> {
  const parsed = parseStatusArgs(process.argv.slice(2));
  if ('error' in parsed) { console.error(parsed.error); return 2; }
  const { replay, record, json: asJson, sites } = parsed;

  for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]] as const) {
    process.once(sig, () => { closeAllLinks(); process.exit(code); });
  }

  if (!replay) {
    // The lanes are on this PC's loopback, which every Windows user shares: they are opened only when Windows says they are free.
    const taken = await windowsListeners();
    if (taken === null) { console.error('Windows could not be asked which ports are in use, so the lane ports are not known to be free on this PC. Not starting.'); return 2; }
    const lanes = allLanePorts().filter((p) => taken.includes(p));
    if (lanes.length) { console.error(`Lane port ${lanes.join(', ')} is already in use on this PC. Not starting.`); return 2; }
  }
  const run = await runEstateStatus({ sites, ...(replay ? { replay } : {}), ...(record ? { record } : {}) });
  if (asJson) console.log(JSON.stringify(run.sites, null, 1));
  else {
    console.log(renderStatus(run.sites));
    console.log(`${replay ? `replayed from ${replay}` : 'live'}: ${run.sent} reads sent, ${run.refused} refused, every one a GET or a named box read`);
  }
  if (record && !asJson) console.log(`fixture saved: ${record}`);
  return 0;
}

main().then((code) => { process.exitCode = code; }, (e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 2; });
