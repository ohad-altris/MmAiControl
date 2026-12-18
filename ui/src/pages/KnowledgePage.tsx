import { useEffect, useState, type ReactNode } from 'react';
import { api, type KnowledgeFound, type KnowledgeKind, type KnowledgeStatus } from '../api';
import { useRealNow, usePoll, useStored } from '../hooks';
import { Fold, PageHead, Tabs, age } from '../live';

const KINDS = [['all', 'Everything'], ['record', 'Program records'], ['runbook', 'Runbooks'], ['registry', 'Code registries'], ['doc', 'Documents'], ['reference', 'References']] as const;
const KIND_LABEL: Record<KnowledgeKind, string> = { record: 'record', runbook: 'runbook', registry: 'registry', doc: 'document', reference: 'reference' };

/** A snippet from the index: the matched words stand between two marker characters. Shown as text. */
function Snippet({ text }: { text: string }): JSX.Element {
  const out: ReactNode[] = [];
  text.split('\u0002').forEach((part, i) => {
    if (i === 0) { out.push(part); return; }
    const end = part.indexOf('\u0003');
    if (end < 0) { out.push(part); return; }
    out.push(<mark key={i}>{part.slice(0, end)}</mark>, part.slice(end + 1));
  });
  return <p>{out}</p>;
}

/** The state of the index on one line. What is missing or failed is said beside it, never folded away. */
function Status({ s, onBuilt }: { s: KnowledgeStatus; onBuilt: () => void }): JSX.Element {
  const now = useRealNow(5000);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rebuild = (): void => { setBusy(true); setError(null); api.knowledgeRebuild().then(onBuilt, (e: unknown) => { setError(e instanceof Error ? e.message : 'failed'); }).finally(() => { setBusy(false); }); };
  const missing = s.roots.filter((r) => !r.present).map((r) => r.name);
  return (
    <div className="kstatus" data-knowledge-status>
      <div className="row">
        <span className={`pill ${s.ready ? 'ok' : 'warn'}`}>{s.ready ? '● index ready' : s.building ? 'building…' : '▲ not built'}</span>
        <span className="note">{s.docs} files indexed · built {age(s.builtAt, now)}</span>
        {missing.length ? <span className="pill warn">▲ Not on this PC: {missing.join(', ')}</span> : null}
        <span className="sp" />
        <button className="tbtn quiet" disabled={busy || s.building} onClick={rebuild}>{busy ? 'Reading…' : 'Read the files again'}</button>
      </div>
      {s.error || error ? <p className="err" role="alert">{s.error ?? error}</p> : null}
    </div>
  );
}

function Doc({ id, from, found, q }: { id: number; from: number; found: number[]; q: string }): JSX.Element {
  const start = Math.max(1, from - 8);
  const [at, setAt] = useState(start);
  useEffect(() => { setAt(start); }, [id, start]);
  const r = usePoll(() => api.knowledgeDoc(id, at), 600_000, true, `${id}/${at}`, false);
  const d = r.data;
  if (r.error && !d) return <p className="err" role="alert">{r.error} <a href="#/knowledge">Back to the search</a></p>;
  if (!d) return <p className="note">Loading…</p>;
  const end = d.from + d.text.length - 1;
  // The passages of this document among what the search found: the page knows where they begin, so it can step between them.
  const prev = [...found].reverse().find((f) => f < from);
  const next = found.find((f) => f > from);
  const here = found.indexOf(from);
  return (
    <section className="card fillcard" data-doc={d.path}>
      <div className="hd">
        <a href="#/knowledge">← Search</a><span className="pill">{KIND_LABEL[d.kind]}</span><h2 style={{ textTransform: 'none', letterSpacing: 0, color: 'var(--ink)' }}>{d.title}</h2><span className="sp" />
        {found.length > 0 && (found.length > 1 || here < 0) ? (
          <span className="row" data-doc-hits>
            <span className="note">{here >= 0 ? `passage ${here + 1} of ${found.length}` : `${found.length} passage${found.length === 1 ? '' : 's'}`} found for "{q.length > 30 ? `${q.slice(0, 30)}…` : q}"</span>
            <button className="tbtn" disabled={prev === undefined} onClick={() => { if (prev !== undefined) location.hash = `#/knowledge/doc/${id}/${prev}`; }}>Previous passage</button>
            <button className="tbtn" disabled={next === undefined} onClick={() => { if (next !== undefined) location.hash = `#/knowledge/doc/${id}/${next}`; }}>Next passage</button>
          </span>
        ) : null}
        <span className="note mono" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{d.source}/{d.path} · lines {d.from}–{end} of {d.lines}</span>
      </div>
      {d.withheld ? <div className="bd note" style={{ paddingBottom: 0 }}>{d.withheld} line{d.withheld === 1 ? ' is' : 's are'} withheld in this copy. The file itself is unchanged; open it in the clone to read them.</div> : null}
      <div className="doc scroll" tabIndex={0}>
        {d.text.map((line, i) => <div key={d.from + i} className={d.from + i >= from && d.from + i < from + 6 ? 'on' : undefined}><i>{d.from + i}</i><span>{line || ' '}</span></div>)}
      </div>
      <div className="bd row">
        <button className="tbtn" disabled={d.from <= 1} onClick={() => { setAt(Math.max(1, d.from - 400)); }}>Earlier lines</button>
        <button className="tbtn" disabled={end >= d.lines} onClick={() => { setAt(end + 1); }}>Later lines</button>
        <span className="sp" /><span className="note">This is the indexed copy, shown as plain text.</span>
      </div>
    </section>
  );
}

export function KnowledgePage({ parts }: { parts: string[] }): JSX.Element {
  const [text, setText] = useState(() => sessionStorage.getItem('mmctl.kq') ?? '');
  const [q, setQ] = useState(text);
  const [kindS, setKind] = useStored<string>('knowledge.kind', 'all');
  const kind: (typeof KINDS)[number][0] = KINDS.find(([v]) => v === kindS)?.[0] ?? 'all';
  const now = useRealNow(5000);
  useEffect(() => { const t = setTimeout(() => { setQ(text.trim()); sessionStorage.setItem('mmctl.kq', text); }, 250); return () => { clearTimeout(t); }; }, [text]);
  const r = usePoll<KnowledgeFound>(() => api.knowledge(q.slice(0, 200), kind), 30_000, true, `${q}|${kind}`, false);
  const d = r.data;
  const docId = parts[0] === 'doc' && /^\d{1,9}$/.test(parts[1] ?? '') ? Number(parts[1]) : null;
  const docFrom = /^\d{1,7}$/.test(parts[2] ?? '') ? Number(parts[2]) : 1;
  const s = d?.status ?? null;
  const about = (
    <>
      <p>Search the desk's program records, runbooks and code registries, and this application's own documents. The index is built from files on this PC and is what the Ask page quotes from.</p>
      <p>"Read the files again" reads the files that changed; it also happens by itself every ten minutes. Lines that looked like a secret, or named crude with a number, were replaced before they were stored: they are counted as withheld. Left out on purpose: files named for credentials or connectivity, audits and plans.</p>
      <p>In an open document, "Previous passage" and "Next passage" step between the passages of that document among what the search last found (at most 30 passages are found at a time, over all documents).</p>
    </>
  );
  if (docId !== null) {
    const found = [...new Set((d?.hits ?? []).filter((h) => h.doc === docId).map((h) => h.from))].sort((a, b) => a - b);
    return (
      <div className="fillpage">
        <PageHead title="Knowledge" about={about} />
        <Doc id={docId} from={docFrom} found={q ? found : []} q={q} />
      </div>
    );
  }
  return (
    <div className="fillpage">
      <PageHead title="Knowledge" about={about} />
      {s ? <Status s={s} onBuilt={r.reload} /> : null}
      <div className="toolbar">
        <input className="ksearch" data-find type="search" aria-label="Search the records" autoFocus value={text} maxLength={200} placeholder="A record id, a reason code, a few words…  ( / )" onChange={(e) => { setText(e.target.value); }} />
        <Tabs label="Kind" value={kind} options={KINDS} onChange={setKind} />
      </div>
      {r.error ? <p className="err" role="alert">{r.error}</p> : null}
      <section className="card fillcard">
        <div className="hits scroll" data-hits>
          {(d?.hits ?? []).map((h) => (
            <a key={`${h.doc}:${h.from}`} className="hit" href={`#/knowledge/doc/${h.doc}/${h.from}`}>
              <div className="row"><span className="pill">{KIND_LABEL[h.kind]}</span><strong>{h.title}</strong></div>
              <div className="where">{h.source}/{h.path} · lines {h.from}–{h.to}{h.heading && h.heading !== h.title ? ` · ${h.heading}` : ''}</div>
              <Snippet text={h.snippet} />
            </a>
          ))}
          {d && q && d.hits.length === 0 ? <div className="bd note">Nothing matches{d.terms.length === 0 ? ': the search has no word to look for' : ''}.</div> : null}
          {d && !q ? <div className="bd note">Type a record id (BATCHSTUCK-1213), a code (9042), or a few words.</div> : null}
        </div>
        <div className="bd note">{d && q && d.hits.length ? `${d.hits.length} passage${d.hits.length === 1 ? '' : 's'}${d.mode === 'any' ? ' · no passage holds all the words, so these hold some of them' : ''}. ` : ''}Left out on purpose: files named for credentials or connectivity, audits and plans.</div>
      </section>
      {s ? (
        <section className="card kfolds">
          <Fold id="knowledge.status" title="What the index holds" note={`${s.byKind.record} records · ${s.byKind.runbook} runbooks · ${s.byKind.registry} registries · ${s.byKind.doc} documents · ${s.byKind.reference} references`}>
            <div className="bd note" style={{ paddingTop: 0 }}>
              <p style={{ margin: '0 0 6px' }}>{s.byKind.record} records · {s.byKind.runbook} runbooks · {s.byKind.registry} registries · {s.byKind.doc} documents · {s.byKind.reference} references · built {age(s.builtAt, now)}. {s.withheldLines} lines withheld · {s.leftOut} files left out.</p>
              {s.bySource && s.bySource.length > 0 ? <p style={{ margin: 0 }} data-knowledge-sources>From: {s.bySource.map((x) => `${x.source} ${x.docs}`).join(' · ')}. References are the glossary and the P&amp;L definitions (drafts), and the catalogues this application writes from the MarketMaking source.</p> : null}
            </div>
          </Fold>
          {d?.used && d.used.length > 0 ? (
            <Fold id="knowledge.used" title="Used by the chats" note={`${d.used.length} record${d.used.length === 1 ? '' : 's'} answers rested on, most used first`}>
              <div className="scroll kused" data-knowledge-used><table className="tbl"><thead><tr><th>Record</th><th>File</th><th className="num">Times</th></tr></thead>
                <tbody>{d.used.map((u) => <tr key={u.path}><td><a href={`#/knowledge/doc/${u.doc}/1`}>{u.title}</a></td><td className="mono">{u.path}</td><td className="num">{u.uses}</td></tr>)}</tbody></table></div>
            </Fold>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
