#!/usr/bin/env node
// Measures the real estate map, not a stand-in scene: starts the Core on 127.0.0.1:46130 with a temporary data
// folder and the invented sample (the collectors read it at their usual rates), opens the Estate page in headless
// Chromium, and counts what the two canvases draw for 20 seconds, with what the page and the Core cost meanwhile.
// Offline. It does not measure a Remote Desktop window: that needs a person in front of one.
//
//   node tools/bench/map.mjs [--seconds 20]        (after: npm run build && npm run build:ui)
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 46130;
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'bench password 1';
const arg = process.argv.indexOf('--seconds');
const SECONDS = arg > 0 ? Math.min(120, Math.max(5, Number(process.argv[arg + 1]) || 20)) : 20;
const tmp = mkdtempSync(join(tmpdir(), 'mmctl-map-'));

const { UserStore } = await import(join(ROOT, 'core', 'dist', 'src', 'local', 'auth.js'));
await new UserStore(join(tmp, 'data', 'users.json')).setPassword('dev', PASSWORD);
const core = spawn(process.execPath, [join(ROOT, 'core', 'dist', 'src', 'cli', 'serve.js'), '--port', String(PORT), '--data', join(tmp, 'data'), '--accounts-dir', join(tmp, 'accounts'),
  '--claude', join(ROOT, 'tools', 'e2e', 'fake-claude.mjs'), '--replay', join(ROOT, 'fixtures', 'live-sample.json')], { stdio: ['ignore', 'pipe', 'pipe'] });
let coreOut = '';
core.stdout.on('data', (d) => { coreOut += d; });
core.stderr.on('data', (d) => { coreOut += d; });

/** Processor seconds a process has used, and its memory, from /proc. */
function cost(pid) {
  try {
    const f = readFileSync(`/proc/${pid}/stat`, 'utf8'); const p = f.slice(f.lastIndexOf(')') + 2).split(' ');
    const rss = /VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'));
    return { cpuS: (Number(p[11]) + Number(p[12])) / 100, rssMb: rss ? Math.round(Number(rss[1]) / 1024) : null };
  } catch { return { cpuS: 0, rssMb: null }; }
}
function playwrightChromium() {
  const base = join(homedir(), '.cache', 'ms-playwright');
  const dir = existsSync(base) ? readdirSync(base).filter((d) => /^chromium-\d+$/.test(d)).sort().pop() : undefined;
  return dir ? ['chrome-linux64', 'chrome-linux'].map((d) => join(base, dir, d, 'chrome')).find((f) => existsSync(f)) : undefined;
}
const claudes = () => { try { return readdirSync('/proc').filter((d) => /^\d+$/.test(d)).filter((d) => { try { return /(^|\/)claude(\0|$)/.test(readFileSync(`/proc/${d}/cmdline`, 'utf8').split('\0').slice(0, 2).join('\0')); } catch { return false; } }).length; } catch { return 0; } };

let browser; let code = 0;
try {
  const t0 = Date.now();
  while (!coreOut.includes('is on http://')) {
    if (Date.now() - t0 > 60_000 || core.exitCode !== null) throw new Error(`the Core did not start: ${coreOut.trim()}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  try { browser = await chromium.launch(); } catch { browser = await chromium.launch({ executablePath: playwrightChromium() }); }
  const out = { seconds: SECONDS, claudeCodeProcessesOnThisSeat: claudes(), sizes: [] };
  for (const [name, viewport] of [['1440x900', { width: 1440, height: 900 }], ['1920x1080', { width: 1920, height: 1080 }], ['2560x1440', { width: 2560, height: 1440 }]]) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    await page.goto(BASE);
    await page.getByLabel('User').fill('dev');
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Log in' }).click();
    await page.locator('canvas.motion').waitFor();
    await page.waitForFunction(() => Number(document.querySelector('.map')?.getAttribute('data-fps')) > 0, null, { timeout: 15_000 });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
    const m0 = await metrics(); const c0 = cost(core.pid);
    // Every clear of a canvas is one frame of it; the time between two frames of the moving layer is the frame time.
    const drawn = await page.evaluate((seconds) => new Promise((res) => {
      const motion = document.querySelector('canvas.motion'); const base = document.querySelector('canvas[role="img"]');
      const gaps = []; let last = 0; let still = 0;
      const clear = CanvasRenderingContext2D.prototype.clearRect;
      CanvasRenderingContext2D.prototype.clearRect = function (...a) {
        if (this.canvas === motion) { const t = performance.now(); if (last) gaps.push(t - last); last = t; } else if (this.canvas === base) still++;
        return clear.apply(this, a);
      };
      setTimeout(() => { CanvasRenderingContext2D.prototype.clearRect = clear; gaps.sort((x, y) => x - y); res({ frames: gaps.length + 1, still, medianMs: gaps[Math.floor(gaps.length / 2)], p95Ms: gaps[Math.floor(gaps.length * 0.95)], maxMs: gaps[gaps.length - 1], over50Ms: gaps.filter((g) => g > 50).length, canvas: `${motion.width}x${motion.height}` }); }, seconds * 1000);
    }), SECONDS);
    const m1 = await metrics(); const c1 = cost(core.pid);
    const r1 = (v) => Math.round(v * 10) / 10;
    out.sizes.push({
      window: name, canvas: drawn.canvas, shownFps: Number(await page.locator('.map').getAttribute('data-fps')),
      movingFramesPerSecond: r1(drawn.frames / SECONDS), frameGapMs: { median: r1(drawn.medianMs), p95: r1(drawn.p95Ms), max: r1(drawn.maxMs), over50: drawn.over50Ms },
      stateRedrawsPerMinute: r1(drawn.still * 60 / SECONDS),
      pageScriptPercentOfOneProcessor: r1((m1.ScriptDuration - m0.ScriptDuration) * 100 / SECONDS), pageTaskPercentOfOneProcessor: r1((m1.TaskDuration - m0.TaskDuration) * 100 / SECONDS),
      pageHeapMb: Math.round(m1.JSHeapUsedSize / 1048576), corePercentOfOneProcessor: r1((c1.cpuS - c0.cpuS) * 100 / SECONDS), coreRssMb: c1.rssMb,
    });
    await context.close();
  }
  console.log(JSON.stringify(out, null, 2));
} catch (e) { console.error(String(e?.stack ?? e)); code = 1; } finally {
  await browser?.close().catch(() => undefined);
  core.kill('SIGTERM');
  await new Promise((r) => { core.on('exit', r); setTimeout(r, 5000); });
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(code);
