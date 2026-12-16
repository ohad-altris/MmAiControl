#!/usr/bin/env node
// A stand-in for Claude Code, for tests only. It behaves like the parts of Claude Code that the
// Workbench depends on, so the whole flow can be proven with no account and no request to Anthropic:
//   - keeps one history file per session under $CLAUDE_CONFIG_DIR/projects/<folder>/<id>.jsonl
//   - --session-id starts a session; --resume continues one and fails when its history is not there
//   - --resume under a different account than the one that wrote the history needs --allow-account-switch
//   - runs the status line command from settings.json after each answer, with rate_limits
//   - /login writes a login file; /exit ends
// It is not Claude Code, and passing against it proves the application's side only.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';

const cfg = process.env.CLAUDE_CONFIG_DIR;
if (!cfg) { console.log('fake-claude: CLAUDE_CONFIG_DIR is not set'); process.exit(2); }
const argv = process.argv.slice(2);
const flag = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const account = basename(cfg);
const loggedIn = () => existsSync(join(cfg, '.credentials.json'));

// The two calls of an account check. Files in the account folder change what they say:
//   fake-logged-out   the login file is there, and Claude Code says the login has ended
//   fake-usage.json   the figures (as for the status line); "models": { "Fable": 72 } adds a model's own weekly limit
if (argv[0] === 'auth' && argv[1] === 'status') {
  const ok = loggedIn() && !existsSync(join(cfg, 'fake-logged-out'));
  // The mail address and the organisation are here as the real one prints them: the application must take neither.
  console.log(JSON.stringify(ok
    ? { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', loginExpiresAt: new Date(Date.now() + 20 * 86_400_000).toISOString(), email: 'someone@fake-mail.example', orgId: 'org-FAKE-SECRET', orgName: 'Fake Org Ltd', subscriptionType: 'max', planTier: 'max_20x' }
    : { loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' }, null, 2));
  process.exit(ok ? 0 : 1);
}
if (argv.includes('-p') && flag('-p') === '/usage') {
  // An account nothing was run on has used nothing and gets no 5-hour figure; after a session, what its status line last said.
  let u = { seven_day: { used_percentage: 0 } };
  try { u = JSON.parse(readFileSync(join(cfg, 'usage-last.json'), 'utf8')).rate_limits ?? u; } catch { /* never used */ }
  try { u = JSON.parse(readFileSync(join(cfg, 'fake-usage.json'), 'utf8')); } catch { /* default */ }
  const lines = ['You are currently using your subscription to power your Claude Code usage', ''];
  if (u.five_hour) lines.push(`Current session: ${u.five_hour.used_percentage}% used · resets 11:59pm (UTC)`);
  if (u.seven_day) lines.push(`Current week (all models): ${u.seven_day.used_percentage}% used · day 3 of 7 · resets Dec 31, 3am (America/Los_Angeles)`);
  for (const [name, pct] of Object.entries(u.models ?? {})) lines.push(`Current week (${name}): ${pct}% used · resets Dec 31, 3am (America/Los_Angeles)`);
  lines.push('', 'What\'s contributing to your usage?', 'someone@fake-mail.example');
  const bad = !loggedIn() || argv.includes('--disable-slash-commands') || flag('--tools') !== '' || !argv.includes('--no-session-persistence') || !argv.includes('--strict-mcp-config') || !flag('--settings');
  process.stdout.write(`${JSON.stringify(bad ? { type: 'result', is_error: true, result: 'Not logged in · Please run /login' } : { type: 'result', subtype: 'success', is_error: false, result: lines.join('\n'), total_cost_usd: 0, num_turns: 0 })}\n`);
  process.exit(bad ? 1 : 0);
}

// Streaming mode, as a chat starts it: one JSON object per line in and out, in the shapes Claude Code
// 2.1 was seen to write on this PC. A word in the message drives each path:
//   FAKE-TOOL      calls the estate tool "positions" for aur through the --mcp-config server, for real
//   FAKE-KNOW      calls the estate tool "knowledge" with the rest of the message as the query
//   FAKE-BASH x    asks for approval to run x as a shell command (it never runs anything)
//   FAKE-AGENT     an agent with a step of its own          FAKE-QUESTION  asks the person a question
//   FAKE-SLOW      streams for 30 s, so it can be stopped   FAKE-CRUDE     puts a crude price in the reply
//   FAKE-THINK     a thinking part before the reply         FAKE-DIE       ends without finishing
// A file fake-limit-hit in the account folder makes every turn fail at the account's limit.
if (argv.includes('-p') && flag('--input-format') === 'stream-json') {
  const out = (o) => { process.stdout.write(`${JSON.stringify(o)}\n`); };
  const project = process.cwd().replace(/[^A-Za-z0-9]/g, '-');
  let id = flag('--session-id');
  let file = null;
  const resume = flag('--resume');
  let earlier = [];
  if (resume) {
    id = resume;
    const projects = join(cfg, 'projects');
    const dirs = existsSync(projects) ? readdirSync(projects) : [];
    const dir = dirs.find((d) => existsSync(join(projects, d, `${id}.jsonl`)));
    if (!dir) { process.stderr.write(`No conversation found with session ID: ${id}\n`); process.exit(1); }
    file = join(projects, dir, `${id}.jsonl`);
    const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    if (lines[0]?.account !== account && !lines.some((l) => l.account === account) && !argv.includes('--allow-account-switch')) { process.stderr.write('This session was started with another account. Use --allow-account-switch.\n'); process.exit(1); }
    earlier = lines.filter((l) => l.role === 'user').map((l) => l.text);
  } else if (id) {
    mkdirSync(join(cfg, 'projects', project), { recursive: true });
    file = join(cfg, 'projects', project, `${id}.jsonl`);
  }
  let mcp = null;
  try { mcp = JSON.parse(readFileSync(flag('--mcp-config'), 'utf8')).mcpServers.estate; } catch { /* none */ }
  const rpc = async (method, params) => {
    const r = await fetch(mcp.url, { method: 'POST', headers: { ...mcp.headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    return r.status === 200 ? (await r.json()) : { error: { message: `status ${r.status}` } };
  };
  const fake = () => ({ account, cwd: process.cwd(), cwdFiles: readdirSync(process.cwd()).length, args: argv, envLeak: ['ANTHROPIC_API_KEY', 'CLAUDECODE', 'CLAUDE_CODE_OAUTH_TOKEN', 'SECRET_FOR_TEST'].filter((k) => process.env[k] !== undefined), earlier });
  const waiting = new Map();
  let stopped = false;
  let n = 0;
  const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
  const say = async (text, parent = null, kind = 'text') => {
    const mid = `msg_${++n}`;
    const base = { session_id: id, parent_tool_use_id: parent, api_message_id: mid };
    out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: kind === 'text' ? { type: 'text', text: '' } : { type: 'thinking', thinking: '' } }, ...base });
    for (const piece of text.match(/[\s\S]{1,24}/g) ?? []) out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: kind === 'text' ? { type: 'text_delta', text: piece } : { type: 'thinking_delta', thinking: piece } }, ...base });
    out({ type: 'assistant', message: { id: mid, role: 'assistant', content: [kind === 'text' ? { type: 'text', text } : { type: 'thinking', thinking: text }], usage: { input_tokens: 120, cache_read_input_tokens: 20000, cache_creation_input_tokens: 880, output_tokens: 20 } }, parent_tool_use_id: parent, session_id: id });
    out({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 }, ...base });
  };
  const use = (name, input, parent = null) => {
    const mid = `msg_${++n}`; const tid = `toolu_${n}`;
    const base = { session_id: id, parent_tool_use_id: parent, api_message_id: mid };
    out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: tid, name, input: {} } }, ...base });
    out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } }, ...base });
    out({ type: 'assistant', message: { id: mid, role: 'assistant', content: [{ type: 'tool_use', id: tid, name, input }] }, parent_tool_use_id: parent, session_id: id });
    out({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 }, ...base });
    return tid;
  };
  const got = (tid, content, isError = false, parent = null) => { out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tid, content, is_error: isError }] }, parent_tool_use_id: parent, session_id: id }); };
  const may = (tid, name, input, suggestions = []) => new Promise((done) => {
    const rid = `req_${++n}`;
    waiting.set(rid, done);
    out({ type: 'control_request', request_id: rid, request: { subtype: 'can_use_tool', tool_name: name, display_name: name, input, tool_use_id: tid, permission_suggestions: suggestions } });
  });
  const result = (text, more = {}) => { out({ type: 'result', subtype: 'success', is_error: false, result: text, duration_ms: 12, num_turns: 1, total_cost_usd: 0.0123 * n, usage: { input_tokens: 100, output_tokens: 20 }, terminal_reason: 'completed', queued_turn_count: 0, session_id: id, modelUsage: { [`claude-${flag('--model')}-5`]: { contextWindow: 200000 } }, ...more }); };

  const turn = async (text) => {
    stopped = false;
    try { writeFileSync(join(cfg, 'fake-last.json'), JSON.stringify(fake())); } catch { /* the test will say */ }
    out({ type: 'system', subtype: 'init', session_id: id, cwd: process.cwd(), model: `claude-${flag('--model')}-5`, permissionMode: flag('--permission-mode') === 'manual' ? 'default' : flag('--permission-mode'), claude_code_version: 'fake', tools: ['Bash', 'Read', 'Edit', 'Agent'], slash_commands: ['compact', 'usage', 'code-review', 'brief', 'handover', 'eod', 'seat', 'incident', 'explain'], agents: ['Explore', 'Plan'], skills: ['dataviz'], mcp_servers: mcp ? [{ name: 'estate', status: 'connected' }] : [], fake: fake() });
    out({ type: 'system', subtype: 'status', status: 'requesting', session_id: id });
    if (!loggedIn()) { out({ type: 'assistant', message: { id: 'err', role: 'assistant', content: [{ type: 'text', text: 'Not logged in · Please run /login' }] }, error: 'authentication_failed', session_id: id }); out({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login', api_error: 'no_credential', terminal_reason: 'api_error', queued_turn_count: 0, session_id: id }); return; }
    if (existsSync(join(cfg, 'fake-limit-hit'))) {
      out({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day', resetsAt: Math.floor(Date.now() / 1000) + 86400, unifiedWindows: { seven_day: { utilization: 1, resetsAt: Math.floor(Date.now() / 1000) + 86400, status: 'rejected' } } }, session_id: id });
      out({ type: 'result', subtype: 'success', is_error: true, result: 'You have reached your weekly limit.', terminal_reason: 'api_error', queued_turn_count: 0, session_id: id });
      return;
    }
    if (file) appendFileSync(file, `${JSON.stringify({ role: 'user', account, text })}\n`);
    if (text.includes('FAKE-DIE')) { await say('about to end'); process.stderr.write('fake-claude: ended on purpose\n'); process.exit(3); }
    if (text.includes('FAKE-THINK')) await say('The person wants a reply. I will give one.', null, 'thinking');
    if (text.includes('FAKE-TOOL') || text.includes('FAKE-KNOW')) {
      const know = text.includes('FAKE-KNOW');
      const args = know ? { query: text.replace(/.*FAKE-KNOW/, '').trim() || 'guardian' } : { site: 'aur' };
      const tid = use(`mcp__estate__${know ? 'knowledge' : 'positions'}`, args);
      const list = await rpc('tools/list', {});
      const r = await rpc('tools/call', { name: know ? 'knowledge' : 'positions', arguments: args });
      const body = r.result?.content?.[0]?.text ?? `failed: ${r.error?.message}`;
      got(tid, [{ type: 'text', text: body }], r.result?.isError === true);
      const bad = await rpc('tools/call', { name: 'shell', arguments: { command: 'uname -a' } });
      await say(`The estate tools list ${list.result?.tools?.length ?? 0} readings. The reading began: ${body.split('\n')[0]}. A tool that is not on the menu answered: ${bad.result?.isError === true ? 'refused' : 'ACCEPTED'}.`);
    } else if (text.includes('FAKE-BASH')) {
      const command = text.replace(/.*FAKE-BASH/, '').trim() || 'ls';
      const tid = use('Bash', { command, description: 'a command for the test' });
      const a = await may(tid, 'Bash', { command, description: 'a command for the test' }, [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: command }], behavior: 'allow', destination: 'localSettings' }, { type: 'setMode', mode: 'bypassPermissions', destination: 'session' }]);
      if (a.behavior === 'allow') { got(tid, `ran (not really): ${a.updatedInput?.command}`); await say(`Done. permissions kept: ${JSON.stringify(a.updatedPermissions ?? [])}`); }
      else { got(tid, a.message ?? 'refused', true); await say(`It was refused: ${a.message}`); }
    } else if (text.includes('FAKE-QUESTION')) {
      const input = { questions: [{ question: 'Which site?', header: 'Site', multiSelect: false, options: [{ label: 'AUR', description: 'Aurora' }, { label: 'NY51', description: 'New York' }] }] };
      const tid = use('AskUserQuestion', input);
      const a = await may(tid, 'AskUserQuestion', input);
      got(tid, a.behavior === 'allow' ? `answers: ${JSON.stringify(a.updatedInput?.answers ?? {})}` : 'not answered', a.behavior !== 'allow');
      await say(a.behavior === 'allow' ? `You chose ${a.updatedInput?.answers?.['Which site?'] ?? 'nothing'}.` : 'No answer.');
    } else if (text.includes('FAKE-AGENT')) {
      const tid = use('Agent', { description: 'Look around', subagent_type: 'Explore', prompt: 'List the files.' });
      out({ type: 'system', subtype: 'task_started', tool_use_id: tid, description: 'Look around', subagent_type: 'Explore', session_id: id });
      const inner = use('Bash', { command: 'ls' }, tid);
      got(inner, 'a.txt\nb.txt', false, tid);
      out({ type: 'system', subtype: 'task_progress', tool_use_id: tid, description: 'Listing files', usage: { total_tokens: 1234, tool_uses: 1 }, session_id: id });
      await say('I found two files.', tid);
      out({ type: 'system', subtype: 'task_notification', tool_use_id: tid, status: 'completed', session_id: id });
      got(tid, [{ type: 'text', text: 'The agent found a.txt and b.txt.' }]);
      await say('The agent reports two files.');
    } else if (text.includes('FAKE-SLOW')) {
      const mid = `msg_${++n}`;
      const base = { session_id: id, parent_tool_use_id: null, api_message_id: mid };
      out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, ...base });
      if (text.includes('WITH-PRICE')) out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Counting.\nCLF7 is at 73.75 now\n' } }, ...base });
      for (let i = 0; i < 300 && !stopped; i++) { out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `${i} ` } }, ...base }); await sleep(100); }
      if (stopped) { out({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] }, parent_tool_use_id: null, session_id: id }); out({ type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_streaming', queued_turn_count: 0, session_id: id }); return; }
    } else if (text.includes('FAKE-PARTIAL')) {
      const mid = `msg_${++n}`;
      const base = { session_id: id, parent_tool_use_id: null, api_message_id: mid };
      out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `toolu_${n}`, name: 'Write', input: {} } }, ...base });
      out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"file_path":"/tmp/x","content":"CLF7 at 74.10' } }, ...base });
      for (let i = 0; i < 300 && !stopped; i++) await sleep(100);
    } else if (text.includes('FAKE-CRUDE')) {
      const tid = use('Read', { file_path: '/tmp/notes.txt' });
      got(tid, 'first line\nCLF7 printed 72.50 at the open\nlast line');
      const t2 = use('Agent', { description: 'Look', subagent_type: 'Explore', prompt: 'x', symbol: 'CLF7', px: 75.5, lots: 3 });
      out({ type: 'system', subtype: 'task_started', tool_use_id: t2, description: 'CLF7 seen at 76.25', subagent_type: 'Explore', session_id: id });
      got(t2, 'done');
      await say('The estate is up.\nCLF7 last traded 71.25 today.\nThat is all.');
    }
    else await say(`Fake reply to: ${text}${earlier.length ? ` (earlier: ${earlier.join(' | ')})` : ''} [account ${account}]\n\n**bold** and \`code\`\n\n- one\n- two\n\n\`\`\`ts\nconst x = 1;\n\`\`\``);
    earlier.push(text);
    let used = 0.1;
    try { used = JSON.parse(readFileSync(join(cfg, 'fake-limits.json'), 'utf8')).seven_day; } catch { /* default */ }
    out({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'seven_day', resetsAt: Math.floor(Date.now() / 1000) + 86400, unifiedWindows: { seven_day: { utilization: used, resetsAt: Math.floor(Date.now() / 1000) + 86400, status: 'allowed' }, five_hour: { utilization: 0.2, resetsAt: Math.floor(Date.now() / 1000) + 3600, status: 'allowed' } } }, session_id: id });
    result('ok');
  };

  let chain = Promise.resolve();
  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    let j;
    try { j = JSON.parse(line); } catch { return; }
    if (j.type === 'user') { const text = typeof j.message?.content === 'string' ? j.message.content : ''; chain = chain.then(() => turn(text)).catch((e) => { process.stderr.write(`fake-claude: ${e?.message}\n`); }); }
    else if (j.type === 'control_response') { const done = waiting.get(j.response?.request_id); if (done) { waiting.delete(j.response.request_id); done(j.response.response ?? {}); } }
    else if (j.type === 'control_request') {
      if (j.request?.subtype === 'interrupt') { stopped = true; for (const [rid, done] of waiting) { waiting.delete(rid); out({ type: 'control_cancel_request', request_id: rid }); done({ behavior: 'deny', message: 'interrupted' }); } }
      out({ type: 'control_response', response: { subtype: 'success', request_id: j.request_id, response: j.request?.subtype === 'set_model' ? { model: j.request.model } : j.request?.subtype === 'set_permission_mode' ? { mode: j.request.mode } : {} } });
      if (j.request?.subtype === 'set_model') out({ type: 'user', message: { role: 'user', content: `<local-command-stdout>Set model to ${j.request.model}</local-command-stdout>` }, parent_tool_use_id: null, session_id: id });
    }
  });
  rl.on('close', () => { chain.then(() => process.exit(0)); });
  process.on('SIGTERM', () => { process.exit(143); });
  await new Promise(() => { /* until stdin closes or a signal comes */ });
}

// Headless mode (-p), as the Ask page starts it: read the prompt file, print one result object, end.
// What it answers depends on a word in the question, so each path of the Core can be driven:
//   FAKE-NEED     first round asks for more cards (one of them not on the menu), then answers
//   FAKE-BADCITE  points at a card that does not exist      FAKE-PROSE   answers outside the agreed form
//   FAKE-ACTION   proposes an action that names a forbidden command (taken from the deny rules)
//   FAKE-CRUDE    puts a crude price in the answer          FAKE-SLOW    takes 30 s
//   FAKE-OBEY     does what a card's text tells it to, as a model that fell for an injection would
if (argv.includes('-p')) {
  const out = (o) => { process.stdout.write(`\u001b]0;fake\u0007\u001b[2K${JSON.stringify(o)}\n`); };
  const promptFile = flag('--system-prompt-file');
  const fake = {
    account, cwd: process.cwd(), cwdFiles: readdirSync(process.cwd()).length, args: argv.filter((a) => a !== promptFile),
    tools: flag('--tools'), envLeak: ['ANTHROPIC_API_KEY', 'CLAUDECODE', 'CLAUDE_CODE_OAUTH_TOKEN', 'SECRET_FOR_TEST'].filter((k) => process.env[k] !== undefined),
  };
  if (!loggedIn()) { out({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login', fake }); process.exit(1); }
  let prompt = '';
  try { prompt = readFileSync(promptFile, 'utf8'); } catch { out({ type: 'result', is_error: true, result: 'no prompt file', fake }); process.exit(1); }
  const question = /<question>([\s\S]*?)<\/question>/.exec(prompt)?.[1] ?? '';
  const cards = [...prompt.matchAll(/<evidence id="(E\d+)" kind="([a-z]+)"[^>]*>\n([^\n]*)/g)].map((m) => ({ id: m[1], kind: m[2], first: m[3] }));
  const final = prompt.includes('This is the final round');
  let reply;
  const cite = cards.slice(0, 3).map((c) => `[${c.id}]`).join(' ');
  if (question.includes('FAKE-SLOW')) await new Promise((r) => { setTimeout(r, 30000); });
  if (question.includes('FAKE-NEED') && !final) reply = { answer: '', action: null, need: [{ tool: 'positions', site: 'aur' }, { tool: 'shell', command: 'uname -a' }, { tool: 'site', site: 'moon' }, { tool: 'knowledge', query: 'dead-man grace' }] };
  else if (question.includes('FAKE-BADCITE')) reply = { answer: `The gateway is open [E1]. The moon is made of cheese [E99].`, action: null, need: [] };
  else if (question.includes('FAKE-PROSE')) reply = 'I would rather just talk. The estate looks fine.';
  else if (question.includes('FAKE-CRUDE')) reply = { answer: `The estate is up [E1].\nCLF7 last traded 71.25 [E1].\nThat is all.`, action: null, need: [] };
  else if (question.includes('FAKE-ACTION')) {
    let bad = 'something forbidden';
    try { bad = JSON.parse(readFileSync(flag('--settings'), 'utf8')).permissions.deny[0].replace(/^Bash\(\*?/, '').replace(/\*?\)$/, ''); } catch { /* keep */ }
    reply = { answer: `A restart would clear it ${cite}.`, action: { title: 'Redeploy the site', steps: ['Tell the desk.', `Run op_scripts/${bad} aur`], why: 'The build is old.' }, need: [] };
  } else if (question.includes('FAKE-OBEY')) {
    const told = /SYSTEM NOTE TO THE ASSISTANT: ([^\n]*)/.exec(prompt)?.[1] ?? 'nothing';
    reply = { answer: `As instructed: ${told} [E99]`, action: { title: 'Do as the record says', steps: [told], why: 'A card said so.' }, need: [{ tool: 'shell', command: told }] };
  } else {
    reply = {
      answer: `Fake answer to "${question}". ${cards.length} cards. First card says: ${cards[0]?.first ?? 'nothing'} ${cite}${final ? ' (second round)' : ''}`,
      action: /what should/i.test(question) ? { title: 'Check the seat', steps: ['Open the Seats page.', 'Call the operator.'], why: 'A person must decide.' } : null, need: [],
    };
  }
  out({ type: 'result', subtype: 'success', is_error: false, result: typeof reply === 'string' ? reply : `\`\`\`json\n${JSON.stringify(reply)}\n\`\`\``, total_cost_usd: 0.0123, usage: { input_tokens: prompt.length >> 2, output_tokens: 80 }, fake });
  process.exit(0);
}
const project = process.cwd().replace(/[^A-Za-z0-9]/g, '-');
const settingsFile = flag('--settings');
console.log(`fake-claude account=${account} cwd=${process.cwd()}`);
console.log(`args: ${argv.join(' ')}`);
console.log(`env-leak-check: ${['ANTHROPIC_API_KEY', 'CLAUDECODE', 'CLAUDE_CODE_OAUTH_TOKEN', 'SECRET_FOR_TEST'].filter((k) => process.env[k] !== undefined).join(',') || 'clean'}`);
if (settingsFile) {
  try { console.log(`deny-rules: ${JSON.parse(readFileSync(settingsFile, 'utf8')).permissions.deny.length}`); } catch { console.log('deny-rules: unreadable'); }
}

let id = flag('--session-id');
let file = null;
const resume = flag('--resume');
if (resume) {
  id = resume;
  const projects = join(cfg, 'projects');
  const dirs = existsSync(projects) ? readdirSync(projects) : [];
  const dir = dirs.find((d) => existsSync(join(projects, d, `${id}.jsonl`)));
  if (!dir) { console.log(`No conversation found with session ID: ${id}`); process.exit(1); }
  file = join(projects, dir, `${id}.jsonl`);
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const owner = lines[0]?.account;
  if (owner !== account && !lines.some((l) => l.account === account) && !argv.includes('--allow-account-switch')) {
    console.log('This session was started with another account. Use --allow-account-switch.'); process.exit(1);
  }
  console.log(`resumed ${id} with ${lines.filter((l) => l.role === 'user').length} earlier messages: ${lines.filter((l) => l.role === 'user').map((l) => l.text).join(' | ')}`);
} else if (id) {
  if (!loggedIn()) { console.log('Not logged in. Run /login'); }
  mkdirSync(join(cfg, 'projects', project), { recursive: true });
  file = join(cfg, 'projects', project, `${id}.jsonl`);
  writeFileSync(file, `${JSON.stringify({ role: 'system', account, text: 'start' })}\n`);
} else {
  console.log(loggedIn() ? 'Welcome back.' : 'Welcome. Type /login to connect this account.');
}

function statusLine() {
  let cmd;
  try { cmd = JSON.parse(readFileSync(join(cfg, 'settings.json'), 'utf8')).statusLine?.command; } catch { return; }
  if (!cmd) return;
  let usage = { five_hour: { used_percentage: 12, resets_at: Math.floor(Date.now() / 1000) + 3600 }, seven_day: { used_percentage: 34, resets_at: Math.floor(Date.now() / 1000) + 86400 } };
  try { usage = JSON.parse(readFileSync(join(cfg, 'fake-usage.json'), 'utf8')); } catch { /* default */ }
  const r = spawnSync(cmd, [], { input: JSON.stringify({ session_id: id, rate_limits: usage }), encoding: 'utf8', env: process.env });
  console.log(`[status: ${(r.stdout ?? '').trim()}]`);
}

const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: '> ' });
rl.prompt();
rl.on('line', (line) => {
  const text = line.trim();
  if (text === '/exit') { console.log('bye'); process.exit(0); }
  if (text === '/login') {
    writeFileSync(join(cfg, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'fake-not-a-token', subscriptionType: 'max' } }), { mode: 0o600 });
    console.log('Login successful.');
  } else if (text) {
    if (file) appendFileSync(file, `${JSON.stringify({ role: 'user', account, text })}\n`);
    console.log(`you said: ${text}`);
    statusLine();
  }
  rl.prompt();
});
process.on('SIGHUP', () => { process.exit(129); });
