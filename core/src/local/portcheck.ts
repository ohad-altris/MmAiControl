/**
 * Asks Windows which loopback ports are listening, machine-wide. On this PC the Windows loopback is
 * shared by every user, and WSL relays each distro's 127.0.0.1 listeners onto it, so "free inside
 * this distro" does not mean free. It runs one fixed PowerShell query and reads its answer.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';

const POWERSHELL = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
const QUERY = "Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -ge 46100 -and $_.LocalPort -le 46399 } | ForEach-Object { $_.LocalPort }; 'END'";

/**
 * The ports in the application's range (46100 to 46399) that something on this PC listens on, as
 * Windows sees them. Null when Windows could not be asked (no interop), which the caller must treat
 * as "not checked", never as "free".
 */
export function windowsListeners(): Promise<number[] | null> {
  if (!existsSync(POWERSHELL)) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', QUERY], { timeout: 30_000, windowsHide: true }, (err, stdout) => {
      if (err || typeof stdout !== 'string' || !stdout.includes('END')) { resolve(null); return; }
      const ports = stdout.split(/\r?\n/).map((l) => Number(l.trim())).filter((n) => Number.isInteger(n) && n >= 46100 && n <= 46399);
      resolve([...new Set(ports)].sort((a, b) => a - b));
    });
  });
}
