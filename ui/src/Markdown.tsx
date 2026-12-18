import { memo, useEffect, useMemo, useRef, useState } from 'react';

// What Claude Code writes is shown formatted, as its own window shows it, and never as HTML: every
// part below becomes a React element with text inside. A link is shown as its words and its address;
// it is not clickable, because the page opens nothing outside this PC. The only links made here go
// to this application's own pages (a site, the seats), from a name the text itself holds.
//
// With `desk` (a trading chat) the words of the desk are marked: a site, a seat, and the state words
// the readings use (OLD, not read, HALTED …). A mark changes how a word looks, never what it says.

/** A line longer than this is shown as it is: formatting a very long line costs more than it gives. */
const MAX_INLINE = 4000;

const SITE_PAGE: Readonly<Record<string, string>> = { AUR: 'aur', NY51: 'ny51', NY5: 'ny5' };
/** State words as the readings write them. Case matters: "off" in a sentence is not the state OFF. */
const BAD_WORDS = ['HALTED', 'REFUSED', 'BLOCKED', 'FROZEN', 'CLOSED', 'OFF', 'DOES NOT match', 'NOT compliant', 'KILL SWITCH', 'ORPHAN', 'VOIDED', 'MISMATCH', 'STALE', 'DISABLED', 'PAUSED'];
const WARN_WORDS = ['OLD READING', 'OLD', 'not read', 'NOT read', 'withheld', 'NOT CHECKED', 'not reachable', 'NOT listed', 'draft, not confirmed by the desk'];
const OK_WORDS = ['fresh'];
const esc = (w: string): string => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const DESK = new RegExp(`(?<![A-Za-z0-9_])(?:(${Object.keys(SITE_PAGE).join('|')})|(SP_SECTORS|CREDIT_FUTURES|CRYPTO_CFE|(?<=\\bseat )(?:MM|ROLL))|(${BAD_WORDS.map(esc).join('|')})|(${WARN_WORDS.map(esc).join('|')})|(${OK_WORDS.join('|')}))(?![A-Za-z0-9_])`, 'g');

/** Plain text, with the desk's words marked when asked. */
function words(text: string, key: string, desk: boolean): JSX.Element[] {
  if (!desk || text.length > MAX_INLINE) return [<span key={key}>{text}</span>];
  const out: JSX.Element[] = [];
  let last = 0;
  let n = 0;
  DESK.lastIndex = 0;
  for (let m = DESK.exec(text); m !== null; m = DESK.exec(text)) {
    if (m.index > last) out.push(<span key={`${key}w${n++}`}>{text.slice(last, m.index)}</span>);
    const k = `${key}w${n++}`;
    if (m[1] !== undefined) out.push(<a key={k} className={`dchip site ${SITE_PAGE[m[1]] as string}`} href={`#/sites/${SITE_PAGE[m[1]] as string}`}>{m[1]}</a>);
    else if (m[2] !== undefined) out.push(<a key={k} className="dchip seat" href="#/seats">{m[2]}</a>);
    else out.push(<span key={k} className={`dchip ${m[3] !== undefined ? 'bad' : m[4] !== undefined ? 'warn' : 'ok'}`}>{m[0]}</span>);
    last = m.index + m[0].length;
  }
  if (out.length === 0) return [<span key={key}>{text}</span>];
  if (last < text.length) out.push(<span key={`${key}w${n}`}>{text.slice(last)}</span>);
  return out;
}

/** One line of a reading, with the desk's words marked. */
export function DeskLine({ text }: { text: string }): JSX.Element {
  return <>{words(text, 'd', true)}</>;
}

function inline(text: string, key: string, desk: boolean): JSX.Element[] {
  if (text.length > MAX_INLINE) return [<span key={`${key}long`}>{text}</span>];
  const out: JSX.Element[] = [];
  const re = /(`+)([^`\n]+?)\1|\*\*([^*\n]+?)\*\*|(?<![\w*])\*(?=\S)([^*\n]{1,400}?)(?<=\S)\*(?!\w)|(?<![\w_])_([^_\n]+?)_(?!\w)|~~([^~\n]+?)~~|\[([^\]\n]{1,300}?)\]\(([^)\s]{1,2000}?)\)/g;
  let last = 0;
  let n = 0;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    if (m.index > last) out.push(...words(text.slice(last, m.index), `${key}t${n++}`, desk));
    const k = `${key}m${n++}`;
    if (m[2] !== undefined) out.push(<code key={k}>{m[2]}</code>);
    else if (m[3] !== undefined) out.push(<strong key={k}>{inline(m[3], k, desk)}</strong>);
    else if (m[4] !== undefined) out.push(<em key={k}>{inline(m[4], k, desk)}</em>);
    else if (m[5] !== undefined) out.push(<em key={k}>{inline(m[5], k, desk)}</em>);
    else if (m[6] !== undefined) out.push(<s key={k}>{m[6]}</s>);
    else out.push(<span key={k} className="mdlink">{m[7]}{m[8] && m[8] !== m[7] ? <span className="mdurl"> ({m[8]})</span> : null}</span>);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(...words(text.slice(last), `${key}t${n}`, desk));
  return out;
}

const cells = (line: string): string[] => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

/** The figure a cell holds, when it holds one and nothing else (bold marks, a sign, separators, a percent or a unit letter aside). */
function figure(cell: string): number | null {
  const t = cell.replace(/\*\*|__|`/g, '').replace(/[\s,  ]/g, '').replace(/^\((.*)\)$/, '-$1').replace(/^−/, '-');
  const m = /^([+-]?)(?:[$€£])?(\d+(?:\.\d+)?)(?:%|[kKmM]|s|ms)?$/.exec(t);
  return m ? Number(`${m[1] === '-' ? '-' : ''}${m[2] as string}`) : null;
}

/**
 * A button that copies a text of the page (an answer as it was written, a table as tab-separated text, a block of code)
 * and says in words whether it did. The text is the Core's own; nothing is rendered from it.
 */
export function CopyButton({ text, what }: { text: string | (() => string); what: string }): JSX.Element {
  const [said, setSaid] = useState<'ok' | 'bad' | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const say = (r: 'ok' | 'bad'): void => { setSaid(r); if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => { setSaid(null); }, 2500); };
  const run = (): void => {
    const t = typeof text === 'function' ? text() : text;
    // A browser that gives the page no clipboard, or refuses, copied nothing: that is said.
    if (!navigator.clipboard) { say('bad'); return; }
    navigator.clipboard.writeText(t).then(() => { say('ok'); }, () => { say('bad'); });
  };
  return <button type="button" className={`mdcopy${said ? ` said ${said}` : ''}`} aria-label={said === null ? `Copy ${what}` : undefined} aria-live="polite" onClick={run}>{said === 'ok' ? 'Copied' : said === 'bad' ? 'Could not copy' : 'Copy'}</button>;
}

/** A table: figures to the right, losses and gains in colour, a click on a heading sorts by it. */
function Table({ head, rows, desk, k }: { head: string[]; rows: string[][]; desk: boolean; k: string }): JSX.Element {
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null);
  const numeric = useMemo(() => head.map((_, c) => { const filled = rows.map((r) => r[c] ?? '').filter((x) => x !== '' && !/^(?:not read|n\/a|-|–|—)$/i.test(x.replace(/\*\*/g, ''))); return filled.length > 0 && filled.filter((x) => figure(x) !== null).length >= filled.length * 0.7; }), [head, rows]);
  // A column of results (P&L, a total, a difference) shows its sign in colour; a column of counts does not.
  const signed = useMemo(() => head.map((h, c) => numeric[c] === true && /p\s?&\s?l|pnl|profit|loss|total|realis|realiz|net|diff|change|gap|drift/i.test(h)), [head, numeric]);
  const shown = useMemo(() => {
    if (!sort) return rows;
    const { col, dir } = sort;
    const val = (r: string[]): number | string => (numeric[col] ? figure(r[col] ?? '') ?? Number.NEGATIVE_INFINITY : (r[col] ?? '').replace(/\*\*/g, '').toLowerCase());
    return [...rows].sort((a, b) => { const x = val(a); const y = val(b); return (x < y ? -1 : x > y ? 1 : 0) * dir; });
  }, [rows, sort, numeric]);
  const tsv = (): string => [head, ...shown].map((r) => r.map((c) => c.replace(/\*\*|`/g, '')).join('\t')).join('\n');
  return (
    <div className="mdtable">
      <div className="mdscroll"><table>
        <thead><tr>{head.map((c, j) => (
          <th key={j} className={numeric[j] ? 'num' : undefined} aria-sort={sort?.col === j ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
            <button type="button" className="mdsort" title="Sort by this column" onClick={() => { setSort((s) => (s?.col === j ? (s.dir === 1 ? { col: j, dir: -1 } : null) : { col: j, dir: 1 })); }}>{inline(c, `${k}h${j}`, false)}{sort?.col === j ? <span aria-hidden="true">{sort.dir === 1 ? ' ▴' : ' ▾'}</span> : null}</button>
          </th>
        ))}</tr></thead>
        <tbody>{shown.map((r, j) => <tr key={j}>{head.map((_, c) => {
          const v = numeric[c] ? figure(r[c] ?? '') : null;
          const cls = [numeric[c] ? 'num' : '', signed[c] && v !== null && v < 0 ? 'neg' : '', signed[c] && v !== null && v > 0 ? 'pos' : ''].filter(Boolean).join(' ');
          return <td key={c} className={cls || undefined}>{inline(r[c] ?? '', `${k}r${j}c${c}`, desk)}</td>;
        })}</tr>)}</tbody>
      </table></div>
      <CopyButton text={tsv} what="this table" />
    </div>
  );
}

/** A code block with its strings, comments and numbers in colour. Words are not looked up: a block is not parsed as a language. */
function code(body: string, key: string): JSX.Element[] {
  if (body.length > 60_000) return [<span key={key}>{body}</span>];
  const out: JSX.Element[] = [];
  const re = /(\/\/[^\n]*|#[^\n]*|--\s[^\n]*|\/\*[\s\S]*?\*\/)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)|(?<![\w.])(-?\d+(?:\.\d+)?)(?![\w.])/g;
  let last = 0;
  let n = 0;
  for (let m = re.exec(body); m !== null; m = re.exec(body)) {
    if (m.index > last) out.push(<span key={`${key}c${n++}`}>{body.slice(last, m.index)}</span>);
    out.push(<span key={`${key}c${n++}`} className={m[1] !== undefined ? 'tk-com' : m[2] !== undefined ? 'tk-str' : 'tk-num'}>{m[0]}</span>);
    last = m.index + m[0].length;
  }
  if (last < body.length) out.push(<span key={`${key}c${n}`}>{body.slice(last)}</span>);
  return out;
}

const CALLOUTS: Readonly<Record<string, { cls: string; label: string }>> = {
  NOTE: { cls: 'note', label: 'Note' }, TIP: { cls: 'note', label: 'Tip' }, IMPORTANT: { cls: 'key', label: 'Key point' }, WARNING: { cls: 'warn', label: 'Warning' },
  CAUTION: { cls: 'bad', label: 'Caution' }, ACTION: { cls: 'act', label: 'For a person to do' },
};

function blocks(text: string, desk: boolean): JSX.Element[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out: JSX.Element[] = [];
  let i = 0;
  let k = 0;
  while (i < lines.length) {
    const line = lines[i] as string;
    const key = `b${k++}`;
    const fence = /^\s*(```+|~~~+)\s*([\w+#.-]*)\s*$/.exec(line);
    if (fence) {
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !new RegExp(`^\\s*${(fence[1] as string).slice(0, 3)}`).test(lines[i] as string)) { body.push(lines[i] as string); i += 1; }
      i += 1;
      const src = body.join('\n');
      out.push(<div key={key} className="mdcodebox"><pre className="mdcode" data-lang={fence[2] || undefined}>{fence[2] ? <span className="lang">{fence[2]}</span> : null}<code>{code(src, key)}</code></pre><CopyButton text={src} what="this code" /></div>);
      continue;
    }
    if (!line.trim()) { i += 1; continue; }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) { const level = Math.min(4, (h[1] as string).length); out.push(<div key={key} className={`mdh mdh${level}`} role="heading" aria-level={level + 1}>{inline(h[2] as string, key, desk)}</div>); i += 1; continue; }
    if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(line)) { out.push(<hr key={key} />); i += 1; continue; }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && (lines[i + 1] as string).length < 2000 && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1] as string)) {
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i] as string)) { rows.push(cells(lines[i] as string)); i += 1; }
      out.push(<Table key={key} k={key} head={head} rows={rows} desk={desk} />);
      continue;
    }
    const li = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/.exec(line);
    if (li) {
      const ordered = /\d/.test(li[2] as string);
      const items: { depth: number; text: string }[] = [];
      while (i < lines.length) {
        const m = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/.exec(lines[i] as string);
        if (m) { items.push({ depth: Math.min(4, Math.floor((m[1] as string).length / 2)), text: m[3] as string }); i += 1; continue; }
        // A line that continues the item above it.
        if ((lines[i] as string).trim() && /^\s{2,}/.test(lines[i] as string) && items.length) { (items[items.length - 1] as { text: string }).text += ` ${(lines[i] as string).trim()}`; i += 1; continue; }
        break;
      }
      const List = ordered ? 'ol' : 'ul';
      out.push(<List key={key} className="mdlist">{items.map((it, j) => {
        const box = /^\[([ xX])\]\s+(.*)$/.exec(it.text);
        return <li key={j} style={it.depth ? { marginLeft: it.depth * 18 } : undefined} className={box ? 'task' : undefined}>{box ? <span className="box" aria-hidden="true">{box[1] === ' ' ? '☐' : '☑'}</span> : null}{inline(box ? (box[2] as string) : it.text, `${key}i${j}`, desk)}</li>;
      })}</List>);
      continue;
    }
    if (/^\s*>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i] as string)) { body.push((lines[i] as string).replace(/^\s*>\s?/, '')); i += 1; }
      // A quote that opens with a mark like [!WARNING] is a callout: the mark names its kind, the rest is its text.
      const mark = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION|ACTION)\]\s*(.*)$/i.exec(body[0] ?? '');
      const call = mark ? CALLOUTS[(mark[1] as string).toUpperCase()] : undefined;
      if (mark && call) {
        const rest = [mark[2] as string, ...body.slice(1)].join('\n').trim();
        out.push(<div key={key} className={`callout ${call.cls}`} role="note"><div className="calltitle">{call.label}</div><div className="callbody">{blocks(rest, desk)}</div></div>);
      } else out.push(<blockquote key={key}>{body.map((b, j) => <div key={j}>{inline(b, `${key}q${j}`, desk)}</div>)}</blockquote>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && (lines[i] as string).trim() && !/^\s*(```|~~~|#{1,6}\s|>|\|.*\|\s*$)/.test(lines[i] as string) && !/^(\s*)([-*+]|\d{1,3}[.)])\s+/.test(lines[i] as string)) { para.push(lines[i] as string); i += 1; }
    if (para.length === 0) { para.push(line); i += 1; }
    out.push(<p key={key}>{para.map((p, j) => <span key={j}>{inline(p, `${key}p${j}`, desk)}{j < para.length - 1 ? <br /> : null}</span>)}</p>);
  }
  return out;
}

/** Text written by Claude Code, formatted. `live` marks text that is still being written; `desk` marks the desk's words. */
export const Markdown = memo(function Markdown({ text, live, desk }: { text: string; live?: boolean; desk?: boolean }): JSX.Element {
  return <div className={`md${live ? ' live' : ''}`}>{blocks(text, desk === true)}</div>;
});
