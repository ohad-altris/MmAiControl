/**
 * Architecture fence: scans the application's own source so that a later change cannot quietly add
 * a second way to reach the estate. If one of these fails, the change belongs in the Guard instead.
 *
 * It is a tripwire for honest mistakes. It reads text, so code written to dodge it would pass; what
 * actually stops a bad request is the Guard and the transport, which the other tests attack.
 * It scans core/src only: tools/ never run inside the application.
 *
 * Since iteration 1 the application also serves its own interface on this PC's loopback. That code
 * lives in core/src/local/. It may listen (one server file) and start Claude Code (one pseudo-terminal
 * file) and ask Windows about ports (one file). It may not reach the estate: it gets estate data
 * only from the live estate (core/src/collect/live.ts), whose every read goes through the Guard.
 *
 * Since iteration 2 collectors read the estate at fixed rates and a local database keeps history.
 * The collectors own no way out: they call the Guard and the named box reads. The database is one
 * file, and it is the only user of SQLite.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, posix, relative } from 'node:path';
import { test } from 'node:test';
import { FORBIDDEN_REMOTE_PORTS, SERVICES } from '../src/sites.js';

const SRC = join(process.cwd(), 'core', 'src');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : [];
  });
}

/** The whole file, comments included: stripping them could hide code. Comments must not trip a rule. */
function code(file: string): string {
  return readFileSync(file, 'utf8');
}

const all = files(SRC).map((f) => ({ rel: relative(SRC, f).replaceAll('\\', '/'), text: code(f) }));
const only = (pattern: RegExp, allowed: readonly string[], what: string): void => {
  for (const f of all) {
    if (pattern.test(f.text)) assert.ok(allowed.includes(f.rel), `${what} is used in ${f.rel}; allowed only in ${allowed.join(', ') || 'no file'}`);
  }
};

test('there is source to scan', () => {
  assert.ok(all.length >= 9);
  assert.ok(all.some((f) => f.rel === 'guard/transport.ts'));
});

test('HTTP leaves the application only through the Guard transport', () => {
  only(/\bfetch\b\s*[(\]'"`]|=\s*fetch\b/, ['guard/transport.ts'], 'fetch');
  only(/['"](node:)?(https|http2|tls|dgram|undici)['"]/, [], 'a network module');
  // node:http is the interface server and nothing else: it may create a server, never a request.
  only(/['"](node:)?http['"]/, ['local/server.ts', 'local/chat.ts'], 'node:http');
  // The chat host names the word once, as the kind of the estate tools it tells Claude Code about: the Core's own loopback address, by its port.
  const chatHost = all.find((f) => f.rel === 'local/chat.ts')?.text ?? '';
  assert.equal(chatHost.match(/['"](node:)?http['"]/g)?.length, 1);
  assert.ok(chatHost.includes("{ mcpServers: { estate: { type: 'http', url: `http://127.0.0.1:${this.o.port}/mcp`, headers: { Authorization: `Bearer ${token}` }, alwaysLoad: true } } }"), 'the estate tools of a chat are no longer the Core\'s own loopback address');
  assert.equal(chatHost.match(/https?:\/\//g)?.length, 1, 'the chat host names another address');
  // node:net is the port check of the links, and since iteration 4 the database client: one socket, to
  // 127.0.0.1, on a database lane, and nothing else in the file dials.
  only(/['"](node:)?net['"]/, ['link/manager.ts', 'guard/pgwire.ts'], 'node:net');
  const wire = all.find((f) => f.rel === 'guard/pgwire.ts')?.text ?? '';
  assert.ok(/^import \{ Socket \} from 'node:net';$/m.test(wire), 'the database client imports more than a socket');
  assert.deepEqual([...wire.matchAll(/\.connect\(([^\n]{0,48})/g)].map((m) => m[1]), ["{ host: '127.0.0.1', port: this.target.port }, ("], 'the database client dials somewhere else');
  assert.ok(/const DB_LANES = new Set\(SITES\.map\(\(s\) => lanePort\(s, 'postgres'\)\)\);/.test(wire) && /if \(!DB_LANES\.has\(target\.port\)\) throw/.test(wire), 'the database client no longer checks its port against the database lanes');
  assert.ok(!/createConnection|createServer|\.listen\(|node:tls|node:dgram/.test(wire), 'the database client opens something else');
  // The client is made in one place, the database reader of the Guard, which is made in the live estate and the collect command.
  only(/new\s+PgSession\b/, ['guard/dbread.ts'], 'the database client');
  only(/new\s+PgDbRunner\b/, ['collect/live.ts'], 'the database runner');
  only(/\bXMLHttpRequest\b|\baxios\b|\bgot\(/, [], 'another HTTP client');
});

test('the interface server only serves, and only on this PC\'s loopback', () => {
  const server = all.find((f) => f.rel === 'local/server.ts');
  assert.ok(server, 'local/server.ts is missing');
  // Every import of node:http in the file, in either quote style, counts.
  const imports = [...server.text.matchAll(/import\s*(?:type\s*)?(?:\*\s*as\s+\w+|\w+\s*,?\s*)?(?:\{([^}]*)\})?\s*from\s*['"](?:node:)?http['"]/g)];
  assert.equal(imports.length, 1, 'node:http is imported more than once');
  assert.ok(!/import\s*\(|require\s*\(/.test(server.text), 'the server file loads a module at run time');
  const names = (imports[0]?.[1] ?? '').split(',').map((n) => n.replace(/\btype\b/, '').trim()).filter(Boolean).sort();
  assert.deepEqual(names, ['IncomingMessage', 'Server', 'ServerResponse', 'createServer'], 'node:http is imported for more than serving');
  assert.ok(!/\bhttp\.\w+|\bglobalAgent\b|new\s+(ClientRequest|Agent)\b/.test(server.text), 'the server file makes a request');
  // Every listen() in the source names 127.0.0.1.
  for (const f of all) {
    for (const m of f.text.matchAll(/\.listen\(([^)]*)\)/g)) assert.ok(/host:\s*'127\.0\.0\.1'/.test(m[1] ?? '') || /,\s*'127\.0\.0\.1'/.test(m[1] ?? ''), `${f.rel} listens without naming 127.0.0.1`);
  }
  only(/\.listen\(/, ['local/server.ts'], 'a listener');
});

test('the interface code reaches the estate only through the live estate', () => {
  const allowedOutside = ['../collect/live.js', '../sites.js', '../ask/engine.js', '../store/knowledge.js', '../watch/watcher.js', '../watch/rules.js'];
  const inside = ['collect/live.js', 'sites.js', 'ask/engine.js', 'store/knowledge.js', 'watch/watcher.js', 'watch/rules.js'];
  assert.deepEqual(allowedOutside.map((p) => posix.normalize(posix.join('local', p))), inside);
  for (const f of all.filter((x) => x.rel.startsWith('local/'))) {
    // Every relative import, however it is spelled, is followed to the file it names.
    for (const m of f.text.matchAll(/(?:from|import)\s*\(?\s*['"](\.[^'"]*)['"]/g)) {
      const target = posix.normalize(posix.join(posix.dirname(f.rel), m[1] as string));
      assert.ok(target.startsWith('local/') || inside.includes(target), `${f.rel} imports ${m[1]}`);
    }
    assert.ok(!/\b(LiveTransport|SshBoxRunner|LinkManager|BoxReader|ReplayTransport)\b/.test(f.text), `${f.rel} names a way to reach a box`);
  }
  // And the estate side never depends on the interface code.
  for (const f of all.filter((x) => !x.rel.startsWith('local/') && !x.rel.startsWith('cli/'))) {
    assert.ok(!/from\s+['"][^'"]*\/local\//.test(f.text), `${f.rel} imports interface code`);
  }
});

test('the collectors and the database have no way out of their own', () => {
  const inner = all.filter((x) => x.rel.startsWith('collect/') || x.rel.startsWith('store/'));
  assert.ok(inner.length >= 4, 'collect/ and store/ are missing');
  for (const f of inner) {
    // Node modules: files and paths for collect/, files and SQLite for the store. Nothing that talks.
    const allowed = f.rel === 'store/db.ts' ? ['node:fs', 'node:sqlite'] : f.rel === 'store/knowledge.ts' ? ['node:fs', 'node:path', 'node:sqlite'] : f.rel === 'store/references.ts' ? ['node:fs', 'node:path'] : f.rel === 'collect/live.ts' ? ['node:fs', 'node:path'] : [];
    for (const m of f.text.matchAll(/from\s+['"]([^.'"][^'"]*)['"]/g)) assert.ok(allowed.includes(m[1] as string), `${f.rel} imports ${m[1]}`);
    assert.ok(!/\brequire\s*\(|process\.binding|globalThis\s*\[/.test(f.text), `${f.rel} loads something at run time`);
  }
  // The scheduler and the readers see the Guard and the box reader, never the transport or a link.
  for (const rel of ['collect/collector.ts', 'collect/model.ts']) {
    const f = all.find((x) => x.rel === rel);
    assert.ok(f, `${rel} is missing`);
    assert.ok(!/LiveTransport|SshBoxRunner|LinkManager|link\/manager/.test(f.text), `${rel} holds a way to reach a box`);
    for (const m of f.text.matchAll(/import\s+\{([^}]*)\}\s+from\s+['"]\.\.\/guard\/transport\.js['"]/g)) assert.equal((m[1] ?? '').trim(), 'TransportError', `${rel} imports more than the error type from the transport`);
  }
  // The live transport and the ssh runner are built in exactly two places: the status run and the live estate.
  only(/new\s+LiveTransport\b/, ['estate-run.ts', 'collect/live.ts', 'cli/collect.ts'], 'the live transport');
  only(/new\s+SshBoxRunner\b/, ['estate-run.ts', 'collect/live.ts', 'cli/collect.ts'], 'the ssh runner');
  only(/new\s+LinkManager\b/, ['estate-run.ts', 'collect/live.ts', 'cli/collect.ts'], 'the link manager');
  // The live estate builds the transport and the ssh runner only to hand them to the Guard and the
  // box reader. It never calls them: every line that names one is one of these.
  const handOver = [
    /^\s*readonly (transport|runner)\?: /, /^\s*let transport = o\.transport; let runner = o\.runner;$/, /^\s*transport \?\?= new (ReplayTransport|LiveTransport)\(/,
    /^\s*runner \?\?= new (ReplayBoxRunner|SshBoxRunner)\(/, /^\s*this\.guard = new Guard\(\{ transport, log: this\.store, now: this\.now, credentials: creds \}\);$/, /^\s*this\.box = new BoxReader\(runner, this\.store, this\.now\);$/,
    /^\s*(\/\*\*|\*|\/\/) /, /^import /,
  ];
  const liveFile = all.find((x) => x.rel === 'collect/live.ts');
  assert.ok(liveFile, 'collect/live.ts is missing');
  for (const line of liveFile.text.split('\n')) {
    if (/\b(transport|runner|Transport|BoxRunner)\b/.test(line)) assert.ok(handOver.some((re) => re.test(line)), `collect/live.ts uses the transport or the runner itself: ${line.trim().slice(0, 100)}`);
  }
  // In collect/ a box is asked in one file only, the scheduler, and only through the Guard and the box reader.
  for (const f of inner.filter((x) => x.rel.startsWith('collect/'))) {
    const asks = [...f.text.matchAll(/\.\s*(get|read|run)\s*\(/g)].length;
    const known = f.rel === 'collect/collector.ts' ? [...f.text.matchAll(/this\.o\.guard\.get\(|this\.o\.box\.read\(|this\.o\.db\.read\(|this\.run\(s, sl\)/g)].length
      : [...f.text.matchAll(/(?:\?|\b(?:lastSample|linkRtt|linkFailed|filled|seatOf|snapLast|rebuiltCache|cells|instruments))\.get\(/g)].length; // look-ups in a Map
    assert.equal(asks, known, `${f.rel} calls get, read or run on something this test does not know`);
  }
  // The database runner and the passwords are handed over the same way: made here, given to the Guard and the database reader, never called.
  const handDb = [/^\s*readonly (dbRunner|credentials)\?: /, /^\s*let dbRunner = o\.dbRunner; let creds = o\.credentials;$/, /^\s*dbRunner \?\?= new (ReplayDbRunner\(f, |PgDbRunner\(\);$)/,
    /^\s*creds \?\?= (f\.login \? fixedCredentials\(|new FileCredentials\(\);$)/, /^\s*this\.creds = creds;$/, /^\s*this\.guard = new Guard\(\{ transport, log: this\.store, now: this\.now, credentials: creds \}\);$/,
    /^\s*this\.db = new DbReader\(dbRunner, creds, this\.store, this\.now\);$/, /^\s*private readonly creds: Credentials/, /this\.creds\.problem\(\)/, /^\s*(\/\*\*|\*|\/\/) /, /^import /];
  for (const line of liveFile.text.split('\n')) {
    if (/\b(dbRunner|creds|DbRunner|credentials)\b/.test(line)) assert.ok(handDb.some((re) => re.test(line)), `collect/live.ts uses the database runner or the passwords itself: ${line.trim().slice(0, 100)}`);
  }
  // A password is asked for in two files of the Guard and nowhere else; the live estate asks only whether the file is in order.
  only(/\.password\(\s*\w/, ['guard/guard.ts', 'guard/dbread.ts'], 'a password of the estate');
  only(/\.login\(\s*`/, ['guard/guard.ts'], 'the login call');
  only(/['"]node:sqlite['"]/, ['store/db.ts', 'store/knowledge.ts'], 'SQLite');
  // The database is given values, never a statement: no SQL text is built from a variable outside two fixed table lists.
  const db = all.find((x) => x.rel === 'store/db.ts');
  assert.ok(db, 'store/db.ts is missing');
  const built = [...db.text.matchAll(/\$\{(\w+)[^}]*\}/g)].map((m) => m[1]).filter((n) => !['file', 'MIN_CAP_BYTES'].includes(n as string));
  for (const n of built) assert.ok(['where', 't', 'table', 'col', 'name', 'extra', 'SCHEMA_VERSION', 'INCIDENT_COLS'].includes(n as string), `store/db.ts builds SQL from ${n}`);
  assert.ok(/^const INCIDENT_COLS = '[a-z_, ]+';$/m.test(db.text), 'the columns of an incident are not a fixed list of names');
  assert.ok(!/ATTACH|load_?extension|allowExtension/i.test(db.text), 'the database can load something from outside');
});

test('the Watcher judges what the Core already holds: it reaches nothing and starts nothing', () => {
  // Since iteration 6. The rules are functions over plain facts; the Watcher asks the live estate for
  // the facts, keeps incidents through the store it is handed, and can ask one thing of the AI: the
  // one-shot question with no tool (A1). It has no Guard, no box reader, no socket, no program.
  const files = all.filter((x) => x.rel.startsWith('watch/'));
  assert.deepEqual(files.map((x) => x.rel).sort(), ['watch/rules.ts', 'watch/watcher.ts']);
  const importsOf = (text: string): string[] => {
    const found = [...text.matchAll(/^[ \t]*import\b[^'"]*?['"]([^'"]+)['"]/gm)].map((m) => m[1] as string);
    assert.equal(found.length, text.match(/^[ \t]*import\b/gm)?.length ?? 0, 'an import this test cannot read');
    return [...new Set(found)].sort();
  };
  const rules = files.find((x) => x.rel === 'watch/rules.ts');
  const watcher = files.find((x) => x.rel === 'watch/watcher.ts');
  assert.ok(rules && watcher);
  assert.deepEqual(importsOf(rules.text), ['../sites.js']);
  assert.ok(/^import type \{[^}]*\} from '\.\.\/sites\.js';$/m.test(rules.text), 'the rules import more than types');
  assert.deepEqual(importsOf(watcher.text), ['../ask/engine.js', '../collect/live.js', '../sites.js', '../store/db.js', './rules.js']);
  assert.ok(/^import type \{[^}]*\} from '\.\.\/store\/db\.js';$/m.test(watcher.text), 'the Watcher imports more than types from the database');
  for (const f of files) {
    assert.ok(!/\brequire\s*\(|import\s*\(|process\.|globalThis|\bfetch\s*\(|node:/.test(f.text), `${f.rel} loads or reaches something`);
    assert.ok(!/\b(Guard|BoxReader|DbReader|LiveTransport|LinkManager|SshBoxRunner|spawn|exec)\b/.test(f.text), `${f.rel} names a way to reach a box or start a program`);
  }
  // Of the live estate the Watcher calls the facts and whether the application was looking at a moment: nothing that reads or changes collection.
  const calls = [...new Set([...watcher.text.matchAll(/\blive\.(\w+)\s*\(/g)].map((m) => m[1] as string))].sort();
  for (const c of calls) assert.ok(['watchFacts', 'wasLooking'].includes(c), `the Watcher calls live.${c}()`);
  assert.deepEqual(calls, ['wasLooking', 'watchFacts']);
  // The live estate is never given another name there, so a call cannot hide behind one.
  assert.ok(!/=\s*(this\.)?o\.live\b|=\s*this\.o\s*[;,)]|\{\s*live\b[^}]*\}\s*=/.test(watcher.text), 'the Watcher gives the live estate another name');
  for (const m of watcher.text.matchAll(/\blive\.(\w+)\b(?!\s*\()/g)) assert.ok(['paused', 'source', 'js'].includes(m[1] as string), `the Watcher uses live.${m[1]}`);
  // The rules are pure: no clock of their own, no state between two calls.
  assert.ok(!/Date\.now|new Date\(|Math\.random|setTimeout|setInterval/.test(rules.text), 'a rule has a clock or a timer of its own');
  assert.ok(!/^(let|var) /m.test(rules.text), 'the rules keep state');
});

test('Ask and Knowledge read what the Core already holds, and can start or change nothing', () => {
  // Since iteration 3 the AI answers questions. It is given no tool: the Core gathers the evidence
  // from the views of the live estate and from the index of files on this PC, and the only thing
  // the engine can start is the one headless run it is handed.
  const engine = all.find((x) => x.rel === 'ask/engine.ts');
  const index = all.find((x) => x.rel === 'store/knowledge.ts');
  const host = all.find((x) => x.rel === 'local/sessions.ts');
  assert.ok(engine && index && host, 'ask/engine.ts, store/knowledge.ts or local/sessions.ts is missing');
  // Every import of a file, however it is written: over several lines, with a comment after it, or for its effect alone.
  const imports = (text: string): string[] => {
    const found = [...text.matchAll(/^[ \t]*import\b[^'"]*?['"]([^'"]+)['"]/gm)].map((m) => m[1] as string);
    assert.equal(found.length, text.match(/^[ \t]*import\b/gm)?.length ?? 0, 'an import this test cannot read');
    return found.sort();
  };
  /** The names a file takes from node:fs. */
  const fsNames = (text: string): string[] => {
    const m = /^import \{([^}]*)\} from 'node:fs';$/m.exec(text);
    assert.ok(m, 'node:fs is not imported by name');
    assert.ok(!/\bfs\.\w|from 'node:fs\/|node:fs\/promises/.test(text), 'node:fs is used some other way');
    return (m[1] as string).split(',').map((x) => x.trim().replace(/^type /, '')).filter(Boolean).sort();
  };
  /** Every call of a function, as its opening text up to `width` characters: a call this test does not list fails it. */
  const callsOf = (text: string, name: string, width: number): string[] => [...text.matchAll(new RegExp(`\\b${name}\\(([^\\n]{0,${width}})`, 'g'))].map((m) => m[1] as string);
  const each = (text: string, name: string, forms: readonly string[], what: string): void => {
    for (const c of callsOf(text, name, 90)) assert.ok(forms.some((f) => c.startsWith(f)), `${what} calls ${name}(${c.slice(0, 50)}…, which this test does not know`);
  };
  for (const f of all.filter((x) => x.rel.startsWith('ask/'))) {
    assert.equal(f.rel, 'ask/engine.ts', `${f.rel}: Ask is one file`);
    assert.deepEqual(imports(f.text), ['../collect/live.js', '../guard/redact.js', '../sites.js', '../store/knowledge.js', 'node:crypto', 'node:fs', 'node:path']);
  }
  assert.deepEqual(imports(index.text), ['../guard/redact.js', '../sites.js', 'node:fs', 'node:path', 'node:sqlite']);
  // No other folder appears beside the known ones: a new way in would have to be put where a test looks.
  assert.deepEqual([...new Set(all.map((x) => (x.rel.includes('/') ? x.rel.split('/')[0] : x.rel)))].sort(), ['ask', 'cli', 'collect', 'estate-run.ts', 'estate.ts', 'fixtures', 'guard', 'link', 'local', 'sites.ts', 'store', 'watch']);
  // Collection is paused, resumed and paced from three places: the live estate itself, the page's own call, and the collect command.
  for (const f of all) {
    const n = f.text.match(/\.(?:setPaused|setRates)\s*\(|\[\s*['"`](?:setPaused|setRates)/g)?.length ?? 0;
    const known: Record<string, number> = { 'collect/live.ts': 2, 'local/server.ts': 2, 'cli/collect.ts': 1 };
    assert.equal(n, known[f.rel] ?? 0, `${f.rel} pauses, resumes or paces collection`);
  }
  // The engine sees the live estate as a type, and calls only its views.
  assert.ok(/import type \{ LiveEstate \} from '\.\.\/collect\/live\.js';/.test(engine.text), 'the engine imports more than the type of the live estate');
  // Since the AI enhancement: a view of a past moment (replay, made from the history only), the desk's own activity on one instrument (ribbon), one incident, the builds, and the lookup of a symbol.
  const VIEWS = ['overview', 'siteDetail', 'seats', 'positions', 'pnl', 'fills', 'access', 'settings', 'books', 'hunters', 'rolls', 'volbot', 'reference', 'timeline', 'logins', 'incidents', 'replay', 'ribbon', 'incident', 'builds', 'instrumentOf'];
  const calls = [...engine.text.matchAll(/\blive\.(\w+)\s*\(/g)].map((m) => m[1] as string);
  assert.ok(calls.length >= 8);
  for (const c of calls) assert.ok(VIEWS.includes(c), `the engine calls live.${c}()`);
  for (const m of engine.text.matchAll(/\blive\.(\w+)\b(?!\s*\()/g)) assert.ok(['paused', 'source', 'js'].includes(m[1] as string), `the engine uses live.${m[1]}`);
  // The live estate and the engine's options are never given another name, taken apart, or reached by a string:
  // each use is one of the forms below, so a call that is not a view has nowhere to hide.
  for (const m of engine.text.matchAll(/\bthis\.o\b(.{0,90})/g)) {
    assert.ok(/^\.(?:live\.(?:overview\(\)|paused\b|source\b)|live, this\.o\.knowledge\)|knowledge\)|run\(\{ account: item\.account, promptFile: file, model: item\.model \}\)|account\(\)|promptDir\b|historyFile\b|cautions \?\? \[\]|timeoutMs \?\? |giveUpMs \?\? |perHour \?\? )/.test(m[1] as string), `the engine uses its options in a way this test does not know: this.o${m[1]}`);
  }
  for (const m of engine.text.matchAll(/(?<![\w.'])\blive\b(?!\.js)(.{0,24})/g)) {
    const after = m[1] as string;
    if (/^ (?:model|estate|from the boxes|readings|reading|card|cards)\b/.test(after)) continue; // prose in a comment or a message
    assert.ok(/^(?:\.\w+|: LiveEstate|, knowledge\b)/.test(after), `the engine handles the live estate in a way this test does not know: live${after}`);
  }
  // Its definition, the one-shot answer, a chat's reading, and the reading of changes, which gathers the same readings at two moments.
  assert.equal(engine.text.match(/\bgather\(/g)?.length, 4, 'the readings are made in another place');
  assert.equal(engine.text.match(/\bgather\(req: Request, live: LiveEstate, knowledge: Knowledge, more: More = \{\}\)|\bgather\(req, this\.o\.live, this\.o\.knowledge\)|\bgather\(req, live, knowledge, more\)|\bgather\(\{ tool, [^\n]*\}, live, knowledge\)/g)?.length, 4, 'the readings are made somewhere this test does not know');
  for (const f of [engine, index]) {
    assert.ok(!/\b(Guard|BoxReader|Transport|LinkManager|SessionHost|spawn|execFile|execSync|setPaused|setRates)\b\s*[(<.]/.test(f.text), `${f.rel} names a way to act`);
    assert.ok(!/\brequire\s*\(|process\.(env|binding|kill)|globalThis\s*\[|\beval\s*\(|new\s+Function\b|\bReflect\.|\.call\(|\.apply\(|\.bind\(/.test(f.text), `${f.rel} loads or runs something at run time, or calls a function by another route`);
    assert.ok(!/\b(?:live|run|db|knowledge)\s*\[|\[\s*['"`](?:run|live|knowledge|setPaused|setRates|start|stop)['"`]\s*\]/.test(f.text), `${f.rel} reaches a member by a string`);
  }
  // It starts one thing, the run it was handed, in one place; and writes two files: a prompt and the history.
  assert.equal(engine.text.match(/this\.o\.run\(/g)?.length, 1, 'the engine starts a run in more than one place');
  assert.deepEqual([...new Set([...engine.text.matchAll(/(?<![\w.])o\.(\w+)/g)].map((m) => m[1]))].sort(), ['model', 'now', 'promptDir'], 'the engine takes something else from its options when it is made');
  assert.equal(engine.text.match(/\.run\b|\brun\s*[([]|\brun\s*[:=,}]/g)?.length ?? 0, 2, 'the engine names its run somewhere this test does not know (the option, and the one call)');
  assert.equal(engine.text.match(/\bwriteFileSync\(/g)?.length, 2, 'the engine writes a file this test does not know');
  assert.deepEqual([...engine.text.matchAll(/\bwriteFileSync\(\s*([^,]+),/g)].map((m) => m[1]), ['`${f}.tmp`', 'file']);
  // What the engine does to files, name by name and call by call: its own prompt folder and its own history file.
  assert.deepEqual(fsNames(engine.text), ['chmodSync', 'existsSync', 'mkdirSync', 'readFileSync', 'readdirSync', 'renameSync', 'rmSync', 'writeFileSync']);
  each(engine.text, 'readFileSync', ["f, 'utf8')"], 'the engine');
  each(engine.text, 'rmSync', ['join(o.promptDir, name), { force: true })', 'file, { force: true })'], 'the engine');
  each(engine.text, 'renameSync', ['`${f}.tmp`, f)'], 'the engine');
  each(engine.text, 'mkdirSync', ['o.promptDir, '], 'the engine');
  each(engine.text, 'chmodSync', ['o.promptDir, 0o700)'], 'the engine');
  each(engine.text, 'readdirSync', ['o.promptDir)'], 'the engine');
  each(engine.text, 'existsSync', ['f)'], 'the engine');
  assert.ok(/const file = join\(this\.o\.promptDir, `ask-\$\{item\.id\}-\$\{item\.rounds\}\.txt`\);/.test(engine.text) && engine.text.match(/\bconst file\b/g)?.length === 1, 'the prompt file is named somewhere else');
  assert.ok(/const f = this\.o\.historyFile;/.test(engine.text) && [...engine.text.matchAll(/\bconst f = ([^;]+);/g)].every((m) => m[1] === 'this.o.historyFile'), 'the history file is named somewhere else');
  // The index reads files and never writes one of theirs, never runs git, never follows a link.
  assert.deepEqual(fsNames(index.text), ['Dirent', 'chmodSync', 'closeSync', 'constants', 'existsSync', 'fstatSync', 'lstatSync', 'openSync', 'readFileSync', 'readdirSync', 'realpathSync', 'rmSync']);
  assert.ok(!/\b(writeFileSync|appendFileSync|renameSync|copyFileSync|symlinkSync|mkdirSync|statSync)\b/.test(index.text.replace(/\b[lf]statSync\b/g, '')), 'the index writes into a repository or follows a link');
  // The only file it creates, changes or removes is its own; a file of a repository is opened for reading, without following a link.
  each(index.text, 'openSync', ["this.o.file, 'a', 0o600)", 'f.full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)'], 'the index');
  each(index.text, 'rmSync', ['`${this.o.file}${tail}`, { force: true })'], 'the index');
  each(index.text, 'chmodSync', ['this.o.file, 0o600)'], 'the index');
  each(index.text, 'readFileSync', ["fd, 'utf8')"], 'the index');
  each(index.text, 'closeSync', ["openSync(this.o.file, 'a', 0o600))", 'fd)'], 'the index');
  each(index.text, 'lstatSync', ['at)', 'join(root, rel))'], 'the index');
  assert.ok(/if \(!st\.isFile\(\)\) \{ if \(st\.isSymbolicLink\(\)\)/.test(index.text) && /realpathSync\(at\)\.startsWith\(root \+ sep\)/.test(index.text) && /st\.nlink !== 1/.test(index.text), 'the index no longer refuses a link, a file outside its root or a second name');
  assert.ok(!/['"`]git['"`]|\.git\b/.test(index.text), 'the index names git');
  // Every statement is one plain quoted string, or the fixed schema, and nothing is joined to it.
  const prepared = index.text.match(/(?:\.prepare|\bdb\.exec)\(/g)?.length ?? 0;
  const fixed = index.text.match(/(?:\.prepare|\bdb\.exec)\(\s*(?:'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|SCHEMA)\s*\)/g)?.length ?? 0;
  assert.ok(prepared >= 12);
  assert.equal(fixed, prepared, 'the index builds SQL from something other than one fixed string');
  assert.ok(!/ATTACH|load_?extension|allowExtension/i.test(index.text), 'the index can load something from outside');
  // What is stored is the cleaned line: the text of a file goes through the cleaner and nowhere else.
  assert.ok(/const c = next\(all\[i\] as string\);\n\s+if \(c\.withheld\) withheld \+= 1;\n\s+lines\.push\(c\.text\);/.test(index.text), 'the index stores something other than the cleaned line');
  // The headless run: fixed arguments, no tools, nothing that widens what Claude Code may do, the empty folder and the short environment.
  const run = /\n {4}const args = \['-p', ASK_PROMPT, '--system-prompt-file', job\.promptFile, '--tools', '', '--output-format', 'json', '--no-session-persistence', '--disable-slash-commands', '--strict-mcp-config', '--safe-mode', '--model', job\.model, '--settings', this\.o\.denySettings\];\n {4}const pty = this\.o\.spawn\(this\.o\.claude, args, \{ cwd: this\.o\.accounts\.askDir\(\), env: this\.env\(account\), cols: 200, rows: 50 \}\);\n/;
  assert.ok(run.test(host.text), 'the arguments, the folder or the environment of a headless run changed: check them against the rules for Ask before changing these two lines');
  // The empty folder has two uses: the headless answer above, and the check of an account, which is two fixed commands of Claude Code and no more.
  assert.equal(host.text.match(/askDir\(\)/g)?.length, 2, 'the Ask folder is used for something else');
  assert.ok(host.text.includes("const auth = await this.probe(account, ['auth', 'status', '--json'], CHECK_MS);"), 'the login status of an account is asked in another way');
  assert.ok(host.text.includes("await this.probe(account, ['-p', '/usage', '--tools', '', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config', '--safe-mode', '--settings', this.o.denySettings], CHECK_MS)"), 'the usage report of an account is asked with other arguments: it must stay a run with no tool, no MCP server, no history and the seat\'s rules');
  assert.equal(host.text.match(/this\.probe\(/g)?.length, 2, 'a third short run of Claude Code exists');
  assert.ok(host.text.includes("try { pty = this.o.spawn(this.o.claude, [...args], { cwd: this.o.accounts.askDir(), env: this.env(account), cols: 200, rows: 50 }); }"), 'a short run starts something else than Claude Code, elsewhere, or with another environment');
  for (const f of all) {
    // What widens a session is named in one file, the chat host, on the one line the next test pins.
    assert.ok(!/--dangerously|--add-dir|bypassPermissions|dontAsk|--plugin|--agents?\b|--system-prompt\b/.test(f.text.replace(/--system-prompt-file/g, '')), `${f.rel} names an option that takes a session out of its rules`);
    if (f.rel !== 'local/chat.ts') assert.ok(!/--allowed-?[Tt]ools|--mcp-config|--permission-mode|--append-system-prompt|--permission-prompt-tool|--input-format/.test(f.text), `${f.rel} names an option that widens a session`);
    assert.ok(!/\.\.\.\s*process\.env|env:\s*process\.env|Object\.assign\([^)]*process\.env/.test(f.text), `${f.rel} hands the Core's whole environment to something`);
  }
  assert.equal(all.filter((f) => /['"]--tools['"]/.test(f.text)).map((f) => f.rel).join(), 'local/sessions.ts');
  // Twice, and both times to none: the headless answer and the usage report of an account.
  assert.equal(host.text.match(/['"]--tools['"]/g)?.length, 2, 'the tools of a run are set in a third place');
  assert.equal(host.text.match(/'--tools', ''/g)?.length, 2, 'a run is given a tool');
  // The interface: one call is answered before the login is checked on each side, and no more.
  const server = all.find((x) => x.rel === 'local/server.ts');
  assert.ok(server, 'local/server.ts is missing');
  const before = (start: RegExp): string => {
    const from = server.text.search(start);
    assert.ok(from >= 0, 'the interface server no longer has the function this test reads');
    const to = server.text.indexOf('this.session(req)', from);
    assert.ok(to > from && to - from < 900, 'the login is no longer checked at the top of the function');
    return server.text.slice(from, to);
  };
  assert.deepEqual([...before(/private read\(path: string/).matchAll(/path\b[^\n]{0,12}?['"`]([^'"`]+)['"`]/g)].map((m) => m[1]), ['/api/hello']);
  assert.deepEqual([...before(/private async write\(path: string/).matchAll(/path\b[^\n]{0,12}?['"`]([^'"`]+)['"`]/g)].map((m) => m[1]), ['/api/login']);
  for (const fn of [before(/private read\(path: string/), before(/private async write\(path: string/)]) assert.ok(!/\bthis\.d\.(?:ask|knowledge|live|host|accounts)\b|\bswitch\b|startsWith|\.test\(|\.match\(/.test(fn), 'something is answered before the login is checked');
  assert.equal(server.text.match(/this\.read\(path, req, url\.searchParams\)|await this\.write\(path, req\)/g)?.length, 2);
  // Only the command that starts the Core hands the engine its run, and it is the session host's.
  only(/new\s+AskEngine\b/, ['cli/serve.ts'], 'the Ask engine');
  only(/new\s+Knowledge\b/, ['cli/serve.ts'], 'the knowledge index');
  const serve = all.find((x) => x.rel === 'cli/serve.ts')?.text ?? '';
  assert.ok(/\n {4}run: \(job\) => host\.ask\(job\),\n {4}account: \(\) => askAccount\(accounts, host, \(id\) => chats\.of\?\.inUse\(id\) \?\? 0\),\n {2}\}\);\n/.test(serve), 'serve.ts gives the engine something other than the session host to run, or more than the choice of an account');
  // The command itself asks the session host for two things: that run, and to stop everything when the Core stops.
  assert.deepEqual([...serve.matchAll(/\bhost\s*(?:\.|\?\.|\[)\s*['"`]?(\w+)/g)].map((m) => m[1]).sort(), ['ask', 'countAlso', 'running', 'stopAll']);
  const askFile = all.find((x) => x.rel === 'local/ask.ts')?.text ?? '';
  for (const m of askFile.matchAll(/\bhost\s*(?:\.|\?\.|\[)\s*['"`]?(\w+)/g)) assert.ok(['inUse', 'running', 'used', 'cap', 'room'].includes(m[1] as string), `the choice of an account calls host.${m[1]}`);
  assert.ok(!/\bhost\.(?:start|connect|ask|stop|stopAll|continueOn|resume|launch)\b/.test(askFile), 'the choice of an account starts or stops something');
});

test('a chat is Claude Code with fixed arguments; the estate tools are the fixed menu; an account is changed only as the rules say', () => {
  const host = all.find((x) => x.rel === 'local/chat.ts');
  const tools = all.find((x) => x.rel === 'local/mcp.ts');
  const server = all.find((x) => x.rel === 'local/server.ts');
  const serve = all.find((x) => x.rel === 'cli/serve.ts');
  assert.ok(host && tools && server && serve);
  const imports = (text: string): string[] => [...text.matchAll(/^[ \t]*import\b[^'"]*?['"]([^'"]+)['"]/gm)].map((m) => m[1] as string).sort();
  // The chat host knows nothing of the estate: no view, no index, no engine. What it shows is cleaned by a function it is handed.
  assert.deepEqual(imports(host.text), ['./accounts.js', './brief.js', './sessions.js', 'node:crypto', 'node:fs', 'node:path']);
  // What a chat is told before its first message is fixed text of one file that imports nothing.
  const brief = all.find((x) => x.rel === 'local/brief.ts');
  assert.ok(brief && !/^\s*import\b/m.test(brief.text) && !/process\.|readFile|\$\{(?!RULES_TRADING|PRIMER|ANSWER_FORM)/.test(brief.text), 'the briefing of a chat is no longer fixed text');
  // One program, in one place, with these arguments and this environment. A change here is a change of what a chat may do.
  const launch = /\n {4}const args = \['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-prompt-tool', 'stdio', '--permission-mode', r\.permission, '--model', r\.model, '--settings', this\.o\.denySettings, '--mcp-config', mcpFile, '--allowedTools', 'mcp__estate', '--append-system-prompt', BRIEF\[r\.mode\], '--effort', r\.effort, '--forward-subagent-text', \.\.\.\(r\.mode === 'trading' \? \['--strict-mcp-config'\] : \[\]\), \.\.\.\(r\.started \? \['--resume', r\.id\] : \['--session-id', r\.id\]\), \.\.\.\(c\.switched \? \['--allow-account-switch'\] : \[\]\)\];\n {4}const proc = this\.o\.spawn\(this\.o\.claude, args, \{ cwd, env: sessionEnv\(this\.o\.accounts, r\.account\) \}\);\n/;
  assert.ok(launch.test(host.text), 'the arguments, the folder or the environment of a chat changed: check them against the rules for chats before changing these two lines');
  assert.equal(host.text.match(/this\.o\.spawn\(/g)?.length, 1, 'the chat host starts a process in a second place');
  assert.ok(/const cwd = r\.mode === 'dev' \? this\.o\.repos\[r\.repo as Repo\] : this\.o\.accounts\.deskDir\(\);/.test(host.text), 'a chat stands somewhere else');
  for (const opt of ['--permission-mode', '--mcp-config', '--allowedTools', '--append-system-prompt', '--settings', '--model']) assert.equal(host.text.split(`'${opt}'`).length - 1, 1, `${opt} is given in a second place`);
  // The ways a chat may treat approval: none of them skips it, and a trading chat always asks before it runs or writes.
  assert.ok(host.text.includes("export const PERMISSIONS: Readonly<Record<ChatMode, readonly string[]>> = { trading: ['manual', 'plan'], dev: ['manual', 'acceptEdits', 'plan', 'auto'] };"), 'the approval modes of a chat changed');
  assert.ok(host.text.includes("export const MODELS = ['fable', 'opus', 'sonnet', 'haiku'] as const;"));
  // What is pre-approved is the estate tools and nothing else; "always" is kept for the chat, never written into a repository.
  assert.equal(host.text.match(/destination: '(\w+)'/g)?.join(), "destination: 'session',destination: 'session'");
  assert.ok(!host.text.includes('addDirectories'), '"always" may add a folder to what a chat reaches');
  assert.ok(!/localSettings|userSettings|projectSettings/.test(host.text));
  // The seat's own rules are checked again before a person is asked.
  assert.ok(/const found = command \? this\.o\.forbidden\.find\(/.test(host.text) && host.text.indexOf('if (hit) {') < host.text.indexOf("t.state = 'asking';"), 'a forbidden command is put to a person');
  // Files: its own list, its own transcripts, the private file of the tools' token. Nothing else is written or removed.
  for (const m of host.text.matchAll(/\b(writeFileSync|rmSync|renameSync|mkdirSync|chmodSync)\(\s*([^,)]+)/g)) {
    assert.ok(['`${this.file}.tmp`', 'this.file', '`${f}.tmp`', 'f', 'mcpFile', 'this.transcript(c.rec.id', 'this.dir', 'join(this.dir'].includes((m[2] as string).trim()), `the chat host writes or removes ${m[2]}`);
  }
  assert.ok(/const mcpFile = join\(this\.dir, `mcp-\$\{r\.id\}\.json`\);/.test(host.text) && /const f = this\.transcript\(c\.rec\.id\);/.test(host.text));
  assert.ok(/writeFileSync\(mcpFile, [^\n]*\{ mode: 0o600, flag: 'wx' \}\);/.test(host.text), 'the token file is not private, or may be written through something put in its place');
  // An account changes in three places: before a turn and after a refused one (both only when the chat is set to
  // automatic), and when a person chooses. Each change writes a note into the chat.
  assert.equal(host.text.match(/this\.move\(/g)?.length, 3);
  assert.ok(/if \(c\.rec\.auto && c\.state !== 'working' && !this\.o\.accounts\.fit\(c\.rec\.account, c\.rec\.model\)\) \{/.test(host.text));
  assert.ok(/private async rollOver\(c: Live\): Promise<void> \{\n {4}if \(!c\.rec\.auto\) \{/.test(host.text), 'a chat whose account a person chose is moved by the application');
  assert.ok(/private move\([^\n]*\n(?:[^\n]*\n){1,7}? {4}this\.note\(c, /.test(host.text), 'an account change is not written into the chat');
  // The terminal sessions are still moved by a person's click only.
  only(/\bcontinueOn\s*\(/, ['local/sessions.ts', 'local/server.ts'], 'moving a terminal session');
  assert.equal(server.text.match(/\bcontinueOn\s*\(/g)?.length, 1);
  // The estate tools: one function, the readings of the menu, one line of log. No view is called here and nothing is listened on.
  assert.deepEqual(imports(tools.text), ['../ask/engine.js', '../collect/live.js', '../sites.js', '../store/knowledge.js', 'node:fs']);
  assert.ok(/^import \{ appendFileSync, renameSync, statSync \} from 'node:fs';$/m.test(tools.text) && /^import type \{ LiveEstate \} from/m.test(tools.text) && /^import type \{ Knowledge \} from/m.test(tools.text));
  assert.equal(tools.text.match(/\breading\(/g)?.length, 1);
  assert.ok(tools.text.includes('const got = reading({ ...args, tool: name }, d.live, d.knowledge, d.more);'));
  assert.ok(!/d\.live\.\w|d\.knowledge\.\w|\blive\.\w+\(|\bknowledge\.\w+\(/.test(tools.text), 'the estate tools call a view themselves');
  assert.equal(tools.text.match(/appendFileSync\(/g)?.length, 1);
  // The server answers the tools only to the token of a running chat, never to a page, and checks that before it reads the request.
  const route = server.text.slice(server.text.indexOf('private async tools('), server.text.indexOf('private query('));
  const order = ['req.headers.origin !== undefined', 'this.d.chat.byToken(this.token(req))', "if (!chat) throw new HttpError(401", "if (verb !== 'POST')", 'await this.body(req)'].map((x) => route.indexOf(x));
  assert.ok(order.every((x, i) => x >= 0 && (i === 0 || x > (order[i - 1] as number))), 'the estate tools are answered before the caller is known');
  assert.equal(server.text.match(/estateTools\(/g)?.length, 1);
  assert.equal(server.text.match(/'\/mcp'/g)?.length, 1);
  only(/\bestateTools\b/, ['local/mcp.ts', 'local/server.ts'], 'the estate tools');
  // Only the command that starts the Core makes the chat host, and hands it the pipe, the deny rules and the cleaner.
  only(/new\s+ChatHost\b/, ['cli/serve.ts'], 'the chat host');
  assert.ok(serve.text.includes("spawn: spawnPipe, claude: a.claude, accounts, dataDir: a.data, denySettings: deny, denyText, forbidden: denyPatterns(denyText), port: a.port,"));
  // The rules are a private copy outside both repositories, and a chat is not started when the copy no longer says what the Core read.
  assert.ok(serve.text.includes("const deny = join(a.accountsDir, 'seat-rules.json');") && serve.text.includes("writeFileSync(deny, denyText, { mode: 0o400, flag: 'wx' });"));
  assert.ok(host.text.includes('if (now !== this.o.denyText) throw new SessionError(409,') && host.text.indexOf('if (now !== this.o.denyText)') < host.text.indexOf('this.o.spawn('));
  assert.ok(host.text.includes("const DESK_CONFIG = ['.claude', 'CLAUDE.md', 'CLAUDE.local.md', '.mcp.json'];") && host.text.indexOf('if (found.length) throw new SessionError(409,') < host.text.indexOf('this.o.spawn('));
  // What a person writes goes to Claude Code as the chat keeps it: cleaned.
  assert.ok(host.text.includes('const safe = this.o.scrub(text);') && host.text.includes('this.put(c, safe);') && !host.text.includes('this.put(c, text)'));
  assert.ok(serve.text.includes('cap: a.cap, others: () => host.running(), scrub: scrubChat, defaultModel: a.model,'));
  assert.deepEqual([...serve.text.matchAll(/(?<![\w/'])\bchat\s*(?:\.|\?\.|\[)\s*['"`]?(\w+)/g)].map((m) => m[1]).sort(), ['running', 'stopAll']);
});

test('no socket client exists', () => {
  only(/['"]ws['"]|\bEventSource\b|wss?:\/\//, [], 'a socket client');
  // The word appears in one file: the server side of the browser's terminal channel, which answers
  // an upgrade on a connection the interface server already accepted and can open none itself.
  only(/\bWebSocket\b/, ['local/ws.ts'], 'the terminal channel');
  const channel = all.find((f) => f.rel === 'local/ws.ts');
  assert.ok(channel, 'local/ws.ts is missing');
  assert.ok(!/new\s+WebSocket|\bconnect\s*\(|createConnection|['"]node:(net|http|tls)['"]/.test(channel.text), 'the terminal channel can dial out');
});

test('only GET exists as a method, but for the two calls of the read-only login', () => {
  // The interface server accepts POST from its own page. The transport sends one, in one function, to the
  // two paths of the login on a Sentinel lane (the planned exception of hard limit L1): each send is pinned here.
  only(/['"`](POST|post)['"`]/, ['local/server.ts', 'guard/transport.ts'], 'POST');
  const tr = all.find((f) => f.rel === 'guard/transport.ts')?.text ?? '';
  assert.equal(tr.match(/method: 'POST'/g)?.length, 2, 'the transport sends POST in another place');
  const loginFn = tr.slice(tr.indexOf('  async login(url: string, body: LoginBody'), tr.indexOf('  private async send('));
  assert.equal(loginFn.match(/method: 'POST'/g)?.length, 2, 'POST is sent outside the login call');
  assert.ok(loginFn.includes('const u = assertLoginUrl(url, body);') && loginFn.indexOf('assertLoginUrl') < loginFn.indexOf("method: 'POST'"), 'the login call no longer checks its address first');
  assert.ok(tr.includes("export const LOGIN_PATH = '/api/auth/login';") && tr.includes("export const REFRESH_PATH = '/api/auth/refresh';"));
  assert.ok(/if \(!SENTINEL_LANES\.has\(Number\(u\.port\)\) \|\| u\.search !== ''\) throw/.test(tr) && /if \(u\.pathname !== want\) throw/.test(tr), 'the login call may go to another path or service');
  assert.equal(tr.match(/\bfetch\(/g)?.length, 1, 'the transport fetches in a second place');
  // The body of a login is the fixed name and the password, built in one place; nothing else is ever posted.
  assert.equal(tr.match(/JSON\.stringify\(/g)?.length, 1);
  assert.ok(tr.includes('body: JSON.stringify({ username: body.username, password: body.password })'));
  // The Guard is the only caller, with the fixed user name.
  const guardFile = all.find((f) => f.rel === 'guard/guard.ts')?.text ?? '';
  assert.equal(guardFile.match(/\.transport\.login\(/g)?.length, 1, 'the login is called in a second place');
  assert.ok(guardFile.includes('{ username: CONTROL_USER, password'), 'the login is made under another name');
  only(/['"`](PUT|PATCH|DELETE|OPTIONS|CONNECT|put|patch|delete)['"`]/, [], 'a write method');
  for (const f of all) {
    for (const m of f.text.matchAll(/\bmethod\s*:\s*['"`]?(\w+)/g)) assert.ok(m[1] === 'GET' || (f.rel === 'guard/transport.ts' && m[1] === 'POST'), `${f.rel} sets method ${m[1]}`);
  }
});

test('processes are started only by the box reader and the Link manager (ssh), the port check and the session terminal', () => {
  only(/child_process|child_/, ['guard/boxread.ts', 'link/manager.ts', 'local/portcheck.ts', 'local/proc.ts'], 'child_process');
  // The pipe behind a chat: it imports one function, calls it once, with the program it was given, an absolute path and no shell.
  const pipe = all.find((f) => f.rel === 'local/proc.ts');
  assert.ok(pipe, 'local/proc.ts is missing');
  assert.ok(/import \{ spawn \} from 'node:child_process';/.test(pipe.text) && pipe.text.match(/child_process/g)?.length === 1, 'the pipe imports more than spawn');
  assert.deepEqual([...pipe.text.matchAll(/\bspawn\(([^\n]{0,40})/g)].map((m) => m[1]), ["file, [...args], { cwd: options.cwd, env"]);
  assert.ok(/if \(!file\.startsWith\('\/'\)\) throw/.test(pipe.text) && !/\bshell\s*:|\bexec\s*\(|detached/.test(pipe.text), 'the pipe may run a shell or leave a process behind');
  only(/\bspawnPipe\b|proc\.js['"]/, ['local/proc.ts', 'cli/serve.ts'], 'the pipe');
  assert.equal(all.find((f) => f.rel === 'cli/serve.ts')?.text.match(/\bspawnPipe\b/g)?.length, 2, 'serve.ts does more with the pipe than hand it to the chat host');
  // The port check runs Windows PowerShell with one fixed query, by a fixed path, with no shell.
  const check = all.find((f) => f.rel === 'local/portcheck.ts');
  assert.ok(check, 'local/portcheck.ts is missing');
  assert.deepEqual([...check.text.matchAll(/\bexecFile\(\s*(\w+)/g)].map((m) => m[1]), ['POWERSHELL']);
  assert.ok(/import \{ execFile \} from 'node:child_process';/.test(check.text), 'the port check imports more than execFile');
  assert.equal(check.text.match(/child_process/g)?.length, 1);
  assert.ok(/const POWERSHELL = '\/mnt\/c\/Windows\/System32\/WindowsPowerShell\/v1\.0\/powershell\.exe';/.test(check.text));
  assert.ok(/'-Command', QUERY\]/.test(check.text) && !/\bshell\s*:/.test(check.text) && !/\bexec\s*\(/.test(check.text));
  assert.ok(!/\b(Stop|Start|Restart|Remove|Set|New|Invoke)-\w+/.test(check.text), 'the port check does more than read');
  // The pseudo-terminal library is used in one file, and the host gives it one program: Claude Code.
  only(/['"]node-pty['"]/, ['local/pty.ts'], 'node-pty');
  // And only the session host is handed the pseudo-terminal: the command that starts the Core wires it in.
  only(/\bspawnPty\b|pty\.js['"]/, ['local/pty.ts', 'cli/serve.ts'], 'the pseudo-terminal');
  assert.equal(all.find((f) => f.rel === 'cli/serve.ts')?.text.match(/\bspawnPty\b/g)?.length, 2, 'serve.ts does more with the pseudo-terminal than hand it to the session host');
  const host = all.find((f) => f.rel === 'local/sessions.ts');
  assert.ok(host, 'local/sessions.ts is missing');
  const spawns = [...host.text.matchAll(/this\.o\.spawn\(\s*([\w.]+)/g)].map((m) => m[1]);
  assert.ok(spawns.length >= 1);
  for (const p of spawns) assert.equal(p, 'this.o.claude', `the session host starts ${p}`);
  only(/\bimport\s*\(/, [], 'a dynamic import');
  only(/\b(execSync|spawnSync|execFileSync|fork)\s*\(/, [], 'a shell-running call');
  for (const f of all.filter((x) => ['guard/boxread.ts', 'link/manager.ts'].includes(x.rel))) {
    const programs = [...f.text.matchAll(/\b(?:execFile|nodeSpawn)\(\s*['"`]([^'"`]+)['"`]/g)].map((m) => m[1]);
    assert.ok(programs.length >= 1, `${f.rel} starts no program?`);
    for (const p of programs) assert.equal(p, 'ssh', `${f.rel} starts ${p}`);
    assert.ok(!/\bshell\s*:/.test(f.text), `${f.rel} sets a shell`);
    assert.ok(!/\bexec\s*\(/.test(f.text), `${f.rel} calls exec, which runs a shell`);
  }
});

test('no dangerous script, tool or address is named anywhere in the source', () => {
  only(/deploy\.sh|full_cycle\.sh|ensure_\w+_tunnel|wsl(\.exe)?\s+--(shutdown|terminate)|mstsc|xfreerdp|ipmitool|redfish/i, [], 'a forbidden operation');
  only(/\b(?:10|172|192)\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/, [], 'an estate address (use the ssh alias and the lanes)');
});

test('no lane reaches a socket port', () => {
  for (const [name, def] of Object.entries(SERVICES)) assert.ok(!FORBIDDEN_REMOTE_PORTS.includes(def.remotePort), `${name} forwards ${def.remotePort}`);
  for (const p of [9090, 9200, 9201]) assert.ok(FORBIDDEN_REMOTE_PORTS.includes(p));
});

test('the application has one runtime dependency, and the reason is written beside its use', () => {
  const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
  assert.deepEqual(Object.keys(pkg.dependencies ?? {}), ['node-pty']);
  assert.ok(/one runtime\s+\* dependency|one runtime dependency/.test(all.find((f) => f.rel === 'local/pty.ts')?.text ?? ''));
});
