#!/usr/bin/env node
// Measures what this PC can carry: memory on both sides, the peak memory of the build, the tests and
// the Core, and the frame time of a 2D-canvas scene in the Edge that the interface will run in.
// It listens on 127.0.0.1:46100 for about a minute: on a seat PC check the port is free first.
// Reads only this PC. Writes var/budget/<time>.json and prints a summary.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PS = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
const out = { at: new Date().toISOString() };

function meminfo() {
  const m = Object.fromEntries(readFileSync('/proc/meminfo', 'utf8').split('\n').filter(Boolean).map((l) => { const [k, v] = l.split(':'); return [k, Math.round(parseInt(v, 10) / 1024)]; }));
  return { totalMB: m.MemTotal, availableMB: m.MemAvailable, swapTotalMB: m.SwapTotal, swapFreeMB: m.SwapFree };
}

/** WSL to Windows calls need a live interop socket; the inherited one is often stale on this PC. */
function powershell(script, timeout = 60000) {
  if (!existsSync(PS)) return null;
  const socks = [process.env.WSL_INTEROP, ...(existsSync('/run/WSL') ? readdirSync('/run/WSL').map((f) => `/run/WSL/${f}`) : [])].filter(Boolean);
  for (const s of [...new Set(socks)].reverse()) {
    const r = spawnSync(PS, ['-NoProfile', '-NonInteractive', '-Command', script], { env: { ...process.env, WSL_INTEROP: s }, encoding: 'utf8', timeout });
    if (r.status === 0 && r.stdout) return r.stdout.trim();
  }
  return null;
}

/** The same call without blocking: the bench's own server must keep answering while Edge runs. */
function powershellAsync(script, timeout = 90000) {
  if (!existsSync(PS)) return Promise.resolve(null);
  return new Promise((done) => {
    const child = spawn(PS, ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: ['ignore', 'pipe', 'ignore'] });
    let text = '';
    child.stdout.on('data', (d) => { text += d; });
    const timer = setTimeout(() => child.kill(), timeout);
    child.on('error', () => { clearTimeout(timer); done(null); });
    child.on('close', (code) => { clearTimeout(timer); done(code === 0 && text.trim() ? text.trim() : null); });
  });
}

function peakRss(label, cmd, args) {
  const r = spawnSync('/usr/bin/time', ['-f', '%M %e', cmd, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 300000 });
  const last = (r.stderr ?? '').trim().split('\n').pop() ?? '';
  const [kb, sec] = last.split(' ').map(Number);
  return { label, ok: r.status === 0, peakMB: Math.round(kb / 1024), seconds: sec };
}

async function idleCore() {
  const child = spawn(process.execPath, ['-e', "import('./core/dist/src/guard/guard.js').then(()=>import('./core/dist/src/link/manager.js')).then(()=>import('./core/dist/src/estate.js')).then(()=>setTimeout(()=>{},4000))"], { cwd: ROOT, stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 2000));
  let rss = null;
  try { rss = Math.round(parseInt(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${child.pid}/status`, 'utf8'))[1], 10) / 1024); } catch { /* gone */ }
  child.kill();
  return rss;
}

async function canvasBench(where) {
  const html = readFileSync(join(ROOT, 'tools', 'bench', 'canvas-bench.html'));
  let resolve;
  const got = new Promise((r) => { resolve = r; });
  const server = createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/result') {
      let body = '';
      req.on('data', (d) => { body += d; if (body.length > 10000) req.destroy(); });
      req.on('end', () => { res.end('ok'); try { resolve(JSON.parse(body)); } catch { resolve(null); } });
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(html);
  });
  const port = 46100;
  const listening = await new Promise((r) => { server.once('error', () => r(false)); server.listen(port, '127.0.0.1', () => r(true)); });
  if (!listening) return { error: `port ${port} is in use` };
  const launch = `
$edge = @("$env:ProgramFiles (x86)\\Microsoft\\Edge\\Application\\msedge.exe","$env:ProgramFiles\\Microsoft\\Edge\\Application\\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $edge) { 'NOEDGE'; exit 0 }
$dir = Join-Path $env:TEMP 'mmai-bench-profile'
$p = Start-Process -FilePath $edge -ArgumentList '--headless=new','--no-first-run','--disable-extensions','--window-size=1280,800',"--user-data-dir=$dir",'http://localhost:${port}/' -PassThru
Start-Sleep -Seconds 22
& taskkill /PID $p.Id /T /F 2>$null | Out-Null
Start-Sleep -Seconds 1
Remove-Item -Recurse -Force $dir -ErrorAction SilentlyContinue
(Get-Item $edge).VersionInfo.ProductVersion`;
  if (where === 'linux') {
    // A Chromium on the Linux side (the one Playwright installed). It reaches the server directly.
    const base = join(homedir(), '.cache', 'ms-playwright');
    const dir = existsSync(base) ? readdirSync(base).filter((d) => /^chromium-\d+$/.test(d)).sort().pop() : undefined;
    const bin = dir ? ['chrome-linux64', 'chrome-linux'].map((d) => join(base, dir, d, 'chrome')).find((f) => existsSync(f)) : undefined;
    if (!bin) { server.close(); return { error: 'no Linux Chromium found' }; }
    const profile = mkdtempSync(join(tmpdir(), 'mmai-bench-'));
    const child = spawn(bin, ['--headless=new', '--no-sandbox', '--no-first-run', '--disable-extensions', '--window-size=1280,800', `--user-data-dir=${profile}`, `http://127.0.0.1:${port}/`], { stdio: 'ignore' });
    const result = await Promise.race([got, new Promise((r) => setTimeout(() => r(null), 45000))]);
    child.kill();
    await new Promise((r) => setTimeout(r, 500));
    rmSync(profile, { recursive: true, force: true });
    server.close();
    return result ? { ...result, browser: 'Chromium on the Linux side, headless' } : { error: 'the Linux browser did not report back' };
  }
  const psDone = powershellAsync(launch, 90000);
  const result = await Promise.race([got, new Promise((r) => setTimeout(() => r(null), 60000))]);
  const edge = await psDone;
  server.close();
  if (edge === 'NOEDGE') return { error: 'Edge not found on Windows' };
  if (!result) return { error: 'Edge on Windows could not reach the server on the Linux side', edge };
  return { ...result, browser: `Edge ${edge} on Windows, headless` };
}

out.wsl = meminfo();
const win = powershell("$o=Get-CimInstance Win32_OperatingSystem; $p=@(Get-CimInstance Win32_Processor); $c=$p[0]; $n=($p | Measure-Object NumberOfLogicalProcessors -Sum).Sum; $g=((Get-CimInstance Win32_VideoController).Name -join '; '); '{0}|{1}|{2}|{3}|{4}' -f [math]::Round($o.TotalVisibleMemorySize/1024),[math]::Round($o.FreePhysicalMemory/1024),('{0} x {1}' -f $p.Count,$c.Name),$n,$g");
if (win) { const [t, f, cpu, n, gpu] = win.split('|'); out.windows = { totalMB: Number(t), freeMB: Number(f), cpu: cpu.trim(), logicalCpus: Number(n), graphics: gpu.trim() }; }
else out.windows = { error: 'could not reach Windows from WSL' };

out.build = peakRss('TypeScript build', 'npx', ['tsc', '-p', 'tsconfig.json']);
out.tests = peakRss('test suite', process.execPath, ['--test', 'core/dist/test/']);
out.statusReplay = peakRss('estate status (replay)', process.execPath, ['core/dist/src/cli/estate-status.js', '--replay', 'fixtures/baseline.json']);
out.coreIdleMB = await idleCore();
if (process.argv.includes('--no-browser')) out.canvas = { skipped: true };
else {
  out.canvasWindowsEdge = process.argv.includes('--no-windows') ? { skipped: true } : await canvasBench('windows');
  out.canvasLinuxChromium = await canvasBench('linux');
}
out.wslAfter = meminfo();

mkdirSync(join(ROOT, 'var', 'budget'), { recursive: true });
const file = join(ROOT, 'var', 'budget', `${out.at.replace(/[:.]/g, '-')}.json`);
writeFileSync(file, `${JSON.stringify(out, null, 1)}\n`);
console.log(JSON.stringify(out, null, 1));
console.log(`saved ${file}`);
