#!/usr/bin/env node
/**
 * Prints live health and build of the three boxes.
 *
 *   node core/dist/src/cli/estate-status.js                    live, through the Guard
 *   ... --record fixtures/x.json                               live, and save the answers as a fixture
 *   ... --replay fixtures/x.json                               from a fixture, no connection
 *   ... --sites aur,ny51      --json
 */
import { join } from 'node:path';
import { collectSite, linkFailed, renderStatus, type SiteStatus } from '../estate.js';
import {
  RecordingBoxRunner, RecordingTransport, ReplayBoxRunner, ReplayTransport, emptyFixture, loadFixture, saveFixture,
} from '../fixtures/fixture.js';
import { FileAccessLog, MemoryAccessLog, TeeAccessLog } from '../guard/access-log.js';
import { BoxReader, SshBoxRunner, type BoxRunner } from '../guard/boxread.js';
import { Guard } from '../guard/guard.js';
import { LiveTransport, type Transport } from '../guard/transport.js';
import { LinkManager } from '../link/manager.js';
import type { Site } from '../sites.js';
import { parseStatusArgs } from './args.js';

async function main(): Promise<number> {
  const parsed = parseStatusArgs(process.argv.slice(2));
  if ('error' in parsed) { console.error(parsed.error); return 2; }
  const { replay, record, json: asJson, sites } = parsed;

  const mem = new MemoryAccessLog();
  const log = replay ? mem : new TeeAccessLog([mem, new FileAccessLog(join(process.cwd(), 'var', 'access-log'))]);
  const links = new LinkManager();
  let transport: Transport;
  let runner: BoxRunner;
  const fixture = record ? emptyFixture('estate-status', new Date().toISOString()) : null;

  if (replay) {
    const f = loadFixture(replay);
    transport = new ReplayTransport(f);
    runner = new ReplayBoxRunner(f);
  } else {
    transport = new LiveTransport();
    runner = new SshBoxRunner();
    if (fixture) { transport = new RecordingTransport(transport, fixture); runner = new RecordingBoxRunner(runner, fixture); }
  }

  const stop = (): void => { links.downAll(); };
  for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]] as const) {
    process.once(sig, () => { stop(); process.exit(code); });
  }

  try {
    const failed = new Map<Site, string>();
    if (!replay) {
      const ups = await Promise.all(sites.map((s) => links.up(s)));
      // A site whose link is not ours is not read at all: whatever answers on its lanes is unknown.
      for (const u of ups) if (u.state !== 'up') failed.set(u.site, u.detail);
    }
    const guard = new Guard({ transport, log });
    const box = new BoxReader(runner, log);
    const result: SiteStatus[] = await Promise.all(
      sites.map((s) => (failed.has(s) ? Promise.resolve(linkFailed(s, failed.get(s) ?? '')) : collectSite(s, guard, box))),
    );
    if (asJson) console.log(JSON.stringify(result, null, 1));
    else {
      console.log(renderStatus(result));
      const sent = mem.entries.filter((e) => e.decision === 'sent').length;
      const refused = mem.entries.filter((e) => e.decision === 'refused').length;
      console.log(`${replay ? `replayed from ${replay}` : 'live'}: ${sent} reads sent, ${refused} refused, every one a GET or a named box read`);
    }
    if (fixture && record) { saveFixture(record, fixture); if (!asJson) console.log(`fixture saved: ${record}`); }
    return 0;
  } finally {
    stop();
  }
}

main().then((code) => { process.exitCode = code; }, (e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 2; });
