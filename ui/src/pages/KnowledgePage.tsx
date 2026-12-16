import { useEffect, useState, type ReactNode } from 'react';
import { api, type KnowledgeFound, type KnowledgeKind, type KnowledgeStatus } from '../api';
import { useRealNow, usePoll } from '../hooks';
import { Tabs, age } from '../live';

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

function Status({ s, onBuilt }: { s: KnowledgeStatus; onBuilt: () => void }): JSX.Element {
  const now = useRealNow(5000);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rebuild = (): void => { setBusy(true); setError(null); api.knowledgeRebuild().then(onBuilt, (e: unknown) => { setError(e instanceof Error ? e.message : 'failed'); }).finally(() => { setBusy(false); }); };
  const missing = s.roots.filter((r) => !r.present).map((r) => r.name);
  return (
    <section className="card" style={{ marginBottom: 16 }} data-knowledge-status>
      <div className="bd row">
        <span className={`pill ${s.ready ? 'ok' : 'warn'}`}>{s.ready ? '● index ready' : s.building ? 'building…' : '▲ not built'}</span>
        <span className="note">{s.byKind.record} records · {s.byKind.runbook} runbooks · {s.byKind.registry} registries · {s.byKind.doc} documents · {s.byKind.reference} references · built {age(s.builtAt, now)}</span>
        <span className="note" title="Lines that looked like a secret, or named crude with a number, were replaced before they were stored">{s.withheldLines} lines withheld · {s.leftOut} files left out</span>
        <span className="sp" />
        <button className="tbtn" disabled={busy || s.building} onClick={rebuild} title="Read again the files that changed. It also happens by itself every ten minutes.">{busy ? 'Reading…' : 'Read the files again'}</button>
      </div>
      {s.bySource && s.bySource.length > 0 ? <div className="bd note" style={{ paddingTop: 0 }} data-knowledge-sources>From: {s.bySource.map((x) => `${x.source} ${x.docs}`).join(' · ')}. References are the glossary and the P&amp;L definitions (drafts), and the catalogues this application writes from the MarketMaking source.</div> : null}
      {missing.length ? <div className="bd note" style={{ paddingTop: 0 }}>Not on this PC: {missing.join(', ')}.</div> : null}
      {s.error || error ? <div className="bd err" role="alert" style={{ paddingTop: 0 }}>{s.error ?? error}</div> : null}
    </section>
  );
}

function Doc({ id, from }: { id: number; from: number }): JSX.Element {
  const start = Math.max(1, from - 8);
  const [at, setAt] = useState(start);
  useEffect(() => { setAt(start); }, [id, start]);
  const r = usePoll(() => api.knowledgeDoc(id, at), 600_000, true, `${id}/${at}`, false);
  const d = r.data;
  if (r.error && !d) return <p className="err" role="alert">{r.error} <a href="#/knowledge">Back to the search</a></p>;
  if (!d) return <p className="note">Loading…</p>;
  const end = d.from + d.text.length - 1;
  return (
    <section className="card" data-doc={d.path}>
      <div className="hd">
        <a href="#/knowledge">← Search</a><span className="pill">{KIND_LABEL[d.kind]}</span><h2 style={{ textTransform: 'none', letterSpacing: 0, color: 'var(--ink)' }}>{d.title}</h2><span className="sp" />
        <span className="note mono">{d.source}/{d.path} · lines {d.from}–{end} of {d.lines}</span>
      </div>
      {d.withheld ? <div className="bd note" style={{ paddingBottom: 0 }}>{d.withheld} line{d.withheld === 1 ? ' is' : 's are'} withheld in this copy. The file itself is unchanged; open it in the clone to read them.</div> : null}
      <div className="doc scroll" style={{ maxHeight: '68vh' }} tabIndex={0}>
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
  const [kind, setKind] = useState<(typeof KINDS)[number][0]>('all');
  useEffect(() => { const t = setTimeout(() => { setQ(text.trim()); sessionStorage.setItem('mmctl.kq', text); }, 250); return () => { clearTimeout(t); }; }, [text]);
  const r = usePoll<KnowledgeFound>(() => api.knowledge(q.slice(0, 200), kind), 30_000, true, `${q}|${kind}`, false);
  const d = r.data;
  const docId = parts[0] === 'doc' && /^\d{1,9}$/.test(parts[1] ?? '') ? Number(parts[1]) : null;
  const docFrom = /^\d{1,7}$/.test(parts[2] ?? '') ? Number(parts[2]) : 1;
  return (
    <>
      <h1>Knowledge</h1>
      <p className="sub">Search the desk's program records, runbooks and code registries, and this application's own documents. The index is built from files on this PC and is what the Ask page quotes from.</p>
      {d ? <Status s={d.status} onBuilt={r.reload} /> : null}
      {d?.used && d.used.length > 0 ? (
        <section className="card" style={{ marginBottom: 16 }} data-knowledge-used>
          <div className="hd"><h2>Used by the chats</h2><span className="sp" /><span className="note">the records answers rested on, most used first</span></div>
          <div className="bd"><table><thead><tr><th>Record</th><th>File</th><th className="num">Times</th></tr></thead>
            <tbody>{d.used.map((u) => <tr key={u.path}><td><a href={`#/knowledge/doc/${u.doc}/1`}>{u.title}</a></td><td className="mono">{u.path}</td><td className="num">{u.uses}</td></tr>)}</tbody></table></div>
        </section>
      ) : null}
      {docId !== null ? <Doc id={docId} from={docFrom} /> : (
        <>
          <div className="row" style={{ marginBottom: 12 }}>
            <input aria-label="Search the records" autoFocus value={text} maxLength={200} placeholder="A record id, a reason code, a few words…" style={{ flex: '1 1 320px', maxWidth: 560 }} onChange={(e) => { setText(e.target.value); }} />
            <Tabs label="Kind" value={kind} options={KINDS} onChange={setKind} />
          </div>
          {r.error ? <p className="err" role="alert">{r.error}</p> : null}
          <section className="card">
            <div className="hits scroll" style={{ maxHeight: '64vh' }} data-hits>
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
        </>
      )}
    </>
  );
}
