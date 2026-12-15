#!/usr/bin/env node
/**
 * Creates an application user or changes its password.
 *
 *   node core/dist/src/cli/user.js set <name>      asks for the password twice, without showing it
 *   node core/dist/src/cli/user.js list
 *
 * The password is typed at the terminal, or piped in as two identical lines. It is never an argument.
 */
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UserStore, passwordProblem, validName } from '../local/auth.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

function readLines(count: number, prompts: readonly string[]): Promise<string[]> {
  return new Promise((done, fail) => {
    const input = process.stdin;
    const lines: string[] = [];
    let current = '';
    const tty = input.isTTY === true;
    if (tty) input.setRawMode(true);
    process.stderr.write(prompts[0] ?? '');
    const finish = (err?: Error): void => {
      if (tty) input.setRawMode(false);
      input.pause();
      if (err) fail(err); else done(lines);
    };
    input.setEncoding('utf8');
    input.on('data', (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\u0003') { process.stderr.write('\n'); finish(new Error('cancelled')); return; }
        if (ch === '\r' || ch === '\n') {
          if (ch === '\n' && current === '' && tty) continue;
          lines.push(current); current = '';
          process.stderr.write('\n');
          if (lines.length === count) { finish(); return; }
          process.stderr.write(prompts[lines.length] ?? '');
        } else if (ch === '\u007f' || ch === '\b') current = current.slice(0, -1);
        else current += ch;
      }
    });
    input.on('end', () => { if (lines.length < count) finish(new Error('the password was not given twice')); });
  });
}

async function main(): Promise<number> {
  const [cmd, name, ...rest] = process.argv.slice(2);
  const dataAt = rest.indexOf('--data');
  const data = dataAt >= 0 && rest[dataAt + 1] ? resolve(rest[dataAt + 1] as string) : join(ROOT, 'var', 'app');
  const store = new UserStore(join(data, 'users.json'));
  if (cmd === 'list') { console.log(store.names().join('\n') || '(no users)'); return 0; }
  if (cmd !== 'set' || !validName(name)) { console.error('usage: user set <name> | user list     (a name: lower-case letter, then letters, digits, - or _)'); return 2; }
  const [first, second] = await readLines(2, ['Password: ', 'Again:    ']);
  if (first !== second) { console.error('The two entries differ. Nothing was changed.'); return 1; }
  const problem = passwordProblem(first);
  if (problem) { console.error(`${problem}. Nothing was changed.`); return 1; }
  await store.setPassword(name, first as string);
  console.log(`User ${name} is set.`);
  return 0;
}

main().then((code) => { process.exitCode = code; }, (e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; });
