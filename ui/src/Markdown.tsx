import { memo } from 'react';

// What Claude Code writes is shown formatted, as its own window shows it, and never as HTML: every
// part below becomes a React element with text inside. A link is shown as its words and its address;
// it is not clickable, because the page opens nothing outside this PC.

/** A line longer than this is shown as it is: formatting a very long line costs more than it gives. */
const MAX_INLINE = 4000;

function inline(text: string, key: string): JSX.Element[] {
  if (text.length > MAX_INLINE) return [<span key={`${key}long`}>{text}</span>];
  const out: JSX.Element[] = [];
  const re = /(`+)([^`\n]+?)\1|\*\*([^*\n]+?)\*\*|(?<![\w*])\*(?=\S)([^*\n]{1,400}?)(?<=\S)\*(?!\w)|(?<![\w_])_([^_\n]+?)_(?!\w)|~~([^~\n]+?)~~|\[([^\]\n]{1,300}?)\]\(([^)\s]{1,2000}?)\)/g;
  let last = 0;
  let n = 0;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    if (m.index > last) out.push(<span key={`${key}t${n++}`}>{text.slice(last, m.index)}</span>);
    const k = `${key}m${n++}`;
    if (m[2] !== undefined) out.push(<code key={k}>{m[2]}</code>);
    else if (m[3] !== undefined) out.push(<strong key={k}>{inline(m[3], k)}</strong>);
    else if (m[4] !== undefined) out.push(<em key={k}>{inline(m[4], k)}</em>);
    else if (m[5] !== undefined) out.push(<em key={k}>{inline(m[5], k)}</em>);
    else if (m[6] !== undefined) out.push(<s key={k}>{m[6]}</s>);
    else out.push(<span key={k} className="mdlink">{m[7]}{m[8] && m[8] !== m[7] ? <span className="mdurl"> ({m[8]})</span> : null}</span>);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(<span key={`${key}t${n}`}>{text.slice(last)}</span>);
  return out;
}

const cells = (line: string): string[] => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

function blocks(text: string): JSX.Element[] {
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
      out.push(<pre key={key} className="mdcode" data-lang={fence[2] || undefined}>{fence[2] ? <span className="lang">{fence[2]}</span> : null}<code>{body.join('\n')}</code></pre>);
      continue;
    }
    if (!line.trim()) { i += 1; continue; }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) { const level = Math.min(4, (h[1] as string).length); out.push(<div key={key} className={`mdh mdh${level}`} role="heading" aria-level={level + 1}>{inline(h[2] as string, key)}</div>); i += 1; continue; }
    if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(line)) { out.push(<hr key={key} />); i += 1; continue; }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && (lines[i + 1] as string).length < 2000 && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1] as string)) {
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i] as string)) { rows.push(cells(lines[i] as string)); i += 1; }
      out.push(<div key={key} className="mdtable"><table><thead><tr>{head.map((c, j) => <th key={j}>{inline(c, `${key}h${j}`)}</th>)}</tr></thead><tbody>{rows.map((r, j) => <tr key={j}>{head.map((_, c) => <td key={c}>{inline(r[c] ?? '', `${key}r${j}c${c}`)}</td>)}</tr>)}</tbody></table></div>);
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
        return <li key={j} style={it.depth ? { marginLeft: it.depth * 18 } : undefined} className={box ? 'task' : undefined}>{box ? <span className="box" aria-hidden="true">{box[1] === ' ' ? '☐' : '☑'}</span> : null}{inline(box ? (box[2] as string) : it.text, `${key}i${j}`)}</li>;
      })}</List>);
      continue;
    }
    if (/^\s*>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i] as string)) { body.push((lines[i] as string).replace(/^\s*>\s?/, '')); i += 1; }
      out.push(<blockquote key={key}>{body.map((b, j) => <div key={j}>{inline(b, `${key}q${j}`)}</div>)}</blockquote>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && (lines[i] as string).trim() && !/^\s*(```|~~~|#{1,6}\s|>|\|.*\|\s*$)/.test(lines[i] as string) && !/^(\s*)([-*+]|\d{1,3}[.)])\s+/.test(lines[i] as string)) { para.push(lines[i] as string); i += 1; }
    if (para.length === 0) { para.push(line); i += 1; }
    out.push(<p key={key}>{para.map((p, j) => <span key={j}>{inline(p, `${key}p${j}`)}{j < para.length - 1 ? <br /> : null}</span>)}</p>);
  }
  return out;
}

/** Text written by Claude Code, formatted. `live` marks text that is still being written. */
export const Markdown = memo(function Markdown({ text, live }: { text: string; live?: boolean }): JSX.Element {
  return <div className={`md${live ? ' live' : ''}`}>{blocks(text)}</div>;
});
