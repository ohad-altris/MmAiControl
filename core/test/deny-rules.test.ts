import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { denyPatterns } from '../src/ask/engine.js';

// The deny rules given to every session and chat the application starts (hard limit L6, seat rules
// S1, S4, S5, S8, design 9.1). This pins what the file must refuse, in the forms a command can take.

const text = readFileSync(join(process.cwd(), 'config', 'workbench-settings.json'), 'utf8');
const rules = (JSON.parse(text) as { permissions: { deny: string[] } }).permissions.deny;

/** Claude Code's own matching of a Bash rule: `*` is any text, everything else is literal. */
const matches = (command: string): boolean => rules.some((r) => {
  const body = /^Bash\((.*)\)$/.exec(r)?.[1];
  if (body === undefined) return false;
  return new RegExp(`^${body.split('*').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s\\S]*')}$`).test(command);
});

/** The Core's own second check of the same rules (chats): the fixed parts of a rule, in order. */
const core = denyPatterns(text);
const coreMatches = (command: string): boolean => {
  const c = command.toLowerCase().replace(/\s+/g, ' ');
  return core.some((parts) => { let at = 0; for (const w of parts) { const i = c.indexOf(w, at); if (i < 0) return false; at = i + w.length; } return true; });
};

const route = 'http://127.0.0.1:46180/api/v1/orders/outstanding';

test('the deny rules refuse what this seat must never run, in every form a command can take', () => {
  const must = [
    'bash op_scripts/deploy.sh aur', 'cd x && ./full_cycle.sh', './run_all.sh --env prod', 'bash ensure_aur_tunnel.sh', 'bash ensure_ny51_tunnel.sh', 'bash ensure_ledger_tunnel.sh',
    'wsl --shutdown', 'wsl.exe --shutdown', 'wsl --terminate Ubuntu-24.04', 'wsl.exe -t MM', 'wsl --update', 'wsl --unregister MM',
    'shutdown.exe /r /t 0', 'logoff 3', 'tsdiscon 2', 'powershell.exe Restart-Computer', 'powershell.exe Stop-Computer', 'mstsc /v:x', 'xfreerdp /v:x', 'ipmitool power off',
    // The read that prunes Meridian's manual-order list, however the address ends.
    `curl ${route}`, `curl ${route} -s`, `curl "${route}"`, `curl '${route}'`, `curl ${route}?x=1`, `curl ${route}|jq .`, `curl ${route};echo`, `curl ${route}&`, `curl ${route}/17`,
    // A box is reached by the application's own fixed reads only, never by a session's shell.
    'ssh aur uptime', 'ssh ny51 "systemctl restart apex"', 'ssh ny5 ls', 'ssh -t aur bash', 'ssh -o BatchMode=yes ny51 ls', 'ssh mm@aur ls', 'scp x aur:/tmp/', 'scp ny51:/etc/hosts .', 'rsync -a x ny51:/tmp/', 'sftp aur',
  ];
  for (const c of must) {
    assert.ok(matches(c), `not refused by the rules: ${c}`);
    assert.ok(coreMatches(c), `not refused by the Core: ${c}`);
  }
});

test('the deny rules leave ordinary work alone', () => {
  for (const c of ['npm test', 'git status', 'grep -r product .', 'npm ci --production', 'ls ~/.ssh', 'git push origin main', 'node tools/chat/real-check.mjs', 'echo assured']) {
    assert.equal(matches(c), false, `refused by the rules: ${c}`);
    assert.equal(coreMatches(c), false, `refused by the Core: ${c}`);
  }
});
