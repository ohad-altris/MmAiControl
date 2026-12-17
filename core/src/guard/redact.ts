/**
 * Non-display scrub (hard limit L5).
 *
 * NYMEX crude is licensed non-display: no crude price may be stored, shown, logged or sent to the AI
 * from this PC. Every answer passes through `scrubBody` before anything else sees it.
 *
 * What protects the licence, in order:
 *  1. The engine never publishes a non-display instrument's ticks to the office (CLWARDEN-1209).
 *  2. The Guard refuses to ask for a non-display instrument by id.
 *  3. This scrub, a second fence over whatever an answer still carries. It removes what NAMES crude
 *     (a listed instrument id under an id-like key, or a crude symbol) together with the object or
 *     tuple around it, and it fails closed: an answer it cannot read on a JSON route is not returned.
 *
 * It is a pattern match, so it has limits, and they are deliberate:
 *  - A bare number is never treated as an id. `[[276, 71.2]]` passes, because 276 could be anything.
 *  - It prefers dropping too much. A row whose `source` is 276 is dropped even if that is not an
 *    instrument. Every answer reports how many items were dropped, so a drop is never silent.
 */

const CRUDE_SYMBOL = /(?<![A-Za-z0-9])(?:M?CL|QM|BZ)(?:[FGHJKMNQUVXZ]\d{1,4}(?:[CP]\d+)?|=F|1!)(?![A-Za-z0-9])/i;
// The generic forms of a data vendor: `CL1`, `CL1 Comdty`, `CL Comdty`. In capitals only, as a vendor writes them: in small
// letters the same shape is an ordinary word of a program (`bz2`), and one such word must not take a whole answer.
const CRUDE_GENERIC = /(?<![A-Za-z0-9])(?:M?CL|QM|BZ)(?:\d{1,2}(?:\s+(?:Comdty|COMDTY))?|\s+(?:Comdty|COMDTY))(?![A-Za-z0-9])/;
/** The root alone, in capitals, as the key of a map or an element of a list: `{"CL": …}`, `["CL", 71.2]`. */
const ROOT_ALONE = /^(?:M?CL|QM|BZ)$/;
const CRUDE_WORD = /(?<![A-Za-z])(?:WTI|crude)(?![A-Za-z])/i;
const BARE_ROOT = /^\s*(?:M?CL|QM|BZ)\s*$/i;
/** The root as a whole token inside a value that is known to be a symbol: `CL.F27`, `NYMEX:CL`. */
const ROOT_TOKEN = /(?<![A-Za-z0-9])(?:M?CL|QM|BZ)(?![A-Za-z0-9])/i;
/** Text: a symbol-like key whose value is the bare root, `symbol=CL` or `symbol="CL"`. */
const TEXT_ROOT = /(?<![A-Za-z0-9])["']?(?:[A-Za-z_]*symbol|sym|ticker|root|contract|underlying|inst(?:r|rument)?)["']?\s*[:=]{1,2}\s*["']?(?:M?CL|QM|BZ)(?![A-Za-z0-9])/i;

/**
 * Text: a listed id as the value of an id-like key. Keys: inst, instrument and their _id/_ids/_no
 * forms with any prefix; src, source, id, iid as whole words; sec_id / security_id.
 * Separators: = == : or a space, with optional quotes and brackets around the value.
 */
const TEXT_ID = new RegExp(
  '(?:' +
    '(?<![A-Za-z0-9_])["\']?(?:src|source|id|iid)' +
    '|(?<![A-Za-z0-9])["\']?[A-Za-z_]*inst(?:r|rument)?(?:_?(?:ids?|no|num|uid|idx))?' +
    '|(?<![A-Za-z0-9])["\']?sec(?:urity)?_?id' +
  ')["\']?\\s*(?:[:=]{1,2}|\\s)\\s*[\\[("\'+\\s]*0*(\\d+)(?!\\d)',
  'gi',
);

/** JSON keys (lower-cased, punctuation removed) whose value is an instrument id. */
const ID_KEYS = new Set([
  'inst', 'instid', 'instno', 'instrument', 'instrumentid', 'instrumentids', 'instrumentuid', 'iid',
  'secid', 'securityid', 'src', 'source', 'sourceid', 'contractid', 'underlyingid',
]);
/** JSON keys whose string value is a symbol. */
const SYMBOL_KEYS = new Set(['symbol', 'sym', 'ticker', 'instrumentsymbol', 'name', 'contract', 'root', 'underlying', 'code']);
/** An object with a bare `id` is treated as an instrument row only when it also looks like one. */
const INSTRUMENT_ROW_HINTS = new Set(['symbol', 'sym', 'ticker', 'exchange', 'ticksize', 'expirydate', 'root']);

const MAX_DEPTH = 64;

export class ScrubError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScrubError';
  }
}

export interface ScrubResult<T> {
  readonly value: T;
  /** Number of lines, objects, entries or tuples removed. */
  readonly dropped: number;
}

const norm = (key: string): string => key.toLowerCase().replace(/[^a-z0-9]/g, '');
// The same family of keys the text pattern knows: inst, instr, instrument with their id/no/num/uid/idx forms and any prefix.
/** A key whose value is a symbol: the listed ones, and any that says so in its name (`bloomberg_underlier`, `future_ticker`, `product`). */
const isSymbolKey = (n: string): boolean => SYMBOL_KEYS.has(n) || /symbol|ticker|underl|root|product/.test(n);
const isIdKey = (n: string): boolean => ID_KEYS.has(n) || /inst(?:r|rument)?(?:ids?|no|num|uid|idx)?$/.test(n);

export function namesCrude(s: string): boolean {
  return CRUDE_SYMBOL.test(s) || CRUDE_GENERIC.test(s) || CRUDE_WORD.test(s);
}

export function lineIsNonDisplay(line: string, ids: ReadonlySet<number>): boolean {
  if (namesCrude(line) || TEXT_ROOT.test(line)) return true;
  if (ids.size === 0) return false;
  TEXT_ID.lastIndex = 0;
  for (let m = TEXT_ID.exec(line); m !== null; m = TEXT_ID.exec(line)) {
    if (ids.has(Number(m[1]))) return true;
  }
  return false;
}

export function scrubText(text: string, ids: ReadonlySet<number>): ScrubResult<string> {
  let dropped = 0;
  const kept: string[] = [];
  for (const line of text.split(/\r\n|\n|\r/)) {
    if (lineIsNonDisplay(line, ids)) dropped++;
    else kept.push(line);
  }
  return { value: kept.join('\n'), dropped };
}

function asId(v: unknown): number | null {
  if (typeof v === 'number') return Number.isInteger(v) ? v : null;
  if (typeof v === 'string') {
    const m = /^\s*\+?(\d{1,9})(?:\.0+)?\s*$/.exec(v);
    return m ? Number(m[1]) : null;
  }
  return null;
}

function valueHasId(v: unknown, ids: ReadonlySet<number>): boolean {
  if (Array.isArray(v)) return v.some((el) => valueHasId(el, ids));
  // An instrument given as an object: {"instrument": {"id": 276}}.
  if (v !== null && typeof v === 'object') return Object.entries(v).some(([k, x]) => (norm(k) === 'id' || isIdKey(norm(k))) && valueHasId(x, ids));
  const id = asId(v);
  return id !== null && ids.has(id);
}

function objectIsNonDisplay(o: Record<string, unknown>, ids: ReadonlySet<number>): boolean {
  let bareId: unknown;
  let looksLikeInstrument = false;
  for (const [k, v] of Object.entries(o)) {
    const n = norm(k);
    if ((isSymbolKey(n) || isIdKey(n)) && typeof v === 'string' && v.length <= 40 && (namesCrude(v) || BARE_ROOT.test(v) || ROOT_TOKEN.test(v))) return true;
    if (ids.size > 0 && isIdKey(n) && valueHasId(v, ids)) return true;
    if (n === 'id') bareId = v;
    if (INSTRUMENT_ROW_HINTS.has(n)) looksLikeInstrument = true;
  }
  return ids.size > 0 && looksLikeInstrument && bareId !== undefined && valueHasId(bareId, ids);
}

const DROP = Symbol('drop');

function walk(v: unknown, ids: ReadonlySet<number>, count: { n: number }, depth: number): unknown {
  if (depth > MAX_DEPTH) throw new ScrubError('answer is nested too deeply to check');
  if (typeof v === 'string') {
    if (namesCrude(v)) { count.n++; return DROP; }
    return v;
  }
  if (Array.isArray(v)) {
    // The bare root beside a number in one tuple: `["CL", 71.2]`. Alone, two letters are not taken for crude.
    if (v.some((el) => typeof el === 'string' && ROOT_ALONE.test(el.trim())) && v.some((el) => typeof el === 'number')) { count.n++; return DROP; }
    const out: unknown[] = [];
    for (const el of v) {
      const w = walk(el, ids, count, depth + 1);
      if (w !== DROP) { out.push(w); continue; }
      // A string that names crude inside a tuple or a column: the numbers beside it are its data.
      if (typeof el === 'string') return DROP;
    }
    return out;
  }
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (objectIsNonDisplay(o, ids)) { count.n++; return DROP; }
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(o)) {
      // A map keyed by instrument id, e.g. {"276": ...}, or by symbol.
      const keyId = asId(k);
      if ((keyId !== null && ids.has(keyId)) || namesCrude(k) || ROOT_ALONE.test(k)) { count.n++; continue; }
      const w = walk(val, ids, count, depth + 1);
      // A field that named crude takes its whole object with it: the price must not outlive its label.
      if (w === DROP) return DROP;
      Object.defineProperty(out, k, { value: w, enumerable: true, writable: true, configurable: true });
    }
    return out;
  }
  return v;
}

/** An instrument key as a box writes it in a list of keys: a decimal id, or a symbol (it starts with a letter, so it is never a price). */
const PLAIN_KEY = /^(?:\d{1,9}|[A-Za-z][A-Za-z0-9._ -]{0,39})$/;

/**
 * A top-level field a route declares to be a list of instrument keys (`keyLists` of its rule, after its handler was
 * read): ids and symbols, nothing beside them. The general rule drops a whole tuple for one crude name in it, because
 * the numbers beside the name are its data, and the object around the tuple with it. In a list of keys there is no
 * data beside the name, so here the crude keys alone are taken out: a crude symbol, and a listed id (which the
 * general rule would have let through as a bare number). A list that holds anything but plain keys is not such a
 * list: it is left to the general rule, which drops it whole.
 */
function cleanKeyLists(value: unknown, ids: ReadonlySet<number>, keyLists: readonly string[], count: { n: number }): unknown {
  if (keyLists.length === 0 || value === null || typeof value !== 'object' || Array.isArray(value)) return value;
  const o = value as Record<string, unknown>;
  let out: Record<string, unknown> | null = null;
  for (const name of keyLists) {
    if (!Object.hasOwn(o, name)) continue;
    const list = o[name];
    if (!Array.isArray(list) || !list.every((x): x is string => typeof x === 'string' && PLAIN_KEY.test(x))) continue;
    const kept = list.filter((x) => { const id = asId(x); return !(namesCrude(x) || BARE_ROOT.test(x) || ROOT_TOKEN.test(x) || (id !== null && ids.has(id))); });
    if (kept.length === list.length) continue;
    count.n += list.length - kept.length;
    out ??= { ...o };
    Object.defineProperty(out, name, { value: kept, enumerable: true, writable: true, configurable: true });
  }
  return out ?? value;
}

/** Returns a copy with everything that names a non-display instrument removed. */
export function scrubJson(value: unknown, ids: ReadonlySet<number>, keyLists: readonly string[] = []): ScrubResult<unknown> {
  const count = { n: 0 };
  const w = walk(cleanKeyLists(value, ids, keyLists, count), ids, count, 0);
  return { value: w === DROP ? null : w, dropped: count.n };
}

export interface ScrubbedBody {
  readonly text: string;
  /** Present when the body was read as JSON. */
  readonly json: unknown;
  readonly isJson: boolean;
  readonly dropped: number;
}

/**
 * Scrubs one answer body.
 *  - kind 'json': the body must be JSON; if it is not, ScrubError (the answer is withheld).
 *  - kind 'text' or 'auto': JSON when it parses as JSON, otherwise line by line.
 */
export function scrubBody(body: string, kind: 'json' | 'text' | 'auto', ids: ReadonlySet<number>, keyLists: readonly string[] = []): ScrubbedBody {
  const clean = body.charCodeAt(0) === 0xfeff ? body.slice(1) : body;
  const trimmed = clean.trim();
  if (kind === 'json' || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let parsed: unknown;
    let ok = true;
    try { parsed = JSON.parse(trimmed); } catch { ok = false; }
    if (ok) {
      const sc = scrubJson(parsed, ids, keyLists);
      return { text: JSON.stringify(sc.value), json: sc.value, isJson: true, dropped: sc.dropped };
    }
    if (kind === 'json') throw new ScrubError('answer of a JSON route is not JSON');
  }
  const sc = scrubText(clean, ids);
  return { text: sc.value, json: undefined, isJson: false, dropped: sc.dropped };
}
