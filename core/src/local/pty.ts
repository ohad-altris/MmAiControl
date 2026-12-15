/**
 * The pseudo-terminal behind a Workbench session. node-pty is the application's one runtime
 * dependency: Node has no pseudo-terminal of its own, and Claude Code needs a real one to draw its
 * interface. It is the library VS Code's terminal uses.
 *
 * It starts the one program it is given by absolute path, with no shell in between.
 */
import nodePty from 'node-pty';
import type { Pty, PtyOptions, PtySpawn } from './sessions.js';

export const spawnPty: PtySpawn = (file: string, args: readonly string[], options: PtyOptions): Pty => {
  if (!file.startsWith('/')) throw new Error('the program must be an absolute path');
  const p = nodePty.spawn(file, [...args], { name: 'xterm-256color', cols: options.cols, rows: options.rows, cwd: options.cwd, env: options.env });
  return {
    pid: p.pid,
    onData: (listener) => { p.onData(listener); },
    onExit: (listener) => { p.onExit((e) => { listener(e.signal === undefined ? { exitCode: e.exitCode } : { exitCode: e.exitCode, signal: e.signal }); }); },
    write: (data) => { p.write(data); },
    resize: (cols, rows) => { p.resize(cols, rows); },
    kill: (signal) => { p.kill(signal); },
  };
};
