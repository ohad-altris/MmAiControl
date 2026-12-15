/**
 * Sites, services and this PC's local port lanes.
 *
 * Every estate service the application may read is reached through an ssh forward that listens on
 * 127.0.0.1 on THIS PC, in the 46xxx range. No seat port and no estate service uses that range.
 * A service that is not in SERVICES has no lane and cannot be reached at all.
 */

export const SITES = ['aur', 'ny51', 'ny5'] as const;
export type Site = (typeof SITES)[number];

/** ssh host alias (from ~/.ssh/config) per site. Boxes only: a seat PC is never a site. */
export const SSH_ALIAS: Readonly<Record<Site, string>> = { aur: 'aur', ny51: 'ny51', ny5: 'ny5' };

export const SITE_BASE: Readonly<Record<Site, number>> = { aur: 46100, ny51: 46200, ny5: 46300 };

export interface ServiceDef {
  /** Port on the box's own loopback. */
  readonly remotePort: number;
  /** Added to the site base to give the local lane port. */
  readonly offset: number;
  readonly label: string;
}

export const SERVICES = {
  meridian: { remotePort: 8080, offset: 80, label: 'Meridian' },
  sentinel: { remotePort: 8081, offset: 81, label: 'Sentinel' },
  pulse: { remotePort: 8082, offset: 82, label: 'Pulse' },
  // Oracle and Prism: their HTTP health only. Oracle's socket (9200/9201) has no lane.
  oracle: { remotePort: 8083, offset: 83, label: 'Oracle' },
  prism: { remotePort: 8090, offset: 90, label: 'Prism' },
  sentinelMetrics: { remotePort: 9081, offset: 88, label: 'Sentinel metrics' },
  // Conduit's admin port: health and metrics only. Conduit's socket (9090) has no lane.
  conduitAdmin: { remotePort: 9091, offset: 91, label: 'Conduit admin' },
  engineMetrics: { remotePort: 9094, offset: 94, label: 'Engine metrics' },
  // The box's database, for the named history reads only (guard/dbread.ts). It is not an HTTP lane:
  // the transport refuses it, and only the database client of the Guard may connect to it.
  postgres: { remotePort: 5432, offset: 95, label: 'Database' },
} as const satisfies Record<string, ServiceDef>;

export type Service = keyof typeof SERVICES;
export const SERVICE_NAMES = Object.keys(SERVICES) as Service[];

/**
 * Remote ports that must never be forwarded: a connection to one of them counts as an operator
 * (Conduit's socket, Oracle's socket and its proxy) or is an order/analytics plane (gRPC).
 */
export const FORBIDDEN_REMOTE_PORTS: readonly number[] = [9090, 9200, 9201, 50051, 50052];

/**
 * Seat groups, as Meridian and Conduit label them (meridian/internal/seatbook). A seat here is a
 * label inside a box's own data: the seat PCs are never read.
 */
export const SEAT_GROUPS = ['MM', 'SP_SECTORS', 'CREDIT_FUTURES', 'ROLL', 'CRYPTO_CFE'] as const;
export type SeatGroup = (typeof SEAT_GROUPS)[number];
export const SEAT_LABEL: Readonly<Record<SeatGroup, string>> = { MM: 'MM', SP_SECTORS: 'SP Sectors', CREDIT_FUTURES: 'Credit Futures', ROLL: 'Roll', CRYPTO_CFE: 'Crypto CFE' };

export function isSeatGroup(x: unknown): x is SeatGroup {
  return typeof x === 'string' && (SEAT_GROUPS as readonly string[]).includes(x);
}

export const LANE_MIN = 46100;
export const LANE_MAX = 46399;

export function isSite(x: unknown): x is Site {
  return typeof x === 'string' && (SITES as readonly string[]).includes(x);
}

export function isService(x: unknown): x is Service {
  return typeof x === 'string' && Object.hasOwn(SERVICES, x);
}

export function lanePort(site: Site, service: Service): number {
  return SITE_BASE[site] + SERVICES[service].offset;
}

/** Every lane port the application owns, for all sites. */
export function allLanePorts(): number[] {
  return SITES.flatMap((s) => SERVICE_NAMES.map((svc) => lanePort(s, svc)));
}

/** The lanes an HTTP read may use: every lane but the database's. */
export function httpLanePorts(): number[] {
  return SITES.flatMap((s) => SERVICE_NAMES.filter((svc) => svc !== 'postgres').map((svc) => lanePort(s, svc)));
}

/** The login this application has on Sentinel (program CTRLLOGIN in MarketMaking) and the database role it reads history as. */
export const CONTROL_USER = 'control.center';
export const DB_USER = 'control_read';
export const DB_NAME = 'trading_db';

/**
 * Instruments licensed non-display (NYMEX crude), per site, by engine instrument id.
 * Source: program record CLWARDEN-1209 (APEX_MD_NONDISPLAY_INSTRUMENTS=276,277 at AUR).
 * The engine already withholds their ticks from the office; this list is the second fence.
 */
export const NON_DISPLAY_IDS: Readonly<Record<Site, readonly number[]>> = {
  aur: [276, 277],
  ny51: [],
  ny5: [],
};
