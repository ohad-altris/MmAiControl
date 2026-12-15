// Development (iteration 6): what this PC knows about the code. The two clones as their own files say (git is
// not run), the build each service of each box reports beside master, the migrations in the clone, and the
// program records. This page is always about now; what it cannot read it names, with the reason.
import { useMemo, useState } from 'react';
import { api, type Development, type RepoState } from '../api';
import { usePoll, useRealNow } from '../hooks';
import { V, Verdict, age, when } from '../live';

const short = (sha: string | null): string => (sha === null ? '—' : sha.slice(0, 9));
/** A record is named for its program: NAME-MMDD.md. A branch of the same program has that name in small letters. */
const recordName = (path: string): string => (path.split('/').pop() ?? '').replace(/\.md$/, '');

function Clone({ r, now }: { r: RepoState; now: number }): JSX.Element {
  return (
    <section className="card" data-clone={r.name}>
      <div className="hd"><h2>{r.name}</h2><span className="sp" />{r.present ? r.headAtMaster === true ? <span className="pill ok" title="The commit checked out is the one origin's main branch pointed at when the clone last fetched">● at origin's head</span> : r.headAtMaster === false ? <span className="pill warn" title="The commit checked out is not the one origin's main branch pointed at when the clone last fetched. Whether it is behind or ahead is not known: git is not run.">▲ not at origin's head</span> : <span className="pill off">not known</span> : <span className="pill off">not read</span>}</div>
      <div className="bd">
        {!r.present ? <p className="note" style={{ margin: 0 }}>Not read: {r.problem}.</p> : (
          <dl className="kv">
            <dt>Checked out</dt><dd>{r.branch ?? 'a commit, no branch'} <span className="mono">{short(r.head)}</span></dd>
            <dt>Origin's head</dt><dd><span className="mono">{short(r.master)}</span> <span className="note">as of the last fetch</span></dd>
            <dt>Last fetch</dt><dd>{r.fetchedAt === null ? <span className="pill off">never</span> : <>{when(r.fetchedAt)} · {age(r.fetchedAt, now)}{' '}{now - r.fetchedAt > 86_400_000 ? <span className="pill warn">older than a day</span> : null}</>}</dd>
          </dl>
        )}
        <p className="note" style={{ marginBottom: 0 }}>Read from the clone's own files on this PC. Git is not run and nothing is fetched: this is what git wrote down the last time a person or a session fetched.</p>
      </div>
    </section>
  );
}

function Builds({ b, now }: { b: Development['builds']; now: number }): JSX.Element {
  const master = b.master?.sha ?? null;
  const services = b.sites[0]?.services.map((s) => s.label) ?? [];
  return (
    <section className="card" data-card="builds">
      <div className="hd"><h2>Build matrix</h2><span className="sp" /><span className="note">master {master ? <span className="mono">{short(master)}</span> : 'not known'}{b.master ? ` · clone fetched ${age(b.master.asOf, now)}` : ''}</span></div>
      <div className="scroll"><table className="tbl" data-table="builds">
        <thead><tr><th>Site</th>{services.map((s) => <th key={s}>{s}</th>)}</tr></thead>
        <tbody>{b.sites.map((s) => (
          <tr key={s.site}><td><span className={`pill ${s.site}`}>{s.site.toUpperCase()}</span> <Verdict v={s.verdict} /></td>
            {s.services.map((x) => (
              <td key={x.service}><V stamp={x.stamp} now={now}><span className="mono">{short(x.sha)}</span>
                {x.dirty ? <span className="pill warn" title="The service was built from a tree with uncommitted changes">▲ uncommitted</span> : null}
                {x.sha !== null && master !== null ? (master.startsWith(x.sha) || x.sha.startsWith(master) ? <span className="pill ok">● master</span> : <span className="pill warn" title="Not the commit origin/master pointed at when the local clone was last fetched. Whether it is behind or ahead is not known: git is not run.">▲ not master</span>) : null}
                {x.builtAt ? <div className="note">built {x.builtAt.replace('T', ' ').replace('Z', ' UTC')}</div> : null}</V></td>
            ))}</tr>
        ))}</tbody>
      </table></div>
      <div className="bd note">What each service of each box says about itself, read by the collectors. {b.source === 'off' ? 'Nothing is read: the Core was started without a source.' : b.paused ? 'Collection is paused: these are the last readings.' : b.source === 'replay' ? 'This is a recorded fixture, not the estate.' : ''} A box takes a build only at a launch, so "not master" is ordinary between launches.</div>
    </section>
  );
}

export function DevelopmentPage(): JSX.Element {
  const now = useRealNow(5000);
  const r = usePoll(api.development, 15_000, true, '', false);
  const [month, setMonth] = useState<string | null>(null);
  const [find, setFind] = useState('');
  const d = r.data;
  const months = useMemo(() => {
    const by = new Map<string, Development['records']>();
    for (const rec of d?.records ?? []) { const m = /program_records\/(\d{4}-\d{2})\//.exec(rec.path)?.[1] ?? 'other'; by.set(m, [...(by.get(m) ?? []), rec]); }
    // The newest month first; what is not under a month comes last.
    return [...by.entries()].sort((a, b) => (a[0] === 'other' ? 1 : b[0] === 'other' ? -1 : b[0].localeCompare(a[0])));
  }, [d]);
  if (!d) return <><h1>Development</h1><p className="sub">{r.error ?? 'Reading…'}</p></>;
  const mm = d.repos.find((x) => x.name === 'MarketMaking');
  // A branch is linked to a program record of the same name; a sign-off or a README under docs/records is not one.
  const byName = new Map(d.records.filter((rec) => /program_records\//.test(rec.path)).map((rec) => [recordName(rec.path).toLowerCase(), rec]));
  const shownMonth = month ?? months[0]?.[0] ?? null;
  const needle = find.trim().toLowerCase();
  const list = needle ? d.records.filter((rec) => `${recordName(rec.path)} ${rec.title}`.toLowerCase().includes(needle)) : months.find(([m]) => m === shownMonth)?.[1] ?? [];
  return (
    <>
      <h1>Development</h1>
      <p className="sub">What this PC knows about the code: the two clones, the build every box runs, the migrations and the program records. Always about now. To work on the code, open a chat in the <a href="#/code">Workbench</a> or a session in the <a href="#/workbench">Terminal</a>.</p>
      {r.error && <p className="err" role="alert">{r.error}</p>}
      <div className="grid2">{d.repos.map((x) => <Clone key={x.name} r={x} now={now} />)}</div>
      <div style={{ marginTop: 14 }}><Builds b={d.builds} now={now} /></div>
      <div className="grid2" style={{ marginTop: 14 }}>
        <section className="card" data-card="branches">
          <div className="hd"><h2>Branches at origin</h2><span className="sp" /><span className="note">MarketMaking{mm?.fetchedAt ? ` · as of ${age(mm.fetchedAt, now)}` : ''}</span></div>
          <div className="scroll" style={{ maxHeight: 320 }}><table className="tbl" data-table="branches">
            <thead><tr><th>Branch</th><th>Commit</th><th>Record</th></tr></thead>
            <tbody>
              {(mm?.branches ?? []).map((b) => { const rec = byName.get(b.name.toLowerCase()); return (
                <tr key={b.name}><td className="mono">{b.name}</td><td><span className="mono">{short(b.sha)}</span>{b.atMaster ? <span className="pill off" title="The branch points at the commit master points at: merged, or not started">same as master</span> : null}</td>
                  <td>{rec ? <a href={`#/knowledge/doc/${rec.id}`}>{rec.title}</a> : <span className="note">no record with this name in the index</span>}</td></tr>
              ); })}
              {mm?.present && mm.branches.length === 0 ? <tr><td colSpan={3} className="note">origin had no branch but master at the last fetch.</td></tr> : null}
              {!mm?.present ? <tr><td colSpan={3} className="note">The MarketMaking clone is not read.</td></tr> : null}
            </tbody>
          </table></div>
          <div className="bd note">A program's work is a branch and a pull request. The pull requests themselves are not read (see below); these are the branches origin had when the clone last fetched{(mm?.branchesLeftOut ?? 0) > 0 ? `, without ${mm?.branchesLeftOut} more` : ''}.</div>
        </section>
        <section className="card" data-card="migrations">
          <div className="hd"><h2>Migrations in the clone</h2><span className="sp" />{d.migrations.present ? <span className="note">{d.migrations.count} files · highest {d.migrations.highest ?? '—'}</span> : <span className="pill off">not read</span>}</div>
          <div className="scroll" style={{ maxHeight: 320 }}><table className="tbl" data-table="migrations">
            <thead><tr><th>Number</th><th>Name</th></tr></thead>
            <tbody>{d.migrations.newest.map((m) => <tr key={`${m.n} ${m.name}`}><td className="mono">{String(m.n).padStart(3, '0')}</td><td className="mono">{m.name}</td></tr>)}
              {!d.migrations.present ? <tr><td colSpan={2} className="note">The clone has no migrations folder at its place.</td></tr> : null}</tbody>
          </table></div>
          <div className="bd note">The newest twelve, by file name, in the working tree of the clone as it is checked out now. Which of them each box has applied is not read (see below).</div>
        </section>
      </div>
      <section className="card" style={{ marginTop: 14 }} data-card="records">
        <div className="hd"><h2>Program records</h2><span className="sp" /><span className="note">{d.records.length} in the index{d.index.builtAt ? ` · built ${age(d.index.builtAt, now)}` : ''}</span></div>
        <div className="bd row" style={{ flexWrap: 'wrap', gap: 6 }}>
          <input aria-label="Find a record by name" placeholder="Find by name" value={find} onChange={(e) => { setFind(e.target.value); }} style={{ width: 200 }} />
          {!needle ? months.slice(0, 18).map(([m, recs]) => <button key={m} className="tbtn" aria-pressed={m === shownMonth} onClick={() => { setMonth(m); }}>{m} · {recs.length}</button>) : <span className="note">{list.length} match</span>}
        </div>
        <div className="scroll" style={{ maxHeight: 360 }}><table className="tbl" data-table="records">
          <thead><tr><th>Record</th><th>Title</th><th>Lines</th><th>Changed</th></tr></thead>
          <tbody>{list.slice(0, 200).map((rec) => <tr key={rec.id}><td className="mono"><a href={`#/knowledge/doc/${rec.id}`}>{recordName(rec.path)}</a></td><td>{rec.title}</td><td className="num">{rec.lines}</td><td className="note">{when(rec.mtime)}</td></tr>)}
            {list.length === 0 ? <tr><td colSpan={4} className="note">{d.index.ready ? 'No record here.' : 'The knowledge index is not built yet: open the Knowledge page.'}</td></tr> : null}</tbody>
        </table></div>
        <div className="bd note">From the knowledge index of this PC: the records as they are in the clone's working tree. A record opens in <a href="#/knowledge">Knowledge</a>, cleaned as every indexed file is.</div>
      </section>
      <section className="card" style={{ marginTop: 14 }} data-card="not-read">
        <div className="hd"><h2>Not read</h2></div>
        <div className="bd"><dl className="kv wide">{d.notRead.map((x) => <div key={x.what} style={{ display: 'contents' }}><dt>{x.what}</dt><dd className="note">{x.why}</dd></div>)}</dl></div>
      </section>
    </>
  );
}
