#!/usr/bin/env node
/**
 * Starts the Core's interface server on this PC's loopback.
 *
 *   node core/dist/src/cli/serve.js                    interface, accounts and Workbench; site chips off
 *   ... --replay fixtures/live-sample.json             the estate pages from a recorded fixture
 *   ... --live                                         LIVE: the collectors read the estate, through the Guard, until paused
 *   ... --db-cap-mb 1024                               size cap of the local database (var/app/control.db)
 *   ... --port 46100   --data var/app   --accounts-dir ~/.claude-accounts   --claude <path>
 *   ... --no-windows-check                             skip the machine-wide port check (tests only)
 *
 * It refuses to start when the port is taken anywhere on this PC, or when no user exists.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccountManager, WEEKLY_STOP, effective } from '../local/accounts.js';
import { Watcher } from '../watch/watcher.js';
import { LoginThrottle, SessionStore, UserStore } from '../local/auth.js';
import { AskEngine, cautionsFrom, denyPatterns, scrubChat } from '../ask/engine.js';
import { ChatHost, MODELS, type Model } from '../local/chat.js';
import { spawnPipe } from '../local/proc.js';
import { LiveEstate, type LiveSource } from '../collect/live.js';
import { askAccount } from '../local/ask.js';
import { Knowledge } from '../store/knowledge.js';
import { writeReferences } from '../store/references.js';
import { allLanePorts } from '../sites.js';
import { windowsListeners } from '../local/portcheck.js';
import { spawnPty } from '../local/pty.js';
import { App, PORT_MAX, PORT_MIN } from '../local/server.js';
import { SessionHost } from '../local/sessions.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

interface Args {
  port: number; data: string; accountsDir: string; claude: string; source: 'off' | 'live' | 'replay'; replay: string; windowsCheck: boolean; cap: number;
  continueMode: 'resume' | 'handover'; dbCapMb: number; askModel: string; model: Model;
}

function parse(argv: readonly string[]): Args | { error: string } {
  const a: Args = {
    port: 46100, data: join(ROOT, 'var', 'app'), accountsDir: join(homedir(), '.claude-accounts'), claude: join(homedir(), '.local', 'bin', 'claude'),
    source: 'off', replay: '', windowsCheck: true, cap: 6, continueMode: 'resume', dbCapMb: 1024, askModel: 'sonnet', model: 'fable',
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i] as string;
    if (k === '--live') { a.source = 'live'; continue; }
    if (k === '--no-windows-check') { a.windowsCheck = false; continue; }
    if (['--port', '--data', '--accounts-dir', '--claude', '--replay', '--cap', '--continue-mode', '--db-cap-mb', '--ask-model', '--model'].includes(k)) {
      const v = argv[++i];
      if (v === undefined || v === '' || v.startsWith('--')) return { error: `${k} needs a value` };
      if (k === '--port') a.port = Number(v);
      else if (k === '--cap') a.cap = Number(v);
      else if (k === '--db-cap-mb') a.dbCapMb = Number(v);
      else if (k === '--model') { const m = MODELS.find((x) => x === v); if (!m) return { error: `--model is one of ${MODELS.join(', ')}` }; a.model = m; }
      else if (k === '--ask-model') { if (!/^[a-z0-9][a-z0-9.-]{0,39}$/.test(v)) return { error: '--ask-model takes a model name such as sonnet' }; a.askModel = v; }
      else if (k === '--data') a.data = resolve(v);
      else if (k === '--accounts-dir') a.accountsDir = resolve(v);
      else if (k === '--claude') a.claude = resolve(v);
      else if (k === '--continue-mode') { if (v !== 'resume' && v !== 'handover') return { error: '--continue-mode takes resume or handover' }; a.continueMode = v; }
      else { a.source = 'replay'; a.replay = resolve(v); }
      continue;
    }
    return { error: `unknown argument ${k}` };
  }
  if (!Number.isInteger(a.port) || a.port < PORT_MIN || a.port > PORT_MAX) return { error: `--port must be ${PORT_MIN} to ${PORT_MAX}` };
  if (!Number.isInteger(a.cap) || a.cap < 1 || a.cap > 8) return { error: '--cap must be 1 to 8' };
  if (!Number.isInteger(a.dbCapMb) || a.dbCapMb < 16 || a.dbCapMb > 16_384) return { error: '--db-cap-mb must be 16 to 16384' };
  if (argv.includes('--live') && a.source === 'replay') return { error: 'use --live or --replay, not both' };
  return a;
}

async function main(): Promise<number> {
  const a = parse(process.argv.slice(2));
  if ('error' in a) { console.error(a.error); return 2; }
  const users = new UserStore(join(a.data, 'users.json'));
  if (users.names().length === 0) { console.error('No user exists yet. Create one first:  npm run user -- set <name>'); return 2; }
  if (!existsSync(a.claude)) { console.error(`Claude Code was not found at ${a.claude}. Give its path with --claude.`); return 2; }
  if (a.source === 'replay' && !existsSync(a.replay)) { console.error(`no fixture at ${a.replay}`); return 2; }

  if (a.windowsCheck) {
    const taken = await windowsListeners();
    if (taken === null) { console.error('Windows could not be asked which ports are in use, so the port is not known to be free on this PC. Not starting.'); return 2; }
    if (taken.includes(a.port)) { console.error(`Port ${a.port} is already in use on this PC. Not starting.`); return 2; }
    // The lanes too: a lane port another program holds would be answered by that program, not by a box.
    const lanes = a.source === 'live' ? allLanePorts().filter((p) => taken.includes(p)) : [];
    if (lanes.length) { console.error(`Lane port ${lanes.join(', ')} is already in use on this PC. Not starting.`); return 2; }
  }

  mkdirSync(a.data, { recursive: true, mode: 0o700 });
  const accounts = new AccountManager(a.accountsDir, join(a.data, 'usage.jsonl'));
  accounts.ensure();
  // The desk's own skills and agents, from this repository, for every account.
  try { accounts.installDesk(join(ROOT, 'config', 'desk')); } catch { /* the chats work without them */ }
  // The deny rules every session and chat runs under: a private copy outside both repositories, so that a chat
  // which may edit files in a repository cannot edit its own rules. The copy is what the file said at this start.
  const denyText = readFileSync(join(ROOT, 'config', 'workbench-settings.json'), 'utf8');
  const deny = join(a.accountsDir, 'seat-rules.json');
  rmSync(deny, { force: true });
  writeFileSync(deny, denyText, { mode: 0o400, flag: 'wx' });
  const host = new SessionHost({
    spawn: spawnPty, claude: a.claude, accounts, dataDir: a.data, cap: a.cap, continueMode: a.continueMode,
    repos: { MmAiControl: ROOT, MarketMaking: resolve(ROOT, '..', 'MarketMaking') },
    denySettings: deny, denyText,
  });
  const source: LiveSource = a.source === 'live' ? { kind: 'live' } : a.source === 'replay' ? { kind: 'replay', file: a.replay } : { kind: 'off' };
  const version = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }).version;
  const live = new LiveEstate({ source, dbFile: join(a.data, 'control.db'), capBytes: a.dbCapMb * 1024 * 1024, marketMakingClone: resolve(ROOT, '..', 'MarketMaking') });
  // The index reads files on this PC only: the two clones. It is built after the interface is up.
  // The generated references are written again at each start, from the clone as it stands; the index then takes what changed.
  const references = join(a.data, 'references');
  try { writeReferences(resolve(ROOT, '..', 'MarketMaking'), join(references, 'generated')); } catch { /* the index is built from what is there */ }
  const knowledge = new Knowledge({ file: join(a.data, 'knowledge.db'), roots: { MarketMaking: resolve(ROOT, '..', 'MarketMaking'), MmAiControl: ROOT, References: references } });
  const chats: { of: ChatHost | null } = { of: null };
  const ask = new AskEngine({
    live, knowledge, model: a.askModel, promptDir: accounts.askPromptDir(), historyFile: join(a.data, 'ask-history.json'),
    cautions: cautionsFrom(denyText),
    run: (job) => host.ask(job),
    account: () => askAccount(accounts, host, (id) => chats.of?.inUse(id) ?? 0),
  });
  // The chats: Claude Code in its streaming form, with the Core's readings of the estate as tools.
  const chat = new ChatHost({
    spawn: spawnPipe, claude: a.claude, accounts, dataDir: a.data, denySettings: deny, denyText, forbidden: denyPatterns(denyText), port: a.port,
    repos: { MmAiControl: ROOT, MarketMaking: resolve(ROOT, '..', 'MarketMaking') },
    cap: a.cap, others: () => host.running(), scrub: scrubChat, defaultModel: a.model,
  });
  chats.of = chat;
  host.countAlso(() => chat.running());
  // The Watcher judges fixed rules over what the collectors read and keeps incidents. Its first diagnosis is the one-shot
  // answer of the Ask engine: no tool, evidence gathered by the Core. It acts on nothing.
  const watcher = new Watcher({
    live, store: live.watchStore(), diagnoser: ask,
    accounts: () => {
      const all = accounts.list().filter((x) => x.connected);
      const asked = all.filter((x) => x.login.state !== 'unknown');
      return {
        connected: all.length, usable: all.filter((x) => x.login.state !== 'ended' && effective(x.usage.sevenDay) < WEEKLY_STOP && effective(x.usage.fiveHour) < 100).length,
        checked: asked.length, ended: asked.filter((x) => x.login.state === 'ended').length, ends: asked.flatMap((x) => (x.login.state === 'ok' && x.login.expiresAt !== null ? [x.login.expiresAt] : [])),
      };
    },
  });
  const app = new App({ port: a.port, watcher, clones: { MarketMaking: resolve(ROOT, '..', 'MarketMaking'), MmAiControl: ROOT }, users, sessions: new SessionStore(), throttle: new LoginThrottle(), accounts, host, chat, toolsLog: join(a.data, 'estate-tools.jsonl'), live, ask, knowledge, uiDir: join(ROOT, 'ui', 'dist'), version });

  try { await app.start(); } catch (e) {
    console.error(`Could not listen on 127.0.0.1:${a.port}: ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }
  // Collection starts only once the interface is up: there is always a way to see it and to pause it.
  live.start();
  watcher.start();
  knowledge.start();
  console.log(`MM AI Control Center is on http://127.0.0.1:${a.port}/  (this PC only; estate: ${a.source}${live.paused ? ', collection is PAUSED' : ''})`);

  let stopping = false;
  const stop = (code: number): void => {
    if (stopping) return;
    stopping = true;
    // Collection first: every link is closed at once. The views answer with nothing from then on.
    watcher.stop();
    live.stop();
    ask.stop();
    knowledge.close();
    void Promise.all([host.stopAll(), chat.stopAll(), app.close()]).finally(() => { process.exit(code); });
    setTimeout(() => { process.exit(code); }, 8000).unref();
  };
  for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]] as const) process.on(sig, () => { stop(code); });
  // The last resort. A promise nobody caught is said in the window and the Core goes on: one failed step of one page or
  // one read must not take the collectors, the terminals and the chats of everyone down. An exception nobody caught leaves
  // the program in a state nobody can vouch for: it is said, and the Core ends the ordinary way (links closed first).
  // Only the error's name and message are written: a stack names files of this PC, and nothing else is in an Error.
  const said = (e: unknown): string => (e instanceof Error ? `${e.name}: ${e.message}` : 'not an Error').replace(/\s+/g, ' ').slice(0, 300);
  process.on('unhandledRejection', (e) => { console.error(`${new Date().toISOString()}  a step failed and nobody caught it: ${said(e)}`); });
  process.on('uncaughtException', (e) => { console.error(`${new Date().toISOString()}  the Core met an error it cannot go on from and stops: ${said(e)}`); stop(1); });
  return -1;
}

main().then((code) => { if (code >= 0) process.exitCode = code; }, (e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 2; });
