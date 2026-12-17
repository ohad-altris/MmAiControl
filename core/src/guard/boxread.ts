/**
 * Named box reads (hard limit L7).
 *
 * The application never has a free shell on a box. A box read is one of the fixed commands below,
 * chosen by name; every command only reads. There is no parameter that reaches the command line.
 * A seat PC is never a target: only the three boxes are.
 */
import { execFile, type ChildProcess } from 'node:child_process';
import { NON_DISPLAY_IDS, SSH_ALIAS, isSite, type Site } from '../sites.js';
import type { AccessLog } from './access-log.js';
import { scrubText } from './redact.js';

export const BOX_TEMPLATES = {
  hostUptime: { command: 'hostname; uptime', gives: 'host name and uptime' },
  // Name anchored at the start: the engine and its relay programs, not kernel workers that mention them.
  engineProcs: { command: "pgrep -a '^apex'", gives: 'running engine-family processes' },
  clockStatus: { command: 'cat /run/apex/clock_status.json', gives: 'clock lock and offset' },
  newestSession: { command: 'ls -1 /opt/trading/logs/sessions | tail -n 1', gives: 'newest session folder name' },
} as const;

export type BoxTemplate = keyof typeof BOX_TEMPLATES;

export function isBoxTemplate(x: unknown): x is BoxTemplate {
  return typeof x === 'string' && Object.hasOwn(BOX_TEMPLATES, x);
}

export interface BoxResult {
  /** Exit code of the remote command; 255 means ssh itself failed. */
  readonly code: number;
  readonly stdout: string;
  readonly ms: number;
}

/** Runs one fixed command string on one ssh alias. Implemented live by ssh, in tests by a fake. */
export interface BoxRunner {
  run(alias: string, command: string): Promise<BoxResult>;
  /** Ends the reads that are out, if the runner can. */
  stop?(): void;
}

export class BoxRefusal extends Error {
  constructor(readonly reason: string) {
    super(`box read refused: ${reason}`);
    this.name = 'BoxRefusal';
  }
}

const MAX_OUT = 256 * 1024;
const ALIASES: readonly string[] = Object.values(SSH_ALIAS);
const COMMANDS: readonly string[] = Object.values(BOX_TEMPLATES).map((t) => t.command);

/**
 * The exact ssh argument list for a box read. Pure, so the tests can pin it. It throws for anything
 * that is not one of the three aliases and one of the fixed commands, so even code that builds the
 * runner directly cannot run something else. Forwards and helpers from ~/.ssh/config are switched off.
 */
export function boxSshArgs(alias: string, command: string): string[] {
  if (!ALIASES.includes(alias)) throw new BoxRefusal('not a box');
  if (!COMMANDS.includes(command)) throw new BoxRefusal('not a fixed command');
  return [
    '-T',
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=10',
    '-o', 'StrictHostKeyChecking=yes',
    '-o', 'ClearAllForwardings=yes',
    '-o', 'ControlMaster=no',
    '-o', 'ControlPath=none',
    '-o', 'ForwardAgent=no',
    '-o', 'ForwardX11=no',
    '-o', 'PermitLocalCommand=no',
    '--', alias, command,
  ];
}

export class SshBoxRunner implements BoxRunner {
  /** The reads that are out now: this seat's own ssh processes, and nothing else. */
  private readonly out = new Set<ChildProcess>();

  /** Ends every read that is out (a pause closes every link in the same call, C5). */
  stop(): void { for (const c of this.out) { try { c.kill('SIGKILL'); } catch { /* gone */ } } this.out.clear(); }

  run(alias: string, command: string): Promise<BoxResult> {
    const args = boxSshArgs(alias, command);
    const t0 = performance.now();
    return new Promise((resolve) => {
      const child = execFile(
        'ssh',
        args,
        { timeout: 20_000, maxBuffer: MAX_OUT, encoding: 'utf8' },
        (err, stdout) => {
          const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as unknown as { code: number }).code) : 255) : 0;
          this.out.delete(child);
          resolve({ code, stdout: String(stdout ?? ''), ms: Math.round(performance.now() - t0) });
        },
      );
      this.out.add(child);
    });
  }
}

/** `pgrep -a` prints whole command lines; keep only the pid and the program name. */
function trimProcs(out: string): string {
  return out.split('\n').filter(Boolean).map((line) => {
    const [pid, exe] = line.trim().split(/\s+/);
    return `${pid ?? ''} ${(exe ?? '').split('/').pop() ?? ''}`.trim();
  }).join('\n');
}

/** What may be kept of a command's output. Applied before anything is logged, stored or shown. */
export function trimBoxOutput(command: string, stdout: string): string {
  return command === BOX_TEMPLATES.engineProcs.command ? trimProcs(stdout) : stdout;
}

export class BoxReader {
  private paused = false;
  constructor(private readonly runner: BoxRunner, private readonly log: AccessLog, private readonly now: () => number = Date.now) {}

  /** Counts the pauses, so that a read that was out during one is known even when collection was resumed before it came back. */
  private pauses = 0;
  pause(): void { this.paused = true; this.pauses += 1; this.runner.stop?.(); }
  resume(): void { this.paused = false; }

  async read(site: Site, template: BoxTemplate): Promise<BoxResult> {
    const base = { ts: new Date(this.now()).toISOString(), site: String(site), service: 'box', path: String(template).slice(0, 60) };
    const refuse = (reason: string): never => {
      this.log.write({ ...base, decision: 'refused', code: reason });
      throw new BoxRefusal(reason);
    };
    if (this.paused) refuse('paused');
    if (!isSite(site)) refuse('bad-site');
    if (!isBoxTemplate(template)) refuse('not-a-template');
    const before = this.pauses;
    const r = await this.runner.run(SSH_ALIAS[site], BOX_TEMPLATES[template].command);
    // A pause came while the read was out: it did reach the box and is logged as sent, but nothing of it is kept.
    if (this.pauses !== before) {
      this.log.write({ ...base, decision: 'sent', status: r.code, ms: r.ms, bytes: 0, dropped: 0, error: 'paused' });
      throw new BoxRefusal('paused');
    }
    let out = trimBoxOutput(BOX_TEMPLATES[template].command, r.stdout);
    const sc = scrubText(out, new Set(NON_DISPLAY_IDS[site]));
    out = sc.value;
    this.log.write({ ...base, decision: 'sent', status: r.code, ms: r.ms, bytes: out.length, dropped: sc.dropped });
    return { code: r.code, stdout: out, ms: r.ms };
  }
}
