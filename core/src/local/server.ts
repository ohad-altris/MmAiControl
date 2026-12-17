/**
 * The Core's interface server. It listens on this PC's loopback only and serves the interface, its
 * API and the terminal channel to a browser on this PC.
 *
 * This is the application's one listener. It is a server and nothing else: nothing in this file
 * opens a connection to anywhere. The estate is reached only by the Guard, as before.
 *
 * What is answered without a login: the interface's own static files and the login call. Every
 * other route, and the terminal channel, needs a valid session token in the request. One route is
 * not for a person at all: `/mcp` answers a running chat's own Claude Code process, by the token
 * that was made for that process, with readings from the fixed menu and nothing else.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import type { Duplex } from 'node:stream';
import { ACCOUNT_IDS, isAccountId, recommend, type Account, type AccountManager } from './accounts.js';
import { type LoginThrottle, type SessionStore, type Session, type UserStore } from './auth.js';
import { AskError, type AskEngine, scrubChat } from '../ask/engine.js';
import type { ChatHost } from './chat.js';
import { estateTools } from './mcp.js';
import { ViewError, type LiveEstate } from '../collect/live.js';
import type { Watcher } from '../watch/watcher.js';
import { migrations, repoState } from './repos.js';
import { isKind, type Knowledge } from '../store/knowledge.js';
import { SessionError, type SessionHost, type SessionRecord } from './sessions.js';
import { WsConnection, handshakeResponse, validKey } from './ws.js';

export const PORT_MIN = 46100;
/** The interface may use 46100 to 46179. From 46180 up the range belongs to the lanes. */
export const PORT_MAX = 46179;
const MAX_BODY = 64 * 1024;
/** How often every connected account is asked for its login and its usage report. */
const ACCOUNT_CHECK_MS = 15 * 60_000;
const MAX_TERMINALS = 16;
/** Connections that have upgraded but not yet logged in. When full, the oldest is dropped. */
const MAX_WAITING = 8;
const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.json': 'application/json', '.map': 'application/json',
};

export interface AppDeps {
  readonly port: number;
  readonly users: UserStore;
  readonly sessions: SessionStore;
  readonly throttle: LoginThrottle;
  readonly accounts: AccountManager;
  readonly host: SessionHost;
  /** Claude Code as a chat: one process per chat, shown step by step. */
  readonly chat: ChatHost;
  /** One line per call of an estate tool by a chat, or null. */
  readonly toolsLog: string | null;
  /** The collectors and what they read. The interface's only source of estate data. */
  readonly live: LiveEstate;
  /** Questions answered from evidence. It starts nothing itself: the session host runs Claude Code for it. */
  readonly ask: AskEngine;
  /** The index of records, runbooks and registries on this PC. */
  readonly knowledge: Knowledge;
  /** The rules, the incidents and the first diagnosis. It detects and tells; it acts on nothing. */
  readonly watcher: Watcher;
  /** Where the two clones are on this PC, for the Development page. Their files are read; no program is run. */
  readonly clones: Readonly<Record<'MarketMaking' | 'MmAiControl', string>>;
  /** The built interface (ui/dist). */
  readonly uiDir: string;
  readonly version: string;
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function publicRecord(r: SessionRecord): Record<string, unknown> {
  return { id: r.id, kind: r.kind, repo: r.repo, title: r.title, account: r.account, accounts: r.accounts, createdAt: r.createdAt, lastActiveAt: r.lastActiveAt, state: r.state, exitCode: r.exitCode, remote: r.remote === true };
}

/** The views that can be asked for as they were at a moment. */
const REPLAYED: ReadonlySet<string> = new Set(['/api/estate', '/api/live/site', '/api/live/seats', '/api/live/positions', '/api/live/pnl', '/api/live/fills', '/api/live/books', '/api/live/hunters',
  '/api/live/rolls', '/api/live/volbot', '/api/live/reference', '/api/live/timeline', '/api/access', '/api/live/heat', '/api/live/ribbon', '/api/incidents', '/api/incidents/item']);

export class App {
  readonly server: Server;
  private readonly origins: ReadonlySet<string>;
  private readonly hosts: ReadonlySet<string>;
  private readonly uiRoot: string;
  private readonly terminals = new Set<WsConnection>();
  private readonly waiting = new Set<WsConnection>();
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly d: AppDeps) {
    if (!Number.isInteger(d.port) || d.port < PORT_MIN || d.port > PORT_MAX) throw new Error(`the interface port must be ${PORT_MIN} to ${PORT_MAX}`);
    // The numeric address only. "localhost" can also mean ::1, where this server does not listen and
    // another program on this PC could: a page reached that way must never be taken for this one.
    this.hosts = new Set([`127.0.0.1:${d.port}`]);
    this.origins = new Set([`http://127.0.0.1:${d.port}`]);
    this.uiRoot = resolve(d.uiDir);
    this.server = createServer({ maxHeaderSize: 16 * 1024 }, (req, res) => { void this.handle(req, res); });
    this.server.headersTimeout = 10_000;
    this.server.requestTimeout = 30_000;
    this.server.keepAliveTimeout = 5_000;
    this.server.maxConnections = 128;
    this.server.on('upgrade', (req, socket, head: Buffer) => { if (head.length) socket.unshift(head); this.upgrade(req, socket); });
    this.server.on('clientError', (_e, socket) => { socket.destroy(); });
  }

  /** Binds 127.0.0.1 and nothing else. Rejects when the port is taken. */
  start(): Promise<void> {
    return new Promise((ok, fail) => {
      this.server.once('error', fail);
      this.server.listen({ port: this.d.port, host: '127.0.0.1', exclusive: true }, () => {
        this.server.off('error', fail);
        // Ends terminals whose login has ended, keeps the others alive, and records usage readings.
        this.timer = setInterval(() => { this.tick(); }, 15_000);
        this.timer.unref();
        ok();
      });
    });
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    for (const t of [...this.terminals, ...this.waiting]) t.close(1001);
    this.d.sessions.endAll();
    await new Promise<void>((r) => { this.server.close(() => r()); this.server.closeAllConnections(); });
  }

  private readonly terminalTokens = new Map<WsConnection, string>();

  private tick(): void {
    for (const [conn, token] of this.terminalTokens) {
      if (!this.d.sessions.get(token)) conn.close(4401);
      else conn.ping();
    }
    this.d.sessions.sweep();
    try { this.d.accounts.recordUsage(); } catch { /* a history line is not worth stopping for */ }
    // Every connected account is asked for its login and its usage when the Core starts and every fifteen minutes after.
    if (Date.now() - this.lastAccountCheck >= ACCOUNT_CHECK_MS) { this.lastAccountCheck = Date.now(); void this.d.host.checkAccounts().catch(() => { /* shown on the page as not checked */ }); }
  }
  private lastAccountCheck = 0;

  // ---------------------------------------------------------------- requests

  private headers(res: ServerResponse): void {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', [
      "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data:", "font-src 'self'",
      "connect-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'",
    ].join('; '));
  }

  private json(res: ServerResponse, status: number, body: unknown): void {
    const text = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(text) });
    res.end(text);
  }

  private token(req: IncomingMessage): string | null {
    const h = req.headers['authorization'];
    return typeof h === 'string' && h.startsWith('Bearer ') ? h.slice(7) : null;
  }

  private session(req: IncomingMessage): { token: string; session: Session } {
    const token = this.token(req);
    const session = this.d.sessions.get(token);
    if (!token || !session) throw new HttpError(401, 'log in first');
    return { token, session };
  }

  private async body(req: IncomingMessage): Promise<Record<string, unknown>> {
    const type = req.headers['content-type'];
    if (typeof type !== 'string' || !/^application\/json\b/i.test(type)) throw new HttpError(415, 'send JSON');
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const c of req) {
      const chunk = c as Buffer;
      bytes += chunk.length;
      if (bytes > MAX_BODY) throw new HttpError(413, 'too large');
      chunks.push(chunk);
    }
    let j: unknown;
    try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'not JSON'); }
    if (j === null || typeof j !== 'object' || Array.isArray(j)) throw new HttpError(400, 'send a JSON object');
    return j as Record<string, unknown>;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      this.headers(res);
      // The Host check stops a page on another site from reaching this server through a name that
      // resolves to 127.0.0.1; the Origin check stops another local page from calling the API.
      if (!this.hosts.has(String(req.headers.host))) throw new HttpError(421, 'wrong host');
      const origin = req.headers.origin;
      if (origin !== undefined && !this.origins.has(origin)) throw new HttpError(403, 'wrong origin');
      const url = new URL(req.url ?? '/', 'http://local');
      const path = url.pathname;
      const verb = req.method ?? '';
      if (verb !== 'GET' && verb !== 'HEAD' && verb !== 'POST') throw new HttpError(405, 'not allowed');
      if (path === '/mcp') { await this.tools(req, res, verb); return; }
      if (!path.startsWith('/api/')) { if (verb === 'POST') throw new HttpError(405, 'not allowed'); this.file(path, res, verb === 'HEAD'); return; }
      if (verb === 'HEAD') throw new HttpError(405, 'not allowed');
      const out = verb === 'GET' ? await this.read(path, req, url.searchParams) : await this.write(path, req);
      if (res.destroyed) return;
      this.json(res, 200, out);
    } catch (e) {
      if (res.headersSent) { res.destroy(); return; }
      if (e instanceof HttpError || e instanceof SessionError || e instanceof ViewError || e instanceof AskError) { this.json(res, e.status, { error: e.message }); return; }
      this.json(res, 500, { error: 'the Core failed on this request' });
    }
  }

  /**
   * The estate tools of a chat. The caller is not a person and not a page: it is the Claude Code
   * process of one running chat, known by the token written into that process's own private file.
   * A page never calls this (a request that names an origin is refused), and a login does not open it.
   */
  /** The accounts as a reading for a chat: a label, whether it is connected, and how much of each limit is used. Nothing of a login file. */
  private accountLines(): string[] {
    const pct = (w: { usedPct: number | null; resetsAt: number | null; passed: boolean }): string => (w.usedPct === null ? 'not read' : w.passed ? '0 % (the window has reset since the reading)' : `${Math.round(w.usedPct)} %${w.resetsAt !== null ? `, resets ${new Date(w.resetsAt).toISOString().slice(0, 16).replace('T', ' ')} UTC` : ''}`);
    const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
    const login = (a: Account): string => (a.login.state === 'ended' ? 'Claude Code says the login has ENDED' : a.login.state === 'ok' ? `login verified${a.login.expiresAt !== null ? `, ends ${day(a.login.expiresAt)}` : ''}${a.login.tier ? `, plan ${a.login.tier.replace(/_/g, ' ')}` : ''}` : 'login not verified yet');
    return this.d.accounts.list().map((a) => `${a.label}: ${a.connected ? `connected; ${login(a)}` : 'NOT connected'}${a.connected ? `; five-hour limit used ${a.usage.fiveHour.usedPct === null && a.reportAt !== null ? 'not reported by Claude Code for this account' : pct(a.usage.fiveHour)}; weekly limit used ${pct(a.usage.sevenDay)}${a.models.map((m) => `; weekly limit of ${m.name} used ${Math.round(m.usedPct)} %`).join('')}; running now: ${this.d.host.inUse(a.id) + this.d.chat.inUse(a.id)}` : ''}`);
  }

  private async tools(req: IncomingMessage, res: ServerResponse, verb: string): Promise<void> {
    if (req.headers.origin !== undefined) throw new HttpError(403, 'not for a page');
    const chat = this.d.chat.byToken(this.token(req));
    if (!chat) throw new HttpError(401, 'no such chat is running');
    if (verb !== 'POST') throw new HttpError(405, 'not allowed');
    const answer = estateTools(await this.body(req), chat, { live: this.d.live, knowledge: this.d.knowledge, log: this.d.toolsLog, more: { accounts: () => this.accountLines() } });
    if (answer.body === null) { res.writeHead(answer.status, { 'Cache-Control': 'no-store', 'Content-Length': 0 }); res.end(); return; }
    this.json(res, answer.status, answer.body);
  }

  /**
   * The query of a read: only the keys the route names, each once, each a short plain word or number.
   * Anything else is refused, so a route never sees a parameter it did not ask for.
   */
  private query(q: URLSearchParams, allowed: readonly string[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of q) {
      if (!allowed.includes(k) || Object.hasOwn(out, k) || !/^[\w.:-]{1,40}$/.test(v)) throw new HttpError(400, 'bad query');
      out[k] = v;
    }
    return out;
  }

  private read(path: string, req: IncomingMessage, q: URLSearchParams): unknown {
    if (path === '/api/hello') { this.query(q, []); return { name: 'MM AI Control Center', version: this.d.version, users: this.d.users.names().length > 0 }; }
    const { session } = this.session(req);
    const live = this.d.live;
    const number = (v: string | undefined): number | undefined => { if (v === undefined) return undefined; if (!/^\d{1,16}$/.test(v)) throw new HttpError(400, 'bad query'); return Number(v); };
    // A view of the estate can be asked for as it was at a moment (`at`, the time scrubber). It is then made from
    // what was written down, never from the model of now. Only these routes take it; any other refuses it as a bad query.
    let at: number | undefined;
    if (REPLAYED.has(path) && q.has('at')) {
      const all = q.getAll('at');
      if (all.length !== 1) throw new HttpError(400, 'bad query');
      at = number(all[0]);
      q = new URLSearchParams([...q].filter(([k]) => k !== 'at'));
    }
    switch (path) {
      case '/api/live/site': { const p = this.query(q, ['site']); return at === undefined ? live.siteDetail(p['site']) : live.replay('site', p, at); }
      case '/api/live/positions': { const p = this.query(q, ['site', 'book']); return at === undefined ? live.positions(p['site'], p['book'] ?? 'physical') : live.replay('positions', p, at); }
      case '/api/live/history': this.query(q, []); return live.history();
      case '/api/live/heat': { const p = this.query(q, ['site', 'minutes']); return live.heat(p['site'], at, number(p['minutes'])); }
      case '/api/live/ribbon': { const p = this.query(q, ['site', 'instrument', 'minutes']); return live.ribbon(p['site'], number(p['instrument']), at, number(p['minutes'])); }
      case '/api/live/fills': {
        const p = this.query(q, ['site', 'seat', 'strategy', 'before', 'beforeId', 'limit']);
        const before = number(p['before']); const limit = number(p['limit']);
        const f = { ...(p['site'] !== undefined ? { site: p['site'] } : {}), ...(p['seat'] !== undefined ? { seat: p['seat'] } : {}), ...(p['strategy'] !== undefined ? { strategy: p['strategy'] } : {}), ...(before !== undefined ? { beforeTs: before } : {}), ...(p['beforeId'] !== undefined ? { beforeId: p['beforeId'] } : {}), ...(limit !== undefined ? { limit } : {}) };
        return at === undefined ? live.fills(f) : live.replay('fills', f, at);
      }
      case '/api/live/books': { const p = this.query(q, ['site']); return at === undefined ? live.books(p['site']) : live.replay('books', p, at); }
      case '/api/live/hunters': { const p = this.query(q, ['site']); return at === undefined ? live.hunters(p['site']) : live.replay('hunters', p, at); }
      case '/api/live/rolls': { const p = this.query(q, ['site']); return at === undefined ? live.rolls(p['site']) : live.replay('rolls', p, at); }
      case '/api/live/volbot': { const p = this.query(q, ['site']); return at === undefined ? live.volbot(p['site']) : live.replay('volbot', p, at); }
      case '/api/live/reference': { const p = this.query(q, ['site']); return at === undefined ? live.reference(p['site']) : live.replay('reference', p, at); }
      case '/api/live/timeline': {
        const p = this.query(q, ['site', 'kind', 'seat', 'severity', 'before', 'beforeId', 'beforeSite', 'beforeKind', 'limit', 'hours']);
        const before = number(p['before']); const limit = number(p['limit']); const hours = number(p['hours']);
        const f = { ...(p['site'] !== undefined ? { site: p['site'] } : {}), ...(p['kind'] !== undefined ? { kind: p['kind'] } : {}), ...(p['seat'] !== undefined ? { seat: p['seat'] } : {}), ...(p['severity'] !== undefined ? { severity: p['severity'] } : {}), ...(before !== undefined ? { beforeTs: before } : {}), ...(p['beforeId'] !== undefined ? { beforeId: p['beforeId'] } : {}), ...(p['beforeSite'] !== undefined ? { beforeSite: p['beforeSite'] } : {}), ...(p['beforeKind'] !== undefined ? { beforeKind: p['beforeKind'] } : {}), ...(limit !== undefined ? { limit } : {}), ...(hours !== undefined ? { hours } : {}) };
        return at === undefined ? live.timeline(f) : live.replay('timeline', f, at);
      }
      case '/api/access': {
        const p = this.query(q, ['site', 'kind', 'before', 'limit']);
        const kind = p['kind'];
        if (kind !== undefined && kind !== 'all' && kind !== 'sent' && kind !== 'refused' && kind !== 'problem') throw new HttpError(400, 'bad query');
        const before = number(p['before']); const limit = number(p['limit']);
        const f: Parameters<LiveEstate['access']>[0] = { ...(p['site'] !== undefined ? { site: p['site'] } : {}), ...(kind !== undefined ? { kind } : {}), ...(before !== undefined ? { beforeId: before } : {}), ...(limit !== undefined ? { limit } : {}) };
        return at === undefined ? live.access(f) : live.replay('access', { ...f }, at);
      }
      case '/api/incidents': {
        const p = this.query(q, ['open', 'site', 'rule', 'severity', 'limit', 'before']);
        if (p['open'] !== undefined && p['open'] !== 'true' && p['open'] !== 'false') throw new HttpError(400, 'bad query');
        const limit = number(p['limit']); const before = number(p['before']);
        return this.d.watcher.list({ ...(p['open'] !== undefined ? { open: p['open'] === 'true' } : {}), ...(p['site'] !== undefined ? { site: p['site'] } : {}), ...(p['rule'] !== undefined ? { rule: p['rule'] } : {}),
          ...(p['severity'] !== undefined ? { severity: p['severity'] } : {}), ...(limit !== undefined ? { limit } : {}), ...(before !== undefined ? { beforeId: before } : {}) }, at === undefined ? undefined : live.momentOf(at));
      }
      case '/api/incidents/item': {
        const id = number(this.query(q, ['id'])['id']);
        if (id === undefined) throw new HttpError(400, 'bad query');
        return this.d.watcher.item(id, at === undefined ? undefined : live.momentOf(at));
      }
      case '/api/ask/item': {
        const id = this.query(q, ['id'])['id'];
        if (id === undefined) throw new HttpError(400, 'bad query');
        return this.d.ask.item(id);
      }
      case '/api/chat': {
        // The page waits here for the next change of a chat, for at most twenty seconds.
        const p = this.query(q, ['id', 'after']);
        if (p['id'] === undefined) throw new HttpError(400, 'bad query');
        return this.d.chat.poll(p['id'], number(p['after']) ?? 0, 20_000);
      }
      case '/api/knowledge': {
        // The words of a search are free text, so this one route reads its own query: q, kind, limit.
        let text = ''; let kind: string | undefined; let limit: number | undefined;
        const seen = new Set<string>();
        for (const [k, v] of q) {
          if (seen.has(k) || v.length > 200) throw new HttpError(400, 'bad query');
          seen.add(k);
          if (k === 'q') text = v;
          else if (k === 'kind' && isKind(v)) kind = v;
          else if (k === 'limit' && /^\d{1,2}$/.test(v)) limit = Number(v);
          else throw new HttpError(400, 'bad query');
        }
        const found = this.d.knowledge.search({ q: text, ...(isKind(kind) ? { kind } : {}), ...(limit !== undefined ? { limit } : {}) });
        return { ...found, hits: found.hits.map(({ body: _body, ...h }) => h), status: this.d.knowledge.status(), used: this.d.chat.recordsUsed() };
      }
      case '/api/knowledge/doc': {
        const p = this.query(q, ['id', 'from']);
        const doc = this.d.knowledge.doc(number(p['id']) ?? 0, number(p['from']) ?? 1);
        if (!doc) throw new HttpError(404, 'no such document');
        return doc;
      }
      case '/api/chats/search': {
        // The chats in which the words were written. The words are free text, so this route reads its own query like the
        // search of the records: q (1 to 80 characters, used as words to look for and as nothing else) and mode, each once.
        let text = ''; let mode: string | undefined;
        const seen = new Set<string>();
        for (const [k, v] of q) {
          if (seen.has(k) || v.length > 200) throw new HttpError(400, 'bad query');
          seen.add(k);
          if (k === 'q') text = v.trim();
          else if (k === 'mode' && (v === 'trading' || v === 'dev')) mode = v;
          else throw new HttpError(400, 'bad query');
        }
        if (text.length < 1 || text.length > 80) throw new HttpError(400, 'bad query');
        return this.d.chat.search(text, mode);
      }
      default: this.query(q, []);
    }
    switch (path) {
      case '/api/me': return { user: session.user, mode: session.mode, idleLeftMs: this.d.sessions.idleLeftMs(session) };
      case '/api/estate': this.query(q, []); return at === undefined ? live.overview() : live.replay('overview', {}, at);
      case '/api/live/seats': this.query(q, []); return at === undefined ? live.seats() : live.replay('seats', {}, at);
      case '/api/live/pnl': this.query(q, []); return at === undefined ? live.pnl() : live.replay('pnl', {}, at);
      case '/api/live/logins': return live.logins();
      case '/api/settings': return live.settings();
      case '/api/incidents/summary': return this.d.watcher.summary();
      case '/api/incidents/marks': return this.d.watcher.marks(Date.now() - 7 * 86_400_000);
      case '/api/watch/rules': return this.d.watcher.rulesView();
      case '/api/development': return this.development();
      case '/api/accounts': return this.accountsView();
      case '/api/sessions': return this.sessionsView();
      case '/api/ask': return this.d.ask.list();
      case '/api/chats': return this.d.chat.list();
      // What the trading chats remember, as Claude Code keeps it on this PC. Shown as text, scrubbed like a chat.
      case '/api/desk/memory': return { items: this.d.accounts.deskMemory().map((m) => ({ name: m.name, at: m.at, text: scrubChat(m.text).slice(0, 20_000) })) };
      default: throw new HttpError(404, 'no such route');
    }
  }

  /**
   * The state of the code, as far as this PC can say it without running a program or leaving the PC: the two clones
   * from their own files, the build each box reports, the migrations in the clone, the program records in the index.
   * What it cannot read (pull requests, a site's migration ledger, a gate report) is named as not read, with the reason.
   */
  private development(): unknown {
    const mm = this.d.clones.MarketMaking;
    return {
      now: Date.now(),
      repos: [repoState('MarketMaking', mm), repoState('MmAiControl', this.d.clones.MmAiControl)],
      builds: this.d.live.builds(),
      migrations: migrations(mm),
      records: (() => { try { return this.d.knowledge.records(600); } catch { return []; } })().map((r) => ({ id: r.id, source: r.source, path: r.path, title: r.title, lines: r.lines, mtime: r.mtime })),
      index: this.d.knowledge.status(),
      notRead: [
        { what: 'Pull requests and their checks', why: 'They are on GitHub. This application reaches this PC and the lanes to the boxes and nothing else, and this seat has no GitHub login. The branches origin had at the last fetch are listed instead.' },
        { what: 'Pending migrations per site', why: 'The applied migrations are in each box\'s database table trading.schema_migrations, which the read role control_read may not read. Reading it needs a grant in MarketMaking and a named read here; until then only the migrations in the clone are listed.' },
        { what: 'Last gate report', why: 'The gates run on the launching seat and leave no report this application reads.' },
      ],
    };
  }

  private accountsView(): unknown {
    const accounts = this.d.accounts.list();
    return {
      accounts: accounts.map((a) => ({ ...a, inUse: this.d.host.inUse(a.id) + this.d.chat.inUse(a.id) })),
      recommended: recommend(accounts),
      // The account a chat on the default model would be given: a model can be at its own weekly limit while the week has room.
      recommendedFor: { model: this.d.chat.defaultModel(), account: recommend(accounts, this.d.chat.defaultModel()) },
      weeklyStop: 90, checkEveryMs: ACCOUNT_CHECK_MS,
    };
  }

  private sessionsView(): unknown {
    return { sessions: this.d.host.list().map(publicRecord), cap: this.d.host.cap, running: this.d.host.used(), repos: ['MmAiControl', 'MarketMaking'], branches: this.d.host.branches() };
  }

  private async write(path: string, req: IncomingMessage): Promise<unknown> {
    // A header a plain HTML form cannot set: with the JSON type and the Origin check, a request
    // forged from another page does not get this far.
    if (req.headers['x-mmctl'] !== '1') throw new HttpError(400, 'missing header');
    if (path === '/api/login') return this.login(await this.body(req));
    const { token } = this.session(req);
    const b = await this.body(req);
    // A write is something the person did: it counts as activity. Reads (polling) do not.
    this.d.sessions.touch(token);
    switch (path) {
      case '/api/logout':
        this.d.sessions.end(token);
        // The terminals opened with this login close with it, at once.
        for (const [conn, t] of this.terminalTokens) if (t === token) conn.close(4401);
        return { ok: true };
      case '/api/activity': return { ok: true };
      case '/api/collection': {
        // "Pause all collection": any logged-in person may stop the application reading the estate.
        if (typeof b['paused'] !== 'boolean') throw new HttpError(400, 'give paused');
        if (this.d.live.source === 'off') throw new HttpError(409, 'the Core was started without a source: nothing is being read');
        this.d.live.setPaused(b['paused'], this.d.sessions.get(token)?.user ?? 'someone');
        return this.d.live.overview();
      }
      case '/api/settings/rates': { this.d.live.setRates(b['rates']); return this.d.live.settings(); }
      case '/api/settings/display': { this.d.live.setDisplay(b['display']); return this.d.live.settings(); }
      // An incident is acknowledged, noted or closed by a person: these write to the local database and to nothing else.
      case '/api/incidents/ack': return this.d.watcher.ack(b['id'], this.d.sessions.get(token)?.user ?? 'someone');
      case '/api/incidents/note': return this.d.watcher.note(b['id'], b['text'], this.d.sessions.get(token)?.user ?? 'someone');
      case '/api/incidents/close': return this.d.watcher.close(b['id'], this.d.sessions.get(token)?.user ?? 'someone');
      case '/api/incidents/diagnose': return this.d.watcher.diagnose(b['id'], this.d.sessions.get(token)?.user ?? 'someone');
      case '/api/watch/rule': return this.d.watcher.setRule(b['id'], b['setting']);
      case '/api/watch/diagnosis': return this.d.watcher.setDiagnosis(b['diagnosis']);
      case '/api/accounts/label': {
        if (!isAccountId(b['id']) || typeof b['label'] !== 'string') throw new HttpError(400, 'give id and label');
        try { this.d.accounts.setLabel(b['id'], b['label']); } catch (e) { throw new HttpError(400, e instanceof Error ? e.message : 'bad label'); }
        return this.accountsView();
      }
      // A person asks Claude Code about the accounts now: the login of each and its usage report. Nothing is sent to a model.
      case '/api/accounts/check': await this.d.host.checkAccounts(b['id'] === undefined || b['id'] === null ? undefined : b['id']); return this.accountsView();
      case '/api/ask': return this.d.ask.ask(b['question'], this.d.sessions.get(token)?.user ?? 'someone');
      case '/api/ask/cancel': this.d.ask.cancel(b['id']); return { ok: true };
      case '/api/knowledge/rebuild': {
        const r = await this.d.knowledge.build().catch((e: unknown) => { throw new HttpError(500, e instanceof Error ? `the index could not be built: ${e.message.slice(0, 120)}` : 'the index could not be built'); });
        return { result: r, status: this.d.knowledge.status() };
      }
      case '/api/chats': return this.d.chat.create({ mode: b['mode'], repo: b['repo'], title: b['title'], model: b['model'], account: b['account'], permission: b['permission'] }, this.d.sessions.get(token)?.user ?? 'someone');
      case '/api/chat/send': return this.d.chat.send(b['id'], b['text'], this.d.sessions.get(token)?.user ?? 'someone');
      case '/api/chat/permit': return this.d.chat.permit(b['id'], { requestId: b['requestId'], allow: b['allow'], always: b['always'], answers: b['answers'], message: b['message'] });
      case '/api/chat/action': return this.d.chat.action(b['id'], b['action'], b['value']);
      case '/api/desk/memory/forget': return { ok: this.d.accounts.forgetDeskMemory(b['name']) };
      case '/api/accounts/connect': return publicRecord(this.d.host.connect(b['id']));
      case '/api/sessions': return publicRecord(this.d.host.start({ repo: b['repo'], account: b['account'], title: b['title'], remote: b['remote'] }));
      case '/api/sessions/action': return this.action(b);
      default: throw new HttpError(404, 'no such route');
    }
  }

  private async action(b: Record<string, unknown>): Promise<unknown> {
    const id = b['id'];
    if (typeof id !== 'string' || id.length > 64) throw new HttpError(400, 'give id');
    switch (b['action']) {
      case 'stop': await this.d.host.stop(id); return { ok: true };
      case 'resume': return publicRecord(this.d.host.resume(id));
      case 'forget': this.d.host.forget(id); return { ok: true };
      case 'rename': return publicRecord(this.d.host.rename(id, b['title']));
      case 'continue': {
        const r = await this.d.host.continueOn(id, b['account']);
        return { session: publicRecord(r.record), history: r.history, mode: r.mode };
      }
      default: throw new HttpError(400, 'unknown action');
    }
  }

  private async login(b: Record<string, unknown>): Promise<unknown> {
    // The try is claimed before the slow check, so tries sent together are counted together.
    if (!this.d.throttle.begin()) {
      const wait = this.d.throttle.waitSeconds();
      throw new HttpError(429, wait > 0 ? `too many failed logins; try again in ${wait} s` : 'too many logins at once; try again');
    }
    let user: Awaited<ReturnType<UserStore['verify']>>;
    try { user = await this.d.users.verify(b['name'], b['password']); } catch (e) { this.d.throttle.failed(); throw e; }
    if (!user) { this.d.throttle.failed(); throw new HttpError(401, 'wrong name or password'); }
    this.d.throttle.succeeded();
    const { token, session } = this.d.sessions.create(user.name, user.mode);
    return { token, user: session.user, mode: session.mode, idleLeftMs: this.d.sessions.idleLeftMs(session) };
  }

  // ---------------------------------------------------------------- static files

  private file(path: string, res: ServerResponse, headOnly: boolean): void {
    // Anything that is not a file of the built interface gets the page itself (it has its own routes).
    const wanted = /^\/(assets\/[\w.-]+|favicon\.svg)$/.test(path) ? path.slice(1) : 'index.html';
    const full = resolve(join(this.uiRoot, wanted));
    // Only a plain file of the built interface is served: a link is not followed, wherever it points, and a folder on
    // the way that is a link out of the interface's own folder is not walked through either.
    let plain = false;
    try { plain = full.startsWith(this.uiRoot + sep) && lstatSync(full).isFile() && realpathSync(full).startsWith(realpathSync(this.uiRoot) + sep); } catch { /* not there */ }
    if (!plain) {
      if (wanted !== 'index.html') throw new HttpError(404, 'not found');
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('The interface has not been built. Run: npm run build:ui\n');
      return;
    }
    const data = readFileSync(full);
    res.writeHead(200, {
      'Content-Type': TYPES[extname(full)] ?? 'application/octet-stream', 'Content-Length': data.length,
      'Cache-Control': wanted.startsWith('assets/') ? 'private, max-age=31536000, immutable' : 'no-store',
    });
    res.end(headOnly ? undefined : data);
  }

  // ---------------------------------------------------------------- terminal channel

  /** Answers and closes both directions: a refused caller must not be able to keep the socket. */
  private refuse(socket: Duplex, status: number): void {
    socket.end(`HTTP/1.1 ${status} Refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`, () => { socket.destroy(); });
    setTimeout(() => { socket.destroy(); }, 1000).unref();
  }

  private upgrade(req: IncomingMessage, socket: Duplex): void {
    socket.on('error', () => { socket.destroy(); });
    const h = req.headers;
    if (!this.hosts.has(String(h.host)) || typeof h.origin !== 'string' || !this.origins.has(h.origin)) { this.refuse(socket, 403); return; }
    if (req.url !== '/ws/term' || req.method !== 'GET' || String(h.upgrade).toLowerCase() !== 'websocket' || h['sec-websocket-version'] !== '13' || !validKey(h['sec-websocket-key'])) { this.refuse(socket, 400); return; }
    // A connection that has not logged in holds a waiting place, never a terminal place: the oldest
    // waiting one is dropped when they are all taken, so waiting callers cannot keep a person out.
    if (this.waiting.size >= MAX_WAITING) (this.waiting.values().next().value as WsConnection).close(1013);
    socket.write(handshakeResponse(h['sec-websocket-key']));
    const conn = new WsConnection(socket);
    this.waiting.add(conn);
    this.terminal(conn);
  }

  /**
   * One terminal viewer. The first message must carry a valid session token and the id of a running
   * session; until then nothing is attached and nothing typed is accepted.
   */
  private terminal(conn: WsConnection): void {
    let token: string | null = null;
    let id: string | null = null;
    let detach: (() => void) | null = null;
    const deadline = setTimeout(() => { if (!token) conn.close(4401); }, 5000);
    const send = (o: unknown): void => { conn.sendText(JSON.stringify(o)); };
    conn.on({
      onClose: () => {
        clearTimeout(deadline);
        detach?.();
        this.waiting.delete(conn);
        this.terminals.delete(conn);
        this.terminalTokens.delete(conn);
      },
      onText: (text) => {
        let m: Record<string, unknown>;
        try { const j: unknown = JSON.parse(text); if (j === null || typeof j !== 'object' || Array.isArray(j)) throw new Error('shape'); m = j as Record<string, unknown>; } catch { conn.close(1007); return; }
        if (!token) {
          if (m['t'] !== 'auth' || typeof m['token'] !== 'string' || typeof m['id'] !== 'string' || !this.d.sessions.get(m['token'])) { conn.close(4401); return; }
          const rec = this.d.host.get(m['id']);
          if (!rec) { conn.close(4404); return; }
          if (this.terminals.size >= MAX_TERMINALS) { conn.close(1013); return; }
          const granted = m['token'];
          token = granted;
          id = rec.id;
          clearTimeout(deadline);
          this.waiting.delete(conn);
          this.terminals.add(conn);
          this.terminalTokens.set(conn, granted);
          conn.trust();
          const attached = this.d.host.attach(rec.id, {
            // Output stops with the login, not at the next timer tick.
            data: (chunk) => { if (this.d.sessions.get(granted)) conn.sendBinary(chunk); else conn.close(4401); },
            exit: (code) => { send({ t: 'exit', code }); conn.close(1000); },
          });
          if (!attached) { send({ t: 'exit', code: rec.exitCode }); conn.close(1000); return; }
          detach = attached.detach;
          send({ t: 'ready', cols: attached.cols, rows: attached.rows });
          return;
        }
        if (!this.d.sessions.get(token)) { conn.close(4401); return; }
        if (!id) return;
        // Input does not count as activity: a program in the session can make the terminal answer by
        // itself. The page reports a person's key presses and clicks on its own (/api/activity).
        if (m['t'] === 'i' && typeof m['d'] === 'string') this.d.host.write(id, m['d']);
        else if (m['t'] === 'r') this.d.host.resize(id, m['c'], m['r']);
      },
    });
  }
}

export { ACCOUNT_IDS };
