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
import { READINGS, TOOLS, reading, scrubChat } from '../ask/engine.js';
import type { LiveEstate } from '../collect/live.js';
import { SITES } from '../sites.js';
import type { Knowledge } from '../store/knowledge.js';

export interface EstateToolsDeps {
  readonly live: LiveEstate;
  readonly knowledge: Knowledge;
  /** One line per call, or null to keep none. */
  readonly log: string | null;
  readonly now?: () => number;
}

const SITE_TOOLS: readonly string[] = ['site', 'positions', 'fills'];

function schema(tool: string): Record<string, unknown> {
  if (SITE_TOOLS.includes(tool)) return { type: 'object', properties: { site: { type: 'string', enum: [...SITES], description: 'The site to read.' } }, required: ['site'], additionalProperties: false };
  if (tool === 'knowledge') return { type: 'object', properties: { query: { type: 'string', description: 'A few words to look for.' }, kind: { type: 'string', enum: ['record', 'runbook', 'registry', 'doc'], description: 'Optional: only this kind of file.' } }, required: ['query'], additionalProperties: false };
  return { type: 'object', properties: {}, additionalProperties: false };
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
      return ok({ protocolVersion: version, capabilities: { tools: {} }, serverInfo: { name: 'estate', title: 'MM AI Control Center: readings of the estate', version: '1' }, instructions: 'Read-only readings of the trading estate and the desk\'s records, as the control room holds them. A reading marked OLD is not current. Nothing can be changed through these tools.' });
    }
    case 'ping': return ok({});
    case 'tools/list':
      return ok({ tools: TOOLS.map((t) => ({ name: t, description: READINGS[t], inputSchema: schema(t), annotations: { readOnlyHint: true, openWorldHint: false } })) });
    case 'tools/call': {
      const name = typeof params['name'] === 'string' ? params['name'] : '';
      const args = params['arguments'] !== null && typeof params['arguments'] === 'object' && !Array.isArray(params['arguments']) ? (params['arguments'] as Record<string, unknown>) : {};
      const began = (d.now ?? Date.now)();
      const got = reading({ tool: name, site: args['site'], query: args['query'], kind: args['kind'] }, d.live, d.knowledge);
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
