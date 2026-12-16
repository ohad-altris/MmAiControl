/**
 * Generated references: plain documents made from the MarketMaking source by fixed rules, for the
 * knowledge index. No AI writes them and no program is run for them: a few named files are opened
 * once, for reading, without following a link, and what they declare is laid out as text.
 *
 *  - the alert catalogue: every alert Nexus has words for, with those words, and who the notify
 *    router tells;
 *  - the quoter parameter dictionary: every field of the quoter configuration with its own comment;
 *  - the table guide: every table the migrations create, its columns and their comments;
 *  - the API list: every route each service registers, with the comment above it.
 *
 * Each line names the file it came from. The index cleans the result like any other document
 * (addresses, secrets, crude with a number), so nothing passes here that a runbook could not carry.
 * What is written goes into the application's own data folder, never into a clone.
 */
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MAX_BYTES = 3_000_000;

/** A file of the clone, read once without following a link. Null when it is not a plain file of a sensible size. */
function read(root: string, rel: string): string | null {
  let fd: number | null = null;
  try {
    fd = openSync(join(root, rel), constants.O_RDONLY | constants.O_NOFOLLOW);
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.size > MAX_BYTES) return null;
    return readFileSync(fd, 'utf8');
  } catch { return null; } finally { if (fd !== null) try { closeSync(fd); } catch { /* closed */ } }
}

const one = (s: string): string => s.replace(/\s+/g, ' ').trim();
/** The comment lines straight above a line, as one sentence. */
function above(lines: readonly string[], i: number, mark: RegExp): string {
  const out: string[] = [];
  for (let k = i - 1; k >= 0 && out.length < 14; k--) {
    const l = (lines[k] as string).trim();
    if (!mark.test(l)) break;
    out.unshift(l.replace(mark, '').trim());
  }
  return one(out.join(' '));
}
const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

// ---------------------------------------------------------------- alerts

/** The string a run of quoted pieces joined by `+` spells. */
function literal(src: string): string {
  const parts = [...src.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)].map((m) => (m[1] ?? m[2] ?? m[3] ?? '').replace(/\\(['"`\\])/g, '$1').replace(/\\n/g, ' '));
  return one(parts.join(''));
}

export interface AlertEntry { readonly subject: string; readonly short: string; readonly long: string; readonly file: string }

/** Every `'subject': { short: '…', long: '…' }` of a labels file. */
export function alertEntries(text: string, file: string): AlertEntry[] {
  const out: AlertEntry[] = [];
  const re = /['"]([A-Za-z0-9_.*>:-]{3,80})['"]\s*:\s*\{\s*short\s*:\s*((?:'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"))\s*,\s*long\s*:\s*((?:\s*(?:'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`)\s*\+?)+)/g;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) out.push({ subject: m[1] as string, short: literal(m[2] as string), long: literal(m[3] as string), file });
  return out;
}

interface NotifyRule { readonly subject: string; readonly label: string; readonly severity: string; readonly about: string }
function notifyRules(text: string | null): NotifyRule[] {
  if (text === null) return [];
  try {
    const j = JSON.parse(text) as { rules?: unknown };
    return (Array.isArray(j.rules) ? j.rules : []).flatMap((raw): NotifyRule[] => {
      const r = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
      const subject = typeof r['subject'] === 'string' ? r['subject'] : '';
      if (!subject) return [];
      const sev = r['severity'] !== null && typeof r['severity'] === 'object' ? (r['severity'] as Record<string, unknown>) : {};
      return [{ subject, label: typeof r['label'] === 'string' ? r['label'] : '', severity: one([typeof sev['from'] === 'string' ? `from ${sev['from']}` : '', typeof sev['value'] === 'string' ? sev['value'] : '', typeof r['cap'] === 'string' ? `capped at ${r['cap']}` : ''].filter(Boolean).join(' ')), about: typeof r['_about'] === 'string' ? one(r['_about']) : '' }];
    });
  } catch { return []; }
}
/** Whether a NATS-style pattern ('*' one token, '>' the rest, a token ending in '*' a prefix) matches a subject. */
export function subjectMatches(pattern: string, subject: string): boolean {
  const p = pattern.split('.'); const s = subject.split('.');
  for (let i = 0; i < p.length; i++) {
    const t = p[i] as string;
    if (t === '>') return true;
    if (s[i] === undefined) return false;
    if (t === '*') continue;
    if (t.endsWith('*') ? !(s[i] as string).startsWith(t.slice(0, -1)) : t !== s[i]) return false;
  }
  return p.length === s.length;
}

export function alertCatalogue(files: readonly { file: string; text: string }[], notify: string | null): string {
  const rules = notifyRules(notify);
  const entries = files.flatMap((f) => alertEntries(f.text, f.file));
  const out = ['# Alert catalogue', '', 'Every alert the operators\' screen (Nexus) has words for: the subject it arrives under, the label shown, and what it means in Nexus\'s own words. Where the notify router has a rule for the subject, its rule is given: that router decides who is phoned. Made from the source by fixed rules; the source file is named with each alert.', ''];
  for (const e of entries.sort((a, b) => a.subject.localeCompare(b.subject))) {
    const rule = rules.find((r) => subjectMatches(r.subject, e.subject));
    out.push(`## ${e.short || e.subject}`, '', `Alert subject: ${e.subject}`, `Meaning: ${e.long || 'no description is written in the source'}`);
    if (rule) out.push(`Notify router: rule "${rule.subject}"${rule.label ? `, label ${rule.label}` : ''}${rule.severity ? `, severity ${rule.severity}` : ''}${rule.about ? `. ${cut(rule.about, 300)}` : ''}`);
    out.push(`Source: ${e.file}`, '');
  }
  if (rules.length) {
    out.push('## Notify router rules', '', 'The rules of the notify router in the order they are tried; the first that matches wins. Source: notify/internal/rules/notify_rules.json', '');
    for (const r of rules) out.push(`- ${r.subject}${r.label ? ` (label ${r.label})` : ''}${r.severity ? `: severity ${r.severity}` : ''}${r.about ? `. ${cut(r.about, 240)}` : ''}`);
    out.push('');
  }
  return out.join('\n');
}

// ---------------------------------------------------------------- quoter parameters

export function parameterDictionary(proto: string, file: string): string {
  const lines = proto.split('\n');
  const out = ['# Quoter parameter dictionary', '', `Every field of the quoter configuration as Sentinel sends it to the engine, with the comment written beside it in the schema. Made from ${file} by fixed rules. A field's tag is its number in the schema. Ranges are enforced by Sentinel's validators, which this document does not hold.`, ''];
  let block: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const l = (lines[i] as string).trim();
    const open = /^(message|enum)\s+(\w+)\s*\{/.exec(l);
    if (open) { block = open[2] as string; const note = above(lines, i, /^\/\/+/); out.push(`## ${open[1] === 'enum' ? 'Values of' : 'Fields of'} ${block}`, '', ...(note ? [cut(note, 600), ''] : [])); continue; }
    if (l === '}') { if (block) out.push(''); block = null; continue; }
    if (!block) continue;
    const field = /^(?:(repeated|optional)\s+)?([\w.]+)\s+(\w+)\s*=\s*(\d+)\s*(?:\[[^\]]*\])?\s*;\s*(?:\/\/\s*(.*))?$/.exec(l);
    const value = /^(\w+)\s*=\s*(-?\d+)\s*;\s*(?:\/\/\s*(.*))?$/.exec(l);
    if (field) {
      const note = one([above(lines, i, /^\/\/+/), field[5] ?? ''].join(' '));
      out.push(`- ${field[3] as string} (${field[1] ? `${field[1]} ` : ''}${field[2] as string}, tag ${field[4] as string}, in ${block})${note ? `: ${cut(note, 900)}` : ''}`);
    } else if (value) {
      const note = one([above(lines, i, /^\/\/+/), value[3] ?? ''].join(' '));
      out.push(`- ${value[1] as string} = ${value[2] as string} (a value of ${block})${note ? `: ${cut(note, 500)}` : ''}`);
    }
  }
  return out.join('\n');
}

// ---------------------------------------------------------------- tables

interface Table { name: string; file: string; comment: string; columns: Map<string, { type: string; comment: string; file: string }> }

function sqlText(src: string): string {
  return one([...src.matchAll(/'((?:[^']|'')*)'/g)].map((m) => (m[1] as string).replace(/''/g, '\'')).join(''));
}

export function tableGuide(files: readonly { file: string; text: string }[]): string {
  const tables = new Map<string, Table>();
  const get = (name: string, file: string): Table => { const k = name.toLowerCase().replace(/"/g, ''); let t = tables.get(k); if (!t) { t = { name: k, file, comment: '', columns: new Map() }; tables.set(k, t); } return t; };
  const NOT_A_COLUMN = /^(?:primary|foreign|unique|constraint|check|exclude|like|partition|\))/i;
  for (const f of files) {
    // Comments would hide a statement's end or pass for a column.
    const text = f.text.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of text.matchAll(/CREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w."]+)\s*\(([\s\S]*?)\)\s*(?:PARTITION\s+BY[^;]*|WITH\s*\([^;]*\)|TABLESPACE[^;]*)?;/gi)) {
      const t = get(m[1] as string, f.file);
      // Split on the commas that are not inside brackets.
      let depth = 0; let cur = ''; const parts: string[] = [];
      for (const ch of m[2] as string) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch; }
      parts.push(cur);
      for (const p of parts.map(one).filter(Boolean)) {
        if (NOT_A_COLUMN.test(p)) continue;
        const c = /^"?(\w+)"?\s+(.+)$/.exec(p);
        if (c && !t.columns.has((c[1] as string).toLowerCase())) t.columns.set((c[1] as string).toLowerCase(), { type: cut(c[2] as string, 120), comment: '', file: f.file });
      }
    }
    for (const m of text.matchAll(/ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?([\w."]+)\s+([\s\S]*?);/gi)) {
      for (const a of (m[2] as string).matchAll(/ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"?(\w+)"?\s+([^,;]+)/gi)) {
        const t = tables.get((m[1] as string).toLowerCase().replace(/"/g, ''));
        if (t && !t.columns.has((a[1] as string).toLowerCase())) t.columns.set((a[1] as string).toLowerCase(), { type: cut(one(a[2] as string), 120), comment: '', file: f.file });
      }
    }
    for (const m of text.matchAll(/COMMENT\s+ON\s+(TABLE|COLUMN)\s+([\w."]+)\s+IS\s+((?:\s*'(?:[^']|'')*')+)\s*;/gi)) {
      const name = (m[2] as string).toLowerCase().replace(/"/g, '');
      if ((m[1] as string).toUpperCase() === 'TABLE') { const t = tables.get(name); if (t) t.comment = sqlText(m[3] as string); }
      else { const at = name.lastIndexOf('.'); const t = tables.get(name.slice(0, at)); const c = t?.columns.get(name.slice(at + 1)); if (c) c.comment = sqlText(m[3] as string); }
    }
  }
  const out = ['# Database table guide', '', `The tables the migrations of MarketMaking create (db/migrations, ${files.length} files read), each with its columns as declared and the comments written in the migrations. It is the schema as the source declares it, not a reading of a box's database: a box may not have applied the latest migrations. Made by fixed rules.`, ''];
  for (const t of [...tables.values()].sort((a, b) => a.name.localeCompare(b.name))) {
    out.push(`## Table ${t.name}`, '', `Created in ${t.file}.${t.comment ? ` ${cut(t.comment, 700)}` : ''}`, '');
    for (const [name, c] of t.columns) out.push(`- ${name} (${c.type})${c.comment ? `: ${cut(c.comment, 500)}` : ''}${c.file !== t.file ? ` [added in ${c.file}]` : ''}`);
    out.push('');
  }
  return out.join('\n');
}

// ---------------------------------------------------------------- routes

export function apiList(service: string, files: readonly { file: string; text: string }[]): string {
  const out = [`# API of ${service}`, '', `Every route ${service} registers in the source files named below, with the comment written above it. Made by fixed rules from the route registrations: a path built at run time is not here. Where a file registers its routes on a group handed to it, the path is written ‹group›/…: the group is the service's API prefix (/api/v1 in the main file of each service) with whatever login and role checks that group carries. This is what the service offers, not what the control room reads: the control room sends only the GET routes on its own allow-list.`, ''];
  for (const f of files) {
    const lines = f.text.split('\n');
    // A group's prefix: `api := router.Group("/api/v1")`, and groups made from groups.
    const prefix = new Map<string, string>();
    for (const l of lines) { const g = /(\w+)\s*:?=\s*(\w+)\.Group\(\s*"([^"]*)"/.exec(l); if (g) prefix.set(g[1] as string, `${prefix.get(g[2] as string) ?? ''}${g[3] as string}`); }
    const rows: string[] = [];
    lines.forEach((l, i) => {
      const m = /(\w+)\.(GET|POST|PUT|DELETE|PATCH)\(\s*"([^"]*)"\s*,\s*([^\n]*)/.exec(l);
      if (!m) return;
      const handler = (m[4] as string).replace(/\)\s*$/, '').split(',').pop()?.trim() ?? '';
      const note = above(lines, i, /^\/\/+/);
      rows.push(`- ${m[2] as string} ${prefix.get(m[1] as string) ?? (/^(?:router|r|engine|e|app)$/.test(m[1] as string) ? '' : '‹group›')}${m[3] as string}${/^[\w.]+$/.test(handler) ? ` (handler ${handler})` : ''}${note ? `: ${cut(note, 400)}` : ''}`);
    });
    if (rows.length) out.push(`## Routes registered in ${f.file}`, '', ...rows, '');
  }
  return out.join('\n');
}

// ---------------------------------------------------------------- writing them

const ALERT_FILES = ['alertLabels.ts', 'guardLabels.ts', 'orderStateLabels.ts', 'quoterHoldMessages.ts', 'boxAlerts.ts', 'carryCheckAlerts.ts', 'cfeBudgetAlerts.ts', 'cmeMsgBudgetAlerts.ts', 'deltaAlert.ts', 'engineRecordsAlerts.ts', 'hedgeMarketHoldAlerts.ts', 'latencyAlerts.ts', 'notifyAlerts.ts', 'relayAlerts.ts', 'rollHedgeAlerts.ts', 'rollHunterAlerts.ts', 'validReferenceHoldAlerts.ts', 'venueNotOpenHoldAlerts.ts', 'volbotAlerts.ts', 'wardenAlerts.ts'].map((n) => `nexus/src/lib/${n}`);
/** Where each service registers routes: its main file, and every file of its handler folder that is not a test. */
const ROUTE_DIRS: Readonly<Record<string, { readonly files: readonly string[]; readonly dirs: readonly string[] }>> = {
  Meridian: { files: ['meridian/cmd/meridian/main.go', 'meridian/cmd/meridian/softop_routes.go'], dirs: ['meridian/internal/handler'] },
  Sentinel: { files: ['sentinel/cmd/sentinel/main.go'], dirs: ['sentinel/internal/handler'] },
  Pulse: { files: ['pulse/cmd/pulse/main.go'], dirs: ['pulse/internal/handler'] },
  Conduit: { files: ['conduit/cmd/conduit/main.go'], dirs: ['conduit/internal/handler'] },
};

export interface ReferencesResult { readonly written: string[]; readonly skipped: string[] }

/**
 * Writes the generated references into `outDir` from the clone at `clone`. A reference whose source is not
 * there is skipped and its old copy left as it is. Returns what was written, by file name.
 */
export function writeReferences(clone: string, outDir: string): ReferencesResult {
  const written: string[] = []; const skipped: string[] = [];
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const put = (name: string, text: string | null): void => {
    if (text === null) { skipped.push(name); return; }
    const f = join(outDir, name);
    try { if (readFileSync(f, 'utf8') === text) { written.push(name); return; } } catch { /* not there yet */ }
    writeFileSync(`${f}.tmp`, text, { mode: 0o600 });
    renameSync(`${f}.tmp`, f);
    written.push(name);
  };
  const texts = (rels: readonly string[]): { file: string; text: string }[] => rels.flatMap((rel) => { const t = read(clone, rel); return t === null ? [] : [{ file: rel, text: t }]; });

  const alerts = texts(ALERT_FILES);
  put('alert_catalogue.md', alerts.some((a) => alertEntries(a.text, a.file).length > 0) ? alertCatalogue(alerts, read(clone, 'notify/internal/rules/notify_rules.json')) : null);

  const proto = read(clone, 'proto/quoter_config.proto');
  put('quoter_parameter_dictionary.md', proto === null ? null : parameterDictionary(proto, 'proto/quoter_config.proto'));

  let sql: string[] = [];
  try { if (lstatSync(join(clone, 'db', 'migrations')).isDirectory()) sql = readdirSync(join(clone, 'db', 'migrations')).filter((n) => /^\d{3}[\w.-]*\.sql$/.test(n)).sort().slice(0, 600); } catch { /* no migrations folder */ }
  const migrations = texts(sql.map((n) => `db/migrations/${n}`));
  put('database_table_guide.md', migrations.length ? tableGuide(migrations) : null);

  for (const [service, where] of Object.entries(ROUTE_DIRS)) {
    const more = where.dirs.flatMap((d) => { try { return lstatSync(join(clone, d)).isDirectory() ? readdirSync(join(clone, d)).filter((n) => /^[\w.-]+\.go$/.test(n) && !n.endsWith('_test.go')).sort().slice(0, 400).map((n) => `${d}/${n}`) : []; } catch { return []; } });
    const files = texts([...where.files, ...more]);
    put(`api_${service.toLowerCase()}.md`, files.length ? apiList(service, files) : null);
  }
  return { written, skipped };
}
