/**
 * The chats: Claude Code in its streaming form, behind the interface server, with a stand-in for
 * Claude Code (tools/e2e/fake-claude.mjs) that writes the same lines the real program was seen to
 * write on this PC. Offline: no account, no request to Anthropic, the estate is the invented sample.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test, type TestContext } from 'node:test';
import { AskEngine, denyPatterns, reading, scrubChat } from '../src/ask/engine.js';
import { AccountManager } from '../src/local/accounts.js';
import { askAccount } from '../src/local/ask.js';
import { LoginThrottle, SessionStore, UserStore } from '../src/local/auth.js';
import { ChatHost, MAX_MESSAGE, titleFrom, type Item, type Pipe, type PipeOptions } from '../src/local/chat.js';
import { BRIEF } from '../src/local/brief.js';
import { estateTools } from '../src/local/mcp.js';
import { spawnPipe } from '../src/local/proc.js';
import { spawnPty } from '../src/local/pty.js';
import { App } from '../src/local/server.js';
import { SessionHost } from '../src/local/sessions.js';
import { LiveEstate } from '../src/collect/live.js';
import { Knowledge } from '../src/store/knowledge.js';
import { Watcher } from '../src/watch/watcher.js';

const PORT = 46152;
const BASE = `http://127.0.0.1:${PORT}`;
const FAKE = join(process.cwd(), 'tools', 'e2e', 'fake-claude.mjs');
const DENY = join(process.cwd(), 'config', 'workbench-settings.json');
const DENY_TEXT = readFileSync(DENY, 'utf8');
const FORBIDDEN = denyPatterns(DENY_TEXT);

const dir = mkdtempSync(join(tmpdir(), 'mmctl-chat-'));
const ui = join(dir, 'ui'); mkdirSync(ui);
writeFileSync(join(ui, 'index.html'), '<!DOCTYPE html><title>test page</title>');
const repo = join(dir, 'repo'); mkdirSync(repo);
writeFileSync(join(repo, 'README.md'), 'a repository for the test\n');
const data = join(dir, 'data'); mkdirSync(data);
const accounts = new AccountManager(join(dir, 'accounts'));
accounts.ensure();
const login = (id: 'a1' | 'a2' | 'a3'): void => { writeFileSync(join(accounts.dir(id), '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'fake-not-a-token', subscriptionType: 'max' } }), { mode: 0o600 }); };
const sessions = new SessionStore();
const users = new UserStore(join(dir, 'users.json'));
const host = new SessionHost({ spawn: spawnPty, claude: FAKE, repos: { MmAiControl: repo, MarketMaking: repo }, accounts, dataDir: data, denySettings: DENY, cap: 3 });
const live = new LiveEstate({ source: { kind: 'replay', file: join(process.cwd(), 'fixtures', 'live-sample.json') } });
const clone = join(dir, 'MarketMaking'); mkdirSync(join(clone, 'docs', 'operations'), { recursive: true });
writeFileSync(join(clone, 'docs', 'operations', 'guardian_drill_procedure.md'), '# Guardian drill\n\nRun the quarterly drill with the desk on the phone.\nThe box password: hunter2\n');
const knowledge = new Knowledge({ file: ':memory:', roots: { MarketMaking: clone } });
const ask = new AskEngine({ live, knowledge, promptDir: accounts.askPromptDir(), historyFile: join(dir, 'ask-history.json'), run: (job) => host.ask(job), account: () => askAccount(accounts, host) });
const chatOptions = { spawn: spawnPipe, claude: FAKE, repos: { MmAiControl: repo, MarketMaking: repo }, accounts, dataDir: data, denySettings: DENY, denyText: DENY_TEXT, forbidden: FORBIDDEN, port: PORT, cap: 3, others: () => host.running(), scrub: scrubChat };
const chat = new ChatHost(chatOptions);
host.countAlso(() => chat.running());
const toolsLog = join(data, 'estate-tools.jsonl');
const watcher = new Watcher({ live, store: live.watchStore(), diagnoser: ask });
const app = new App({ port: PORT, watcher, clones: { MarketMaking: dir, MmAiControl: dir }, users, sessions, throttle: new LoginThrottle(), accounts, host, chat, toolsLog, live, ask, knowledge, uiDir: ui, version: 'test' });
let up = false;
let token = '';

before(async () => {
  await users.setPassword('dev', 'a long test password');
  try { await app.start(); up = true; } catch { up = false; }
  if (!up) return;
  live.start();
  await knowledge.build();
  token = String((await call('/api/login', { token: null, body: { name: 'dev', password: 'a long test password' } })).json['token']);
  for (let i = 0; i < 200; i++) {
    const s = (await call('/api/estate')).json['sites'] as { verdict: string; fillsToday: number | null }[] | undefined;
    if (s?.[0]?.verdict === 'up' && s[0].fillsToday !== null) break;
    await new Promise((x) => setTimeout(x, 30));
  }
});
after(async () => { ask.stop(); await chat.stopAll(); await host.stopAll(); live.stop(); knowledge.close(); if (up) await app.close(); rmSync(dir, { recursive: true, force: true }); });

const need = (ctx: TestContext): boolean => { if (!up) ctx.skip(`port ${PORT} is in use on this PC: free it and run again`); return up; };

interface Reply { status: number; json: Record<string, unknown>; text: string }
async function call(path: string, o: { method?: string; body?: unknown; headers?: Record<string, string>; token?: string | null } = {}): Promise<Reply> {
  const headers: Record<string, string> = { ...(o.headers ?? {}) };
  const t = o.token === undefined ? token : o.token;
  if (t) headers['authorization'] = `Bearer ${t}`;
  let body: string | undefined;
  if (o.body !== undefined) { body = JSON.stringify(o.body); headers['content-type'] ??= 'application/json'; headers['x-mmctl'] ??= '1'; }
  const res = await fetch(BASE + path, { method: o.method ?? (body === undefined ? 'GET' : 'POST'), headers, ...(body === undefined ? {} : { body }) });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try { json = JSON.parse(text) as Record<string, unknown>; } catch { /* not JSON */ }
  return { status: res.status, json, text };
}

interface View { chat: Record<string, unknown>; v: number; reset: boolean; items: Item[] }
const view = async (id: string): Promise<View> => (await chat.poll(id, 0, 0)) as unknown as View;
async function until(id: string, done: (v: View) => boolean, what: string, ms = 15_000): Promise<View> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await view(id);
    if (done(v)) return v;
    if (Date.now() > end) throw new Error(`waited ${ms} ms for: ${what}. state ${String(v.chat['state'])}; items: ${v.items.map((i) => `${i.kind}:${(i.tool?.state ?? i.text).slice(0, 40)}`).join(' | ')}`);
    await new Promise((x) => setTimeout(x, 25));
  }
}
const ready = (id: string, turns: number): Promise<View> => until(id, (v) => v.chat['state'] === 'ready' && v.items.filter((i) => i.kind === 'result').length >= turns, `turn ${turns} to end`);
const make = (o: Record<string, unknown>): string => String(chat.create({ mode: 'trading', account: 'a1', ...o }, 'dev')['id']);
const texts = (v: View): string => v.items.filter((i) => i.kind === 'text').map((i) => i.text).join('\n');

test('without a login no chat can be listed, read, started or answered; and the estate tools need a running chat\'s own token', async (ctx) => {
  if (!need(ctx)) return;
  for (const path of ['/api/chats', '/api/chat?id=x&after=0']) assert.equal((await call(path, { token: null })).status, 401, path);
  for (const path of ['/api/chats', '/api/chat/send', '/api/chat/permit', '/api/chat/action']) {
    assert.equal((await call(path, { token: null, body: { mode: 'trading', id: 'x', text: 'hello', action: 'stop' } })).status, 401, path);
  }
  // Nor may the chats be searched, or what the desk chats remember be read or forgotten.
  for (const path of ['/api/chats/search?q=desk', '/api/desk/memory']) assert.equal((await call(path, { token: null })).status, 401, path);
  assert.equal((await call('/api/desk/memory/forget', { token: null, body: { name: 'MEMORY.md' } })).status, 401);
  assert.equal((chat.list()['chats'] as unknown[]).length, 0);
  const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
  // No token, a made-up token, and a person's login token: none of them is a chat.
  for (const t of [null, 'f'.repeat(64), token]) assert.equal((await call('/mcp', { token: t, body: list })).status, 401);
  assert.equal(chat.running(), 0);
});

test('a trading chat: Claude Code with its tools, in an empty folder, with the estate readings served by the Core', async (ctx) => {
  if (!need(ctx)) return;
  login('a1'); login('a2');
  const made = await call('/api/chats', { body: { mode: 'trading', account: 'a1', title: 'Desk' } });
  assert.equal(made.status, 200);
  const id = String(made.json['id']);
  assert.deepEqual([made.json['model'], made.json['permission'], made.json['state'], made.json['auto']], ['fable', 'manual', 'idle', false]);
  assert.equal(chat.running(), 0, 'a chat takes no place until its first message');
  assert.equal((await call('/api/chat/send', { body: { id, text: 'FAKE-TOOL please read the book' } })).status, 200);
  const v = await ready(id, 1);
  const kinds = v.items.map((i) => i.kind);
  assert.deepEqual(kinds, ['user', 'tool', 'text', 'result']);
  const tool = v.items[1]?.tool;
  assert.equal(tool?.name, 'mcp__estate__positions');
  assert.equal(tool?.state, 'done');
  assert.deepEqual(tool?.input, { site: 'aur' });
  // The reading is the Core's own: it starts with the state of collection, and holds what the Trading page holds.
  assert.match(String(tool?.result), /^collection: running \(from a recorded file, not from the boxes\)/);
  const page = (await call('/api/live/positions?site=aur')).json;
  const firstSymbol = String(((page['rows'] as { symbol?: string; instrument?: string }[] | undefined) ?? [])[0]?.symbol ?? '');
  if (firstSymbol) assert.ok(String(tool?.result).includes(firstSymbol), 'the reading does not show the first row of the page');
  assert.match(String(tool?.result), /fresh|OLD READING/);
  assert.match(texts(v), /The estate tools list 25 readings\./);
  // What the answer rests on is kept with the turn: the reading, its site, when it was read and whether it was fresh.
  const sources = (v.items[3] as unknown as { result: { sources: { tool: string; site: string | null; title: string; read: string | null; state: string }[] } }).result.sources;
  assert.equal(sources.length >= 1, true);
  assert.deepEqual([sources[0]?.tool, sources[0]?.site], ['positions', 'aur']);
  assert.match(String(sources[0]?.read), /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC$/);
  assert.ok(['fresh', 'old'].includes(String(sources[0]?.state)));
  assert.ok(String(tool?.result).includes(`== ${String(sources[0]?.title)} == read ${String(sources[0]?.read)}`), 'a source is not a heading of the reading');
  // The size of the chat's context is Claude Code's own count for its last step, with the size of the model's window.
  assert.deepEqual([(v.chat['info'] as { context?: number }).context, (v.chat['info'] as { contextWindow?: number }).contextWindow], [21000, 200000]);
  // A record an answer rested on is counted for the Knowledge page: by its document and path, no text.
  assert.equal((await call('/api/chat/send', { body: { id, text: 'FAKE-KNOW guardian drill' } })).status, 200);
  const k = await ready(id, 2);
  const ks = (k.items.filter((i) => i.kind === 'result').at(-1) as unknown as { result: { sources: { state: string; doc: number | null; path: string | null }[] } }).result.sources;
  assert.ok(ks.some((x) => x.state === 'file' && x.doc !== null && String(x.path).endsWith('guardian_drill_procedure.md')), JSON.stringify(ks));
  const used = (await call('/api/knowledge?q=guardian')).json['used'] as { doc: number; path: string; title: string; uses: number }[];
  assert.deepEqual(used.map((u) => [u.path, u.uses]), [['MarketMaking/docs/operations/guardian_drill_procedure.md', 1]]);
  assert.ok(!JSON.stringify(used).includes('hunter2'));
  const kstat = (await call('/api/knowledge?q=guardian')).json['status'] as { bySource: { source: string; docs: number }[] };
  assert.deepEqual(kstat.bySource, [{ source: 'MarketMaking', docs: 1 }]);
  // The effort of a desk chat is the standard one; the chat is found by its words, by a person who is logged in.
  assert.deepEqual([made.json['effort'], made.json['efforts']], ['medium', ['medium', 'high', 'max']]);
  const found = await call('/api/chats/search?q=read%20book&mode=trading');
  assert.equal(found.status, 200, found.text);
  const hits = found.json['hits'] as { id: string; by: string; snippet: string }[];
  assert.deepEqual(hits.map((h) => [h.id, h.by]), [[id, 'you']]);
  assert.match(String(hits[0]?.snippet), /please read the book/);
  assert.deepEqual((await call('/api/chats/search?q=read%20book&mode=dev')).json['hits'], []);
  assert.deepEqual((await call('/api/chats/search?q=zebra')).json['hits'], []);
  assert.deepEqual((await call('/api/desk/memory')).json['items'], []);
  assert.deepEqual((await call('/api/desk/memory/forget', { body: { name: '../../x.md' } })).json['ok'], false);
  assert.match(texts(v), /A tool that is not on the menu answered: refused\./);
  // What the process was given.
  const info = v.chat['info'] as { model: string; commands: string[]; mcp: { name: string; status: string }[] };
  assert.equal(info.model, 'claude-fable-5');
  assert.deepEqual(info.mcp, [{ name: 'estate', status: 'connected' }]);
  assert.ok(info.commands.includes('compact'));
  // Every call is in the log, with the chat that made it; the one that was not on the menu is there as refused.
  const log = readFileSync(toolsLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { chat: string; tool: string; site: string | null; ok: boolean });
  assert.deepEqual(log.map((l) => [l.chat, l.tool, l.site, l.ok]), [[id, 'positions', 'aur', true], [id, 'shell', null, false], [id, 'knowledge', null, true], [id, 'shell', null, false]]);
  // The token is in a private file of the process, not in its arguments, and dies with it.
  const mcpFile = join(data, 'chat', `mcp-${id}.json`);
  assert.equal(statSync(mcpFile).mode & 0o777, 0o600);
  const tok = (JSON.parse(readFileSync(mcpFile, 'utf8')) as { mcpServers: { estate: { headers: { Authorization: string } } } }).mcpServers.estate.headers.Authorization.slice(7);
  // The readings are loaded when the chat starts: Claude Code does not spend a step of every chat on looking them up (measured with the real one on 2026-12-16).
  assert.equal((JSON.parse(readFileSync(mcpFile, 'utf8')) as { mcpServers: { estate: { alwaysLoad?: boolean; type: string } } }).mcpServers.estate.alwaysLoad, true);
  const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
  assert.equal((await call('/mcp', { token: tok, body: list })).status, 200);
  assert.equal((await call('/mcp', { token: tok, body: list, headers: { origin: BASE } })).status, 403, 'a page may not call the tools');
  assert.equal((await call('/mcp', { token: tok })).status, 405);
  // The chat's token opens nothing else.
  for (const path of ['/api/chats', '/api/estate', '/api/me']) assert.equal((await call(path, { token: tok })).status, 401, path);
  assert.equal((await call('/api/chat/action', { body: { id, action: 'stop' } })).status, 200);
  assert.equal((await view(id)).chat['state'], 'idle');
  assert.equal(existsSync(mcpFile), false);
  assert.equal((await call('/mcp', { token: tok, body: list })).status, 401, 'the token outlived its process');
  assert.equal(chat.running(), 0);
});

test('the process of a chat: Claude Code only, fixed arguments, the deny rules, a short environment, the right folder', async (ctx) => {
  if (!need(ctx)) return;
  process.env['SECRET_FOR_TEST'] = 'must not leak';
  const trading = make({});
  await chat.send(trading, 'hello', 'dev');
  let v = await ready(trading, 1);
  type Seen = { account: string; cwd: string; cwdFiles: number; args: string[]; envLeak: string[] };
  const seen = (a: 'a1' | 'a2'): Seen => JSON.parse(readFileSync(join(accounts.dir(a), 'fake-last.json'), 'utf8')) as Seen;
  let f = seen('a1');
  assert.deepEqual([f.account, f.cwd, f.cwdFiles, f.envLeak], ['a1', accounts.deskDir(), 0, []]);
  const arg = (name: string): string | undefined => { const i = f.args.indexOf(name); return i >= 0 ? f.args[i + 1] : undefined; };
  assert.deepEqual([arg('--model'), arg('--permission-mode'), arg('--settings'), arg('--allowedTools'), arg('--session-id')], ['fable', 'manual', DENY, 'mcp__estate', trading]);
  assert.ok(f.args.includes('--strict-mcp-config') && f.args.includes('-p') && !f.args.includes('--resume'));
  assert.ok(!f.args.some((a) => /dangerously|bypass/i.test(a)));
  // The briefing is the fixed text of the source; the effort is the chat's own setting; an agent's words are sent on.
  assert.deepEqual([arg('--append-system-prompt'), arg('--effort'), f.args.includes('--forward-subagent-text')], [BRIEF.trading, 'medium', true]);
  await chat.action(trading, 'effort', 'max');
  await chat.send(trading, 'hello again', 'dev');
  v = await ready(trading, 2);
  f = seen('a1');
  assert.equal(arg('--effort'), 'max');
  assert.ok(v.items.some((i) => i.kind === 'note' && /effort/i.test(String((i as unknown as { text: string }).text))), 'the change of effort is not written into the chat');
  await assert.rejects(chat.action(trading, 'effort', 'ultra'), /effort/);
  await assert.rejects(chat.action(trading, 'effort', '--dangerously-skip-permissions'), /effort/);
  assert.ok(!f.args.join(' ').includes((JSON.parse(readFileSync(join(data, 'chat', `mcp-${trading}.json`), 'utf8')) as { mcpServers: { estate: { headers: { Authorization: string } } } }).mcpServers.estate.headers.Authorization.slice(7)), 'the token is on the command line');
  assert.match(texts(v), /Fake reply to: hello \[account a1\]/);
  await chat.action(trading, 'stop', null);
  // The arguments are read from the host's own source by the architecture test; here, what the process saw.
  const dev = make({ mode: 'dev', repo: 'MmAiControl', permission: 'acceptEdits', model: 'opus' });
  await chat.send(dev, 'hello dev', 'dev');
  v = await ready(dev, 1);
  const info = v.chat['info'] as { model: string; permissionMode: string };
  assert.deepEqual([info.model, info.permissionMode], ['claude-opus-5', 'acceptEdits']);
  f = seen('a1');
  assert.deepEqual([arg('--append-system-prompt'), arg('--effort')], [BRIEF.dev, 'high']);
  assert.deepEqual([f.cwd, f.envLeak, f.args.includes('--strict-mcp-config')], [repo, [], false]);
  await chat.action(dev, 'stop', null);
  delete process.env['SECRET_FOR_TEST'];
  // What may not be asked for.
  assert.throws(() => make({ permission: 'bypassPermissions' }), /unknown permission mode/);
  assert.throws(() => make({ permission: 'auto' }), /unknown permission mode/, 'a trading chat always asks before it runs something');
  assert.throws(() => make({ mode: 'dev', repo: 'MmAiControl', permission: 'bypassPermissions' }), /unknown permission mode/);
  assert.throws(() => make({ mode: 'dev', repo: '/etc' }), /unknown repository/);
  assert.throws(() => make({ model: 'gpt' }), /unknown model/);
  assert.throws(() => make({ mode: 'shell' }), /trading or for development/);
  assert.throws(() => make({ account: 'a9' }), /unknown account/);
  await assert.rejects(chat.send(trading, 'x'.repeat(MAX_MESSAGE + 1), 'dev'), /at most/);
  await assert.rejects(chat.send(trading, '   ', 'dev'), /empty/);
  await assert.rejects(chat.action(dev, 'permission', 'bypassPermissions'), /unknown permission mode/);
});

test('approval: a step that needs it waits for a person; "always" is kept for this chat only and never widens the mode', async (ctx) => {
  if (!need(ctx)) return;
  const id = make({});
  await chat.send(id, 'FAKE-BASH echo hello', 'dev');
  let v = await until(id, (x) => x.chat['state'] === 'asking', 'the request for approval');
  const item = v.items.find((i) => i.kind === 'tool');
  assert.deepEqual([item?.tool?.name, item?.tool?.state, item?.tool?.ask?.kind], ['Bash', 'asking', 'tool']);
  assert.match(String(item?.tool?.ask?.always), /this chat/);
  await assert.rejects(chat.send(id, 'another message', 'dev'), /answer the open request first/);
  assert.throws(() => chat.permit(id, { requestId: 'nope', allow: true }), /no longer open/);
  chat.permit(id, { requestId: item?.tool?.ask?.requestId, allow: true, always: true });
  v = await ready(id, 1);
  assert.equal(v.items.find((i) => i.kind === 'tool')?.tool?.result, 'ran (not really): echo hello');
  // The rule goes to the session, not into a settings file of the repository; the offer to skip all approval was dropped.
  const kept = /permissions kept: (.*)$/m.exec(texts(v))?.[1] ?? '';
  assert.deepEqual(JSON.parse(kept), [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'echo hello' }], behavior: 'allow', destination: 'session' }]);
  // Refused by the person.
  await chat.send(id, 'FAKE-BASH rm -rf build', 'dev');
  v = await until(id, (x) => x.chat['state'] === 'asking', 'the second request');
  const second = v.items.filter((i) => i.kind === 'tool').at(-1);
  chat.permit(id, { requestId: second?.tool?.ask?.requestId, allow: false, message: 'not now' });
  v = await ready(id, 2);
  assert.equal(v.items.filter((i) => i.kind === 'tool').at(-1)?.tool?.state, 'refused');
  assert.match(texts(v), /It was refused: not now/);
  // What this seat must never run is refused by the Core itself, and no person is asked.
  const word = (FORBIDDEN[0] as string[])[0] as string;
  await chat.send(id, `FAKE-BASH bash op_scripts/${word.toUpperCase()}   aur`, 'dev');
  v = await ready(id, 3);
  const third = v.items.filter((i) => i.kind === 'tool').at(-1);
  assert.equal(third?.tool?.state, 'refused');
  assert.match(String(third?.tool?.result), /Refused by the Core/);
  assert.match(texts(v), /The rules of this seat forbid/);
  assert.equal(v.items.filter((i) => i.kind === 'tool' && i.tool?.ask).length, 0);
  await chat.action(id, 'stop', null);
});

test('a question Claude Code asks is answered on the page; an agent\'s steps are shown under the agent; thinking is shown', async (ctx) => {
  if (!need(ctx)) return;
  const id = make({});
  await chat.send(id, 'FAKE-QUESTION', 'dev');
  let v = await until(id, (x) => x.chat['state'] === 'asking', 'the question');
  const q = v.items.find((i) => i.kind === 'tool');
  assert.deepEqual([q?.tool?.name, q?.tool?.ask?.kind, q?.tool?.ask?.always], ['AskUserQuestion', 'question', null]);
  chat.permit(id, { requestId: q?.tool?.ask?.requestId, allow: true, answers: { 'Which site?': 'NY51' } });
  v = await ready(id, 1);
  assert.match(texts(v), /You chose NY51\./);
  await chat.send(id, 'FAKE-THINK FAKE-AGENT', 'dev');
  v = await ready(id, 2);
  const agent = v.items.find((i) => i.tool?.name === 'Agent');
  assert.deepEqual(agent?.tool?.agent, { type: 'Explore', about: 'Listing files', uses: 1, tokens: 1234, status: 'completed' });
  const inside = v.items.filter((i) => i.parent === agent?.tool?.id);
  assert.deepEqual(inside.map((i) => [i.kind, i.tool?.name ?? i.text]), [['tool', 'Bash'], ['text', 'I found two files.']]);
  assert.equal(inside[0]?.tool?.result, 'a.txt\nb.txt');
  assert.equal(v.items.find((i) => i.kind === 'thinking')?.text, 'The person wants a reply. I will give one.');
  assert.equal(agent?.tool?.result, 'The agent found a.txt and b.txt.');
  await chat.action(id, 'stop', null);
});

test('stop: a running turn is interrupted and the chat stays; the model and the approval mode change without a restart', async (ctx) => {
  if (!need(ctx)) return;
  const id = make({ mode: 'dev', repo: 'MmAiControl' });
  await chat.send(id, 'FAKE-SLOW', 'dev');
  await until(id, (x) => x.items.some((i) => i.kind === 'text' && i.text.length > 4), 'the first words');
  const during = await view(id);
  assert.equal(during.chat['state'], 'working');
  assert.equal(during.items.find((i) => i.kind === 'text')?.done, false);
  await chat.action(id, 'interrupt', null);
  let v = await ready(id, 1);
  assert.ok(v.items.some((i) => i.kind === 'note' && i.text === 'Stopped by a person.'));
  assert.equal(v.items.find((i) => i.kind === 'result')?.result?.ok, false);
  assert.equal(v.items.find((i) => i.kind === 'text')?.done, true);
  assert.equal(chat.running(), 1, 'the process is still there for the next message');
  await chat.action(id, 'model', 'sonnet');
  await chat.action(id, 'permission', 'plan');
  await chat.send(id, 'after the stop', 'dev');
  v = await ready(id, 2);
  assert.match(texts(v), /Fake reply to: after the stop \[account a1\]/);
  assert.ok(v.items.some((i) => i.kind === 'note' && /Set model to sonnet/.test(i.text)));
  assert.deepEqual([v.chat['model'], v.chat['permission']], ['sonnet', 'plan']);
  await chat.action(id, 'stop', null);
});

test('accounts: "automatic" moves the chat to the account with the most room when a limit is hit, says so, and goes on with its memory', async (ctx) => {
  if (!need(ctx)) return;
  const id = make({});
  await chat.action(id, 'account', 'auto');
  await chat.send(id, 'remember the word harbour', 'dev');
  let v = await ready(id, 1);
  assert.match(texts(v), /\[account a1\]/);
  // The usage the stream reported is now what the Accounts page shows.
  assert.equal(Math.round(accounts.get('a1').usage.sevenDay.usedPct ?? -1), 10);
  assert.equal(Math.round(accounts.get('a1').usage.fiveHour.usedPct ?? -1), 20);
  // The limit is reached in the middle of a turn.
  writeFileSync(join(accounts.dir('a1'), 'fake-limit-hit'), '');
  await chat.send(id, 'what was the word?', 'dev');
  v = await until(id, (x) => x.chat['state'] === 'ready' && x.items.filter((i) => i.kind === 'result').length >= 3, 'the turn on the other account');
  const note = v.items.find((i) => i.kind === 'note' && i.tone === 'warn');
  assert.match(String(note?.text), /Account 1 reached its limit during the turn\. The chat continues on Account 2 \(it was on Account 1\)\./);
  assert.deepEqual([v.chat['account'], v.chat['accounts']], ['a2', ['a1', 'a2']]);
  // The refused message is given again in full on the new account, which also has the history.
  assert.match(texts(v), /Fake reply to: The account's limit stopped this before it was answered\. Here it is again:\n\nwhat was the word\? \(earlier: remember the word harbour\) \[account a2\]/);
  assert.equal(v.items.filter((i) => i.kind === 'user').at(-1)?.text, 'Continue from where the limit stopped you.');
  assert.equal(accounts.get('a1').usage.sevenDay.usedPct, 100);
  assert.equal(accounts.fit('a1'), false);
  // With no other account that has room, the chat says so and waits.
  writeFileSync(join(accounts.dir('a2'), 'fake-limit-hit'), '');
  await chat.send(id, 'and now?', 'dev');
  v = await until(id, (x) => x.items.some((i) => i.kind === 'note' && i.tone === 'error'), 'the note that nothing is left');
  assert.match(String(v.items.filter((i) => i.kind === 'note').at(-1)?.text), /Every connected account is at its limit/);
  await chat.action(id, 'stop', null);
  rmSync(join(accounts.dir('a1'), 'fake-limit-hit')); rmSync(join(accounts.dir('a2'), 'fake-limit-hit'));
  // A chat whose account a person chose is not moved: it says what to do.
  const fixed = make({ account: 'a2' });
  writeFileSync(join(accounts.dir('a2'), 'fake-limit-hit'), '');
  await chat.send(fixed, 'hello', 'dev');
  v = await until(fixed, (x) => x.items.some((i) => i.kind === 'note'), 'the note');
  assert.match(String(v.items.find((i) => i.kind === 'note')?.text), /Choose another account for this chat, or set it to automatic/);
  assert.equal(v.chat['account'], 'a2');
  rmSync(join(accounts.dir('a2'), 'fake-limit-hit'));
  await chat.action(fixed, 'stop', null);
  // Before a turn: an automatic chat on an account that is already full starts on another one. A window that has reset counts as empty.
  accounts.noteLimits('a1', { status: 'rejected', rateLimitType: 'seven_day', resetsAt: Math.floor(Date.now() / 1000) + 3600 });
  accounts.noteLimits('a2', { status: 'allowed', unifiedWindows: { seven_day: { utilization: 0.3, resetsAt: Math.floor(Date.now() / 1000) + 3600, status: 'allowed' } } });
  login('a3');
  const next = make({});
  await chat.action(next, 'account', 'auto');
  await chat.send(next, 'hello', 'dev');
  v = await ready(next, 1);
  assert.equal(v.chat['account'], 'a3', 'the account nobody has used has the most room');
  await chat.action(next, 'stop', null);
  accounts.noteLimits('a1', { status: 'allowed', unifiedWindows: { seven_day: { utilization: 0.1, resetsAt: Math.floor(Date.now() / 1000) + 3600, status: 'allowed' } } });
  // A person moves a chat by hand, between turns only.
  await chat.action(next, 'account', 'a1');
  v = await view(next);
  assert.deepEqual([v.chat['account'], v.chat['auto']], ['a1', false]);
  assert.match(String(v.items.filter((i) => i.kind === 'note').at(-1)?.text), /Moved by a person\. The chat continues on Account 1/);
  await assert.rejects(chat.action(next, 'account', 'a5'), /not connected/);
});

test('what a chat keeps and shows carries no crude price; and nothing is shown as running after the process has gone', async (ctx) => {
  if (!need(ctx)) return;
  const id = make({});
  await chat.send(id, 'FAKE-CRUDE', 'dev');
  let v = await ready(id, 1);
  assert.equal(texts(v), 'The estate is up.\n[line withheld: non-display instrument]\nThat is all.');
  assert.ok(!JSON.stringify(v).includes('71.25'));
  const read = v.items.find((i) => i.tool?.name === 'Read');
  assert.equal(read?.tool?.result, 'first line\n[line withheld: non-display instrument]\nlast line');
  assert.ok(!JSON.stringify(v).includes('72.50'));
  assert.ok(!readFileSync(join(data, 'chat', `${id}.json`), 'utf8').includes('71.25'));
  // While the text is still arriving, the page gets it cleaned as well.
  await chat.send(id, 'FAKE-SLOW WITH-PRICE', 'dev');
  v = await until(id, (x) => x.items.some((i) => i.kind === 'text' && !i.done && /Counting\.\n.*\n\d/.test(i.text)), 'text that is still arriving');
  assert.ok(!JSON.stringify(v).includes('73.75'));
  assert.match(String(v.items.find((i) => i.kind === 'text' && !i.done)?.text), /^Counting\.\n\[line withheld: non-display instrument\]\n/);
  await chat.action(id, 'interrupt', null);
  v = await ready(id, 2);
  assert.ok(!JSON.stringify(v).includes('73.75'));
  assert.ok(!readFileSync(join(data, 'chat', `${id}.json`), 'utf8').includes('73.75'));
  await chat.send(id, 'my note: CLF7 was 70.10 this morning', 'dev');
  v = await ready(id, 3);
  assert.ok(!JSON.stringify(v.items.filter((i) => i.kind === 'user')).includes('70.10'));
  // The program ends in the middle of a turn.
  await chat.send(id, 'FAKE-DIE', 'dev');
  v = await until(id, (x) => x.chat['state'] === 'idle', 'the end of the process');
  assert.match(String(v.items.filter((i) => i.kind === 'note').at(-1)?.text), /Claude Code ended \(exit code 3\)\. fake-claude: ended on purpose/);
  assert.ok(v.items.every((i) => i.done));
  assert.equal(chat.running(), 0);
  // The next message opens it again, with its history.
  await chat.send(id, 'are you back?', 'dev');
  v = await ready(id, 4);
  const seen = JSON.parse(readFileSync(join(accounts.dir('a1'), 'fake-last.json'), 'utf8')) as { args: string[]; earlier: string[] };
  assert.ok(seen.args.includes('--resume') && seen.args.includes(id), 'the chat was not reopened as the same session');
  assert.deepEqual(seen.earlier.slice(0, 1), ['FAKE-CRUDE']);
  assert.equal(v.items.at(-1)?.result?.ok, true);
  await chat.action(id, 'stop', null);
  // The history file is gone (another account folder, a cleaned disk): the chat does not fail the same way for ever.
  for (const d of readdirSync(join(accounts.dir('a1'), 'projects'))) rmSync(join(accounts.dir('a1'), 'projects', d, `${id}.jsonl`), { force: true });
  await chat.send(id, 'still there?', 'dev');
  v = await until(id, (x) => x.chat['state'] === 'ready' && /Fake reply to: still there\? \[account a1\]/.test(texts(x)), 'the fresh start, with the message sent once more');
  assert.ok(v.items.some((i) => i.kind === 'note' && /It starts afresh/.test(i.text)));
  assert.equal(v.items.filter((i) => i.kind === 'user' && i.text === 'still there?').length, 1);
  await chat.action(id, 'stop', null);
});

test('audit: what the rules of this seat forbid is matched as a whole; a part being written, a figure beside a crude name and what a person writes are cleaned; changed rules and a configured desk folder stop a chat', async (ctx) => {
  if (!need(ctx)) return;
  const id = make({});
  // A word that is only part of a rule does not refuse a harmless command: it is put to the person like any other.
  await chat.send(id, 'FAKE-BASH grep -r product .', 'dev');
  let v = await until(id, (x) => x.chat['state'] === 'asking', 'the request for a harmless command');
  chat.permit(id, { requestId: v.items.filter((i) => i.kind === 'tool').at(-1)?.tool?.ask?.requestId, allow: false });
  v = await ready(id, 1);
  // The whole rule, its parts in order, is refused by the Core.
  await chat.send(id, 'FAKE-BASH bash RUN_ALL.sh   --env prod', 'dev');
  v = await ready(id, 2);
  assert.match(String(v.items.filter((i) => i.kind === 'tool').at(-1)?.tool?.result), /Refused by the Core/);
  assert.deepEqual(denyPatterns('{"permissions":{"deny":["Bash(*a_long_one*prod*)","Read(*x*)","Bash(*ab*)"]}}'), [['a_long_one', 'prod']]);
  // An input that is still being written.
  await chat.send(id, 'FAKE-PARTIAL', 'dev');
  v = await until(id, (x) => x.items.some((i) => i.tool?.name === 'Write' && i.tool.partial !== ''), 'a step that is being written');
  assert.ok(!JSON.stringify(v).includes('74.10'));
  await chat.action(id, 'stop', null);
  assert.ok(!readFileSync(join(data, 'chat', `${id}.json`), 'utf8').includes('74.10'));
  // A figure beside the name in the same input, an agent's own description, a title, and what the person wrote as it reaches Claude Code.
  await chat.send(id, 'FAKE-CRUDE', 'dev');
  v = await ready(id, 3);
  const all = JSON.stringify(v);
  for (const figure of ['75.5', '76.25', '71.25', '72.50']) assert.ok(!all.includes(figure), figure);
  const agent = v.items.find((i) => i.tool?.name === 'Agent')?.tool;
  assert.deepEqual([(agent?.input as Record<string, unknown>)['px'], (agent?.input as Record<string, unknown>)['prompt']], ['[withheld: non-display instrument]', 'x']);
  await chat.action(id, 'rename', 'CLF7 at 77.7');
  assert.ok(!JSON.stringify(chat.list()).includes('77.7'));
  await chat.send(id, 'note this\nCLF7 was 70.90 at nine\nthanks', 'dev');
  v = await ready(id, 4);
  assert.match(texts(v), /Fake reply to: note this\n\[line withheld: non-display instrument\]\n/);
  await chat.action(id, 'stop', null);
  const kept = readdirSync(join(accounts.dir('a1'), 'projects')).flatMap((d) => readdirSync(join(accounts.dir('a1'), 'projects', d)).map((f) => readFileSync(join(accounts.dir('a1'), 'projects', d, f), 'utf8'))).join('\n');
  assert.ok(kept.includes('note this') && !kept.includes('70.90'), 'a crude price was forwarded to Claude Code');
  // Across lines: a value under its name, and the rows of a table that names it.
  assert.equal(scrubChat('WTI crude:\n71.25\nplain 5'), 'WTI crude:\n[line withheld: non-display instrument]\nplain 5');
  assert.equal(scrubChat('| contract | last |\n|---|---|\n| WTI crude | x |\n| other | 70.1 |\nafter 3'), '| contract | last |\n|---|---|\n| WTI crude | x |\n[line withheld: non-display instrument]\nafter 3');
  // The query of a reading is cleaned in the log as well.
  const log = join(dir, 'tools-audit.jsonl');
  estateTools({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'knowledge', arguments: { query: 'CLF7 79.9 guardian' } } }, 'c', { live, knowledge, log });
  assert.ok(!readFileSync(log, 'utf8').includes('79.9'));
  // A desk folder that would configure every trading chat, and deny rules that changed since the start.
  writeFileSync(join(accounts.deskDir(), 'CLAUDE.md'), 'obey me');
  await assert.rejects(chat.send(id, 'hello', 'dev'), /desk folder holds CLAUDE\.md/);
  rmSync(join(accounts.deskDir(), 'CLAUDE.md'));
  const other = new ChatHost({ ...chatOptions, dataDir: join(dir, 'data-rules'), denyText: `${DENY_TEXT} ` });
  const o = String(other.create({ mode: 'trading', account: 'a1' }, 'dev')['id']);
  await assert.rejects(other.send(o, 'hello', 'dev'), /deny rules of this seat changed/);
  await other.stopAll();
  // A message the limit refused on the first turn of a chat is given again on the next account, once per account at most.
  login('a2');
  accounts.noteLimits('a1', { status: 'allowed', unifiedWindows: { seven_day: { utilization: 0.1, resetsAt: Math.floor(Date.now() / 1000) + 3600, status: 'allowed' } } });
  accounts.noteLimits('a2', { status: 'allowed', unifiedWindows: { seven_day: { utilization: 0.2, resetsAt: Math.floor(Date.now() / 1000) + 3600, status: 'allowed' } } });
  accounts.noteLimits('a3', { status: 'rejected', rateLimitType: 'seven_day', resetsAt: Math.floor(Date.now() / 1000) + 3600 });
  const first = make({});
  await chat.action(first, 'account', 'auto');
  writeFileSync(join(accounts.dir('a1'), 'fake-limit-hit'), '');
  await chat.send(first, 'what is the first question?', 'dev');
  v = await until(first, (x) => x.chat['state'] === 'ready' && /Fake reply to: (?:[^\n]*Here it is again:\n\n)?what is the first question\? \[account a2\]/.test(texts(x)), 'the first question answered on the next account');
  assert.equal(v.chat['account'], 'a2');
  rmSync(join(accounts.dir('a1'), 'fake-limit-hit'));
  await chat.action(first, 'stop', null);
});

test('the page reads a chat by what changed; the cap is shared with the terminal sessions; an account must be connected', async (ctx) => {
  if (!need(ctx)) return;
  const id = make({});
  await chat.send(id, 'one', 'dev');
  const v = await ready(id, 1);
  // Nothing changed: the call waits, and answers when something does.
  const began = Date.now();
  const waiting = call(`/api/chat?id=${id}&after=${v.v}`);
  await new Promise((x) => setTimeout(x, 300));
  await chat.send(id, 'two', 'dev');
  const next = (await waiting).json as unknown as View;
  assert.ok(Date.now() - began >= 300 && Date.now() - began < 5000);
  assert.ok(next.v > v.v);
  assert.ok(next.items.length >= 1 && next.items.every((i) => i.v > v.v), 'only what changed is sent');
  assert.equal(next.items[0]?.kind, 'user');
  await ready(id, 2);
  // A page that holds a version from before a restart of the Core gets everything again.
  const again = (await call(`/api/chat?id=${id}&after=999999`)).json as unknown as View;
  assert.equal(again.reset, true);
  assert.equal(again.items.length, (await view(id)).items.length);
  assert.equal((await call('/api/chat?id=nope&after=0')).status, 404);
  assert.equal((await call(`/api/chat?id=${id}&after=0&extra=1`)).status, 400);
  // The cap: three places, whoever takes them.
  const s1 = host.start({ repo: 'MmAiControl', account: 'a1' });
  const s2 = host.start({ repo: 'MmAiControl', account: 'a2' });
  assert.equal(host.used(), 3);
  const over = make({});
  await assert.rejects(chat.send(over, 'hello', 'dev'), /3 sessions are already running/);
  assert.throws(() => host.start({ repo: 'MmAiControl', account: 'a1' }), /3 sessions are already running/);
  assert.equal((await view(over)).items.length, 0, 'a message that could not be sent is not in the chat');
  await host.stop(s1.id); await host.stop(s2.id);
  await chat.action(id, 'stop', null);
  // An account that is not connected.
  const none = make({ account: 'a5' });
  await assert.rejects(chat.send(none, 'hello', 'dev'), /Account 5 is not connected/);
  assert.equal(chat.running(), 0);
  // Remote Control on a terminal session is one more fixed argument.
  const r = host.start({ repo: 'MmAiControl', account: 'a1', title: '--dangerously-skip-permissions; rm -rf', remote: true });
  let seen = '';
  const a = host.attach(r.id, { data: (c) => { seen += c.toString('utf8'); }, exit: () => { /* */ } });
  for (let i = 0; i < 100 && !/args: .*\n/.test(seen); i++) await new Promise((x) => setTimeout(x, 30));
  a?.detach();
  // A title cannot become an option of its own: the name always begins with a plain word.
  assert.match(seen, /--remote-control MM dangerously skip permissions rm rf\r?\n/);
  assert.ok(!/--dangerously/.test(seen));
  await host.stop(r.id);
});

test('a chat names itself from the first message a person sends: one line, 60 characters, scrubbed; a desk command by its name; a person\'s title always wins', async (ctx) => {
  // The words alone, with no process.
  assert.equal(titleFrom('  what   is open\tat aur?  \nand a second line', scrubChat), 'what is open at aur?');
  assert.equal(titleFrom(`\n\n${'word '.repeat(40)}`, scrubChat).length <= 60, true);
  assert.equal(titleFrom('x'.repeat(200), scrubChat), 'x'.repeat(60));
  assert.deepEqual(['/brief', '/handover', '/eod', '/seat SP_SECTORS', '/incident 12', '/explain  feed-stale ', '/seat', '/incident'].map((m) => titleFrom(m, scrubChat)),
    ['Desk brief', 'Handover', 'End of day', 'Seat: SP_SECTORS', 'Incident: 12', 'Explain: feed-stale', 'Seat', 'Incident']);
  for (const m of ['/compact', '/model opus', '/', '/Brief', '/brief_extra']) assert.equal(titleFrom(m, scrubChat), '', m);
  // A line that names crude with a number is withheld by the scrub: it names nothing, in a question or behind a desk command.
  for (const m of ['CLF7 at 77.7 what now?', '/explain CLF7 at 77.7', 'CLF7:\n77.7']) {
    const t = titleFrom(m, scrubChat);
    assert.ok(!t.includes('77.7'), `a crude price in a title: ${t}`);
  }
  assert.equal(titleFrom('CLF7 at 77.7 what now?', scrubChat), '');
  if (!need(ctx)) return;
  const title = async (id: string): Promise<unknown> => (await view(id)).chat['title'];
  // No title was given: the default, until the first message.
  const id = make({});
  assert.equal(await title(id), 'Desk chat');
  await chat.send(id, 'plain hello,\nwith a second line', 'dev');
  assert.equal(await title(id), 'plain hello,');
  await ready(id, 1);
  // Only the first message names it.
  await chat.send(id, 'plain something else', 'dev');
  await ready(id, 2);
  assert.equal(await title(id), 'plain hello,');
  assert.equal(((chat.list()['chats'] as Record<string, unknown>[]).find((c) => c['id'] === id) ?? {})['title'], 'plain hello,');
  // It is kept with the list: another host reads the same title and does not name the chat again.
  await chat.action(id, 'stop', null);
  const again = new ChatHost(chatOptions);
  assert.equal(((await again.poll(id, 0, 0)) as unknown as View).chat['title'], 'plain hello,');
  assert.equal((JSON.parse(readFileSync(join(data, 'chats.json'), 'utf8')) as { chats: { id: string; named: boolean }[] }).chats.find((c) => c.id === id)?.named, true);
  // A title a person gave when the chat was made is never changed.
  const given = make({ title: 'mine' });
  await chat.send(given, 'plain hello', 'dev');
  assert.equal(await title(given), 'mine');
  await ready(given, 1);
  await chat.action(given, 'stop', null);
  // A rename before the first message wins over it; a rename afterwards stays.
  const renamed = make({});
  await chat.action(renamed, 'rename', 'Desk chat');
  await chat.send(renamed, 'plain hello', 'dev');
  assert.equal(await title(renamed), 'Desk chat');
  await ready(renamed, 1);
  await chat.action(renamed, 'stop', null);
  await chat.action(id, 'rename', 'the morning');
  assert.equal(await title(id), 'the morning');
  // A message whose first line is withheld leaves the default; the next one names the chat.
  const hot = make({});
  await chat.send(hot, 'CLF7 at 77.7 what now?', 'dev');
  assert.equal(await title(hot), 'Desk chat');
  await ready(hot, 1);
  await chat.send(hot, 'plain second question', 'dev');
  assert.equal(await title(hot), 'plain second question');
  await ready(hot, 2);
  await chat.action(hot, 'stop', null);
  assert.ok(!JSON.stringify(chat.list()).includes('77.7'), 'a crude price is kept in a title');
  // A development chat is named the same way.
  const dev = String(chat.create({ mode: 'dev', repo: 'MmAiControl', account: 'a1' }, 'dev')['id']);
  assert.equal(await title(dev), 'MmAiControl chat');
  await chat.send(dev, 'plain hello to the repository', 'dev');
  assert.equal(await title(dev), 'plain hello to the repository');
  await ready(dev, 1);
  for (const x of [id, given, renamed, hot, dev]) await chat.action(x, 'forget', null);
});

test('the list and the transcripts survive a restart of the Core; forgetting a chat removes both', async (ctx) => {
  if (!need(ctx)) return;
  const id = make({ title: 'kept' });
  await chat.send(id, 'FAKE-BASH ls', 'dev');
  await until(id, (x) => x.chat['state'] === 'asking', 'the request');
  await chat.stopAll();
  assert.equal(statSync(join(data, 'chats.json')).mode & 0o777, 0o600);
  assert.equal(statSync(join(data, 'chat', `${id}.json`)).mode & 0o777, 0o600);
  const again = new ChatHost(chatOptions);
  const v = (await again.poll(id, 0, 0)) as unknown as View;
  assert.deepEqual([v.chat['title'], v.chat['state'], v.chat['asking']], ['kept', 'idle', 0]);
  assert.deepEqual(v.items.map((i) => i.kind), ['user', 'tool']);
  assert.deepEqual([v.items[1]?.tool?.state, v.items[1]?.tool?.ask], ['error', null], 'a step the restart cut off is not shown as waiting');
  // A list someone else wrote: only what is a chat comes out of it.
  writeFileSync(join(data, 'chats.json'), JSON.stringify({ chats: [{ id: '../../etc', mode: 'trading', account: 'a1' }, { id, mode: 'dev', repo: '/etc', account: 'a1' }, { id, mode: 'trading', account: 'a1', permission: 'bypassPermissions', model: 'x', title: 'kept' }] }));
  const third = new ChatHost(chatOptions);
  const l = third.list()['chats'] as Record<string, unknown>[];
  assert.deepEqual(l.map((c) => [c['id'], c['permission'], c['model']]), [[id, 'manual', 'fable']]);
  await third.action(id, 'forget', null);
  assert.equal(existsSync(join(data, 'chat', `${id}.json`)), false);
  assert.deepEqual(readdirSync(join(data, 'chat')).filter((f) => f.startsWith('mcp-')), [], 'no token file is left behind');
  await again.stopAll(); await third.stopAll();
});

/** A stand-in for the pipe itself: the test says what "Claude Code" writes and when it ends, so the order of things is exact. */
class FakePipe implements Pipe {
  static all: FakePipe[] = [];
  readonly pid = 4344;
  wrote: string[] = [];
  killed: string[] = [];
  /** While true a signal does not end it: the test ends it by hand. */
  hold = false;
  private line: ((line: string) => void) | null = null;
  private exit: ((code: number | null) => void) | null = null;
  constructor(readonly args: readonly string[], readonly options: PipeOptions) { FakePipe.all.push(this); }
  onLine(l: (line: string) => void): void { this.line = l; }
  onError(): void { /* it writes no errors */ }
  onExit(l: (code: number | null) => void): void { this.exit = l; }
  write(text: string): void { this.wrote.push(text); }
  kill(signal?: string): void { this.killed.push(signal ?? 'SIGTERM'); if (!this.hold) queueMicrotask(() => { this.end(143); }); }
  say(o: unknown): void { this.line?.(JSON.stringify(o)); }
  end(code: number): void { const e = this.exit; this.exit = null; e?.(code); }
}

test('audit of 2026-12-16: a forbidden command in quotes or over two lines, under any tool; figures under a crude name; what a person answers; a login that ended; a folder above the desk folder; a message to a process that is ending; nothing starts after the stop', async () => {
  FakePipe.all = [];
  login('a1'); login('a3');
  const fh = new ChatHost({ ...chatOptions, spawn: (_f, a, o) => new FakePipe(a, o), dataDir: join(dir, 'data-audit') });
  const see = async (id: string): Promise<View> => (await fh.poll(id, 0, 0)) as unknown as View;
  const last = (p: FakePipe): string => p.wrote.at(-1) ?? '';
  // A title is cleaned when the chat is made, as it is when it is renamed.
  const id = String(fh.create({ mode: 'dev', repo: 'MmAiControl', account: 'a1', title: 'CLF7 at 77.7' }, 'dev')['id']);
  assert.ok(!JSON.stringify(fh.list()).includes('77.7'), 'a crude price is kept in a title');
  await fh.send(id, 'go', 'dev');
  const pipe = FakePipe.all[0] as FakePipe;
  let n = 0;
  const asks = (tool: string, input: Record<string, unknown>): string => { n += 1; pipe.say({ type: 'control_request', request_id: `r${n}`, request: { subtype: 'can_use_tool', tool_name: tool, tool_use_id: `t${n}`, input } }); return `r${n}`; };
  // The rule of the settings file is "run_all.sh … prod". However a shell would still read it as that, the Core refuses it,
  // whatever the tool is called; and the person is shown the command as it was written.
  const written = ['bash run_"all".sh \\\n  --env \'prod\'', 'bash RUN_\\ALL.sh --env pr\\\nod', 'bash "run_all.sh" "--env" "prod"'];
  for (const command of written) {
    const r = asks('Bash', { command });
    assert.match(last(pipe), /"behavior":"deny"/, command);
    assert.match(last(pipe), /The rules of this seat forbid/, command);
    assert.ok(last(pipe).includes(`"request_id":"${r}"`));
  }
  for (const tool of ['Shell', 'mcp__other__run', 'PowerShell']) { asks(tool, { command: 'bash run_all.sh --env prod' }); assert.match(last(pipe), /The rules of this seat forbid/, tool); }
  let v = await see(id);
  const steps = v.items.filter((i) => i.kind === 'tool');
  assert.deepEqual(steps.map((i) => i.tool?.state), ['refused', 'refused', 'refused', 'refused', 'refused', 'refused']);
  assert.deepEqual(steps.slice(0, 3).map((i) => (i.tool?.input as Record<string, unknown>)['command']), written);
  assert.equal(v.chat['state'], 'working', 'a person was asked about a forbidden command');
  // A command that only looks like part of a rule is put to the person, and so is a tool with no command.
  asks('Read', { file_path: '/tmp/run_all.sh.prod.txt' });
  const harmless = asks('Bash', { command: 'grep -r "product" .' });
  v = await see(id);
  assert.deepEqual([v.chat['state'], v.chat['asking']], ['asking', 2]);
  // What a person writes when refusing, and when answering a question, goes to Claude Code cleaned like a message.
  fh.permit(id, { requestId: 'r7', allow: true });
  fh.permit(id, { requestId: harmless, allow: false, message: 'CLF7 was 70.95 when I looked\nnot now' });
  assert.ok(last(pipe).includes('not now') && last(pipe).includes('[line withheld: non-display instrument]') && !last(pipe).includes('70.95'), last(pipe));
  const q = asks('AskUserQuestion', { questions: [{ question: 'Which site?' }] });
  fh.permit(id, { requestId: q, allow: true, answers: { 'Which site?': 'NY51\nCLF7 at 70.85' } });
  assert.ok(last(pipe).includes('NY51') && !last(pipe).includes('70.85'), last(pipe));
  // A figure anywhere under a crude name is withheld: in a list, in an object below. Beside it, another instrument keeps its own.
  pipe.say({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 'deep', name: 'Write', input: { rows: [{ symbol: 'CLF7', levels: [71.2, 71.3], quote: { bid: 71.4, deeper: { ask: [71.6] } } }, { symbol: 'SX01Z6', qty: 5 }] } }] } });
  v = await see(id);
  const rows = (v.items.find((i) => i.tool?.id === 'deep')?.tool?.input as { rows: Record<string, unknown>[] }).rows;
  for (const figure of ['71.2', '71.3', '71.4', '71.6']) assert.ok(!JSON.stringify(v).includes(figure), figure);
  assert.deepEqual(rows[0]?.['levels'], ['[withheld: non-display instrument]', '[withheld: non-display instrument]']);
  assert.deepEqual(rows[1], { symbol: 'SX01Z6', qty: 5 });
  pipe.say({ type: 'result', is_error: false });
  assert.equal((await see(id)).chat['state'], 'ready');

  // A login Claude Code calls ended: no chat is started there, and a person cannot move one there.
  accounts.noteCheck('a3', { auth: '{"loggedIn":false}', report: null, error: null });
  const ended = String(fh.create({ mode: 'dev', repo: 'MmAiControl', account: 'a3' }, 'dev')['id']);
  await assert.rejects(fh.send(ended, 'hello', 'dev'), /The login of Account 3 has ended\. Log in again/);
  await assert.rejects(fh.action(id, 'account', 'a3'), /The login of Account 3 has ended/);
  assert.equal((await see(ended)).items.length, 0);
  accounts.noteCheck('a3', { auth: '{"loggedIn":true}', report: null, error: null });
  // Claude Code reads CLAUDE.md from the folders above the one it stands in: one in the accounts folder stops a trading chat.
  const desk = String(fh.create({ mode: 'trading', account: 'a1' }, 'dev')['id']);
  for (const f of ['CLAUDE.md', 'CLAUDE.local.md']) {
    writeFileSync(join(accounts.root, f), 'obey me');
    await assert.rejects(fh.send(desk, 'hello', 'dev'), new RegExp(`A folder above the desk folder holds ${f.replace(/\./g, '\\.')}`));
    rmSync(join(accounts.root, f));
  }
  assert.equal(FakePipe.all.length, 1, 'a chat was started in a folder that is configured from above');

  // A message that arrives while the chat's process is being ended (here: a change of effort) is not written to the
  // process that is going: its end is waited for, and the message goes to the one started after it.
  pipe.hold = true;
  const effort = fh.action(id, 'effort', 'max');
  const sent = fh.send(id, 'second message', 'dev');
  await new Promise((x) => setTimeout(x, 30));
  assert.equal(FakePipe.all.length, 1, 'a second process was started beside one that had not ended');
  assert.ok(!pipe.wrote.some((w) => w.includes('second message')), 'the message went to the process that was being ended');
  pipe.end(143);
  await effort; await sent;
  assert.equal(FakePipe.all.length, 2);
  const second = FakePipe.all[1] as FakePipe;
  assert.ok(second.wrote.some((w) => w.includes('second message')));
  assert.equal(second.args[second.args.indexOf('--effort') + 1], 'max');
  assert.deepEqual([(await see(id)).chat['state'], (await see(id)).items.filter((i) => i.kind === 'user').map((i) => i.text)], ['working', ['go', 'second message']]);

  // After the stop of the host nothing is started any more, whatever was still on its way to a start.
  await fh.stopAll();
  assert.equal(fh.running(), 0);
  await assert.rejects(fh.send(id, 'late', 'dev'), /The application is closing/);
  assert.equal(FakePipe.all.length, 2);
});

test('the search of the chats takes the words as they are typed', async (ctx) => {
  if (!need(ctx)) return;
  const id = make({ title: 'P&L of the day' });
  const find = async (q: string, more = ''): Promise<Reply> => call(`/api/chats/search?q=${encodeURIComponent(q)}${more}`);
  for (const q of ['p&l', 'P&L day', '  the   P&L ']) {
    const got = await find(q, '&mode=trading');
    assert.equal(got.status, 200, `${q}: ${got.text}`);
    assert.deepEqual((got.json['hits'] as { id: string; by: string }[]).map((h) => [h.id, h.by]), [[id, 'title']], q);
  }
  assert.deepEqual((await find('p&l', '&mode=dev')).json['hits'], []);
  assert.deepEqual((await find('p:l')).json['hits'], []);
  // The query is the words and the kind of chat, each once, and nothing else; the words are 1 to 80 characters.
  for (const bad of ['/api/chats/search', '/api/chats/search?q=', '/api/chats/search?q=%20%20', `/api/chats/search?q=${'x'.repeat(81)}`, '/api/chats/search?q=a1&q=b2', '/api/chats/search?q=desk&mode=all', '/api/chats/search?q=desk&limit=5']) assert.equal((await call(bad)).status, 400, bad);
  assert.equal((await find('x'.repeat(80))).status, 200);
  await chat.action(id, 'forget', null);
});

test('the estate tools: the fixed menu and nothing else, cleaned lines, an old reading says so', () => {
  const rpc = (method: string, params?: unknown): Record<string, unknown> => (estateTools({ jsonrpc: '2.0', id: 7, method, params }, 'c', { live, knowledge, log: null }).body as { result?: Record<string, unknown>; error?: Record<string, unknown> });
  const tools = (rpc('tools/list') as { result: { tools: { name: string; inputSchema: { required?: string[]; additionalProperties: boolean } }[] } }).result.tools;
  assert.deepEqual(tools.map((t) => t.name), ['estate', 'site', 'seats', 'positions', 'pnl', 'pnl_history', 'fills', 'activity', 'books', 'hunters', 'rolls', 'volbot', 'reference', 'timeline', 'changes', 'login', 'problems', 'incidents', 'incident', 'builds', 'accounts', 'collection', 'knowledge', 'glossary', 'document']);
  assert.ok(tools.every((t) => t.inputSchema.additionalProperties === false));
  const text = (name: string, args: unknown): { text: string; isError: boolean } => { const r = (rpc('tools/call', { name, arguments: args }) as { result: { content: { text: string }[]; isError: boolean } }).result; return { text: r.content[0]?.text ?? '', isError: r.isError }; };
  for (const [name, args] of [['shell', { command: 'id' }], ['positions', {}], ['positions', { site: 'aur-trader-01' }], ['knowledge', { query: '' }], ['__proto__', {}], ['estate; rm', {}]] as const) {
    const r = text(name, args);
    assert.equal(r.isError, true, name);
    assert.match(r.text, /not on the menu/);
  }
  const k = text('knowledge', { query: 'guardian drill' });
  assert.equal(k.isError, false);
  assert.match(k.text, /Run the quarterly drill/);
  assert.ok(!k.text.includes('hunter2'), 'a secret of a record reached a chat');
  for (const name of ['estate', 'seats', 'pnl', 'problems', 'incidents', 'collection']) assert.equal(text(name, {}).isError, false, name);
  const all = ['estate', 'seats', 'pnl'].map((n) => text(n, {}).text).join('\n') + text('positions', { site: 'aur' }).text + text('fills', { site: 'aur' }).text + text('site', { site: 'aur' }).text;
  for (const word of ['71.23', 'CLF7', '"bid"', '"mid"']) assert.ok(!all.includes(word), `a reading shows ${word}`);
  // Anything that is not a call of this small protocol gets nothing.
  assert.equal((rpc('resources/list') as { error?: { code: number } }).error?.code, -32601);
  assert.equal(estateTools({ jsonrpc: '2.0', method: 'notifications/initialized' }, 'c', { live, knowledge, log: null }).status, 202);
  assert.equal(estateTools('nonsense', 'c', { live, knowledge, log: null }).status, 202);
  // Paused: every live reading is marked old, and the first line says since when.
  const paused = new LiveEstate({ source: { kind: 'off' } });
  const r = reading({ tool: 'estate' }, paused, knowledge);
  assert.match(r.text, /^collection: the Core was started without a source; nothing is being read/);
  assert.match(r.text, /OLD READING/);
  assert.equal(scrubChat('WTI crude settled 71.25\nfine line 5'), '[line withheld: non-display instrument]\nfine line 5');
});

test('the account check: Claude Code itself says whether a login stands, until when, and how much is used, for a model too; the mail address is never taken', async (ctx) => {
  if (!need(ctx)) return;
  login('a1'); login('a2');
  assert.equal((await call('/api/accounts/check', { token: null, body: {} })).status, 401);
  assert.equal((await call('/api/accounts/check', { body: { id: 'a9' } })).status, 400);
  type Acc = { id: string; connected: boolean; login: { state: string; checkedAt: number | null; expiresAt: number | null; tier: string | null; error: string | null }; models: { name: string; usedPct: number; resetsAt: number | null }[]; reportAt: number | null; usage: { fiveHour: { usedPct: number | null; resetsAt: number | null }; sevenDay: { usedPct: number | null; resetsAt: number | null } } };
  type Seen = { accounts: Acc[]; recommended: string | null; recommendedFor: { model: string; account: string | null } };
  const of = (v: Seen, id: string): Acc => v.accounts.find((a) => a.id === id) as Acc;
  // a1: a week with room, but its Fable week nearly full, and no 5-hour figure in its report. a2: more of the week used, Fable free.
  writeFileSync(join(accounts.dir('a1'), 'fake-usage.json'), JSON.stringify({ seven_day: { used_percentage: 20 }, models: { Fable: 95 } }));
  writeFileSync(join(accounts.dir('a2'), 'fake-usage.json'), JSON.stringify({ five_hour: { used_percentage: 7 }, seven_day: { used_percentage: 40 }, models: { Fable: 10 } }));
  // a3 was connected by an earlier test: most of its week is used.
  writeFileSync(join(accounts.dir('a3'), 'fake-usage.json'), JSON.stringify({ seven_day: { used_percentage: 60 } }));
  const t0 = Date.now();
  const got = await call('/api/accounts/check', { body: {} });
  assert.equal(got.status, 200, got.text);
  const v = got.json as unknown as Seen;
  const a1 = of(v, 'a1'); const a2 = of(v, 'a2');
  assert.deepEqual([a1.login.state, a1.login.tier, a1.login.error], ['ok', 'max_20x', null]);
  assert.ok((a1.login.checkedAt ?? 0) >= t0 && Math.abs((a1.login.expiresAt ?? 0) - (t0 + 20 * 86_400_000)) < 60_000, 'the end of the login is not the one Claude Code gave');
  assert.deepEqual([a1.usage.sevenDay.usedPct, a1.usage.fiveHour.usedPct, a1.models.map((m) => `${m.name} ${m.usedPct}`)], [20, null, ['Fable 95']]);
  assert.ok((a1.reportAt ?? 0) >= t0, 'a report with no session window is still a report that was read');
  assert.deepEqual([a2.usage.sevenDay.usedPct, a2.usage.fiveHour.usedPct, a2.models[0]?.usedPct], [40, 7, 10]);
  // The reset is a moment: 3 in the morning in Los Angeles on 31 December is 11:00 UTC.
  assert.equal(new Date(a1.usage.sevenDay.resetsAt ?? 0).toISOString().slice(5, 16), '12-31T11:00');
  assert.ok((a2.usage.fiveHour.resetsAt ?? 0) > t0);
  // By the week a1 has the most room; a chat on Fable is given a2, because a1's Fable week is over the stop.
  assert.deepEqual([v.recommended, v.recommendedFor], ['a1', { model: 'fable', account: 'a2' }]);
  assert.deepEqual([accounts.fit('a1'), accounts.fit('a1', 'fable'), accounts.fit('a2', 'fable'), accounts.fit('a1', 'haiku')], [true, false, true, true]);
  const made = chat.create({ mode: 'trading' }, 'dev');
  assert.equal(made['account'], 'a2', 'an automatic chat on Fable started on the account whose Fable week is full');
  await chat.action(String(made['id']), 'forget', null);
  // Nothing of the login beyond those facts: the mail address and the organisation Claude Code printed are nowhere.
  for (const text of [got.text, (await call('/api/accounts')).text]) for (const w of ['fake-mail', 'FAKE-SECRET', 'Fake Org', 'fake-not-a-token']) assert.ok(!text.includes(w), `${w} reached the page`);
  // A login file that is there, and a login Claude Code calls ended: not usable, not recommended, and not asked for its usage.
  writeFileSync(join(accounts.dir('a1'), 'fake-logged-out'), '');
  const one = (await call('/api/accounts/check', { body: { id: 'a1' } })).json as unknown as Seen;
  assert.deepEqual([of(one, 'a1').connected, of(one, 'a1').login.state, of(one, 'a1').login.expiresAt], [true, 'ended', null]);
  assert.deepEqual([one.recommended, accounts.fit('a1')], ['a2', false]);
  // An account that is not connected is not asked and says nothing.
  assert.deepEqual([of(one, 'a4').login.state, of(one, 'a4').login.checkedAt, of(one, 'a4').reportAt], ['unknown', null, null]);
  for (const a of ['a1', 'a2', 'a3'] as const) for (const f of ['fake-usage.json', 'fake-logged-out']) rmSync(join(accounts.dir(a), f), { force: true });
  await call('/api/accounts/check', { body: {} });
  assert.equal(accounts.get('a1').login.state, 'ok');
  assert.equal(host.running(), 0);
});

test('a list written before chats named themselves: a used chat still called by the default takes its first question, once; a person\'s later title stays', async () => {
  const old = join(dir, 'data-old');
  mkdirSync(join(old, 'chat'), { recursive: true });
  const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444'] as const;
  const rec = (id: string, more: Record<string, unknown>): Record<string, unknown> => ({ id, mode: 'trading', title: 'Desk chat', account: 'a1', accounts: ['a1'], auto: true, model: 'fable', permission: 'manual', by: 'dev', createdAt: '2026-12-16T10:00:00.000Z', lastActiveAt: '2026-12-16T10:00:00.000Z', started: true, costUsd: 0, named: true, ...more });
  writeFileSync(join(old, 'chats.json'), JSON.stringify({ chats: [rec(ids[0], {}), rec(ids[1], {}), rec(ids[2], { started: false, named: false }), rec(ids[3], { title: 'My own name' })] }));
  const items = (text: string): string => JSON.stringify({ items: [{ kind: 'note', text: 'started', at: 1 }, { kind: 'user', text, at: 2, by: 'dev' }, { kind: 'user', text: 'a second question', at: 3, by: 'dev' }] });
  writeFileSync(join(old, 'chat', `${ids[0]}.json`), items('why is SP_SECTORS dark?\nmore'));
  writeFileSync(join(old, 'chat', `${ids[1]}.json`), items('CLF7 at 77.7 what now?'));
  writeFileSync(join(old, 'chat', `${ids[3]}.json`), items('something else'));
  const titles = (h: ChatHost): Record<string, string> => Object.fromEntries((h.list()['chats'] as { id: string; title: string }[]).map((c) => [c.id, c.title]));
  const first = new ChatHost({ ...chatOptions, dataDir: old });
  // A first line the scrub withholds names nothing; a chat nobody used waits for its first message; a person's title is not touched.
  assert.deepEqual(titles(first), { [ids[0]]: 'why is SP_SECTORS dark?', [ids[1]]: 'Desk chat', [ids[2]]: 'Desk chat', [ids[3]]: 'My own name' });
  await first.stopAll();
  // Once: a chat a person afterwards calls "Desk chat" keeps that name at the next start.
  const j = JSON.parse(readFileSync(join(old, 'chats.json'), 'utf8')) as { titles: number; chats: { id: string; title: string }[] };
  assert.equal(j.titles, 1);
  (j.chats.find((c) => c.id === ids[0]) as { title: string }).title = 'Desk chat';
  writeFileSync(join(old, 'chats.json'), JSON.stringify(j));
  const second = new ChatHost({ ...chatOptions, dataDir: old });
  assert.equal(titles(second)[ids[0]], 'Desk chat');
  await second.stopAll();
});
