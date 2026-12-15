#!/usr/bin/env node
/**
 * Sets the passwords of this application's two read-only identities on a box.
 *
 *   node core/dist/src/cli/estate-login.js set <site>       the password of the Sentinel login control.center
 *   node core/dist/src/cli/estate-login.js set-db <site>    the password of the database role ai_read
 *   node core/dist/src/cli/estate-login.js remove <site>    removes both for the site
 *   node core/dist/src/cli/estate-login.js list             which are set (never the passwords)
 *
 * The password is typed at the terminal twice, without being shown, or piped in as two identical
 * lines. It is never an argument. It is written to a private file outside both repositories
 * (~/.config/mm-ai-control/estate-login.json, mode 600). A running Core takes it up by itself.
 *
 * This command contacts nothing. The login is tried by the Core, when collection runs.
 */
import { resolve } from 'node:path';
import { DEFAULT_CREDENTIALS_FILE, listSecrets, passwordIssue, writeSecret } from '../guard/credentials.js';
import { CONTROL_USER, DB_USER, SITES, isSite } from '../sites.js';

function readTwice(): Promise<string[]> {
  return new Promise((done, fail) => {
    const input = process.stdin; const lines: string[] = []; let current = ''; let afterCr = false;
    const tty = input.isTTY === true;
    const prompts = ['Password: ', 'Again:    '];
    if (tty) input.setRawMode(true);
    process.stderr.write(prompts[0] as string);
    const finish = (err?: Error): void => { if (tty) input.setRawMode(false); input.pause(); if (err) fail(err); else done(lines); };
    input.setEncoding('utf8');
    input.on('data', (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\u0003') { process.stderr.write('\n'); finish(new Error('cancelled')); return; }
        // The line feed of a CR LF pair ends nothing: the line ended at the carriage return.
        if (ch === '\n' && afterCr) { afterCr = false; continue; }
        afterCr = ch === '\r';
        if (ch === '\r' || ch === '\n') {
          lines.push(current); current = '';
          process.stderr.write('\n');
          if (lines.length === 2) { finish(); return; }
          process.stderr.write(prompts[1] as string);
        } else if (ch === '\u007f' || ch === '\b') current = current.slice(0, -1);
        else current += ch;
      }
    });
    input.on('end', () => { if (lines.length < 2) finish(new Error('the password was not given twice')); });
  });
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const fileAt = argv.indexOf('--file');
  const file = fileAt >= 0 && argv[fileAt + 1] ? resolve(argv[fileAt + 1] as string) : DEFAULT_CREDENTIALS_FILE;
  const [cmd, site] = argv;
  if (cmd === 'list') {
    const l = listSecrets(file);
    if (l.problem) { console.error(`${l.problem}.`); return 1; }
    console.log(l.set.length ? l.set.map((x) => `${x.site}: ${x.kind === 'login' ? `Sentinel login ${CONTROL_USER}` : `database role ${DB_USER}`} is set`).join('\n') : '(no password is set)');
    return 0;
  }
  if ((cmd !== 'set' && cmd !== 'set-db' && cmd !== 'remove') || !isSite(site)) { console.error(`usage: estate-login set <site> | set-db <site> | remove <site> | list     (a site: ${SITES.join(', ')})`); return 2; }
  if (cmd === 'remove') { writeSecret(file, site, 'login', null); writeSecret(file, site, 'db', null); console.log(`The passwords for ${site} are removed.`); return 0; }
  const [first, second] = await readTwice();
  if (first !== second) { console.error('The two entries differ. Nothing was changed.'); return 1; }
  const issue = passwordIssue(first);
  if (issue) { console.error(`${issue}. Nothing was changed.`); return 1; }
  writeSecret(file, site, cmd === 'set' ? 'login' : 'db', first as string);
  console.log(cmd === 'set' ? `The password of ${CONTROL_USER} at ${site} is set.` : `The password of ${DB_USER} at ${site} is set. A running application opens ${site}'s link again within a minute, now with a lane to the box's database.`);
  return 0;
}

main().then((code) => { process.exitCode = code; }, (e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; });
