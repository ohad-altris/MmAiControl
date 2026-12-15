import type { UsageWindow } from './api';

export function clock(now: number, zone: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(now);
}

/** Minutes until the next 22:49 Israel time: the NY quoter curfew of record QUOTECURFEW-0917. */
export function curfewIn(now: number): string {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(now);
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  let left = 22 * 60 + 49 - (h * 60 + m);
  if (left < 0) left += 24 * 60;
  return `${Math.floor(left / 60)} h ${String(left % 60).padStart(2, '0')} m`;
}

export function ago(ms: number | null, now: number): string {
  if (ms === null) return 'never';
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export function until(ms: number | null, now: number): string {
  if (ms === null) return 'reset time unknown';
  if (ms <= now) return 'has reset';
  const min = Math.max(1, Math.ceil((ms - now) / 60_000));
  if (min < 60) return `resets in ${min} min`;
  if (min < 1440) return `resets in ${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`;
  return `resets ${new Intl.DateTimeFormat('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(ms)}`;
}

export function pct(w: UsageWindow): string {
  if (w.usedPct === null) return 'no reading';
  if (w.passed) return '0 % (reset)';
  return `${Math.round(w.usedPct)} %`;
}
