/**
 * The Watcher: judges the rules of `rules.ts` every few seconds, opens an incident when a condition has held
 * for its time, closes it when the condition has cleared, and can ask the AI once for a first diagnosis.
 *
 * It detects and tells. It never acts: nothing here reaches a box, starts a program or sends anything to the
 * estate. What it reads are the facts the live estate already holds; what it writes are incidents in the local
 * database. A first diagnosis is the one-shot answer of `ask/engine.ts` (no tool, evidence gathered by the Core,
 * the answer checked before it is shown): the Watcher hands it a question it composed itself and keeps the text.
 *
 * An incident opens and closes only on readings that are fresh. While a reading is old, or collection is paused,
 * an open incident stays open and says since when it cannot be checked.
 */
import { safeLine, scrubChat } from '../ask/engine.js';
import { ViewError, type LiveEstate } from '../collect/live.js';
import { isSite } from '../sites.js';
import type { IncidentFilter, IncidentRow } from '../store/db.js';
import { NOT_WATCHED, RULES, SEVERITIES, WATCHER, cleanRuleSetting, evaluate, isOn, isRuleId, limitOf, ruleDef, type Finding, type RuleId, type RuleSetting, type RuleSettings, type Severity, type WatchFacts } from './rules.js';

/** The Watcher's own settings: what a person set for the rules and for the first diagnosis, and what a person closed by hand while it still held. */
export type WatchSetting = 'watch.rules' | 'watch.diagnosis' | 'watch.muted';

/** The part of the local database the Watcher uses: incidents and its own two settings. The live estate hands it over. */
export { WATCHER };

export interface WatchStore {
  incidentOpen(i: { rule: string; subject: string; site: string | null; seat: string | null; severity: string; title: string; opened: number; evidence: readonly string[] }): number | null;
  incidentSeen(id: number, ts: number, title: string, evidence: readonly string[]): boolean;
  incidentUnknown(id: number, since: number | null): boolean;
  incidentClose(id: number, ts: number, by: string): boolean;
  incidentAck(id: number, ts: number, by: string): boolean;
  incidentDiagnosis(id: number, json: string): boolean;
  incidentNote(id: number, ts: number, by: string, text: string): boolean;
  incidentNotes(id: number): { id: number; ts: number; by: string; text: string }[];
  incident(id: number): IncidentRow | null;
  incidents(f?: IncidentFilter): IncidentRow[];
  /** How many notes each has; with `at`, how many it had by then. */
  incidentNoteCounts(ids: readonly number[], at?: number): Map<number, number>;
  getSetting(key: WatchSetting): string | null;
  setSetting(key: WatchSetting, value: string): boolean;
}

/** The one-shot answer, as the Watcher needs it. `ask` throws when a question cannot be taken now. */
export interface Diagnoser {
  ask(question: string, by: string): { id: string };
  item(id: string): { state: string; answer: string | null; warnings: string[]; error: string | null; cards: { id: string; title: string }[]; model: string; accountLabel: string; paused: boolean };
}

export interface Diagnosis {
  /** asked: the answer is awaited. done: it is here. failed: the run failed. waiting: it could not be asked yet and is tried again. not asked: it was given up. */
  state: 'asked' | 'done' | 'failed' | 'waiting' | 'not asked';
  askId: string | null; by: string; at: number;
  /** When the answer, or the failure, arrived; null until then. */
  doneAt: number | null;
  answer: string | null; warnings: string[]; cards: { id: string; title: string }[]; error: string | null; model: string | null; account: string | null;
}

export interface DiagnosisSetting { readonly auto: boolean; readonly severities: readonly Severity[] }
const DIAGNOSIS_DEFAULT: DiagnosisSetting = { auto: false, severities: ['critical', 'high'] };

export interface WatcherOptions {
  readonly live: LiveEstate;
  readonly store: WatchStore;
  /** The one-shot answer; absent where no AI is wired (the collect command, some tests). */
  readonly diagnoser?: Diagnoser;
  /** How many Claude accounts are connected and how many have room; absent where it is not known. */
  readonly accounts?: () => { connected: number; usable: number; checked?: number; ended?: number; ends?: readonly number[] } | null;
  readonly now?: () => number;
  readonly everyMs?: number;
}

/**
 * A condition must have been clear this long, on fresh readings, before its incident closes. Hold and clear are times, not
 * counts of readings: for a reading made every few seconds one good read is not the end of it; for one made once a minute
 * or less often (builds, the clock, the lots) a single reading can span the whole time.
 */
export const CLEAR_MS = 20_000;
/** The Watcher asks for at most this many first diagnoses an hour by itself. A person's own request is not counted here; the Ask limit holds for both. */
export const AUTO_PER_HOUR = 6;
/** A diagnosis that could not be asked (another question is running, no account has room) is tried again for this long. */
export const DIAGNOSIS_WAIT_MS = 600_000;
const MAX_NOTE = 1000;
/** Notes one incident can hold: all of them are shown. */
export const MAX_NOTES = 200;
/** An awaited diagnosis is followed for this long after it was asked; then it is given up, so it never stays "asked". */
const DIAGNOSIS_FOLLOW_MS = 3_600_000;
const key = (f: { rule: string; subject: string }): string => `${f.rule}|${f.subject}`;
const SEVERITY_ORDER: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
const isSeverity = (v: unknown): v is Severity => typeof v === 'string' && (SEVERITIES as readonly string[]).includes(v);
/** The words of a finding as they are kept, shown and sent to the AI: no control character, and cleaned like a line of an evidence card (an address, a host name, a secret, crude with a number). */
const clean = (lines: readonly string[]): string[] => lines.map((l) => safeLine(scrubChat(l.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' '))).slice(0, 300));
const said = (e: unknown): string => (e instanceof Error ? e.message : 'failed').slice(0, 200);

export class Watcher {
  private readonly now: () => number;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  /** Since when each condition has been holding without a break, for those not yet open. */
  private readonly pending = new Map<string, number>();
  /** The open incidents by rule and subject, and since when each has been clear. */
  private readonly open = new Map<string, { id: number; clearSince: number | null; unknown: boolean }>();
  /** Closed by a person while the condition still held: not opened again until it has cleared once. */
  private readonly muted = new Set<string>();
  private rules: RuleSettings = {};
  private diagnosis: DiagnosisSetting = DIAGNOSIS_DEFAULT;
  private lastTick: number | null = null;
  private lastFindings: Finding[] = [];
  /** The sites this PC never reached since the Core started: "not read", not news (W5). Their findings are not counted as not judged. */
  private notReached: string[] = [];
  private autoAsked: number[] = [];

  constructor(private readonly o: WatcherOptions) {
    this.now = o.now ?? Date.now;
    this.load();
    // What was open when the Core stopped is still open: it closes when its condition is seen clear, not because of a restart.
    this.adopt(this.now());
  }

  /**
   * Takes up the incidents the database holds open. Two open rows for one rule and subject (a read that failed at a start,
   * so the Watcher opened what was open already) become one: the oldest stays, the others close and say why.
   */
  private adopt(t: number): void {
    const rows = this.o.store.incidents({ open: true, limit: 500 }).sort((a, b) => a.id - b.id);
    for (const r of rows) {
      const k = key(r); const cur = this.open.get(k);
      if (!cur) this.open.set(k, { id: r.id, clearSince: null, unknown: r.unknownSince !== null });
      else if (cur.id !== r.id) this.o.store.incidentClose(r.id, t, 'a duplicate of an open incident');
    }
  }

  private load(): void {
    try {
      const raw: unknown = JSON.parse(this.o.store.getSetting('watch.rules') ?? '{}');
      const out: Partial<Record<RuleId, RuleSetting>> = {};
      if (typeof raw === 'object' && raw !== null) for (const [id, v] of Object.entries(raw)) { const s = cleanRuleSetting(id, v); if (s && isRuleId(id)) out[id] = s; }
      this.rules = out;
    } catch { this.rules = {}; }
    try {
      const d = JSON.parse(this.o.store.getSetting('watch.diagnosis') ?? 'null') as { auto?: unknown; severities?: unknown } | null;
      if (d && typeof d.auto === 'boolean' && Array.isArray(d.severities) && d.severities.every(isSeverity)) this.diagnosis = { auto: d.auto, severities: [...new Set(d.severities)] };
    } catch { this.diagnosis = DIAGNOSIS_DEFAULT; }
    // Closed by hand while the condition held: that holds across a restart of the Core too.
    try {
      const m: unknown = JSON.parse(this.o.store.getSetting('watch.muted') ?? '[]');
      if (Array.isArray(m)) for (const k of m.slice(0, 500)) { const rule = typeof k === 'string' ? k.split('|')[0] : null; if (typeof k === 'string' && k.length <= 120 && isRuleId(rule)) this.muted.add(k); }
    } catch { /* nothing was muted */ }
  }

  private saveMuted(): void { this.o.store.setSetting('watch.muted', JSON.stringify([...this.muted].slice(0, 500))); }

  start(): void {
    if (this.timer || this.stopped) return;
    this.timer = setInterval(() => { try { this.tick(); } catch { /* one bad round is not the end of watching */ } }, this.o.everyMs ?? 5000);
    this.timer.unref();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** The facts of this round, from the live estate: the one thing the Watcher asks of it. */
  private facts(): WatchFacts { return this.o.live.watchFacts(this.o.accounts?.() ?? null); }

  /** One round: judge every rule, open, refresh and close incidents, follow the diagnoses that are awaited. */
  tick(): void {
    if (this.stopped) return;
    const t = this.now();
    const facts = this.facts();
    const findings = evaluate(facts, this.rules);
    this.lastTick = t; this.lastFindings = findings; this.notReached = facts.sites.filter((x) => !x.reached).map((x) => x.site);
    const seen = new Set<string>();
    // One finding that cannot be handled (a row that cannot be written) is not the end of the round for the others.
    for (const f of findings) { seen.add(key(f)); try { this.judge(f, t); } catch { /* tried again next round */ } }
    // An open incident whose rule gave no finding this round: the rule was switched off, or its subject is gone.
    for (const [k, cur] of this.open) {
      if (seen.has(k)) continue;
      const rule = k.split('|')[0];
      if (isRuleId(rule) && !isOn(rule, this.rules)) { if (this.o.store.incidentClose(cur.id, t, 'rule switched off')) this.open.delete(k); continue; }
      cur.clearSince = null;
      if (!cur.unknown && this.o.store.incidentUnknown(cur.id, t)) cur.unknown = true;
    }
    for (const k of [...this.pending.keys()]) if (!seen.has(k)) this.pending.delete(k);
    try { this.followDiagnoses(t); } catch { /* tried again next round */ }
  }

  private judge(f: Finding, t: number): void {
    const k = key(f);
    const cur = this.open.get(k);
    const def = ruleDef(f.rule);
    if (f.state === 'firing') {
      const title = clean([f.title])[0] ?? ''; const evidence = clean(f.evidence);
      if (cur) { cur.clearSince = null; if (this.o.store.incidentSeen(cur.id, t, title, evidence)) cur.unknown = false; return; }
      if (this.muted.has(k)) return;
      // A clock that was set back must not make the hold longer: the hold starts again from now.
      const was = this.pending.get(k);
      const since = was === undefined || was > t ? t : was;
      this.pending.set(k, since);
      if (t - since < def.holdMs) return;
      // What the database already holds open for this rule and subject is this incident: it is taken up, not opened twice.
      const there = this.o.store.incidents({ open: true, rule: f.rule, limit: 500 }).find((r) => r.subject === f.subject);
      if (there) { this.pending.delete(k); this.open.set(k, { id: there.id, clearSince: null, unknown: false }); this.o.store.incidentSeen(there.id, t, title, evidence); return; }
      const id = this.o.store.incidentOpen({ rule: f.rule, subject: f.subject, site: f.site, seat: f.seat, severity: def.severity, title, opened: t, evidence });
      if (id === null) return;
      this.pending.delete(k);
      this.open.set(k, { id, clearSince: null, unknown: false });
      if (this.diagnosis.auto && this.diagnosis.severities.includes(def.severity)) this.want(id, WATCHER, t, true);
    } else if (f.state === 'clear') {
      this.pending.delete(k);
      if (this.muted.delete(k)) this.saveMuted();
      if (!cur) return;
      if (cur.unknown && this.o.store.incidentUnknown(cur.id, null)) cur.unknown = false;
      if (cur.clearSince === null || cur.clearSince > t) cur.clearSince = t;
      if (t - cur.clearSince >= CLEAR_MS && this.o.store.incidentClose(cur.id, t, WATCHER)) this.open.delete(k);
    } else {
      // Not judged: a hold must be unbroken, and an open incident neither closes nor counts as seen.
      this.pending.delete(k);
      if (cur) { cur.clearSince = null; if (!cur.unknown && this.o.store.incidentUnknown(cur.id, t)) cur.unknown = true; }
    }
  }

  // ---------------------------------------------------------------- first diagnosis

  private question(r: IncidentRow): string {
    const where = `${r.site ? r.site.toUpperCase() : 'this PC'}${r.seat ? `, seat ${r.seat}` : ''}`;
    // The words were cleaned when they were kept; they are cleaned again here, because this text leaves the PC.
    const ev = clean([r.evidence.join('; ')])[0]?.slice(0, 420) ?? '';
    return `Incident at ${where}: ${(clean([r.title])[0] ?? '').slice(0, 200)}. The Watcher read: ${ev}. What do the readings of the site, its seats and the timeline of events show about this, what is proven and what is not, and what should a person check first?`.slice(0, 990);
  }

  private setDiagnosisOf(id: number, d: Diagnosis): void { this.o.store.incidentDiagnosis(id, JSON.stringify(d)); }

  /** Asks for the first diagnosis of an incident, or notes that it waits. `auto` is the Watcher's own request, which has its own hourly limit. */
  private want(id: number, by: string, t: number, auto: boolean): Diagnosis {
    const blank = { askId: null, by, at: t, doneAt: null, answer: null, warnings: [], cards: [], error: null, model: null, account: null };
    const row = this.o.store.incident(id);
    if (!row) throw new ViewError('no such incident');
    let d: Diagnosis;
    if (!this.o.diagnoser) d = { ...blank, state: 'not asked', error: 'No AI is wired to this Core.' };
    else if (auto && (this.autoAsked = this.autoAsked.filter((x) => x > t - 3_600_000 && x <= t)).length >= AUTO_PER_HOUR) d = { ...blank, state: 'not asked', error: `The Watcher asks for at most ${AUTO_PER_HOUR} first diagnoses an hour by itself. A person can still ask for this one.` };
    else {
      try {
        const item = this.o.diagnoser.ask(this.question(row), by);
        if (auto) this.autoAsked.push(t);
        d = { ...blank, state: 'asked', askId: item.id };
      } catch (e) {
        // Another question is running, or no account has room: tried again, for a while.
        const prev = row.diagnosis as Diagnosis | null;
        const since = prev && prev.state === 'waiting' ? prev.at : t;
        d = t - since > DIAGNOSIS_WAIT_MS ? { ...blank, at: since, state: 'not asked', error: `It could not be asked: ${said(e)}` } : { ...blank, at: since, state: 'waiting', error: said(e) };
      }
    }
    this.setDiagnosisOf(id, d);
    return d;
  }

  private followDiagnoses(t: number): void {
    // Every incident whose diagnosis is awaited, open or closed, however long ago it closed: an answer that came is always collected.
    const rows = this.o.store.incidents({ awaited: true, limit: 200 });
    for (const r of rows) {
      const d = r.diagnosis as Diagnosis | null;
      if (!d || typeof d !== 'object') continue;
      if ((d.state === 'asked' || d.state === 'waiting') && (t - d.at > DIAGNOSIS_FOLLOW_MS || d.at > t + 60_000)) { this.setDiagnosisOf(r.id, { ...d, state: 'failed', doneAt: t, error: 'No answer came within an hour. It can be asked again.' }); continue; }
      if (d.state === 'waiting') { if (r.closed === null) this.want(r.id, d.by, t, d.by === WATCHER); else this.setDiagnosisOf(r.id, { ...d, state: 'not asked', error: 'The incident closed before it could be asked.' }); continue; }
      if (d.state !== 'asked' || d.askId === null || !this.o.diagnoser) continue;
      let item: ReturnType<Diagnoser['item']>;
      try { item = this.o.diagnoser.item(d.askId); } catch { this.setDiagnosisOf(r.id, { ...d, state: 'failed', doneAt: t, error: 'The question is no longer kept.' }); continue; }
      if (item.state === 'gathering' || item.state === 'thinking') continue;
      const common = { ...d, model: item.model, account: item.accountLabel, cards: item.cards.slice(0, 30).map((c) => ({ id: String(c.id).slice(0, 8), title: String(c.title).slice(0, 160) })) };
      if (item.state === 'done' && item.answer !== null) {
        this.setDiagnosisOf(r.id, { ...common, state: 'done', doneAt: t, answer: scrubChat(item.answer.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, ' ')).slice(0, 12_000), warnings: [...item.warnings.map((w) => String(w).slice(0, 300)).slice(0, 12), ...(item.paused ? ['Collection was paused when this was asked: every reading it rests on was old.'] : [])] });
      } else this.setDiagnosisOf(r.id, { ...common, state: 'failed', doneAt: t, error: (item.error ?? (item.state === 'cancelled' ? 'Cancelled.' : 'The run gave no answer.')).slice(0, 300) });
    }
  }

  // ---------------------------------------------------------------- what a person does

  private idOf(raw: unknown): number {
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 1) throw new ViewError('no such incident');
    return raw;
  }

  private rowOf(raw: unknown): IncidentRow {
    const r = this.o.store.incident(this.idOf(raw));
    if (!r) throw new ViewError('no such incident');
    return r;
  }

  /** A person has seen it. It stays open: only its condition, or a person's "close", ends it. */
  ack(raw: unknown, by: string): Record<string, unknown> {
    const r = this.rowOf(raw);
    if (r.acked === null && !this.o.store.incidentAck(r.id, this.now(), by)) throw new ViewError('the incident could not be saved');
    return this.item(r.id);
  }

  note(raw: unknown, text: unknown, by: string): Record<string, unknown> {
    const r = this.rowOf(raw);
    if (typeof text !== 'string') throw new ViewError('a note is text');
    // The length is that of what was written: cleaning can make a text shorter, and must not make a long one fit.
    if (text.length > MAX_NOTE) throw new ViewError(`a note is 1 to ${MAX_NOTE} characters`);
    // Cleaned like a chat (crude with a number) and, line by line, like an evidence card (an address, a host name, a secret).
    const t = scrubChat(text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, ' ')).split('\n').map((l) => safeLine(l)).join('\n').trim();
    if (t.length === 0 || t.length > MAX_NOTE) throw new ViewError(`a note is 1 to ${MAX_NOTE} characters`);
    if ((this.o.store.incidentNoteCounts([r.id]).get(r.id) ?? 0) >= MAX_NOTES) throw new ViewError(`an incident holds ${MAX_NOTES} notes at most`);
    if (!this.o.store.incidentNote(r.id, this.now(), by, t)) throw new ViewError('the note could not be saved');
    return this.item(r.id);
  }

  /** Closed by hand. While its condition still holds it is not opened again; once the condition has cleared, a new occurrence is a new incident. */
  close(raw: unknown, by: string): Record<string, unknown> {
    const r = this.rowOf(raw);
    if (r.closed !== null) throw new ViewError('the incident is closed already');
    if (!this.o.store.incidentClose(r.id, this.now(), by)) throw new ViewError('the incident could not be saved');
    const k = key(r);
    if (this.open.get(k)?.id === r.id) { this.open.delete(k); this.muted.add(k); this.saveMuted(); }
    return this.item(r.id);
  }

  /** A person asks for the first diagnosis of one incident. One per incident at a time; a finished one can be asked again. */
  diagnose(raw: unknown, by: string): Record<string, unknown> {
    const r = this.rowOf(raw);
    const d = r.diagnosis as Diagnosis | null;
    if (d && (d.state === 'asked' || d.state === 'waiting')) throw new ViewError('a diagnosis of this incident is already awaited');
    if (!this.o.diagnoser) throw new ViewError('no AI is wired to this Core');
    const made = this.want(r.id, by, this.now(), false);
    if (made.state === 'waiting') { this.setDiagnosisOf(r.id, { ...made, state: 'not asked' }); throw new ViewError(`it cannot be asked now: ${made.error ?? 'the AI is busy'}`); }
    return this.item(r.id);
  }

  setRule(id: unknown, raw: unknown): Record<string, unknown> {
    const s = cleanRuleSetting(id, raw);
    if (s === null || !isRuleId(id)) throw new ViewError('not a rule setting');
    const next = { ...this.rules, [id]: s };
    if (!this.o.store.setSetting('watch.rules', JSON.stringify(next))) throw new ViewError('the setting could not be saved');
    this.rules = next;
    return this.rulesView();
  }

  setDiagnosis(raw: unknown): Record<string, unknown> {
    const v = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    if (typeof v['auto'] !== 'boolean' || !Array.isArray(v['severities']) || !v['severities'].every(isSeverity)) throw new ViewError('not a diagnosis setting');
    const next: DiagnosisSetting = { auto: v['auto'], severities: SEVERITIES.filter((s) => (v['severities'] as unknown[]).includes(s)) };
    if (!this.o.store.setSetting('watch.diagnosis', JSON.stringify(next))) throw new ViewError('the setting could not be saved');
    this.diagnosis = next;
    return this.rulesView();
  }

  // ---------------------------------------------------------------- views

  private view(r: IncidentRow, notes: number, at?: number): Record<string, unknown> {
    const d = r.diagnosis as Diagnosis | null;
    // At a moment: what happened to it afterwards is not shown.
    const closed = at !== undefined && r.closed !== null && r.closed > at ? null : r.closed;
    const acked = at !== undefined && r.acked !== null && r.acked > at ? null : r.acked;
    return {
      id: r.id, rule: r.rule, ruleName: isRuleId(r.rule) ? ruleDef(r.rule).name : r.rule, subject: r.subject, site: r.site !== null && isSite(r.site) ? r.site : null, seat: r.seat, severity: r.severity, title: r.title,
      opened: r.opened, closed, closedBy: closed === null ? null : r.closedBy, acked, ackedBy: acked === null ? null : r.ackedBy, lastSeen: r.lastSeen,
      // Not judged since: the reading it rests on is old, or collection is paused. Then "open" means "was open when last seen".
      unknownSince: closed === null && (at === undefined || (r.unknownSince ?? 0) <= at) ? r.unknownSince : null,
      // The words are those of the last time the condition was seen: at a moment before that, the page says so (`wordsAt`).
      evidence: r.evidence, wordsAt: r.lastSeen, notes,
      diagnosis: !d || typeof d !== 'object' || (at !== undefined && d.at > at) ? null
        // At a moment before the answer arrived, it had only been asked.
        : at !== undefined && typeof d.doneAt === 'number' && d.doneAt > at ? { ...d, state: 'asked', doneAt: null, answer: null, warnings: [], cards: [], error: null } : d,
    };
  }

  /** Incidents, newest first; with `at`, as they stood at that moment. */
  list(q: { open?: unknown; site?: unknown; rule?: unknown; severity?: unknown; limit?: unknown; beforeId?: unknown } = {}, at?: number): Record<string, unknown> {
    if (q.open !== undefined && typeof q.open !== 'boolean') throw new ViewError('bad filter');
    if (q.site !== undefined && !isSite(q.site)) throw new ViewError('unknown site');
    if (q.rule !== undefined && !isRuleId(q.rule)) throw new ViewError('unknown rule');
    if (q.severity !== undefined && !isSeverity(q.severity)) throw new ViewError('unknown severity');
    if (q.beforeId !== undefined && (typeof q.beforeId !== 'number' || !Number.isSafeInteger(q.beforeId) || q.beforeId < 1)) throw new ViewError('bad place');
    const limit = typeof q.limit === 'number' && Number.isInteger(q.limit) ? Math.min(500, Math.max(1, q.limit)) : 100;
    const rows = this.o.store.incidents({
      ...(q.open !== undefined ? { open: q.open } : {}), ...(q.site !== undefined ? { site: q.site } : {}), ...(q.rule !== undefined ? { rule: q.rule } : {}), ...(q.severity !== undefined ? { severity: q.severity } : {}),
      ...(q.beforeId !== undefined ? { beforeId: q.beforeId } : {}), ...(at !== undefined ? { at } : {}), limit: limit + 1,
    });
    const shown = rows.slice(0, limit);
    const notes = this.o.store.incidentNoteCounts(shown.map((r) => r.id), at);
    return { now: at ?? this.now(), ...this.state(), rows: shown.map((r) => this.view(r, notes.get(r.id) ?? 0, at)), more: rows.length > limit, ...(at === undefined ? {} : { replay: this.moment(at) }) };
  }

  /** A moment shown again: whether the application was looking then. When it was not, nothing was judged at that moment (H3). */
  private moment(at: number): { at: number; covered: boolean } { return { at, covered: this.o.live.wasLooking(at) }; }

  /** Whether the estate is being judged now, when it last was, and how many findings of the last round could not be told. */
  private state(): Record<string, unknown> {
    // What could not be told of the sites that are read. A box that was never reached (ny5 from this PC) would add its
    // eleven findings to the count for ever, and a real one going blind beside it would not be seen: it is named apart.
    const off = [this.o.live.source === 'off', this.o.live.paused].some(Boolean);
    const counted = this.lastFindings.filter((f) => f.site === null || !this.notReached.includes(f.site));
    return { notJudged: off ? 0 : counted.filter((f) => f.state === 'unknown').length, judged: off ? 0 : counted.filter((f) => f.state !== 'unknown').length, notReached: off ? [] : this.notReached, watching: this.timer !== null || this.lastTick !== null, lastTick: this.lastTick, blind: this.o.live.source === 'off' ? 'nothing is read' : this.o.live.paused ? 'collection is paused' : null, source: this.o.live.source };
  }

  /** For the top bar and the map: what is open now, worst first. */
  summary(): Record<string, unknown> {
    const rows = this.o.store.incidents({ open: true, limit: 500 }).sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) || b.opened - a.opened);
    const by = Object.fromEntries(SEVERITIES.map((s) => [s, rows.filter((r) => r.severity === s).length]));
    return { now: this.now(), ...this.state(), open: rows.length, unacked: rows.filter((r) => r.acked === null).length, bySeverity: by, worst: rows[0]?.severity ?? null, top: rows.slice(0, 40).map((r) => this.view(r, 0)) };
  }

  item(raw: unknown, at?: number): Record<string, unknown> {
    const r = this.rowOf(raw);
    if (at !== undefined && r.opened > at) throw new ViewError('no such incident at that moment');
    const notes = this.o.store.incidentNotes(r.id).filter((n) => at === undefined || n.ts <= at);
    const def = isRuleId(r.rule) ? ruleDef(r.rule) : null;
    return { now: at ?? this.now(), ...this.view(r, notes.length, at), noteList: notes, when: def?.when ?? null, notSeen: def?.notSeen ?? '', canDiagnose: this.o.diagnoser !== undefined, ...(at === undefined ? {} : { replay: this.moment(at) }) };
  }

  /** Marks for the scrubber: when each incident of the last days opened and closed. */
  marks(sinceTs: number): Record<string, unknown> {
    // The newest 400: the scrubber shows 80 of a span at most.
    return { now: this.now(), rows: this.o.store.incidents({ sinceTs, limit: 400 }).map((r) => ({ id: r.id, opened: r.opened, closed: r.closed, severity: r.severity, title: r.title })) };
  }

  rulesView(): Record<string, unknown> {
    const firing = new Map<string, number>(); const unknown = new Map<string, number>(); const clear = new Map<string, number>();
    for (const f of this.lastFindings) { const m = f.state === 'firing' ? firing : f.state === 'unknown' ? unknown : clear; m.set(f.rule, (m.get(f.rule) ?? 0) + 1); }
    return {
      now: this.now(), ...this.state(),
      rules: RULES.map((r) => ({
        id: r.id, name: r.name, when: r.when, severity: r.severity, holdS: r.holdMs / 1000, needsLogin: r.needsLogin, notSeen: r.notSeen,
        on: isOn(r.id, this.rules), limit: 'limit' in r ? { ...r.limit, value: limitOf(r.id, this.rules) } : null,
        // In the last round: how many subjects the condition held for, and for how many it could not be told.
        firing: firing.get(r.id) ?? 0, notJudged: unknown.get(r.id) ?? 0, clear: clear.get(r.id) ?? 0,
      })),
      notWatched: NOT_WATCHED, clearS: CLEAR_MS / 1000,
      diagnosis: { ...this.diagnosis, available: this.o.diagnoser !== undefined, perHour: AUTO_PER_HOUR },
    };
  }
}
