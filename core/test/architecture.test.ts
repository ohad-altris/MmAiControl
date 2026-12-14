/**
 * Architecture fence: scans the application's own source so that a later change cannot quietly add
 * a second way to reach the estate. If one of these fails, the change belongs in the Guard instead.
 *
 * It is a tripwire for honest mistakes. It reads text, so code written to dodge it would pass; what
 * actually stops a bad request is the Guard and the transport, which the other tests attack.
 * It scans core/src only: tools/ never run inside the application.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { FORBIDDEN_REMOTE_PORTS, SERVICES } from '../src/sites.js';

const SRC = join(process.cwd(), 'core', 'src');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : [];
  });
}

/** The whole file, comments included: stripping them could hide code. Comments must not trip a rule. */
function code(file: string): string {
  return readFileSync(file, 'utf8');
}

const all = files(SRC).map((f) => ({ rel: relative(SRC, f).replaceAll('\\', '/'), text: code(f) }));
const only = (pattern: RegExp, allowed: readonly string[], what: string): void => {
  for (const f of all) {
    if (pattern.test(f.text)) assert.ok(allowed.includes(f.rel), `${what} is used in ${f.rel}; allowed only in ${allowed.join(', ') || 'no file'}`);
  }
};

test('there is source to scan', () => {
  assert.ok(all.length >= 9);
  assert.ok(all.some((f) => f.rel === 'guard/transport.ts'));
});

test('HTTP leaves the application only through the Guard transport', () => {
  only(/\bfetch\b\s*[(\]'"`]|=\s*fetch\b/, ['guard/transport.ts'], 'fetch');
  only(/['"](node:)?(http|https|http2|tls|dgram|undici)['"]/, [], 'a network module');
  only(/['"](node:)?net['"]/, ['link/manager.ts'], 'node:net');
  only(/\bXMLHttpRequest\b|\baxios\b|\bgot\(/, [], 'another HTTP client');
});

test('no socket client exists', () => {
  only(/\bWebSocket\b|['"]ws['"]|\bEventSource\b|wss?:\/\//, [], 'a socket client');
});

test('only GET exists as a method', () => {
  only(/['"`](POST|PUT|PATCH|DELETE|OPTIONS|CONNECT|post|put|patch|delete)['"`]/, [], 'a write method');
  for (const f of all) {
    for (const m of f.text.matchAll(/\bmethod\s*:\s*['"`]?(\w+)/g)) assert.equal(m[1], 'GET', `${f.rel} sets method ${m[1]}`);
  }
});

test('processes are started only by the box reader and the Link manager, and only ssh', () => {
  only(/child_process|child_/, ['guard/boxread.ts', 'link/manager.ts'], 'child_process');
  only(/\bimport\s*\(/, [], 'a dynamic import');
  only(/\b(execSync|spawnSync|execFileSync|fork)\s*\(/, [], 'a shell-running call');
  for (const f of all.filter((x) => ['guard/boxread.ts', 'link/manager.ts'].includes(x.rel))) {
    const programs = [...f.text.matchAll(/\b(?:execFile|nodeSpawn)\(\s*['"`]([^'"`]+)['"`]/g)].map((m) => m[1]);
    assert.ok(programs.length >= 1, `${f.rel} starts no program?`);
    for (const p of programs) assert.equal(p, 'ssh', `${f.rel} starts ${p}`);
    assert.ok(!/\bshell\s*:/.test(f.text), `${f.rel} sets a shell`);
    assert.ok(!/\bexec\s*\(/.test(f.text), `${f.rel} calls exec, which runs a shell`);
  }
});

test('no dangerous script, tool or address is named anywhere in the source', () => {
  only(/deploy\.sh|full_cycle\.sh|ensure_\w+_tunnel|wsl(\.exe)?\s+--(shutdown|terminate)|mstsc|xfreerdp|ipmitool|redfish/i, [], 'a forbidden operation');
  only(/\b(?:10|172|192)\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/, [], 'an estate address (use the ssh alias and the lanes)');
});

test('no lane reaches a socket port', () => {
  for (const [name, def] of Object.entries(SERVICES)) assert.ok(!FORBIDDEN_REMOTE_PORTS.includes(def.remotePort), `${name} forwards ${def.remotePort}`);
  for (const p of [9090, 9200, 9201]) assert.ok(FORBIDDEN_REMOTE_PORTS.includes(p));
});

test('the application has no runtime dependency', () => {
  const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
  assert.deepEqual(Object.keys(pkg.dependencies ?? {}), []);
});
