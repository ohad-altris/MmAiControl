/**
 * Estate status: live health and build of the three boxes, read only through the Guard and the
 * named box reads. This is the first collector; later ones follow the same shape.
 */
import type { BoxReader } from './guard/boxread.js';
import { GuardRefusal, type Guard } from './guard/guard.js';
import { TransportError } from './guard/transport.js';
import { SERVICES, type Service, type Site } from './sites.js';

export const HEALTH_SERVICES: readonly Service[] = ['meridian', 'sentinel', 'pulse', 'oracle', 'prism', 'conduitAdmin'];
export const BUILD_SERVICES: readonly Service[] = ['meridian', 'sentinel', 'pulse'];

export interface ServiceHealth {
  readonly service: Service;
  /** HTTP status, or a word when there was no answer. */
  readonly state: number | 'no answer' | 'timeout' | 'error';
  readonly ms: number | null;
}

export interface BuildInfo {
  readonly service: Service;
  readonly sha: string | null;
  readonly dirty: boolean | null;
  readonly builtAt: string | null;
}

export interface SiteStatus {
  readonly site: Site;
  readonly reachable: boolean;
  readonly host: string | null;
  readonly uptime: string | null;
  readonly engine: { readonly running: boolean; readonly processes: readonly string[] } | null;
  readonly newestSession: string | null;
  readonly clock: { readonly summary: string; readonly raw: unknown } | null;
  readonly health: readonly ServiceHealth[];
  readonly builds: readonly BuildInfo[];
  readonly gateway: { readonly summary: string; readonly raw: unknown } | null;
  /** One-word verdict for the site. */
  readonly verdict: 'up' | 'degraded' | 'no stack' | 'unreachable' | 'link failed';
  /** Why the link failed, when it did. */
  readonly linkDetail?: string;
}

function pick(o: unknown, keys: readonly string[]): unknown {
  if (o === null || typeof o !== 'object') return undefined;
  for (const k of keys) if (Object.hasOwn(o, k)) return (o as Record<string, unknown>)[k];
  return undefined;
}

export function summariseClock(raw: unknown): string {
  if (raw === null || typeof raw !== 'object') return 'unreadable';
  const locked = pick(raw, ['locked', 'in_sync', 'synchronized', 'is_locked']);
  const state = pick(raw, ['state', 'status', 'servo_state', 'sync_state']);
  const off = pick(raw, ['offset_ns', 'offset', 'last_offset_ns', 'phc_offset_ns']);
  const parts: string[] = [];
  if (typeof locked === 'boolean') parts.push(locked ? 'locked' : 'NOT locked');
  else if (typeof state === 'string') parts.push(state);
  if (typeof off === 'number') parts.push(`offset ${off} ns`);
  return parts.length ? parts.join(', ') : 'present';
}

export function summariseGateway(raw: unknown): string {
  if (raw === null || typeof raw !== 'object') return 'unreadable';
  const open = pick(raw, ['open', 'is_open', 'gateway_open', 'enabled']);
  const state = pick(raw, ['state', 'status']);
  if (typeof open === 'boolean') return open ? 'open' : 'closed';
  if (typeof state === 'string') return state;
  return 'present';
}

async function health(guard: Guard, site: Site, service: Service): Promise<ServiceHealth> {
  try {
    const r = await guard.get({ site, service, path: '/health' });
    return { service, state: r.status, ms: r.ms };
  } catch (e) {
    if (e instanceof GuardRefusal) throw e;
    const kind = e instanceof TransportError ? e.kind : 'error';
    return { service, state: kind === 'timeout' ? 'timeout' : kind === 'unreachable' ? 'no answer' : 'error', ms: null };
  }
}

async function build(guard: Guard, site: Site, service: Service): Promise<BuildInfo> {
  try {
    const r = await guard.get({ site, service, path: '/api/v1/build-info' });
    const sha = pick(r.json, ['git_sha']);
    const dirty = pick(r.json, ['git_dirty']);
    const at = pick(r.json, ['build_time']);
    return {
      service,
      sha: typeof sha === 'string' ? sha : null,
      dirty: typeof dirty === 'boolean' ? dirty : dirty === 'true' ? true : dirty === 'false' ? false : null,
      builtAt: typeof at === 'string' ? at : null,
    };
  } catch (e) {
    if (e instanceof GuardRefusal) throw e;
    return { service, sha: null, dirty: null, builtAt: null };
  }
}

export async function collectSite(site: Site, guard: Guard, box: BoxReader): Promise<SiteStatus> {
  const [hostR, procR, clockR, sessR] = await Promise.all([
    box.read(site, 'hostUptime'), box.read(site, 'engineProcs'), box.read(site, 'clockStatus'), box.read(site, 'newestSession'),
  ]);
  const reachable = hostR.code === 0;
  const hostLines = hostR.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
  const processes = procR.code === 0 ? procR.stdout.split('\n').filter(Boolean) : [];
  let clock: SiteStatus['clock'] = null;
  if (clockR.code === 0) {
    try { const raw: unknown = JSON.parse(clockR.stdout); clock = { summary: summariseClock(raw), raw }; } catch { clock = { summary: 'unreadable', raw: null }; }
  }
  const healthList = await Promise.all(HEALTH_SERVICES.map((svc) => health(guard, site, svc)));
  const anyUp = healthList.some((h) => h.state === 200);
  const builds = anyUp ? await Promise.all(BUILD_SERVICES.map((svc) => build(guard, site, svc))) : [];
  let gateway: SiteStatus['gateway'] = null;
  if (anyUp) {
    try {
      const r = await guard.get({ site, service: 'meridian', path: '/api/v1/gateway' });
      if (r.ok) gateway = { summary: summariseGateway(r.json), raw: r.json };
    } catch (e) {
      if (e instanceof GuardRefusal) throw e;
    }
  }
  const allUp = healthList.every((h) => h.state === 200);
  // A box whose services answer is not unreachable, even when its ssh read failed.
  const verdict: SiteStatus['verdict'] = !reachable && !anyUp ? 'unreachable' : allUp ? 'up' : anyUp ? 'degraded' : 'no stack';
  return {
    site, reachable,
    host: hostLines[0] ?? null,
    uptime: hostLines[1] ?? null,
    engine: procR.code === 255 ? null : { running: processes.some((p) => p.split(' ')[1] === 'apex'), processes },
    newestSession: sessR.code === 0 ? (sessR.stdout.trim() || null) : null,
    clock, health: healthList, builds, gateway, verdict,
  };
}

/** The status of a site that was not read at all, because its link could not be opened. */
export function linkFailed(site: Site, detail: string): SiteStatus {
  return {
    site, reachable: false, host: null, uptime: null, engine: null, newestSession: null, clock: null,
    health: [], builds: [], gateway: null, verdict: 'link failed', linkDetail: detail,
  };
}

export function renderStatus(sites: readonly SiteStatus[]): string {
  const out: string[] = [];
  for (const s of sites) {
    out.push(`${s.site.toUpperCase().padEnd(5)} ${s.verdict.toUpperCase()}${s.host ? `   host ${s.host}` : ''}`);
    if (s.verdict === 'link failed') { out.push(`  not read: ${s.linkDetail ?? 'the link could not be opened'}`, ''); continue; }
    if (!s.reachable) { out.push('  box did not answer over ssh', ''); continue; }
    if (s.uptime) out.push(`  uptime    ${s.uptime}`);
    out.push(`  engine    ${s.engine ? (s.engine.running ? 'running' : 'not running') : 'unknown'}${s.engine && s.engine.processes.length ? `  (${s.engine.processes.map((p) => p.split(' ')[1]).join(', ')})` : ''}`);
    out.push(`  session   ${s.newestSession ?? 'none found'}`);
    out.push(`  clock     ${s.clock ? s.clock.summary : 'no status file'}`);
    out.push(`  health    ${s.health.map((h) => `${SERVICES[h.service].label} ${h.state}`).join(' | ')}`);
    if (s.builds.length) {
      const shas = new Set(s.builds.map((b) => b.sha));
      out.push(`  build     ${s.builds.map((b) => `${SERVICES[b.service].label} ${b.sha ? b.sha.slice(0, 9) : '?'}${b.dirty ? ' DIRTY' : ''}`).join(' | ')}${shas.size > 1 ? '   <-- services differ' : ''}`);
      const at = s.builds.find((b) => b.builtAt)?.builtAt;
      if (at) out.push(`  built     ${at}`);
    } else out.push('  build     no service answered');
    if (s.gateway) out.push(`  gateway   ${s.gateway.summary}`);
    out.push('');
  }
  return out.join('\n');
}
