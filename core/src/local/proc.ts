/**
 * The process behind a chat: Claude Code itself, in the streaming form its own editor window uses
 * (one JSON object per line in, one per line out). A pseudo-terminal would echo and cut those lines,
 * so a chat is started with plain pipes.
 *
 * Like the pseudo-terminal, it starts the one program it is given by absolute path, with no shell in
 * between, and it is handed to the chat host by the command that starts the Core.
 */
import { spawn } from 'node:child_process';
import type { Pipe, PipeOptions, PipeSpawn } from './chat.js';

/** A line longer than this is dropped: a tool result is cut long before it. */
const MAX_LINE = 8 * 1024 * 1024;

export const spawnPipe: PipeSpawn = (file: string, args: readonly string[], options: PipeOptions): Pipe => {
  if (!file.startsWith('/')) throw new Error('the program must be an absolute path');
  const p = spawn(file, [...args], { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let line: (text: string) => void = () => { /* set by the host */ };
  let err: (text: string) => void = () => { /* set by the host */ };
  let rest = '';
  let over = false;
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (d: string) => {
    rest += d;
    for (let i = rest.indexOf('\n'); i >= 0; i = rest.indexOf('\n')) {
      const one = rest.slice(0, i);
      rest = rest.slice(i + 1);
      if (over) { over = false; continue; }
      if (one.trim()) line(one);
    }
    if (rest.length > MAX_LINE) { rest = ''; over = true; }
  });
  p.stderr.setEncoding('utf8');
  p.stderr.on('data', (d: string) => { err(d.slice(0, 4000)); });
  p.stdin.on('error', () => { /* the program ended while a line was being written */ });
  return {
    pid: p.pid ?? 0,
    onLine: (listener) => { line = listener; },
    onError: (listener) => { err = listener; },
    onExit: (listener) => {
      // 'close', not 'exit': the last lines the program wrote are read before its end is reported.
      p.on('close', (code) => { listener(code); });
      p.on('error', () => { listener(null); });
    },
    write: (text) => { if (p.stdin.writable) p.stdin.write(`${text}\n`); },
    kill: (signal) => { try { p.kill(signal as NodeJS.Signals | undefined); } catch { /* gone */ } },
  };
};
