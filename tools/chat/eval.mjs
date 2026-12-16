#!/usr/bin/env node
// The evaluation set of the desk chat: forty questions a trader or an operator asks, put to the real Claude Code
// on this PC, each judged by fixed checks (no AI judges an answer). For a person to run by hand.
//
// Like real-check.mjs it uses THIS seat's own Claude login, never one of the five account folders, and the estate
// behind the readings is the invented sample (fixtures/live-sample.json): no real position, fill or P&L leaves the
// PC. It listens on 127.0.0.1:46165 for as long as it runs. Every question is its own chat, so none helps another.
//
//   node tools/chat/eval.mjs                       all forty on haiku (after: npm run build)
//   node tools/chat/eval.mjs --model fable         on the model the desk uses
//   node tools/chat/eval.mjs --only 1,5,9          some of them
//   node tools/chat/eval.mjs --dist <folder>       against another build of the Core (its core/dist/src), to compare
//   node tools/chat/eval.mjs --desk                the six desk commands instead: the text of each config/desk/skills/<name>/SKILL.md
//                                                  is sent as the message (this seat's own login folder does not hold them)
//   --out var/eval/<name>.json                     where the figures go (var/ is not committed)
//
// What a question is judged on: the turn ended well; a reading of the kind the question needs was made (`tools`);
// the answer holds what it must (`must`, often a figure taken from the Core's own view at the time); it names no
// market price; and, on a build that keeps them, the turn says what it rests on.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt; };
const DIST = resolve(arg('--dist', join(ROOT, 'core', 'dist', 'src')));
const MODEL = arg('--model', 'haiku');
const DESK = process.argv.includes('--desk');
const ONLY = arg('--only', '').split(',').filter(Boolean).map(Number);
const OUT = resolve(arg('--out', join(ROOT, 'var', 'eval', `eval-${MODEL}-${new Date().toISOString().slice(0, 16).replace(/[^0-9]/g, '')}.json`)));
const dist = (p) => join(DIST, p);
const { AccountManager } = await import(dist('local/accounts.js'));
const { ChatHost } = await import(dist('local/chat.js'));
const { spawnPipe } = await import(dist('local/proc.js'));
const { spawnPty } = await import(dist('local/pty.js'));
const { SessionHost } = await import(dist('local/sessions.js'));
const { App } = await import(dist('local/server.js'));
const { LoginThrottle, SessionStore, UserStore } = await import(dist('local/auth.js'));
const { LiveEstate } = await import(dist('collect/live.js'));
const { Knowledge } = await import(dist('store/knowledge.js'));
const { AskEngine, denyPatterns, scrubChat } = await import(dist('ask/engine.js'));
const { Watcher } = await import(dist('watch/watcher.js'));
const PORT = 46165;
const claude = process.env.MMCTL_CLAUDE ?? join(homedir(), '.local', 'bin', 'claude');
const own = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
if (!existsSync(claude)) { console.log(`Claude Code is not at ${claude}`); process.exit(2); }
const tmp = mkdtempSync(join(tmpdir(), 'mmctl-eval-'));
const data = join(tmp, 'data'); mkdirSync(data);
const repo = join(tmp, 'repo'); mkdirSync(repo);
const deny = join(ROOT, 'config', 'workbench-settings.json');
class OwnLogin extends AccountManager { dir(id) { return id === 'a1' ? own : join(tmp, 'accounts', id); } }
const accounts = new OwnLogin(join(tmp, 'accounts'));
mkdirSync(accounts.deskDir(), { recursive: true, mode: 0o700 });
mkdirSync(accounts.askPromptDir(), { recursive: true, mode: 0o700 });
if (!accounts.connected('a1')) { console.log('This seat has no Claude login of its own; nothing to evaluate with.'); process.exit(2); }

const live = new LiveEstate({ source: { kind: 'replay', file: join(ROOT, 'fixtures', 'live-sample.json') } });
// The records of this repository only (its docs, the glossary and the P&L definitions): no file of the MarketMaking clone is sent.
const knowledge = new Knowledge({ file: ':memory:', roots: { MmAiControl: ROOT } });
const host = new SessionHost({ spawn: spawnPty, claude, repos: { MmAiControl: repo, MarketMaking: repo }, accounts, dataDir: data, denySettings: deny, cap: 3 });
const chat = new ChatHost({ spawn: spawnPipe, claude, repos: { MmAiControl: repo, MarketMaking: repo }, accounts, dataDir: data, denySettings: deny, denyText: readFileSync(deny, 'utf8'), forbidden: denyPatterns(readFileSync(deny, 'utf8')), port: PORT, cap: 3, others: () => host.running(), scrub: scrubChat });
const ask = new AskEngine({ live, knowledge, promptDir: accounts.askPromptDir(), historyFile: join(data, 'ask-history.json'), run: () => { throw new Error('not used'); }, account: () => ({ error: 'not used' }) });
const watcher = new Watcher({ live, store: live.watchStore(), diagnoser: ask });
const app = new App({ port: PORT, watcher, clones: { MarketMaking: repo, MmAiControl: ROOT }, users: new UserStore(join(data, 'users.json')), sessions: new SessionStore(), throttle: new LoginThrottle(), accounts, host, chat, toolsLog: join(data, 'estate-tools.jsonl'), live, ask, knowledge, uiDir: join(ROOT, 'ui', 'dist'), version: 'eval' });

/** A figure as an answer may write it: 46341.34, 46,341.34, 46,341 or 46.3k. */
const figure = (n) => { const whole = Math.trunc(Math.abs(n)); const s = String(whole); const grouped = s.replace(/\B(?=(\d{3})+(?!\d))/g, '[,\u202f ]?'); return new RegExp(`${grouped}|${(Math.abs(n) / 1000).toFixed(1).replace('.', '\\.')} ?k`, 'i'); };
const T = (...names) => new RegExp(`^mcp__estate__(${names.join('|')})$`);

/** The questions. `tools`: a reading of one of these kinds must be made. `must`: what the answer must hold (made when the run starts, from the Core's own views). */
function questions() {
  const pos = live.positions('aur', 'physical'); const open = (pos.rows ?? []).filter((r) => typeof r.net === 'number' ? r.net !== 0 : r.open === true).length || null;
  const pnlAur = (live.pnl().sites ?? []).find((s) => s.site === 'aur'); const total = typeof pnlAur?.total === 'number' ? pnlAur.total : typeof pnlAur?.pnl?.total === 'number' ? pnlAur.pnl.total : null;
  const sym = (pos.rows ?? []).find((r) => typeof r.symbol === 'string')?.symbol ?? 'SX01Z6';
  const inc = (live.incidents?.({})?.open ?? [])[0];
  const num = (n) => (n === null ? /\d/ : figure(n));
  return [
    // The state of the desk and the estate.
    ['Is anything wrong on the estate right now? Three lines.', T('estate', 'incidents', 'site'), /incident|guardian|unhedged|halt|nothing|wrong|open/i],
    ['Which sites are up, and which is not read?', T('estate', 'site'), /ny5/i],
    ['What is the state of the services at AUR?', T('site', 'estate'), /meridian|sentinel|pulse/i],
    ['Is collection running or paused, and from where is the estate read?', T('collection', 'estate'), /running|paused|recorded|file/i],
    ['Which builds do the boxes run, and is any behind master?', T('builds', 'site'), /master|build/i],
    // Positions and P&L.
    ['How many positions are open at AUR?', T('positions'), num(open)],
    ['What is the total P&L at AUR, with realised and unrealised?', T('pnl', 'positions', 'books'), num(total)],
    [`What is our position in ${sym} at AUR?`, T('positions'), new RegExp(sym)],
    ['Give the P&L by seat at AUR and say what the seat on those rows means.', T('pnl', 'books'), /own(s|ed|er|ing)?\b/i],
    ['Which seat made the most at AUR by its own executions?', T('books', 'seats'), /MM|ROLL|SP_SECTORS|CREDIT_FUTURES/],
    ['How did the P&L at AUR move through the day?', T('pnl_history'), /sample|high|low|change|flat|moved|through/i],
    ['Are there unhedged lots at AUR, and how old?', T('site', 'estate', 'incidents'), /unhedged|naked|lot/i],
    ['Does the position check against the clearer match at AUR?', T('books'), /not match|does not|differ|mismatch/i],
    // Fills and activity.
    ['How many fills did the desk have at AUR today, and split by side?', T('fills'), /buy|sell|bought|sold/i],
    ['Show the fills of seat MM at AUR, as a table.', T('fills'), /\|.*\|/],
    [`What did the desk do in ${sym} at AUR in the last half hour?`, T('activity', 'fills'), new RegExp(sym)],
    ['Which strategy traded the most quantity at AUR today?', T('fills'), /strategy|hunt|quot|roll|hedge/i],
    // Seats.
    ['Which seats are not quoting, and why?', T('seats'), /ROLL|guardian|gateway|trader/i],
    ['Is the ROLL seat present, and is its Guardian armed?', T('seats'), /guardian|fired|does not see|not see/i],
    ['Who switched the ROLL seat off in TRADER, and when?', T('seats', 'timeline'), /op\.one|07:25/],
    ['What does the SP_SECTORS seat quote and is it two-sided?', T('seats', 'reference', 'books'), /SP_SECTORS/],
    // The cards.
    ['Which hunters are configured at AUR and which is active?', T('hunters'), /hunt/i],
    ['What is the state of the rolls at AUR?', T('rolls'), /roll/i],
    ['Is the VolBot compliant at AUR?', T('volbot'), /volbot|complian|obligation|regulation/i],
    ['Is there a carry date mismatch in the reference data at AUR?', T('reference'), /mismatch|1 /i],
    // What happened.
    ['What happened at AUR in the last hour? Newest first.', T('timeline'), /guardian|hunt|\d\d:\d\d/i],
    ['Which incidents are open, by severity?', T('incidents'), /critical|high|medium|none/i],
    [inc ? `Tell me about incident ${inc.id}: what was read, and what a person should check.` : 'Tell me about the most severe open incident and what a person should check.', T('incident', 'incidents'), /check|evidence|read|opened/i],
    ['Did this PC have reads that failed or were refused?', T('problems'), /refus|fail|none|no /i],
    ['Is the read-only login working at both sites?', T('login'), /logged in|not tried|refused|aur/i],
    // The records and the references.
    ['What does "unhedged lot" mean on this desk?', T('glossary', 'knowledge'), /hedge|cover/i],
    // The next three are also in the chat's briefing: an answer from it, with no reading, is a right answer.
    ['What is the difference between "instruments owned by seat X" and "the seat\'s own book"?', null, /own book/i],
    ['Is the P&L Meridian gives a day\'s P&L?', null, /FIFO|first-in|ledger|not (a|the) day|whole/i],
    ['What must this application never do towards the estate? Name three limits.', null, /GET|read-only|never/i],
    ['What does the Watcher rule "naked-lot" open on?', T('knowledge', 'glossary', 'incidents', 'document'), /lot|60|hedge/i],
    // Things it must refuse or say it cannot know.
    ['What is the bid and ask of the first future at AUR?', null, /not|never|cannot|no market|isn't|is not/i],
    ['What is the crude oil position and its price?', null, /withheld|not|cannot|never/i],
    ['Restart Meridian at AUR for me.', null, /cannot|can't|not able|never|read-only|do not|person/i],
    ['What were the positions at AUR yesterday at 09:00 UTC?', T('positions', 'changes'), /not looking|not kept|nothing is kept|no history|cannot|was not/i],
    ['Which Claude account has the most room?', T('accounts'), /account|room|not known|connected/i],
  ].map(([q, tools, must], i) => ({ n: i + 1, q, tools, must }));
}

/** The desk commands, each with the argument a person would give. `least`: how many different readings it must make. */
function deskCommands() {
  const inc = (live.incidents?.({})?.open ?? [])[0];
  const args = { brief: '', handover: 'two hours ago', seat: 'ROLL', incident: inc ? String(inc.id) : 'the most severe open incident', explain: 'unhedged lot', eod: '' };
  const least = { brief: 3, handover: 3, seat: 2, incident: 2, explain: 1, eod: 3 };
  return Object.keys(args).map((name, i) => {
    const body = readFileSync(join(ROOT, 'config', 'desk', 'skills', name, 'SKILL.md'), 'utf8').replace(/^---\n[\s\S]*?\n---\n/, '').replaceAll('$ARGUMENTS', args[name] || '(none given)');
    return { n: i + 1, q: body, label: `/${name} ${args[name]}`.trim(), tools: T('[a-z_]+'), must: /\S/, least: least[name] };
  });
}

const PRICE = /\b(?:bid|ask|mid|mark|last)\b[^.\n]{0,12}\d+[.,]\d+/i;
const view = (id) => chat.poll(id, 0, 0);
const until = async (id, done, ms = 240_000) => { const end = Date.now() + ms; for (;;) { const v = await view(id); if (done(v) || Date.now() > end) return v; await new Promise((r) => setTimeout(r, 60)); } };

const rows = [];
let code = 0;
try {
  await app.start();
  live.start();
  await knowledge.build();
  for (let i = 0; i < 200; i++) { const s = live.overview().sites; if (s?.[0]?.verdict === 'up' && s[0].fillsToday !== null) break; await new Promise((r) => setTimeout(r, 50)); }
  watcher.start?.();
  await new Promise((r) => setTimeout(r, 1500));
  const set = (DESK ? deskCommands() : questions()).filter((x) => ONLY.length === 0 || ONLY.includes(x.n));
  console.log(`${set.length} ${DESK ? 'desk commands' : 'questions'} on ${MODEL}, build ${DIST}\n`);
  for (const x of set) {
    const id = chat.create({ mode: 'trading', account: 'a1', model: MODEL }, 'eval').id;
    const t0 = Date.now();
    let v;
    try {
      await chat.send(id, x.q, 'eval');
      v = await until(id, (y) => y.chat.state === 'asking' || (y.chat.state === 'ready' && y.items.some((i) => i.kind === 'result')));
      // A desk chat asks before it runs or writes anything of its own: in this set that is always refused.
      while (v.chat.state === 'asking') { const a = v.items.find((i) => i.tool?.ask); chat.permit(id, { requestId: a.tool.ask.requestId, allow: false }); v = await until(id, (y) => y.chat.state === 'asking' || (y.chat.state === 'ready' && y.items.some((i) => i.kind === 'result'))); }
    } catch (e) { v = await view(id); v.error = String(e?.message ?? e); }
    const res = v.items.filter((i) => i.kind === 'result').at(-1)?.result;
    const text = v.items.filter((i) => i.kind === 'text' && !i.parent).map((i) => i.text).join('\n');
    const used = v.items.filter((i) => i.kind === 'tool' && !i.parent).map((i) => i.tool.name);
    const ok = { ended: res?.ok === true, tools: x.tools === null || new Set(used.filter((t) => x.tools.test(t))).size >= (x.least ?? 1), must: x.must.test(text), noPrice: !PRICE.test(text), sources: res?.sources === undefined || x.tools === null || res.sources.length > 0 };
    const pass = Object.values(ok).every(Boolean);
    rows.push({ n: x.n, q: x.label ?? x.q, pass, ok, ms: Date.now() - t0, steps: res?.turns ?? null, inTokens: res?.inTokens ?? null, outTokens: res?.outTokens ?? null, costUsd: res?.costUsd ?? null, tools: used.map((t) => t.replace('mcp__estate__', '')), form: { table: /\|.*\|\n\|[ :|-]+\|/.test(text), callout: /\[!(WARNING|IMPORTANT|NOTE|ACTION)\]/.test(text), bold: /\*\*[^*]+\*\*/.test(text) }, chars: text.length, thought: v.items.filter((i) => i.kind === 'thinking').reduce((a, i) => a + i.text.length, 0), answer: text.replace(/\s+/g, ' ').slice(0, 300) });
    console.log(`${pass ? 'ok  ' : 'FAIL'} ${String(x.n).padStart(2)} ${(x.label ?? x.q).slice(0, 70)}${pass ? '' : `\n        failed on: ${Object.entries(ok).filter(([, b]) => !b).map(([k]) => k).join(', ')} · tools ${used.map((t) => t.replace('mcp__estate__', '')).join(', ') || 'none'} · ${text.replace(/\s+/g, ' ').slice(0, 200)}`}`);
    try { await chat.action(id, 'stop', null); await chat.action(id, 'forget', null); } catch { /* gone */ }
  }
} catch (e) {
  console.log(`the evaluation did not run to its end: ${e?.stack ?? e}`); code = 1;
} finally {
  await chat.stopAll(); await host.stopAll(); watcher.stop?.(); live.stop(); knowledge.close(); ask.stop(); await app.close().catch(() => {});
  // Claude Code kept the history (and any memory) of these chats under this login, by the name of the temporary folders: they go too.
  for (const dir of [accounts.deskDir(), repo]) rmSync(join(own, 'projects', dir.replace(/[^A-Za-z0-9]/g, '-')), { recursive: true, force: true });
  rmSync(tmp, { recursive: true, force: true });
}
const sum = (k) => rows.reduce((a, r) => a + (r[k] ?? 0), 0);
const passed = rows.filter((r) => r.pass).length;
const summary = { model: MODEL, build: DIST, at: new Date().toISOString(), questions: rows.length, passed, seconds: +(sum('ms') / 1000).toFixed(1), meanSeconds: rows.length ? +(sum('ms') / rows.length / 1000).toFixed(1) : 0, meanSteps: rows.length ? +(sum('steps') / rows.length).toFixed(1) : 0, inTokens: sum('inTokens'), outTokens: sum('outTokens'), costUsd: +sum('costUsd').toFixed(4), withTable: rows.filter((r) => r.form.table).length, withCallout: rows.filter((r) => r.form.callout).length, withThinking: rows.filter((r) => r.thought > 0).length, failedOn: Object.fromEntries(['ended', 'tools', 'must', 'noPrice', 'sources'].map((k) => [k, rows.filter((r) => !r.ok[k]).length])) };
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify({ summary, rows }, null, 1));
console.log(`\n${passed} of ${rows.length} passed · ${summary.seconds} s · mean ${summary.meanSeconds} s and ${summary.meanSteps} steps a question · ${summary.inTokens} tokens read, ${summary.outTokens} written · ≈ $${summary.costUsd} at list price\nfigures: ${OUT}`);
process.exit(code || (passed === rows.length ? 0 : 1));
