#!/usr/bin/env node
// The acceptance questions of iteration 3, and what the Core gathers for each: no AI is asked.
// For every question it shows the readings the Core would make and the evidence cards it would hand
// to the AI, and checks them against what the question needs. Offline: the estate is the invented
// sample (fixtures/live-sample.json); the records are the files of the two clones on this PC.
//
//   node tools/ask/evidence.mjs            (after: npm run build)
//   node tools/ask/evidence.mjs --cards    also prints every card in full
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dist = (p) => join(ROOT, 'core', 'dist', 'src', p);
const { LiveEstate } = await import(dist('collect/live.js'));
const { Knowledge } = await import(dist('store/knowledge.js'));
const { gather, plan, safeLine, buildPrompt } = await import(dist('ask/engine.js'));

// Each question names the readings it needs and, where the answer is in a record, the file.
export const QUESTIONS = [
  { q: 'What is the P&L of each seat right now?', tools: ['estate', 'pnl'] },
  { q: 'Which positions are open at AUR?', tools: ['positions:aur'] },
  { q: 'What were the last fills at NY51, and on which seat?', tools: ['fills:ny51'] },
  { q: 'Are all the seats connected and is the dead-man armed?', tools: ['seats'] },
  { q: 'Is anything unhealthy on NY51?', tools: ['site:ny51'] },
  { q: 'Are there unhedged lots at AUR and why?', tools: ['site:aur'] },
  { q: 'Which build is each site running, and do the services agree?', tools: ['estate', 'site:aur', 'site:ny51'] },
  { q: 'Did the application have any reads refused or failing in the last hour?', tools: ['problems'] },
  { q: 'Is collection paused, and how often is each thing read?', tools: ['collection'] },
  { q: 'Why is NY5 not shown as up?', tools: ['estate', 'site:ny5'] },
  { q: 'Why would every ladder read MD PIPELINE DOWN after the system has run about 23 hours?', tools: ['estate'], doc: 'BATCHSTUCK-1213.md' },
  { q: 'What does cancel reason GROUP_GATEWAY_CLOSE mean and which number is it?', tools: ['estate'], doc: /MASTERMERGE-0828|cancelReasonPolicy/ },
  { q: 'What happens at Cboe\'s daily CFE market-data restart?', tools: ['estate'], doc: 'CFEMDRESTART-1204.md' },
  { q: 'What is the read-only login role and what may it call?', tools: ['estate'], doc: 'READONLYROLE-1204.md' },
  { q: 'How do I run the Guardian quarterly drill?', tools: ['estate'], doc: 'guardian_drill_procedure.md' },
  { q: 'Are NY51 and NY5 independent sites?', tools: ['estate'], doc: 'NYINDEP-1210.md' },
  { q: 'Is each seat\'s gateway its own, or shared?', tools: ['seats'], doc: 'SEATGW-1202.md' },
  { q: 'What does the Warden do with crude oil at AUR?', tools: ['estate'], doc: 'CLWARDEN-1209.md', noCrudeNumbers: true },
];

const showCards = process.argv.includes('--cards');
const live = new LiveEstate({ source: { kind: 'replay', file: join(ROOT, 'fixtures', 'live-sample.json') } });
live.start();
const knowledge = new Knowledge({ file: ':memory:', roots: { MarketMaking: resolve(ROOT, '..', 'MarketMaking'), MmAiControl: ROOT } });
const built = await knowledge.build();
await new Promise((r) => setTimeout(r, 4000)); // the sample is read
const st = knowledge.status();
console.log(`index: ${st.docs} documents (${Object.entries(st.byKind).map(([k, n]) => `${n} ${k}`).join(', ')}), ${st.passages} passages, ${st.withheldLines} lines withheld, ${built.leftOut.length} files left out, built in ${built.ms} ms\n`);

let failed = 0;
let largest = 0;
for (const item of QUESTIONS) {
  const requests = plan(item.q, ['aur', 'ny51']);
  const made = requests.map((r) => `${r.tool}${r.site ? `:${r.site}` : ''}`);
  const cards = [];
  for (const r of requests) for (const d of gather(r, live, knowledge)) { if (cards.length < 8) cards.push({ id: `E${cards.length + 1}`, tool: r.tool, site: r.site ?? null, query: null, title: d.title, at: d.stamp.at, stale: d.stamp.stale, lines: d.lines.slice(0, 70).map(safeLine), page: d.page, doc: d.doc ?? null, cut: false }); }
  const prompt = buildPrompt({ question: item.q, cards, now: Date.now(), collection: 'collection: running', final: false });
  largest = Math.max(largest, prompt.length);
  const problems = [];
  for (const t of item.tools) if (!made.includes(t)) problems.push(`the reading ${t} is not made`);
  if (item.doc) {
    const found = cards.some((c) => c.doc && (item.doc instanceof RegExp ? item.doc.test(c.doc.path) : c.doc.path.endsWith(item.doc)));
    if (!found) problems.push(`no card from ${item.doc}`);
  }
  for (const c of cards) if (c.tool !== 'knowledge' && (c.at === null || c.stale) && !(c.site === 'ny5')) problems.push(`card ${c.id} (${c.title}) has no fresh reading`);
  if (/(?<![\d.])(?:10|172|192)\.\d{1,3}\.\d{1,3}\.\d{1,3}(?![\d.])/.test(prompt)) problems.push('an address is in the prompt');
  if (/71\.23|CLF7/.test(prompt)) problems.push('the planted crude price is in the prompt');
  if (item.noCrudeNumbers && /(?:crude|WTI)[^\n]*\d+\.\d+|\d+\.\d+[^\n]*(?:crude|WTI)/i.test(prompt.split('Evidence cards:')[1] ?? '')) problems.push('a line with crude and a figure is in the prompt');
  if (problems.length) failed += 1;
  console.log(`${problems.length ? 'FAIL' : 'ok  '}  ${item.q}`);
  console.log(`        readings: ${made.join(', ')}   prompt: ${prompt.length.toLocaleString('en-US')} characters`);
  for (const c of cards) console.log(`        ${c.id} ${c.tool === 'knowledge' ? c.doc.path + ' from line ' + c.doc.from : c.title}${c.tool !== 'knowledge' && c.stale ? '  (OLD or not read)' : ''}`);
  for (const p of problems) console.log(`        >> ${p}`);
  if (showCards) for (const c of cards) console.log(`\n--- ${c.id} ${c.title}\n${c.lines.join('\n')}\n`);
}
console.log(`\n${QUESTIONS.length - failed} of ${QUESTIONS.length} questions get the evidence they need; the largest prompt is ${largest.toLocaleString('en-US')} characters`);
live.stop(); knowledge.close();
process.exitCode = failed ? 1 : 0;
