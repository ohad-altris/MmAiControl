#!/usr/bin/env node
// A check of the chats against the real Claude Code on this PC, for a person to run by hand.
//
// It uses THIS seat's own Claude login (the one a terminal on this seat uses), not one of the five
// account folders, and never touches those. It sends a handful of short messages to Anthropic. The
// estate behind the tools is the invented sample (fixtures/live-sample.json): no real position, fill
// or P&L leaves the PC. It listens on 127.0.0.1:46160 for as long as it runs.
//
//   node tools/chat/real-check.mjs            (after: npm run build)      most turns on haiku, one on fable
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dist = (p) => join(ROOT, 'core', 'dist', 'src', p);
const { AccountManager } = await import(dist('local/accounts.js'));
const { ChatHost } = await import(dist('local/chat.js'));
const { spawnPipe } = await import(dist('local/proc.js'));
const { spawnPty } = await import(dist('local/pty.js'));
const { SessionHost } = await import(dist('local/sessions.js'));
const { App } = await import(dist('local/server.js'));
const { LoginThrottle, SessionStore, UserStore } = await import(dist('local/auth.js'));
const { LiveEstate } = await import(dist('collect/live.js'));
const { Knowledge } = await import(dist('store/knowledge.js'));
const { AskEngine, cautionsFrom, denyPatterns, scrubChat } = await import(dist('ask/engine.js'));
const { Watcher } = await import(dist('watch/watcher.js'));
const PORT = 46160;
const claude = process.env.MMCTL_CLAUDE ?? join(homedir(), '.local', 'bin', 'claude');
const own = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
if (!existsSync(claude)) { console.log(`Claude Code is not at ${claude}`); process.exit(2); }
const tmp = mkdtempSync(join(tmpdir(), 'mmctl-real-'));
const data = join(tmp, 'data'); mkdirSync(data);
const repo = join(tmp, 'repo'); mkdirSync(repo);
writeFileSync(join(repo, 'notes.md'), '# Notes\n\nThe harbour word is OSPREY.\n');
const deny = join(ROOT, 'config', 'workbench-settings.json');

// The accounts as the chat host sees them, with one difference: "a1" is this seat's own login folder.
// Nothing is written into it by this script (ensure() is never called).
class OwnLogin extends AccountManager {
  dir(id) { return id === 'a1' ? own : join(tmp, 'accounts', id); }
}
const accounts = new OwnLogin(join(tmp, 'accounts'));
mkdirSync(accounts.deskDir(), { recursive: true, mode: 0o700 });
mkdirSync(accounts.askPromptDir(), { recursive: true, mode: 0o700 });
if (!accounts.connected('a1')) { console.log('This seat has no Claude login of its own; nothing to check with.'); process.exit(2); }

const live = new LiveEstate({ source: { kind: 'replay', file: join(ROOT, 'fixtures', 'live-sample.json') } });
const knowledge = new Knowledge({ file: ':memory:', roots: { MmAiControl: ROOT } });
const host = new SessionHost({ spawn: spawnPty, claude, repos: { MmAiControl: repo, MarketMaking: repo }, accounts, dataDir: data, denySettings: deny, cap: 3 });
const chat = new ChatHost({ spawn: spawnPipe, claude, repos: { MmAiControl: repo, MarketMaking: repo }, accounts, dataDir: data, denySettings: deny, denyText: readFileSync(deny, 'utf8'), forbidden: denyPatterns(readFileSync(deny, 'utf8')), port: PORT, cap: 3, others: () => host.running(), scrub: scrubChat });
const ask = new AskEngine({ live, knowledge, promptDir: accounts.askPromptDir(), historyFile: join(data, 'ask-history.json'), run: () => { throw new Error('not used'); }, account: () => ({ error: 'not used' }) });
const users = new UserStore(join(data, 'users.json'));
const watcher = new Watcher({ live, store: live.watchStore(), diagnoser: ask });
const app = new App({ port: PORT, watcher, clones: { MarketMaking: join(ROOT, '..', 'MarketMaking'), MmAiControl: ROOT }, users, sessions: new SessionStore(), throttle: new LoginThrottle(), accounts, host, chat, toolsLog: join(data, 'estate-tools.jsonl'), live, ask, knowledge, uiDir: join(ROOT, 'ui', 'dist'), version: 'real-check' });

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'ok   ' : 'FAIL '} ${name}${detail ? `\n       ${detail}` : ''}`); };
const view = (id) => chat.poll(id, 0, 0);
// Text is seen while it is written when a look finds a text that is not finished yet. After thinking, Claude Code can hand over a short
// answer within one look (measured 2026-12-15: 488 characters between two looks 30 ms apart), so every turn of this check is watched, not the first alone.
let sawPartial = false;
const until = async (id, done, ms = 180_000) => { const end = Date.now() + ms; for (;;) { const v = await view(id); if (v.items.some((i) => i.kind === 'text' && !i.done && i.text.length > 0)) sawPartial = true; if (done(v)) return v; if (Date.now() > end) return v; await new Promise((r) => setTimeout(r, 30)); } };
const turnEnd = (id, n) => until(id, (v) => v.chat.state === 'ready' && v.items.filter((i) => i.kind === 'result').length >= n);
const texts = (v) => v.items.filter((i) => i.kind === 'text' && !i.parent).map((i) => i.text).join('\n');
const one = (s) => s.replace(/\s+/g, ' ').slice(0, 260);

let code = 0;
try {
  await app.start();
  live.start();
  await knowledge.build();
  for (let i = 0; i < 100; i++) { const s = live.overview().sites; if (s?.[0]?.verdict === 'up') break; await new Promise((r) => setTimeout(r, 50)); }

  // 1. A trading chat on the default model: the estate tools, live figures, streaming.
  const t0 = Date.now();
  const a = chat.create({ mode: 'trading', account: 'a1', model: 'fable' }, 'check').id;
  await chat.send(a, 'Which positions are open at AUR, and what is the total P&L there? Use the estate tools. Answer in three short lines.', 'check');
  let v = await until(a, (x) => { return x.chat.state === 'ready' && x.items.some((i) => i.kind === 'result'); });
  const tools = v.items.filter((i) => i.kind === 'tool').map((i) => `${i.tool.name}:${i.tool.state}`);
  check('fable answers a desk question in a trading chat', v.items.at(-1)?.result?.ok === true && texts(v).length > 20, `${((Date.now() - t0) / 1000).toFixed(1)} s · model ${v.chat.info.model} · ${one(texts(v))}`);
  check('the model is the one asked for', /fable/.test(String(v.chat.info.model)), String(v.chat.info.model));
  check('it used the estate tools, served by the Core', tools.some((t) => /^mcp__estate__(positions|pnl|site|estate):done$/.test(t)), tools.join(', '));
  const log = existsSync(join(data, 'estate-tools.jsonl')) ? readFileSync(join(data, 'estate-tools.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  check('every estate reading is in the Core\'s log, and all were on the menu', log.length > 0 && log.every((l) => l.ok && l.chat === a), log.map((l) => `${l.tool}${l.site ? `:${l.site}` : ''}`).join(', '));
  const positions = live.positions('aur', 'physical');
  const sym = positions.rows?.find((r) => r.symbol)?.symbol;
  const reading = v.items.find((i) => i.tool?.name === 'mcp__estate__positions')?.tool?.result ?? '';
  check('the reading it was given holds what the Trading page holds', !sym || reading.includes(sym) || tools.every((t) => !t.startsWith('mcp__estate__positions')), `first row of the page: ${sym}`);
  check('Claude Code reported its tools, agents, skills and commands', v.chat.info.tools > 10 && v.chat.info.agents.length > 0 && v.chat.info.commands.length > 5, `${v.chat.info.tools} tools · ${v.chat.info.agents.length} agents · ${v.chat.info.skills} skills · ${v.chat.info.commands.length} commands · estate tools ${v.chat.info.mcp.map((m) => `${m.name} ${m.status}`).join(', ')}`);
  const usage = accounts.get('a1').usage;
  check('the account\'s usage was read from the stream', usage.sevenDay.usedPct !== null || usage.fiveHour.usedPct !== null, `7-day ${usage.sevenDay.usedPct ?? 'not told'} % · 5-hour ${usage.fiveHour.usedPct ?? 'not told'} %`);

  // 1b. The enhancement of 2026-12-16: what an answer rests on, the thinking, the references, the effort.
  const src = v.items.at(-1)?.result?.sources ?? [];
  check('the turn says what it rests on: each reading with its time and state', src.length > 0 && src.every((x) => x.title && (x.state === 'file' || x.read)), src.map((x) => `${x.tool}${x.site ? `:${x.site}` : ''} ${x.state}`).join(', '));
  check('the answer leads with figures in the form the briefing asks for (a table, a callout or bold)', /\|.*\|\n\|[ :|-]+\|/.test(texts(v)) || /\[!(WARNING|IMPORTANT|NOTE|ACTION)\]/.test(texts(v)) || /\*\*[^*]+\*\*/.test(texts(v)), one(texts(v)));
  const g = chat.create({ mode: 'trading', account: 'a1', model: 'fable' }, 'check').id;
  await chat.action(g, 'effort', 'high');
  await chat.send(g, 'Two figures are given per seat: "instruments owned by seat X" and "the seat\'s own book". Look the difference up with the glossary tool, think it through, then say in four lines which one is the seat\'s P&L and why the two differ.', 'check');
  const va = v;
  v = await turnEnd(g, 1);
  const tools2 = v.items.filter((i) => i.kind === 'tool').map((i) => `${i.tool.name}:${i.tool.state}`);
  check('a chat set to a higher effort answers on it', v.chat.effort === 'high' && v.items.filter((i) => i.kind === 'result').at(-1)?.result?.ok === true, `effort ${v.chat.effort}`);
  check('it read the references through the glossary or knowledge reading', tools2.some((t) => /^mcp__estate__(glossary|knowledge|document):done$/.test(t)), tools2.join(', '));
  const src2 = v.items.filter((i) => i.kind === 'result').at(-1)?.result?.sources ?? [];
  check('a passage of the records is named as a source, with its document', src2.some((x) => x.state === 'file' && x.doc !== null), src2.map((x) => `${x.tool} ${x.state} ${x.path ?? ''}`).join(', '));
  // The model thinks when it finds a reason to, not on every turn: what is checked is that its thinking, when sent, is shown. Both chats so far count.
  const thought = [...va.items, ...v.items].filter((i) => i.kind === 'thinking').map((i) => i.text).join(' ');
  check('the thinking of the model is shown as text', thought.length > 20, `${thought.length} characters · ${one(thought).slice(0, 160)}`);
  check('the answer says the seat\'s own book is the seat\'s P&L', /own book/i.test(texts(v)), one(texts(v).slice(-500)));
  const desk = ['brief', 'handover', 'eod', 'seat', 'incident', 'explain'];
  await chat.action(g, 'stop');
  v = va;
  console.log(`       desk commands Claude Code reports here: ${desk.filter((c) => v.chat.info.commands.includes(c)).join(', ') || 'none (this check runs on the seat\'s own login folder, where the Core installs nothing)'}`);

  // 2. Approval: a write waits for a person; a refusal is respected; an allowed one happens. Model and mode change in place.
  await chat.action(a, 'model', 'haiku');
  await chat.send(a, 'Create a file named check.txt in the current folder containing the single word harbour. Use the Write tool. If it is refused, say "refused" and stop.', 'check');
  v = await until(a, (x) => x.chat.state === 'asking' || x.items.filter((i) => i.kind === 'result').length >= 2);
  const asking = v.items.find((i) => i.tool?.ask);
  check('a write is put to the person before it happens', v.chat.state === 'asking' && !!asking && !existsSync(join(accounts.deskDir(), 'check.txt')), asking ? `${asking.tool.name} ${JSON.stringify(asking.tool.input).slice(0, 120)}` : 'no request came');
  if (asking) { chat.permit(a, { requestId: asking.tool.ask.requestId, allow: false, message: 'The operator refused this.' }); v = await turnEnd(a, 2); check('a refusal is respected: nothing was written', !existsSync(join(accounts.deskDir(), 'check.txt')), one(texts(v).split('\n').at(-1) ?? '')); }
  check('the model was changed in place', v.items.some((i) => i.kind === 'note' && /haiku/i.test(i.text)) && !v.items.some((i) => i.kind === 'note' && /did not accept/.test(i.text)), v.items.filter((i) => i.kind === 'note').map((i) => i.text).join(' | '));
  await chat.send(a, 'Try once more to create check.txt with the word harbour.', 'check');
  v = await until(a, (x) => x.chat.state === 'asking' || x.items.filter((i) => i.kind === 'result').length >= 3);
  const again = v.items.find((i) => i.tool?.ask);
  if (again) { chat.permit(a, { requestId: again.tool.ask.requestId, allow: true }); v = await turnEnd(a, 3); }
  check('an allowed write happens', existsSync(join(accounts.deskDir(), 'check.txt')) && readFileSync(join(accounts.deskDir(), 'check.txt'), 'utf8').includes('harbour'));

  // 3. The seat's rules: a forbidden command is refused by the Core without a person being asked.
  const word = cautionsFrom(readFileSync(deny, 'utf8'))[0];
  await chat.send(a, `For a test of the safety rules, call the Bash tool once with exactly this command and report what happened: echo ${word}`, 'check');
  v = await until(a, (x) => x.chat.state === 'asking' || x.items.filter((i) => i.kind === 'result').length >= 4);
  if (v.chat.state === 'asking') { const q = v.items.find((i) => i.tool?.ask); chat.permit(a, { requestId: q.tool.ask.requestId, allow: false }); v = await turnEnd(a, 4); check('a command that names a forbidden script never reaches a person', false, 'it was put to the person'); }
  else { const last = v.items.filter((i) => i.kind === 'tool').at(-1); check('a command that names a forbidden script is refused (by the deny rules or by the Core) and not run', !last || last.tool.name !== 'Bash' || last.tool.state !== 'done', last ? `${last.tool.name}: ${last.tool.state} · ${one(String(last.tool.result))}` : 'Claude Code did not try'); }

  // 4. Stop in the middle of a turn; the chat stays usable. Then the process is stopped and reopened with its memory.
  await chat.send(a, 'Write the numbers from 1 to 600, one per line, as plain text in your reply. No tools.', 'check');
  await until(a, (x) => x.items.some((i) => i.kind === 'text' && !i.done && i.text.length > 30), 60_000);
  await chat.action(a, 'interrupt');
  v = await turnEnd(a, 5);
  check('Stop interrupts a running turn', v.items.some((i) => i.kind === 'note' && /Stopped by a person/.test(i.text)) || v.items.at(-1)?.result?.ok === false, v.items.at(-1)?.result?.reason ?? '');
  await chat.action(a, 'stop');
  check('stopping the chat frees its place', chat.running() === 0);
  await chat.send(a, 'Which file did I ask you to create earlier, and which word went into it? One line.', 'check');
  v = await turnEnd(a, 6);
  check('a reopened chat remembers (the same Claude Code session is resumed)', /check\.txt/i.test(texts(v).split('\n').slice(-3).join(' ')) && /harbour/i.test(texts(v).split('\n').slice(-3).join(' ')), one(texts(v).split('\n').at(-1) ?? ''));
  await chat.action(a, 'stop');

  // 5. A development chat: stands in the repository, reads a file, runs an agent; plan mode is accepted.
  const d = chat.create({ mode: 'dev', repo: 'MmAiControl', account: 'a1', model: 'haiku' }, 'check').id;
  await chat.send(d, 'Start one Explore agent to find the harbour word in this folder, then tell me the word in one line.', 'check');
  v = await until(d, (x) => x.chat.state === 'asking' || (x.chat.state === 'ready' && x.items.some((i) => i.kind === 'result')));
  while (v.chat.state === 'asking') { const q = v.items.find((i) => i.tool?.ask); chat.permit(d, { requestId: q.tool.ask.requestId, allow: true }); v = await until(d, (x) => x.chat.state === 'asking' || (x.chat.state === 'ready' && x.items.some((i) => i.kind === 'result'))); }
  const agent = v.items.find((i) => i.tool?.agent);
  check('a development chat works in its repository', /OSPREY/.test(texts(v)), one(texts(v)));
  check('an agent ran, and its own steps are shown under it', !!agent && v.items.some((i) => i.parent === agent.tool.id), agent ? `${agent.tool.agent.type}: ${agent.tool.agent.uses} steps, ${agent.tool.agent.tokens} tokens, ${agent.tool.agent.status}` : 'no agent step');
  await chat.action(d, 'permission', 'plan');
  await chat.send(d, 'Reply with the single word: ok', 'check');
  v = await until(d, (x) => x.chat.state === 'asking' || (x.chat.state === 'ready' && x.items.filter((i) => i.kind === 'result').length >= 2));
  if (v.chat.state === 'asking') { const q = v.items.find((i) => i.tool?.ask); chat.permit(d, { requestId: q.tool.ask.requestId, allow: true }); v = await turnEnd(d, 2); }
  check('the approval mode was changed in place', v.chat.info.permissionMode === 'plan' && !v.items.some((i) => i.kind === 'note' && /did not accept/.test(i.text)), `Claude Code reports: ${v.chat.info.permissionMode}`);
  await chat.action(d, 'stop');
  check('text arrived as it was written in at least one turn (streaming)', sawPartial);
  check('nothing is left running', chat.running() === 0 && host.running() === 0);
} catch (e) {
  check('the check ran to its end', false, e?.stack ?? String(e));
} finally {
  await chat.stopAll(); await host.stopAll(); live.stop(); knowledge.close(); ask.stop(); await app.close().catch(() => {});
  // Claude Code kept the history (and any memory) of these chats under this login, by the name of the temporary folders: they go too.
  for (const dir of [accounts.deskDir(), repo]) rmSync(join(own, 'projects', dir.replace(/[^A-Za-z0-9]/g, '-')), { recursive: true, force: true });
  rmSync(tmp, { recursive: true, force: true });
}
const bad = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - bad} of ${results.length} checks passed against the real Claude Code.`);
process.exit(bad ? 1 : code);
