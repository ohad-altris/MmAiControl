/**
 * The estate tools of a chat: the Core's own readings, offered to Claude Code as tools.
 *
 * Claude Code asks for them over the interface server, on this PC's loopback, with the token of the
 * one chat process it was made for. What is answered is a reading from the fixed menu of
 * `ask/engine.ts`, made from the views the Core already holds: nothing is asked of a box for it,
 * nothing can be changed through it, and every line is cleaned as an evidence card is. Every call is
 * written to a log with the chat that made it.
 *
 * It speaks the small part of the Model Context Protocol that listing and calling a tool needs:
 * one JSON object in, one out, no stream and no session.
 */
import { appendFileSync, renameSync, statSync } from 'node:fs';
import { AT_TOOLS, READINGS, READING_NOTES, SITE_TOOLS, TOOLS, reading, scrubChat, type More, type Tool } from '../ask/engine.js';
import type { LiveEstate } from '../collect/live.js';
import { SITES } from '../sites.js';
import type { Knowledge } from '../store/knowledge.js';

export interface EstateToolsDeps {
  readonly live: LiveEstate;
  readonly knowledge: Knowledge;
  /** Readings that are not of the estate: the accounts. */
  readonly more?: More;
  /** One line per call, or null to keep none. */
  readonly log: string | null;
  readonly now?: () => number;
}


/** What each reading takes, as Claude Code is told it. Nothing else is read from a call. */
function schema(tool: Tool): Record<string, unknown> {
  const p: Record<string, unknown> = {};
  const required: string[] = [];
  const moment = (what: string): Record<string, unknown> => ({ type: 'string', description: `${what}, in UTC, written like 2026-12-16T14:30Z. The history goes back seven days.` });
  if (SITE_TOOLS.includes(tool) || tool === 'pnl_history') { p['site'] = { type: 'string', enum: [...SITES], description: 'The site to read.' }; if (SITE_TOOLS.includes(tool)) required.push('site'); }
  if (AT_TOOLS.includes(tool)) p['at'] = moment('Optional: a past moment to read instead of now');
  if (tool === 'knowledge' || tool === 'glossary') { p['query'] = { type: 'string', description: 'A few words to look for.' }; required.push('query'); }
  if (tool === 'knowledge') p['kind'] = { type: 'string', enum: ['record', 'runbook', 'registry', 'doc', 'reference'], description: 'Optional: only this kind of file.' };
  if (tool === 'fills') { p['seat'] = { type: 'string', description: 'Optional: only this seat, like MM or SP_SECTORS.' }; p['strategy'] = { type: 'string', description: 'Optional: only this strategy tag, as a fills reading writes it.' }; p['instrument'] = { type: 'string', description: 'Optional: only this symbol.' }; }
  if (tool === 'activity') { p['instrument'] = { type: 'string', description: 'The symbol, as the positions reading writes it.' }; p['minutes'] = { type: 'integer', minimum: 5, maximum: 60, description: 'How many minutes back. Default 30.' }; required.push('instrument'); }
  if (tool === 'changes') { p['from'] = moment('The earlier moment'); p['to'] = moment('Optional: the later moment; without it, now'); required.push('from'); }
  if (tool === 'incident') { p['id'] = { type: 'integer', minimum: 1, description: 'The number of the incident.' }; required.push('id'); }
  if (tool === 'document') { p['id'] = { type: 'integer', minimum: 1, description: 'The document id a passage named.' }; p['line'] = { type: 'integer', minimum: 1, description: 'The line to read from. Default 1.' }; required.push('id'); }
  if (!['knowledge', 'glossary', 'document', 'incident', 'accounts', 'collection', 'login', 'builds'].includes(tool)) p['part'] = { type: 'integer', minimum: 1, maximum: 20, description: 'Optional: the part of a long reading, when a reading said it has more.' };
  return { type: 'object', properties: p, ...(required.length ? { required } : {}), additionalProperties: false };
}

export interface McpAnswer { readonly status: number; readonly body: unknown }

/** Answers one request of a chat. `chat` is the chat the token belongs to. */
export function estateTools(raw: unknown, chat: string, d: EstateToolsDeps): McpAnswer {
  const r = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const id = r['id'];
  const hasId = typeof id === 'string' || typeof id === 'number';
  const method = typeof r['method'] === 'string' ? r['method'] : '';
  // A notification asks for no answer.
  if (!hasId) return { status: 202, body: null };
  const ok = (result: unknown): McpAnswer => ({ status: 200, body: { jsonrpc: '2.0', id, result } });
  const fail = (code: number, message: string): McpAnswer => ({ status: 200, body: { jsonrpc: '2.0', id, error: { code, message } } });
  const params = r['params'] !== null && typeof r['params'] === 'object' && !Array.isArray(r['params']) ? (r['params'] as Record<string, unknown>) : {};
  switch (method) {
    case 'initialize': {
      const version = typeof params['protocolVersion'] === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(params['protocolVersion']) ? params['protocolVersion'] : '2025-06-18';
      return ok({ protocolVersion: version, capabilities: { tools: {} }, serverInfo: { name: 'estate', title: 'MM AI Control Center: readings of the estate', version: '1' }, instructions: `Read-only readings of the trading estate and the desk's records, as the control room holds them. A reading marked OLD is not current. Nothing can be changed through these tools. ${READING_NOTES}` });
    }
    case 'ping': return ok({});
    case 'tools/list':
      return ok({ tools: TOOLS.map((t) => ({ name: t, description: READINGS[t], inputSchema: schema(t), annotations: { readOnlyHint: true, openWorldHint: false } })) });
    case 'tools/call': {
      const name = typeof params['name'] === 'string' ? params['name'] : '';
      const args = params['arguments'] !== null && typeof params['arguments'] === 'object' && !Array.isArray(params['arguments']) ? (params['arguments'] as Record<string, unknown>) : {};
      const began = (d.now ?? Date.now)();
      const got = reading({ ...args, tool: name }, d.live, d.knowledge, d.more);
      if (d.log) {
        // The log is kept to two files of 20 MB: the chats' own transcripts hold the readings as well.
        try { if (statSync(d.log).size > 20 * 1024 * 1024) renameSync(d.log, `${d.log}.1`); } catch { /* no log yet */ }
        try { appendFileSync(d.log, `${JSON.stringify({ at: new Date(began).toISOString(), chat, tool: got.tool, site: got.site, query: got.query === null ? null : scrubChat(got.query), ok: got.ok, chars: got.text.length })}\n`, { mode: 0o600 }); } catch { /* the reading is still answered: it was made from what the Core holds, not from a box */ }
      }
      return ok({ content: [{ type: 'text', text: got.text }], isError: !got.ok });
    }
    default: return fail(-32601, 'no such method');
  }
}
