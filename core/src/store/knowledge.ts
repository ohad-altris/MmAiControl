/**
 * The knowledge index: a local full-text index over files that are already on this PC: the program
 * records, runbooks and code registries of the MarketMaking clone, and this repository's own documents.
 *
 * It reads files and nothing else. It never runs a program (not even git), never follows a link out
 * of a root, and never reaches the estate. The index is a cache: `knowledge.db` can be deleted at any
 * time, and the next build writes it again from the files.
 *
 * What is indexed can later be shown on a page and put in a question sent to the AI. So a line is
 * cleaned before it is stored, and the file is never read again to show it:
 *  - a file whose name says it holds credentials or the estate's addresses is not indexed at all;
 *  - an address, an e-mail address and a long opaque value are replaced by a word;
 *  - a line that looks like it carries a secret is withheld;
 *  - a line that names crude together with any number is withheld (hard limit L5).
 */
import { type Dirent, chmodSync, closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { join, sep } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { lineIsNonDisplay, namesCrude } from '../guard/redact.js';
import { NON_DISPLAY_IDS } from '../sites.js';

export const KINDS = ['record', 'runbook', 'registry', 'doc', 'reference'] as const;
export type Kind = (typeof KINDS)[number];
export function isKind(x: unknown): x is Kind {
  return typeof x === 'string' && (KINDS as readonly string[]).includes(x);
}

export const SOURCES = ['MarketMaking', 'MmAiControl', 'References'] as const;
export type SourceName = (typeof SOURCES)[number];

/** Change this when the cleaning rules change: the next build then writes every document again. */
export const RULES_VERSION = 5;
const MAX_FILE_BYTES = 1_500_000;
const MAX_FILES = 3000;
const MAX_DEPTH = 5;
const PASSAGE_CHARS = 1400;
const PASSAGE_SOFT = 900;
const MAX_LINE = 600;
const MAX_RAW_LINE = 20_000;
const MAX_LINES = 20_000;
const MAX_KEY_LINES = 120;
const pause = (): Promise<void> => new Promise<void>((r) => { setImmediate(r); });

/** Where to look, per root. A folder is walked; a file is taken if it exists. Nothing else is read. */
interface Rule { readonly at: string; readonly kind: Kind; readonly ext: readonly string[]; readonly deep: boolean; readonly file?: boolean }
const RULES: Readonly<Record<SourceName, readonly Rule[]>> = {
  MarketMaking: [
    { at: 'docs/program_records', kind: 'record', ext: ['.md'], deep: true },
    { at: 'docs/records', kind: 'record', ext: ['.md'], deep: true },
    { at: 'docs/operations', kind: 'runbook', ext: ['.md'], deep: true },
    { at: 'docs/playbooks', kind: 'runbook', ext: ['.md'], deep: true },
    { at: 'docs/support', kind: 'runbook', ext: ['.md'], deep: true },
    { at: 'docs/deployment', kind: 'runbook', ext: ['.md'], deep: true },
    { at: '.claude/skills', kind: 'runbook', ext: ['.md'], deep: true },
    { at: 'sentinel/OPERATIONS.md', kind: 'runbook', ext: ['.md'], deep: false, file: true },
    { at: 'nexus/src/lib/cancelReasonPolicy.ts', kind: 'registry', ext: ['.ts'], deep: false, file: true },
    { at: 'nexus/src/lib/coverReasonLabels.ts', kind: 'registry', ext: ['.ts'], deep: false, file: true },
    { at: 'nexus/src/lib/refReason.ts', kind: 'registry', ext: ['.ts'], deep: false, file: true },
    { at: 'nexus/src/lib/errorCatalog.json', kind: 'registry', ext: ['.json'], deep: false, file: true },
    // What explains the trading itself (AI enhancement, 2026-12-16): each folder was read before it was listed.
    { at: 'docs/hunter', kind: 'doc', ext: ['.md'], deep: false },
    { at: 'docs/softop_integration', kind: 'doc', ext: ['.md'], deep: false },
    { at: 'docs/oracle', kind: 'doc', ext: ['.md'], deep: false },
    { at: 'docs/phases', kind: 'doc', ext: ['.md'], deep: false },
    { at: 'docs/compliance', kind: 'doc', ext: ['.md'], deep: false },
    { at: 'docs/simulation', kind: 'doc', ext: ['.md'], deep: false },
    { at: 'nyse-oms/docs', kind: 'doc', ext: ['.md'], deep: false },
    { at: 'docs/overview.md', kind: 'doc', ext: ['.md'], deep: false, file: true },
    { at: 'docs/Calculation_Algorithms_and_Decision_Making_Executive_Overview.md', kind: 'doc', ext: ['.md'], deep: false, file: true },
    { at: 'docs/weighted_method_implementation_report_2026-08-10.md', kind: 'doc', ext: ['.md'], deep: false, file: true },
    { at: 'guardian/README.md', kind: 'doc', ext: ['.md'], deep: false, file: true },
    { at: 'softop/rules/README.md', kind: 'doc', ext: ['.md'], deep: false, file: true },
    { at: 'db/migrations/MIGRATIONS.md', kind: 'doc', ext: ['.md'], deep: false, file: true },
    // Plans are left out, but for these four, by name: they hold the only written definitions of the roll seat and of the P&L columns.
    { at: 'docs/plans/roll_seat_native_definitions_2026-09-22.md', kind: 'doc', ext: ['.md'], deep: false, file: true },
    { at: 'docs/plans/pnlapp_1214_feedback_analysis_2026-12-14.md', kind: 'doc', ext: ['.md'], deep: false, file: true },
    { at: 'docs/plans/pnlapp_1214_revision3_2026-12-14.md', kind: 'doc', ext: ['.md'], deep: false, file: true },
    { at: 'docs/plans/pnlapp_1214_revision4_2026-12-14.md', kind: 'doc', ext: ['.md'], deep: false, file: true },
    // More registries: the words the operators' screen has for an alert, a guard, an order state and a hold; the configuration schema; who is phoned.
    { at: 'nexus/src/lib/alertLabels.ts', kind: 'registry', ext: ['.ts'], deep: false, file: true },
    { at: 'nexus/src/lib/guardLabels.ts', kind: 'registry', ext: ['.ts'], deep: false, file: true },
    { at: 'nexus/src/lib/orderStateLabels.ts', kind: 'registry', ext: ['.ts'], deep: false, file: true },
    { at: 'nexus/src/lib/quoterHoldMessages.ts', kind: 'registry', ext: ['.ts'], deep: false, file: true },
    { at: 'proto/quoter_config.proto', kind: 'registry', ext: ['.proto'], deep: false, file: true },
    { at: 'notify/internal/rules/notify_rules.json', kind: 'registry', ext: ['.json'], deep: false, file: true },
    { at: 'softop/params/params.json', kind: 'registry', ext: ['.json'], deep: false, file: true },
    { at: 'docs/architecture', kind: 'doc', ext: ['.md'], deep: true },
    { at: 'docs/specs', kind: 'doc', ext: ['.md'], deep: true },
    { at: 'CLAUDE.md', kind: 'doc', ext: ['.md'], deep: false, file: true },
    { at: 'README.md', kind: 'doc', ext: ['.md'], deep: false, file: true },
    { at: 'ServerAgentGuide.md', kind: 'doc', ext: ['.md'], deep: false, file: true },
  ],
  MmAiControl: [
    // The written references: the glossary and the definitions nobody had written down. Drafts say so in their first lines.
    { at: 'docs/knowledge', kind: 'reference', ext: ['.md'], deep: false },
    { at: 'docs', kind: 'doc', ext: ['.md'], deep: false },
    { at: 'CLAUDE.md', kind: 'doc', ext: ['.md'], deep: false, file: true },
    { at: 'README.md', kind: 'doc', ext: ['.md'], deep: false, file: true },
  ],
  // The generated references (store/references.ts), in the application's own data folder.
  References: [
    { at: 'generated', kind: 'reference', ext: ['.md'], deep: false },
  ],
};

/** A file with one of these in its path is never opened. */
const SENSITIVE_PATH = /build_guide|connectivity|connection_reference|env_setup|credential|secret|password|passwd|token_rotation|(^|\/)\.env|\.pem$|\.key$|id_rsa|id_ed25519/i;

const ADDRESS = /(?<!\d)(?<!\d\.)(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?(?::\d{1,5})?(?!\d)(?!\.\d)/g;
/** A subnet written with a letter for its last parts, like a.b.c.x, and an address written with dashes. */
const PARTIAL_ADDRESS = /(?<!\d)(?<!\d\.)(?:(?:\d{1,3}\.){3}[xX*]|(?:\d{1,3}\.){2}[xX*]\.[xX*])(?![A-Za-z0-9])/g;
const DASHED_ADDRESS = /(?<![\d-])(?:ip-)?\d{1,3}-\d{1,3}-\d{1,3}-\d{1,3}(?![\d-])/g;
const COLON_ADDRESS = /(?<![\w:.])[0-9a-fA-F]{1,4}(?:::?[0-9a-fA-F]{1,4}){3,7}(?![\w:])/g;
/** A name that only resolves inside the estate or the office. */
const HOST = /(?<![A-Za-z0-9.*-])\.?(?:[A-Za-z0-9*-]+\.)+(?:internal|local|lan|corp|intra)(?:\.[A-Za-z0-9-]+)*(?![A-Za-z0-9-])/g;
/** `settings.local.json` is a file, not a host. */
const FILE_END = /\.(?:toml|json|md|ya?ml|ts|js|txt|conf|cfg|ini|env|sh|log|db|sql|py|cpp|h)$/i;
const EMAIL = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,80}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const LONG_HEX = /\b[0-9a-fA-F]{32,}\b/g;
const LONG_OPAQUE = /(?<![A-Za-z0-9+/_=-])(?=[A-Za-z0-9+/_=-]*\d)(?=[A-Za-z0-9+/_=-]*[A-Za-z])[A-Za-z0-9+/_=-]{40,}(?![A-Za-z0-9+/_=-])/g;

/** Words that say a secret follows. The short ones count only as whole words. */
const SECRET_WORD = '(?:pass\\s?(?:word|wd|phrase|code)|secret|token|api[_ -]?key|private[_ -]?key|access[_ -]?key|bearer|authorization|credential|pwd|cookie|(?<![A-Za-z])(?:pw|creds?|jwt)(?![A-Za-z]))s?';
const SECRET_SHAPES: readonly RegExp[] = [
  // the word, then a sign that a value follows: `password: x`, `token = x`, `secret is x`, `password -> x`, `password (x)`
  new RegExp(`${SECRET_WORD}["'\`*]*\\s*(?:[:=]|-+>|=>|\\bis\\b)\\s*["'\`(]?\\S`, 'i'),
  new RegExp(`${SECRET_WORD}\\s*\\(\\s*[^)\\s]{4,}\\s*\\)`, 'i'),
  // `pass: x`, but not the result of a check (`pass: 169`, `PASS = yes`)
  /(?<![A-Za-z])pass\s*[:=]\s*["'`]?(?!\d+(?![A-Za-z])|true|false|yes|no|ok|fail|n\/a|none|-)\S/i,
  // the word, then a quoted phrase
  new RegExp(`pass\\s?(?:word|phrase|code)s?\\s+["'\`][^"'\`]{4,}["'\`]`, 'i'),
  // a user and a password around a slash
  /(?<![A-Za-z])(?:creds?|credentials?|login)\s*[:=]?\s*[^\s/|]{2,}\s*\/\s*[^\s/|]{4,}/i,
  // options of a command line
  /(?<![A-Za-z0-9-])--?(?:pass(?:word|wd|phrase)?|token|secret|api[-_]?key|auth[-_]?token|pw)(?:[= ]\s*|(?![A-Za-z-]))\S/i,
  /(?<![A-Za-z])sshpass(?![A-Za-z])/i,
  /(?<![A-Za-z])(?:mysql|mysqldump|mariadb)(?![A-Za-z]).*\s-p\S/i,
  /\s(?:-u|--user)[= ]?\s{0,4}[^\s:]{1,80}:[^\s@]/,
  // a begin line of a key, and a login inside a link
  /-----BEGIN |:\/\/[^\s/:@]{1,80}:[^\s/@]{1,80}@/,
  // a setting whose name says what it holds
  /(?<![A-Za-z0-9_])(?:PW|JWT)\s*=\s*\S/,
  // values that are keys by their shape
  /(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])/,
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{16,}/,
  /(?<![A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|glpat-[A-Za-z0-9_-]{16,})/,
  /(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]*/,
  // a line that is nothing but one long encoded value
  /^\s*[A-Za-z0-9+/]{40,}={0,2}\s*$/,
];
/** The word, and within a few words a value in quotes or backticks. */
const SECRET_NEAR = new RegExp(`${SECRET_WORD}[^"'\`]{0,60}["'\`]([^"'\`\\s]{5,})["'\`]`, 'gi');
/** In a cell of a table the word must be a whole word: `token`, not `tokenised`. */
const SECRET_CELL = new RegExp(`(?<![A-Za-z])${SECRET_WORD}(?![A-Za-z])`, 'i');
/** A setting whose name says what it holds, like SENTINEL_AUTH or DB_PASSWORD. The name is taken whole first, so a long line costs no more than its length. */
const SETTING = /(?<![A-Za-z0-9_])([A-Z][A-Z0-9_]{1,80})(?![A-Za-z0-9_])(\s*[=:]\s*\S)?/g;
const SETTING_NAME = /KEY|SECRET|TOKEN|PASSW|PASSPHRASE|PWD|JWT|COOKIE|CREDENTIAL|(?:^|_)(?:PASS|AUTH|CREDS?|PW)(?:_|$)/;
function secretSetting(line: string, withValue: boolean): boolean {
  SETTING.lastIndex = 0;
  for (let m = SETTING.exec(line); m !== null; m = SETTING.exec(line)) if ((!withValue || m[2] !== undefined) && SETTING_NAME.test(m[1] as string)) return true;
  return false;
}
/** A cell that is the name of a secret: a few words at most, one of them the word. A sentence that mentions a token is not. */
const secretCell = (cell: string): boolean => cell.split(/\s+/).length <= 3 && (SECRET_CELL.test(cell) || secretSetting(cell, false));
/** A line that ends at the word: the value is on the next line. */
const SECRET_OPENS = new RegExp(`${SECRET_WORD}["'\`*]*\\s*[:=]\\s*[|>]?-?\\s*$`, 'i');

/** A quoted value near a secret word is a value, not a name: it has a digit, and is not a path, an option or a setting's name. */
function looksLikeValue(v: string): boolean {
  return /\d/.test(v) && !/^[A-Z][A-Z0-9_]*$/.test(v) && !/^[-/~.$<{[]/.test(v) && !v.includes('/') && !/^\d{4}-\d{2}-\d{2}/.test(v);
}

function looksSecret(line: string): boolean {
  if (SECRET_SHAPES.some((re) => re.test(line)) || secretSetting(line, true)) return true;
  SECRET_NEAR.lastIndex = 0;
  for (let m = SECRET_NEAR.exec(line); m !== null; m = SECRET_NEAR.exec(line)) if (looksLikeValue(m[1] as string)) return true;
  return false;
}

/** More names of crude than the Guard's scrub knows: the exchange, the other grade, the plain word, a bare root. */
const CRUDE_MORE = /(?<![A-Za-z])(?:NYMEX|Brent|oil)(?![A-Za-z])/i;
const CRUDE_ROOT = /(?<![A-Za-z0-9])\/?(?:M?CL|QM|BZ)\d{0,2}!?(?![A-Za-z0-9-])/;
/** Not prices: a record's own id, a date, a clock time, a mark like [E2], a site's name. Removed before a crude line is tested for a number. */
const NOT_A_NUMBER = /\b[A-Z][A-Z0-9]{0,30}(?:-[A-Z0-9]{1,30}){0,5}-\d{4}\b|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}:\d{2}(?::\d{2})?\b|\[\s*E\d{1,3}(?:\s*[,;]\s*E\d{1,3})*\s*\]|\b[Nn][Yy]5[01]?\b/g;
const SPELLED_NUMBER = /(?<![A-Za-z])(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred)(?![A-Za-z])/i;

/**
 * A long run of letters and digits is a value, not a path or a name, when its characters keep
 * changing between capitals, small letters and digits. In a name they change at the ends of words.
 */
function random(m: string): boolean {
  let changes = 0;
  let pairs = 0;
  const kind = (c: string): number => (c >= '0' && c <= '9' ? 1 : c >= 'A' && c <= 'Z' ? 2 : c >= 'a' && c <= 'z' ? 3 : 0);
  for (let i = 1; i < m.length; i++) {
    const a = kind(m[i - 1] as string);
    const b = kind(m[i] as string);
    if (a === 0 || b === 0) continue;
    pairs += 1;
    if (a !== b) changes += 1;
  }
  return pairs >= 24 && changes / pairs > 0.4;
}

/** True when a line holds a number that could be a price or a quantity. */
export function hasFigure(line: string): boolean {
  const rest = line.replace(NOT_A_NUMBER, ' ');
  return /\d/.test(rest) || SPELLED_NUMBER.test(rest);
}

/** True when a line names crude oil in any of the ways this application knows. */
export function namesCrudeWide(line: string): boolean {
  return namesCrude(line) || CRUDE_MORE.test(line) || CRUDE_ROOT.test(line);
}

/** A text with the local paths in it replaced: an error may be shown on a page. */
export function noPaths(text: string): string {
  return text.replace(/(?:~|\/(?:home|tmp|mnt|var|opt|usr|etc|root|srv|run))\/[^\s'"`),;:]*/g, '[path]');
}

export const WITHHELD_SECRET = '[line withheld: it may hold a secret]';
export const WITHHELD_NON_DISPLAY = '[line withheld: non-display instrument]';
const NON_DISPLAY: ReadonlySet<number> = new Set(Object.values(NON_DISPLAY_IDS).flatMap((ids) => [...ids]));
const NON_DISPLAY_CELLS: ReadonlySet<string> = new Set([...NON_DISPLAY].map(String));
const LISTED_ID = new RegExp(`(?<!\\d)0*(?:${[...NON_DISPLAY].join('|') || 'x'})(?!\\d)`, 'g');

/**
 * The same line with what hides a word taken out: characters that are not shown (zero-width, soft
 * hyphen, direction marks), control characters, and letters and digits in their wide or styled forms.
 */
export function plain(raw: string): string {
  return raw
    .replace(/[^\p{ASCII}…]+/gu, (m) => m.normalize('NFKC'))
    .replace(/\p{Default_Ignorable_Code_Point}|\p{Cf}/gu, '')
    .replace(/(?!\t)[\p{Cc}\p{Zl}\p{Zp}\p{Co}]/gu, ' ');
}

/** One line as it may be stored. `withheld` says the whole line was replaced. */
export function cleanLine(raw: string): { text: string; withheld: boolean } {
  // A line this long is not prose, and the tests below would be slow on it.
  if (raw.length > MAX_RAW_LINE) return { text: WITHHELD_SECRET, withheld: true };
  let line = plain(raw);
  // The tests see the whole line; only what is stored is cut.
  if (looksSecret(line)) return { text: WITHHELD_SECRET, withheld: true };
  if (namesCrudeWide(line) && hasFigure(line)) return { text: WITHHELD_NON_DISPLAY, withheld: true };
  // A listed instrument by its id (`instrument_id=276`), with any other number beside it. The id alone is not a price.
  if (lineIsNonDisplay(line, NON_DISPLAY) && hasFigure(line.replace(LISTED_ID, ' '))) return { text: WITHHELD_NON_DISPLAY, withheld: true };
  line = line
    .replace(HOST, (m) => (FILE_END.test(m) ? m : '[host]')).replace(ADDRESS, '[address]').replace(PARTIAL_ADDRESS, '[address]').replace(DASHED_ADDRESS, '[address]')
    .replace(COLON_ADDRESS, (m) => (m.includes('::') || m.split(':').length >= 6 || (/[a-fA-F]/.test(m) && !/^[0-9:]*$/.test(m)) ? '[address]' : m))
    .replace(EMAIL, '[e-mail]')
    .replace(LONG_HEX, (m) => `${m.slice(0, 9)}…`).replace(LONG_OPAQUE, (m) => (random(m) ? '[long value]' : m));
  if (line.length > MAX_LINE) line = `${line.slice(0, MAX_LINE)} …`;
  return { text: line, withheld: false };
}

const cells = (line: string): string[] => line.split('|').map((c) => c.replace(/[*`]/g, '').trim());
const isRow = (line: string): boolean => /^\s*\|/.test(line) || (line.match(/\|/g)?.length ?? 0) >= 2;
const isRule = (line: string): boolean => /^[\s|:-]+$/.test(line) && line.includes('-');

/**
 * The lines of one text, cleaned. Beyond `cleanLine` it knows what a line alone cannot show:
 *  - a key between its BEGIN and END lines;
 *  - a value on the line after `password:`;
 *  - a table: a row with a secret's name in one cell and something in another; every row under a
 *    heading row that names a secret or crude; a row with a non-display instrument's id in a cell;
 *  - a bare number on the line after one that names crude.
 */
export function cleanLines(raw: readonly string[]): { lines: string[]; withheld: number } {
  const next = cleaner();
  let withheld = 0;
  const lines = raw.map((r) => { const c = next(r); if (c.withheld) withheld += 1; return c.text; });
  return { lines, withheld };
}

/** The cleaning of one text, a line at a time: it remembers what the lines before said. */
export function cleaner(): (raw: string) => { text: string; withheld: boolean } {
  let pem = 0;
  let valueNext = false;
  let table: { secret: boolean; crude: boolean } | null = null;
  let crudeBefore = false;
  return (r: string) => {
    const p = r.length > MAX_RAW_LINE ? '' : plain(r);
    let c = cleanLine(r);
    const blank = p.trim() === '';
    if (pem > 0) {
      c = { text: WITHHELD_SECRET, withheld: true };
      pem = /-----END /.test(p) || pem >= MAX_KEY_LINES ? 0 : pem + 1;
    } else if (/-----BEGIN /.test(p) && !/-----END /.test(p)) {
      pem = 1;
    }
    if (valueNext && !blank) { c = { text: WITHHELD_SECRET, withheld: true }; valueNext = false; }
    if (SECRET_OPENS.test(p)) valueNext = true;
    if (!blank && isRow(p)) {
      const cs = cells(p).filter(Boolean);
      if (table === null) table = { secret: cs.some(secretCell), crude: namesCrudeWide(p) };
      else if (!isRule(p)) {
        if (table.secret && !c.withheld) c = { text: WITHHELD_SECRET, withheld: true };
        if (table.crude && hasFigure(p) && !c.withheld) c = { text: WITHHELD_NON_DISPLAY, withheld: true };
      }
      if (!c.withheld && cs.length >= 2 && cs.some((x) => NON_DISPLAY_CELLS.has(x.replace(/^0+/, '')))) c = { text: WITHHELD_NON_DISPLAY, withheld: true };
    } else {
      table = null;
    }
    // A secret's name in one cell and something in another, in a table or in one line with a bar.
    if (!c.withheld && p.includes('|')) { const cs = cells(p).filter(Boolean); if (cs.length >= 2 && cs.some(secretCell)) c = { text: WITHHELD_SECRET, withheld: true }; }
    if (crudeBefore && !c.withheld && /^[\s$>*|:=-]*[\d.,]+\s*(?:usd|\$)?[\s|*]*$/i.test(p) && /\d/.test(p)) c = { text: WITHHELD_NON_DISPLAY, withheld: true };
    if (!blank) crudeBefore = namesCrudeWide(p);
    return c;
  };
}

export interface Passage { readonly heading: string; readonly from: number; readonly to: number; readonly body: string }

/** Splits cleaned lines into passages: at a heading, and when a passage grows long. Lines count from 1. */
export function passages(lines: readonly string[], markdown: boolean): Passage[] {
  const out: Passage[] = [];
  const trail: string[] = [];
  let from = 1;
  let buf: string[] = [];
  let size = 0;
  let fenced = false;
  const flush = (to: number): void => {
    const body = buf.join('\n').trim();
    // A rule line or a bare heading says nothing by itself.
    if ((body.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 12 && !/^#{1,4}\s[^\n]*$/.test(body)) out.push({ heading: trail.filter(Boolean).join(' › ').slice(0, 300), from, to, body });
    buf = []; size = 0; from = to + 1;
  };
  lines.forEach((line, i) => {
    const n = i + 1;
    if (markdown && /^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const h = markdown && !fenced ? /^(#{1,4})\s+(.*\S)\s*$/.exec(line) : null;
    if (h) {
      flush(n - 1);
      from = n;
      const level = (h[1] as string).length;
      trail.length = level - 1;
      trail[level - 1] = (h[2] as string).replace(/[#*`]/g, '').trim();
    }
    buf.push(line);
    size += line.length + 1;
    if (size >= PASSAGE_CHARS || (size >= PASSAGE_SOFT && line.trim() === '' && !fenced) || (!markdown && buf.length >= 40)) flush(n);
  });
  flush(lines.length);
  return out;
}

const STOP = new Set(['the', 'a', 'an', 'is', 'are', 'was', 'were', 'what', 'why', 'how', 'when', 'where', 'which', 'who', 'of', 'to', 'in', 'on', 'for', 'and', 'or', 'did', 'does', 'do', 'it', 'its', 'this', 'that', 'with', 'my', 'me', 'at', 'by', 'be', 'has', 'have', 'had', 'from', 'as', 'we', 'i', 'our', 'there', 'any', 'not', 'no', 'can', 'if', 'now', 'about', 'tell', 'show', 'please', 'happened', 'mean', 'means', 'each', 'every', 'all', 'some', 'anything', 'something', 'right', 'last', 'latest', 'would', 'should', 'could', 'will', 'after', 'before', 'then', 'than', 'so', 'us', 'you', 'your', 'they', 'their', 'been', 'being', 'into', 'over', 'out', 'up', 'down', 'how', 'many', 'much', 'often', 'thing', 'things', 'run', 'get', 'got', 'may', 'might', 'own']);

/** The words of a question as the index will be asked for them. No operator of the query language survives. */
export function terms(q: string): string[] {
  const seen = new Set<string>();
  for (const w of q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (w.length < 2 || w.length > 40 || STOP.has(w)) continue;
    seen.add(w);
    if (seen.size >= 12) break;
  }
  return [...seen];
}

export interface Hit {
  readonly doc: number; readonly source: SourceName; readonly path: string; readonly kind: Kind; readonly title: string;
  readonly heading: string; readonly from: number; readonly to: number;
  /** A short piece of the passage. The matched words stand between \u0002 and \u0003. */
  readonly snippet: string;
  readonly body: string;
  /** How many of the search's words the passage, its heading or its document's title holds. */
  readonly matched: number;
}

export interface KnowledgeStatus {
  readonly ready: boolean; readonly building: boolean; readonly builtAt: number | null; readonly docs: number; readonly passages: number;
  readonly byKind: Readonly<Record<Kind, number>>; readonly bySource: readonly { source: SourceName; docs: number }[]; readonly withheldLines: number; readonly leftOut: number; readonly roots: readonly { name: SourceName; present: boolean }[];
  readonly error: string | null; readonly lastBuild: BuildResult | null;
}

export interface BuildResult { readonly files: number; readonly changed: number; readonly removed: number; readonly leftOut: readonly { path: string; why: string }[]; readonly ms: number }

export interface KnowledgeOptions {
  /** The index file, or ':memory:'. */
  readonly file: string;
  readonly roots: Readonly<Partial<Record<SourceName, string>>>;
  readonly now?: () => number;
}

interface Found { readonly source: SourceName; readonly rel: string; readonly full: string; readonly kind: Kind; readonly mtime: number; readonly size: number }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS doc (
  id INTEGER PRIMARY KEY, source TEXT NOT NULL, path TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL,
  mtime INTEGER NOT NULL, size INTEGER NOT NULL, lines INTEGER NOT NULL, withheld INTEGER NOT NULL, text TEXT NOT NULL,
  UNIQUE (source, path)
);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE VIRTUAL TABLE IF NOT EXISTS passage USING fts5(
  title, heading, body, path, doc UNINDEXED, lf UNINDEXED, lt UNINDEXED, kind UNINDEXED, tokenize = 'porter unicode61'
);
`;

/**
 * Other names the desk and the records use for the same thing. One word for one word: a search for a word
 * also finds the passages that hold one of its other names. Written by hand from the records' own usage;
 * a pair is here only when both forms mean the same in this estate.
 */
const ALIAS_SETS: readonly (readonly string[])[] = [
  ['pnl', 'profit'], ['realised', 'realized'], ['unrealised', 'unrealized'],
  ['unhedged', 'naked'], ['hedge', 'cover'], ['deadman', 'guardian', 'watchdog'],
  ['rollover', 'roll'], ['fut', 'future', 'futures'],
  ['cfg', 'config', 'configuration'], ['params', 'parameters'], ['param', 'parameter'], ['gw', 'gateway'],
  ['recon', 'reconciliation'], ['halt', 'halted'], ['revcon', 'reversal', 'conversion'],
];
const ALIASES: ReadonlyMap<string, readonly string[]> = (() => {
  const m = new Map<string, string[]>();
  for (const set of ALIAS_SETS) for (const w of set) m.set(w, [...(m.get(w) ?? []), ...set.filter((x) => x !== w)]);
  return m;
})();

export class Knowledge {
  private db: DatabaseSync | null = null;
  private readonly now: () => number;
  private building: Promise<BuildResult> | null = null;
  private error: string | null = null;
  private last: BuildResult | null = null;
  private timer: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(private readonly o: KnowledgeOptions) {
    this.now = o.now ?? Date.now;
    this.open();
  }

  private open(): void {
    const make = (): DatabaseSync => {
      if (this.o.file !== ':memory:' && !existsSync(this.o.file)) closeSync(openSync(this.o.file, 'a', 0o600));
      const db = new DatabaseSync(this.o.file);
      if (this.o.file !== ':memory:') chmodSync(this.o.file, 0o600);
      db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
      db.exec(SCHEMA);
      const v = db.prepare('SELECT v FROM meta WHERE k = ?').get('rules') as { v?: string } | undefined;
      if (v?.v !== String(RULES_VERSION)) {
        db.exec('DELETE FROM passage; DELETE FROM doc; DELETE FROM meta;');
        db.prepare('INSERT INTO meta (k, v) VALUES (?, ?)').run('rules', String(RULES_VERSION));
      }
      return db;
    };
    try { this.db = make(); } catch (e) {
      // The index is a cache. A file that cannot be used is removed and written again.
      try { this.db?.close(); } catch { /* not open */ }
      this.db = null;
      if (this.o.file === ':memory:') { this.error = e instanceof Error ? noPaths(e.message) : 'the index could not be opened'; return; }
      try { for (const tail of ['', '-wal', '-shm']) rmSync(`${this.o.file}${tail}`, { force: true }); this.db = make(); } catch (e2) { this.db = null; this.error = e2 instanceof Error ? noPaths(e2.message) : 'the index could not be opened'; }
    }
  }

  /** Builds now, then looks for changed files every ten minutes. */
  start(everyMs = 600_000): void {
    void this.build().catch(() => { /* kept in status */ });
    this.timer = setInterval(() => { void this.build().catch(() => { /* kept in status */ }); }, everyMs);
    this.timer.unref();
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    try { this.db?.close(); } catch { /* already closed */ }
    this.db = null;
  }

  // ---------------------------------------------------------------- finding files

  private find(): { found: Found[]; leftOut: { path: string; why: string }[] } {
    const found: Found[] = [];
    const leftOut: { path: string; why: string }[] = [];
    const seen = new Set<string>();
    let full = false;
    for (const source of SOURCES) {
      const dir = this.o.roots[source];
      if (!dir || !existsSync(dir)) continue;
      let root: string;
      try { root = realpathSync(dir); } catch { continue; }
      const take = (rel: string, kind: Kind, ext: readonly string[]): void => {
        if (found.length >= MAX_FILES) {
          if (!full) { full = true; leftOut.push({ path: `${source}/${rel}`, why: `the index holds at most ${MAX_FILES} files: this one and every later one is not indexed` }); }
          return;
        }
        const key = `${source}:${rel}`;
        if (seen.has(key) || !ext.some((e) => rel.toLowerCase().endsWith(e))) return;
        seen.add(key);
        if (SENSITIVE_PATH.test(rel)) { leftOut.push({ path: `${source}/${rel}`, why: 'its name says it may hold credentials or addresses' }); return; }
        // The path is shown on the page and sent with a question: a name that cleaning would change is not shown at all.
        if (cleanLine(rel).text !== rel) { leftOut.push({ path: `${source}/(a name that is not shown)`, why: 'its name holds an address, a secret or something non-display' }); return; }
        const at = join(root, rel);
        try {
          const st = lstatSync(at);
          // A link is never followed: what it points at was not chosen by the rules above.
          if (!st.isFile()) { if (st.isSymbolicLink()) leftOut.push({ path: `${source}/${rel}`, why: 'it is a link' }); return; }
          if (!realpathSync(at).startsWith(root + sep)) { leftOut.push({ path: `${source}/${rel}`, why: 'it is outside its repository' }); return; }
          // A second name for a file is a way to bring in one the rules did not choose.
          if (st.nlink !== 1) { leftOut.push({ path: `${source}/${rel}`, why: 'it has more than one name' }); return; }
          if (st.size > MAX_FILE_BYTES) { leftOut.push({ path: `${source}/${rel}`, why: 'it is too large' }); return; }
          found.push({ source, rel, full: at, kind, mtime: Math.floor(st.mtimeMs), size: st.size });
        } catch { /* gone between the listing and the look */ }
      };
      const walk = (rel: string, rule: Rule, depth: number): void => {
        let names: Dirent[];
        try {
          if (!lstatSync(join(root, rel)).isDirectory()) return;
          names = readdirSync(join(root, rel), { withFileTypes: true });
        } catch { return; }
        for (const d of names.sort((a, b) => a.name.localeCompare(b.name))) {
          const child = `${rel}/${d.name}`;
          if (d.isDirectory()) { if (rule.deep && depth < MAX_DEPTH && !d.name.startsWith('.') && d.name !== 'node_modules') walk(child, rule, depth + 1); }
          else if (d.isFile()) take(child, rule.kind, rule.ext);
          else if (d.isSymbolicLink() && rule.ext.some((e) => d.name.toLowerCase().endsWith(e))) leftOut.push({ path: `${source}/${child}`, why: 'it is a link' });
        }
      };
      for (const rule of RULES[source]) {
        if (rule.file) take(rule.at, rule.kind, rule.ext);
        else walk(rule.at, rule, 0);
      }
    }
    return { found, leftOut };
  }

  // ---------------------------------------------------------------- building

  /** Reads what changed since the last build. One build at a time; a second call gets the same one. */
  build(): Promise<BuildResult> {
    if (this.building) return this.building;
    const run = this.buildNow().then(
      (r) => { this.last = r; this.error = null; return r; },
      (e: unknown) => { this.error = e instanceof Error ? noPaths(e.message) : 'the build failed'; throw e; },
    ).finally(() => { this.building = null; });
    this.building = run;
    return run;
  }

  private async buildNow(): Promise<BuildResult> {
    const db = this.db;
    if (!db) throw new Error(this.error ?? 'the index is not open');
    const began = this.now();
    const { found, leftOut } = this.find();
    const have = new Map<string, { id: number; mtime: number; size: number }>();
    for (const r of db.prepare('SELECT id, source, path, mtime, size FROM doc').all() as { id: number; source: string; path: string; mtime: number; size: number }[]) have.set(`${r.source}:${r.path}`, r);
    const st = {
      delPassage: db.prepare('DELETE FROM passage WHERE doc = ?'),
      delDoc: db.prepare('DELETE FROM doc WHERE id = ?'),
      addDoc: db.prepare('INSERT INTO doc (source, path, kind, title, mtime, size, lines, withheld, text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
      addPassage: db.prepare('INSERT INTO passage (title, heading, body, path, doc, lf, lt, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    };
    let changed = 0;
    let removed = 0;
    let since = Date.now();
    for (const f of found) {
      if (this.closed || this.db !== db) break;
      const key = `${f.source}:${f.rel}`;
      const old = have.get(key);
      have.delete(key);
      if (old && old.mtime === f.mtime && old.size === f.size) continue;
      const text = await this.read(f);
      if (this.closed || this.db !== db) break;
      if (text === null) { if (old) { st.delPassage.run(old.id); st.delDoc.run(old.id); removed += 1; } continue; }
      this.store(db, st, f, old?.id, text);
      changed += 1;
      // The Core has other work: give way every few milliseconds.
      if (Date.now() - since > 12) { await pause(); since = Date.now(); }
    }
    if (!this.closed && this.db === db) {
      for (const old of have.values()) {
        if (this.closed || this.db !== db) break;
        st.delPassage.run(old.id); st.delDoc.run(old.id); removed += 1;
        if (Date.now() - since > 12) { await pause(); since = Date.now(); }
      }
    }
    if (!this.closed && this.db === db) {
      db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v').run('builtAt', String(this.now()));
      db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v').run('leftOut', String(leftOut.length));
    }
    return { files: found.length, changed, removed, leftOut: leftOut.slice(0, 200), ms: this.now() - began };
  }

  /**
   * One file as cleaned lines, or null when it is not a plain file of the size the listing saw.
   * The file is opened once, without following a link, and looked at through that one opening.
   * Cleaning gives way to the Core's other work every few milliseconds.
   */
  private async read(f: Found): Promise<{ lines: string[]; withheld: number } | null> {
    let raw: string;
    let fd: number | null = null;
    try {
      fd = openSync(f.full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const st = fstatSync(fd);
      if (!st.isFile() || st.nlink !== 1 || st.size > MAX_FILE_BYTES) return null;
      raw = readFileSync(fd, 'utf8');
    } catch { return null; } finally { if (fd !== null) try { closeSync(fd); } catch { /* closed */ } }
    if (raw.length > MAX_FILE_BYTES * 2 || raw.includes('\u0000')) return null;
    let all = raw.split(/\r?\n/);
    const more = all.length - MAX_LINES;
    if (more > 0) all = all.slice(0, MAX_LINES);
    const lines: string[] = [];
    let withheld = 0;
    let since = Date.now();
    const next = cleaner();
    for (let i = 0; i < all.length; i++) {
      const c = next(all[i] as string);
      if (c.withheld) withheld += 1;
      lines.push(c.text);
      if (i % 20 === 19 && Date.now() - since > 12) { await pause(); since = Date.now(); }
    }
    if (more > 0) lines.push(`[the rest of this file is not indexed: ${more} more lines]`);
    return { lines, withheld };
  }

  private store(db: DatabaseSync, st: Record<'delPassage' | 'delDoc' | 'addDoc' | 'addPassage', StatementSync>, f: Found, oldId: number | undefined, text: { lines: string[]; withheld: number }): void {
    const { lines, withheld } = text;
    const markdown = f.rel.toLowerCase().endsWith('.md');
    const name = (f.rel.split('/').pop() as string).replace(/\.(md|ts|json)$/i, '');
    const first = markdown ? lines.find((l) => /^#\s+\S/.test(l)) : undefined;
    const heading = first ? first.replace(/^#\s+/, '').replace(/[*`]/g, '').trim() : '';
    const title = (heading && !heading.toLowerCase().includes(name.toLowerCase()) ? `${name}: ${heading}` : heading || name).slice(0, 200);
    db.exec('BEGIN');
    try {
      if (oldId !== undefined) { st.delPassage.run(oldId); st.delDoc.run(oldId); }
      const id = Number(st.addDoc.run(f.source, f.rel, f.kind, title, f.mtime, f.size, lines.length, withheld, lines.join('\n')).lastInsertRowid);
      for (const p of passages(lines, markdown)) st.addPassage.run(title, p.heading, p.body, f.rel, id, p.from, p.to, f.kind);
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch { /* nothing open */ }
      throw e;
    }
  }

  // ---------------------------------------------------------------- reading

  status(): KnowledgeStatus {
    const byKind: Record<Kind, number> = { record: 0, runbook: 0, registry: 0, doc: 0, reference: 0 };
    const roots = SOURCES.map((name) => ({ name, present: Boolean(this.o.roots[name] && existsSync(this.o.roots[name])) }));
    const db = this.db;
    if (!db) return { ready: false, building: false, builtAt: null, docs: 0, passages: 0, byKind, bySource: [], withheldLines: 0, leftOut: 0, roots, error: this.error ?? 'the index is closed', lastBuild: this.last };
    try {
      let docs = 0;
      let withheldLines = 0;
      for (const r of db.prepare('SELECT kind, COUNT(*) AS n, SUM(withheld) AS w FROM doc GROUP BY kind').all() as { kind: string; n: number; w: number }[]) {
        if (isKind(r.kind)) byKind[r.kind] = r.n;
        docs += r.n; withheldLines += r.w;
      }
      const bySource = (db.prepare('SELECT source, COUNT(*) AS n FROM doc GROUP BY source ORDER BY n DESC').all() as { source: string; n: number }[]).flatMap((r) => ((SOURCES as readonly string[]).includes(r.source) ? [{ source: r.source as SourceName, docs: r.n }] : []));
      const n = (db.prepare('SELECT COUNT(*) AS n FROM passage').get() as { n: number }).n;
      const meta = new Map((db.prepare('SELECT k, v FROM meta').all() as { k: string; v: string }[]).map((r) => [r.k, r.v]));
      const builtAt = meta.has('builtAt') ? Number(meta.get('builtAt')) : null;
      return { ready: builtAt !== null, building: this.building !== null, builtAt, docs, passages: n, byKind, bySource, withheldLines, leftOut: Number(meta.get('leftOut') ?? 0), roots, error: this.error, lastBuild: this.last };
    } catch (e) {
      return { ready: false, building: false, builtAt: null, docs: 0, passages: 0, byKind, bySource: [], withheldLines: 0, leftOut: 0, roots, error: e instanceof Error ? noPaths(e.message) : 'the index could not be read', lastBuild: this.last };
    }
  }

  /** The best passages for a question. At most three from one document. A word of the desk also finds its other names (`ALIASES`). */
  search(input: { q: string; kind?: Kind; limit?: number; half?: boolean }): { terms: string[]; mode: 'all' | 'any' | 'none'; hits: Hit[] } {
    const words = terms(input.q);
    const db = this.db;
    if (!db || words.length === 0) return { terms: words, mode: 'none', hits: [] };
    const limit = Math.max(1, Math.min(50, Math.floor(input.limit ?? 20)));
    // With `half`, a passage found by some of the words only must hold at least half of them (four are always enough).
    const atLeast = input.half ? (words.length <= 1 ? 1 : Math.min(4, Math.max(2, Math.ceil(words.length * 0.5)))) : 0;
    const stem = (w: string): string => (w.length > 4 ? w.replace(/(?:ing|ed|es|s)$/, '') : w);
    // Each word with its other names: a passage that holds any of them holds the word.
    const groups = words.map((w) => [w, ...(ALIASES.get(w) ?? [])]);
    const stems = groups.map((g) => g.map(stem));
    const ask = (expr: string, ranked: boolean): Hit[] => {
      const rows = (input.kind
        ? db.prepare("SELECT doc, lf, lt, kind, title, heading, path, body, snippet(passage, 2, char(2), char(3), ' … ', 28) AS snip FROM passage WHERE passage MATCH ? AND kind = ? ORDER BY bm25(passage, 6.0, 3.0, 1.0, 4.0) LIMIT 200").all(expr, input.kind)
        : db.prepare("SELECT doc, lf, lt, kind, title, heading, path, body, snippet(passage, 2, char(2), char(3), ' … ', 28) AS snip FROM passage WHERE passage MATCH ? ORDER BY bm25(passage, 6.0, 3.0, 1.0, 4.0) LIMIT 200").all(expr)
      ) as { doc: number; lf: number; lt: number; kind: string; title: string; heading: string; path: string; body: string; snip: string }[];
      const perDoc = new Map<number, number>();
      const sources = new Map<number, SourceName>();
      const hits: Hit[] = [];
      // The rank favours short passages, and every passage carries its document's title. So a passage
      // whose own text holds a word goes first; of a document found by its title alone, the top one.
      const inBody = rows.filter((r) => r.snip.includes('\u0002'));
      const byTitle = rows.filter((r) => !r.snip.includes('\u0002')).sort((x, y) => (x.doc === y.doc ? x.lf - y.lf : 0));
      const seenTitle = new Set<number>(inBody.map((r) => r.doc));
      // When no passage holds every word, the ones that hold more of them go first.
      const count = (r: { title: string; heading: string; body: string }): number => {
        const have = new Set(`${r.title} ${r.heading} ${r.body}`.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
        return stems.filter((g) => g.some((st) => have.has(st) || [...have].some((w) => w.startsWith(st)))).length;
      };
      // The index found every word in a passage of the first search, whatever form the word has there.
      const ordered = [...inBody, ...byTitle.filter((r) => { if (seenTitle.has(r.doc)) return false; seenTitle.add(r.doc); return true; })].map((r) => ({ ...r, matched: ranked ? count(r) : words.length }));
      if (ranked) ordered.sort((x, y) => y.matched - x.matched);
      for (const r of ordered) {
        if (ranked && r.matched < atLeast) continue;
        const n = perDoc.get(r.doc) ?? 0;
        if (n >= 3 || !isKind(r.kind)) continue;
        perDoc.set(r.doc, n + 1);
        if (!sources.has(r.doc)) sources.set(r.doc, ((db.prepare('SELECT source FROM doc WHERE id = ?').get(r.doc) as { source?: string } | undefined)?.source ?? 'MarketMaking') as SourceName);
        hits.push({ doc: r.doc, source: sources.get(r.doc) as SourceName, path: r.path, kind: r.kind, title: r.title, heading: r.heading, from: r.lf, to: r.lt, snippet: r.snip, body: r.body, matched: r.matched });
        if (hits.length >= limit) break;
      }
      return hits;
    };
    const quoted = groups.map((g) => (g.length === 1 ? `"${g[0] as string}"` : `(${g.map((w) => `"${w}"`).join(' OR ')})`));
    try {
      const all = ask(quoted.join(' AND '), false);
      if (all.length > 0 || words.length === 1) return { terms: words, mode: 'all', hits: all };
      return { terms: words, mode: 'any', hits: ask(quoted.join(' OR '), true) };
    } catch {
      return { terms: words, mode: 'none', hits: [] };
    }
  }

  /** The program records in the index, newest file first: for the record browser. Titles and paths as they were stored, no text. */
  records(limit = 600): { id: number; source: SourceName; path: string; title: string; lines: number; mtime: number }[] {
    const db = this.db;
    if (!db) return [];
    const n = Number.isInteger(limit) ? Math.min(1000, Math.max(1, limit)) : 600;
    return (db.prepare("SELECT id, source, path, title, lines, mtime FROM doc WHERE kind = 'record' ORDER BY mtime DESC, path DESC LIMIT ?").all(n) as { id: number; source: string; path: string; title: string; lines: number; mtime: number }[])
      .map((r) => ({ id: r.id, source: r.source as SourceName, path: r.path, title: r.title, lines: r.lines, mtime: r.mtime }));
  }

  /** A document as it was stored: cleaned lines, never the file itself. A window of at most 400 lines. */
  doc(id: number, from = 1): { id: number; source: SourceName; path: string; kind: Kind; title: string; lines: number; withheld: number; from: number; text: string[] } | null {
    const db = this.db;
    if (!db || !Number.isInteger(id) || id < 1) return null;
    const r = db.prepare('SELECT id, source, path, kind, title, lines, withheld, text FROM doc WHERE id = ?').get(id) as { id: number; source: string; path: string; kind: string; title: string; lines: number; withheld: number; text: string } | undefined;
    if (!r || !isKind(r.kind)) return null;
    const start = Math.max(1, Math.min(Number.isInteger(from) ? from : 1, Math.max(1, r.lines)));
    return { id: r.id, source: r.source as SourceName, path: r.path, kind: r.kind, title: r.title, lines: r.lines, withheld: r.withheld, from: start, text: r.text.split('\n').slice(start - 1, start - 1 + 400) };
  }
}
