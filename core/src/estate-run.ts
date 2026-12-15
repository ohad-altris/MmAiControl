/**
 * One estate status run, live or from a fixture: opens the application's own links, reads each
 * site through the Guard and the named box reads, and closes the links again. The status command
 * and the interface's site chips both use this, so there is one way to do it.
 */
import { join } from 'node:path';
import { collectSite, linkFailed, type SiteStatus } from './estate.js';
import {
  RecordingBoxRunner, RecordingTransport, ReplayBoxRunner, ReplayTransport, emptyFixture, loadFixture, saveFixture,
} from './fixtures/fixture.js';
import { FileAccessLog, MemoryAccessLog, TeeAccessLog } from './guard/access-log.js';
import { BoxReader, SshBoxRunner, type BoxRunner } from './guard/boxread.js';
import { Guard } from './guard/guard.js';
import { LiveTransport, type Transport } from './guard/transport.js';
import { LinkManager } from './link/manager.js';
import type { Site } from './sites.js';

export interface RunOptions {
  readonly sites: readonly Site[];
  /** Read from this fixture instead of the estate. */
  readonly replay?: string;
  /** Live, and save the answers to this fixture. */
  readonly record?: string;
  /** Where the access log is written for a live run. */
  readonly accessLogDir?: string;
}

export interface RunResult {
  readonly sites: SiteStatus[];
  readonly sent: number;
  readonly refused: number;
  readonly source: 'live' | 'replay';
}

const open = new Set<LinkManager>();

/** Closes every link a run in this process still holds. For signal handlers and shutdown. */
export function closeAllLinks(): void {
  for (const l of open) l.downAll();
  open.clear();
}

export async function runEstateStatus(o: RunOptions): Promise<RunResult> {
  const mem = new MemoryAccessLog();
  const log = o.replay ? mem : new TeeAccessLog([mem, new FileAccessLog(o.accessLogDir ?? join(process.cwd(), 'var', 'access-log'))]);
  const links = new LinkManager();
  let transport: Transport;
  let runner: BoxRunner;
  const fixture = o.record ? emptyFixture('estate-status', new Date().toISOString()) : null;
  if (o.replay) {
    const f = loadFixture(o.replay);
    transport = new ReplayTransport(f);
    runner = new ReplayBoxRunner(f);
  } else {
    transport = new LiveTransport();
    runner = new SshBoxRunner();
    if (fixture) { transport = new RecordingTransport(transport, fixture); runner = new RecordingBoxRunner(runner, fixture); }
  }
  open.add(links);
  try {
    const failed = new Map<Site, string>();
    if (!o.replay) {
      const ups = await Promise.all(o.sites.map((s) => links.up(s)));
      // A site whose link is not ours is not read at all: whatever answers on its lanes is unknown.
      for (const u of ups) if (u.state !== 'up') failed.set(u.site, u.detail);
    }
    const guard = new Guard({ transport, log });
    const box = new BoxReader(runner, log);
    const sites = await Promise.all(
      o.sites.map((s) => (failed.has(s) ? Promise.resolve(linkFailed(s, failed.get(s) ?? '')) : collectSite(s, guard, box))),
    );
    if (fixture && o.record) saveFixture(o.record, fixture);
    return {
      sites,
      sent: mem.entries.filter((e) => e.decision === 'sent').length,
      refused: mem.entries.filter((e) => e.decision === 'refused').length,
      source: o.replay ? 'replay' : 'live',
    };
  } finally {
    links.downAll();
    open.delete(links);
  }
}
