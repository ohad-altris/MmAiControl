/**
 * The Link manager: one ssh process per site that forwards this PC's lane ports to the box's loopback.
 *
 * It only ever runs `ssh -N` with local forwards. It binds 127.0.0.1 on this PC in the 46xxx range,
 * never a seat port, and it never forwards a port in FORBIDDEN_REMOTE_PORTS. It starts nothing on a
 * box, and it stops only the ssh processes it started itself.
 */
import { execFile, spawn as nodeSpawn } from 'node:child_process';
import { connect } from 'node:net';
import {
  FORBIDDEN_REMOTE_PORTS, LANE_MAX, LANE_MIN, SERVICES, SERVICE_NAMES, SSH_ALIAS, isSite, lanePort, type Site,
} from '../sites.js';

export interface Forward {
  readonly local: number;
  readonly remote: number;
}

/** The database lane is forwarded only when asked for: it puts the box's database on this PC's loopback, which every
 *  Windows user of this PC can reach, so it is not opened for a site whose database nobody set a password for. */
export function forwardsFor(site: Site, withDatabase = false): Forward[] {
  return SERVICE_NAMES.filter((svc) => withDatabase || svc !== 'postgres').map((svc) => ({ local: lanePort(site, svc), remote: SERVICES[svc].remotePort }));
}

/** The exact ssh argument list for a site. Pure, so the tests can pin it. */
export function sshArgs(site: Site, withDatabase = false): string[] {
  if (!isSite(site)) throw new Error('not a site');
  const args = [
    '-N', '-T',
    '-o', 'BatchMode=yes',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'StrictHostKeyChecking=yes',
    '-o', 'ConnectTimeout=10',
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=3',
    // Its own connection: the forwards must die with this process, not live on in a shared master.
    '-o', 'ControlMaster=no',
    '-o', 'ControlPath=none',
    '-o', 'ForwardAgent=no',
    '-o', 'ForwardX11=no',
    '-o', 'PermitLocalCommand=no',
    '-o', 'GatewayPorts=no',
  ];
  for (const f of forwardsFor(site, withDatabase)) {
    if (!Number.isInteger(f.local) || f.local < LANE_MIN || f.local > LANE_MAX) throw new Error(`lane port ${f.local} is outside the application's range`);
    if (FORBIDDEN_REMOTE_PORTS.includes(f.remote)) throw new Error(`remote port ${f.remote} must never be forwarded`);
    args.push('-L', `127.0.0.1:${f.local}:127.0.0.1:${f.remote}`);
  }
  args.push('--', SSH_ALIAS[site]);
  return args;
}

export interface LinkChild {
  kill(): void;
  onExit(cb: (code: number | null) => void): void;
  readonly pid: number | undefined;
}

export type Spawner = (args: readonly string[]) => LinkChild;
/** Resolves true when something accepts a TCP connection on 127.0.0.1:port. */
export type Probe = (port: number) => Promise<boolean>;

export const sshSpawner: Spawner = (args) => {
  const child = nodeSpawn('ssh', [...args], { stdio: 'ignore' });
  const cbs: Array<(code: number | null) => void> = [];
  let done = false;
  const fire = (code: number | null): void => { if (!done) { done = true; for (const cb of cbs) cb(code); } };
  child.on('exit', (code) => fire(code));
  // ssh could not be started at all: report it as an exit so nobody waits for it.
  child.on('error', () => fire(255));
  return {
    pid: child.pid,
    kill: () => { child.kill('SIGTERM'); },
    onExit: (cb) => { cbs.push(cb); },
  };
};

/** What ssh would do for an alias by this seat's own settings: the text of `ssh -G`, or null when it could not be asked. Connects to nothing. */
export type SshSettings = (alias: string) => Promise<string | null>;

export const sshSettings: SshSettings = (alias) =>
  new Promise((resolve) => {
    execFile('ssh', ['-G', '--', alias], { timeout: 5000, maxBuffer: 256 * 1024, encoding: 'utf8' }, (err, stdout) => { resolve(err ? null : String(stdout)); });
  });

/**
 * A forward or a remote command that this seat's ssh settings add under a box's alias would ride along with the
 * link: a port bound outside the application's range, or a remote port it must never forward (L2, L6). The link's
 * own arguments cannot switch them off (that would clear its own forwards too), so they are looked for first.
 * Returns the names of what was found; a jump host or a proxy is how a box may be reached and is not one of them.
 */
export function settingsProblem(text: string): string[] {
  const found = new Set<string>();
  for (const line of text.split('\n')) {
    const m = line.trim().match(/^(localforward|remoteforward|dynamicforward|remotecommand)\s+(\S.*)$/i);
    if (m && (m[2] as string).trim().toLowerCase() !== 'none') found.add((m[1] as string).toLowerCase());
  }
  return [...found].sort();
}

export const tcpProbe: Probe = (port) =>
  new Promise((resolve) => {
    const sock = connect({ host: '127.0.0.1', port });
    const done = (ok: boolean): void => { sock.destroy(); resolve(ok); };
    sock.setTimeout(800, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });

export type LinkState = 'down' | 'starting' | 'up' | 'failed';

export interface LinkStatus {
  readonly site: Site;
  readonly state: LinkState;
  readonly detail: string;
  readonly ms: number;
}

export interface LinkManagerOptions {
  readonly spawn?: Spawner;
  readonly probe?: Probe;
  /** Asks ssh for its settings of an alias. Default: `ssh -G`. */
  readonly settings?: SshSettings;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly upTimeoutMs?: number;
  /** Whether a site's database lane is forwarded too. Asked when the link is opened. Default: never. */
  readonly withDatabase?: (site: Site) => boolean;
}

export class LinkManager {
  private readonly children = new Map<Site, LinkChild>();
  private readonly states = new Map<Site, LinkStatus>();
  private readonly inflight = new Map<Site, Promise<LinkStatus>>();
  /** Counts the closes of each site. An open that began before a close does not outlive it. */
  private readonly closes = new Map<Site, number>();
  private readonly spawn: Spawner;
  private readonly probe: Probe;
  private readonly settings: SshSettings;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly upTimeoutMs: number;
  private readonly withDatabase: (site: Site) => boolean;
  /** The sites whose link, as it is open now, carries the database lane. */
  private readonly databaseLane = new Set<Site>();

  constructor(opts: LinkManagerOptions = {}) {
    this.spawn = opts.spawn ?? sshSpawner;
    this.probe = opts.probe ?? tcpProbe;
    // A manager given a stand-in for ssh (the tests) asks nothing of the real one.
    this.settings = opts.settings ?? (opts.spawn ? async () => '' : sshSettings);
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.upTimeoutMs = opts.upTimeoutMs ?? 20_000;
    this.withDatabase = opts.withDatabase ?? (() => false);
  }

  /** True when the site's link is open and was opened with the database lane. */
  carriesDatabase(site: Site): boolean { return this.children.has(site) && this.databaseLane.has(site); }

  status(site: Site): LinkStatus {
    return this.states.get(site) ?? { site, state: 'down', detail: 'not started', ms: 0 };
  }

  /**
   * Opens the site's forwards. Refuses when a lane port is already answered by something else.
   * Two calls for one site share one attempt: there is never a second ssh for a site.
   */
  up(site: Site): Promise<LinkStatus> {
    if (!isSite(site)) return Promise.resolve({ site, state: 'failed', detail: 'not a site', ms: 0 });
    const running = this.inflight.get(site);
    if (running) return running;
    if (this.children.has(site)) return Promise.resolve(this.status(site));
    const attempt = this.open(site).finally(() => { this.inflight.delete(site); });
    this.inflight.set(site, attempt);
    return attempt;
  }

  private async open(site: Site): Promise<LinkStatus> {
    const t0 = Date.now();
    const set = (state: LinkState, detail: string): LinkStatus => {
      const st = { site, state, detail, ms: Date.now() - t0 };
      this.states.set(site, st);
      return st;
    };
    let db = false;
    try { db = this.withDatabase(site); } catch { db = false; }
    const lanes = forwardsFor(site, db).map((f) => f.local);
    let child: LinkChild | undefined;
    let exited: number | null | undefined;
    const closesAtStart = this.closes.get(site) ?? 0;
    /** True when down() or downAll() was called since this open began: whatever it started is stopped. */
    const closed = (): boolean => {
      if ((this.closes.get(site) ?? 0) === closesAtStart) return false;
      if (child) {
        if (this.children.get(site) === child) this.children.delete(site);
        if (exited === undefined) child.kill();
      }
      set('down', 'stopped');
      return true;
    };
    const fail = (detail: string): LinkStatus => {
      if (child) {
        if (this.children.get(site) === child) this.children.delete(site);
        if (exited === undefined) child.kill();
      }
      return set('failed', detail);
    };
    try {
      for (const port of lanes) {
        if (await this.probe(port)) return fail(`lane port ${port} is already in use by another program; not touching it`);
      }
      const told = await this.settings(SSH_ALIAS[site]);
      if (told === null) return fail('this seat\'s ssh settings could not be asked; no link is opened without that');
      const extra = settingsProblem(told);
      if (extra.length) return fail(`this seat's ssh settings add ${extra.join(', ')} for this box; no link is opened with that`);
      if (closed()) return this.status(site);
      set('starting', 'ssh starting');
      const mine = this.spawn(sshArgs(site, db));
      child = mine;
      mine.onExit((code) => {
        exited = code;
        if (this.children.get(site) === mine) {
          this.children.delete(site);
          this.states.set(site, { site, state: 'down', detail: `ssh exited (${code ?? 'signal'})`, ms: Date.now() - t0 });
        }
      });
      this.children.set(site, mine);
      if (db) this.databaseLane.add(site); else this.databaseLane.delete(site);
      while (Date.now() - t0 < this.upTimeoutMs) {
        if (closed()) return this.status(site);
        if (exited !== undefined) return fail(`ssh exited with code ${exited ?? 'signal'} before the link came up`);
        if (await this.probe(lanes[0] as number)) {
          // The lane answers. If another program had taken a lane, ssh exits now (ExitOnForwardFailure):
          // give it a moment, then require our own ssh to be alive and every lane to answer.
          await this.sleep(300);
          if (exited !== undefined) return fail(`ssh exited with code ${String(exited ?? 'signal')}: a lane is held by another program`);
          for (const port of lanes) {
            if (!(await this.probe(port))) return fail(`lane port ${port} did not open`);
          }
          if (closed()) return this.status(site);
          return set('up', `forwarding ${lanes.length} lanes`);
        }
        await this.sleep(150);
      }
      return fail(`link did not come up in ${this.upTimeoutMs} ms`);
    } catch (e) {
      return fail(`link could not be opened: ${e instanceof Error ? e.message : 'error'}`);
    }
  }

  /** Stops the ssh process this manager started for the site, if any. */
  down(site: Site): void {
    // An open still in flight sees this and stops what it started, even before its ssh is registered.
    if (this.inflight.has(site)) this.closes.set(site, (this.closes.get(site) ?? 0) + 1);
    const child = this.children.get(site);
    if (!child) return;
    this.children.delete(site);
    child.kill();
    this.states.set(site, { site, state: 'down', detail: 'stopped', ms: 0 });
  }

  downAll(): void {
    for (const site of new Set([...this.children.keys(), ...this.inflight.keys()])) this.down(site);
  }
}
