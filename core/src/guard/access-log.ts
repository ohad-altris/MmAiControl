/**
 * The access log: one line for every request the application tried to make to the estate, sent or
 * refused, HTTP or box command. It never holds a response body.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export interface AccessEntry {
  readonly ts: string;
  readonly site: string;
  /** Service name for HTTP reads; 'box' for a named ssh read. */
  readonly service: string;
  /** Route path, or the template name for a box read. */
  readonly path: string;
  readonly decision: 'sent' | 'refused';
  readonly code?: string;
  readonly status?: number;
  readonly ms?: number;
  readonly bytes?: number;
  readonly dropped?: number;
  readonly error?: string;
}

export interface AccessLog {
  write(entry: AccessEntry): void;
}

export class MemoryAccessLog implements AccessLog {
  readonly entries: AccessEntry[] = [];
  write(entry: AccessEntry): void { this.entries.push(entry); }
}

/** Appends JSON lines to <dir>/<UTC date>.jsonl. */
export class FileAccessLog implements AccessLog {
  constructor(private readonly dir: string) { mkdirSync(dir, { recursive: true }); }
  write(entry: AccessEntry): void {
    appendFileSync(join(this.dir, `${entry.ts.slice(0, 10)}.jsonl`), `${JSON.stringify(entry)}\n`);
  }
}

export class TeeAccessLog implements AccessLog {
  constructor(private readonly logs: readonly AccessLog[]) {}
  write(entry: AccessEntry): void { for (const l of this.logs) l.write(entry); }
}
