// Development (iteration 6): what this PC knows about the code. The two clones as their own files say (git is
// not run), the build each service of each box reports beside master, the migrations in the clone, and the
// program records. This page is always about now; what it cannot read it names, with the reason.
import { useMemo, useState } from 'react';
import { api, type Development, type RepoState } from '../api';
import { usePoll, useRealNow, useStored } from '../hooks';
import { Find, PageHead, Tabs, V, Verdict, age, when } from '../live';

const short = (sha: string | null): string => (sha === null ? '—' : sha.slice(0, 9));
/** A record is named for its program: NAME-MMDD.md. A branch of the same program has that name in small letters. */
const recordName = (path: string): string => (path.split('/').pop() ?? '').replace(/\.md$/, '');

function Clone({ r, now }: { r: RepoState; now: number }): JSX.Element {
  return (
    <section className="card" data-clone={r.name}>
      <div className="hd"><h2>{r.name}</h2><span className="sp" />{r.present ? r.headAtMaster === true ? <span className="pill ok">● at origin's head</span> : r.headAtMaster === false ? <span className="pill warn">▲ not at origin's head</span> : <span className="pill off">not known</span> : <span className="pill off">not read</span>}</div>
      <div className="bd">
        {!r.present ? <p className="note" style={{ margin: 0 }}>Not read: {r.problem}.</p> : (
          <dl className="kv">
            <dt>Checked out</dt><dd>{r.branch ?? 'a commit, no branch'} <span className="mono">{short(r.head)}</span></dd>
            <dt>Origin's head</dt><dd><span className="mono">{short(r.master)}</span> <span className="note">as of the last fetch</span></dd>
            <dt>Last fetch</dt><dd>{r.fetchedAt === null ? <span className="pill off">never</span> : <>{when(r.fetchedAt)} · {age(r.fetchedAt, now)}{' '}{now - r.fetchedAt > 86_400_000 ? <span className="pill warn">older than a day</span> : null}</>}</dd>
          </dl>
        )}
      </div>
    </section>
  );
}

type BuildSite = Development['builds']['sites'][number];
type BuildService = BuildSite['services'][number];
/** Two commit names of different lengths name the same commit when one begins with the other. */
const same = (a: string, b: string): boolean => a.startsWith(b) || b.startsWith(a);

/**
 * What a row of the matrix says as a whole. When every service of a box was read on time, runs one build and none was
 * built from uncommitted changes, the row is marked once; anything else is marked service by service.
 */
function rowState(s: BuildSite, master: string | null): 'none read' | 'each' | 'master' | 'not master' | 'one build' {
  if (s.services.every((x) => x.stamp.at === null)) return 'none read';
  const first = s.services[0]?.sha ?? null;
  if (first === null || !s.services.every((x) => x.stamp.at !== null && !x.stamp.stale && x.dirty === false && x.sha !== null && same(x.sha, first))) return 'each';
  return master === null ? 'one build' : same(first, master) ? 'master' : 'not master';
}

function Builds({ b, now }: { b: Development['builds']; now: number }): JSX.Element {
  const master = b.master?.sha ?? null;
  const services = b.sites[0]?.services.map((s) => s.label) ?? [];
  const cell = (x: BuildService, each: boolean): JSX.Element => (
    <td key={x.service}><V stamp={x.stamp} now={now}><span className="mono">{short(x.sha)}</span>
      {each && x.dirty ? <span className="pill warn">▲ uncommitted</span> : null}
      {each && x.dirty === null && x.sha !== null ? <span className="pill off">uncommitted: not reported</span> : null}
      {each && x.sha !== null && master !== null ? (same(x.sha, master) ? <span className="pill ok">● master</span> : <span className="pill warn">▲ not master</span>) : null}
      {x.builtAt ? <div className="note">built {x.builtAt.replace('T', ' ').replace('Z', ' UTC')}</div> : null}</V></td>
  );
  return (
    <section className="card" data-card="builds">
      <div className="hd"><h2>Build matrix</h2><span className="sp" /><span className="note">master {master ? <span className="mono">{short(master)}</span> : 'not known'}{b.master ? ` · clone fetched ${age(b.master.asOf, now)}` : ''}</span></div>
      <div className="scroll"><table className="tbl" data-table="builds">
        <thead><tr><th>Site</th><th>The box as a whole</th>{services.map((s) => <th key={s}>{s}</th>)}</tr></thead>
        <tbody>{b.sites.map((s) => { const st = rowState(s, master); return (
          <tr key={s.site} data-build-row={st}><td className="nw"><span className={`pill ${s.site}`}>{s.site.toUpperCase()}</span> <Verdict v={s.verdict} /></td>
            <td>{st === 'none read' ? <span className="pill off">not read</span> : st === 'master' ? <span className="pill ok">● every service at master</span> : st === 'not master' ? <span className="pill warn">▲ one build, not master</span> : st === 'one build' ? <span className="pill off">one build · master not known</span> : <span className="pill warn">▲ see each service</span>}</td>
            {s.services.map((x) => cell(x, st === 'each'))}</tr>
        ); })}</tbody>
      </table></div>
      <div className="bd note">What each service of each box says about itself, read by the collectors. {b.source === 'off' ? 'Nothing is read: the Core was started without a source. ' : b.paused ? 'Collection is paused: these are the last readings. ' : ''}
        A box whose services were all read on time and run one build is marked once, in "The box as a whole"; when they differ, or one was not read, is old or was built from a tree with uncommitted changes, each service is marked by itself.
        "Not master" means: not the commit origin's master pointed at when the local clone was last fetched. Whether it is behind or ahead is not known, because git is not run. A box takes a build only at a launch, so "not master" is ordinary between launches.</div>
    </section>
  );
}

const TABS = ['clones', 'branches', 'records', 'notread'] as const;
type Tab = (typeof TABS)[number];

export function DevelopmentPage(): JSX.Element {
  const now = useRealNow(5000);
  const r = usePoll(api.development, 15_000, true, '', false);
  const [tabS, setTab] = useStored<string>('development.tab', 'clones');
  const [month, setMonth] = useStored<string>('development.month', '');
  const [find, setFind] = useState('');
  const d = r.data;
  const months = useMemo(() => {
    const by = new Map<string, Development['records']>();
    for (const rec of d?.records ?? []) { const m = /program_records\/(\d{4}-\d{2})\//.exec(rec.path)?.[1] ?? 'other'; by.set(m, [...(by.get(m) ?? []), rec]); }
    // The newest month first; what is not under a month comes last.
    return [...by.entries()].sort((a, b) => (a[0] === 'other' ? 1 : b[0] === 'other' ? -1 : b[0].localeCompare(a[0])));
  }, [d]);
  const about = <p>What this PC knows about the code: the two clones, the build every box runs, the migrations and the program records. Always about now. To work on the code, open a chat in the <a href="#/code">Workbench</a> or a session in the <a href="#/workbench">Terminal</a>. What this page cannot read is listed, each with its reason, under "Not read".</p>;
  if (!d) return <><PageHead title="Development" about={about} /><p className={r.error ? 'err' : 'note'} role={r.error ? 'alert' : undefined}>{r.error ?? 'Reading…'}</p></>;
  const tab: Tab = (TABS as readonly string[]).includes(tabS) ? (tabS as Tab) : 'clones';
  const mm = d.repos.find((x) => x.name === 'MarketMaking');
  // A branch is linked to a program record of the same name; a sign-off or a README under docs/records is not one.
  const byName = new Map(d.records.filter((rec) => /program_records\//.test(rec.path)).map((rec) => [recordName(rec.path).toLowerCase(), rec]));
  // The month a person chose last, while the index still has it; otherwise the newest.
  const shownMonth = months.some(([m]) => m === month) ? month : months[0]?.[0] ?? null;
  const needle = find.trim().toLowerCase();
  const list = needle ? d.records.filter((rec) => `${recordName(rec.path)} ${rec.title}`.toLowerCase().includes(needle)) : months.find(([m]) => m === shownMonth)?.[1] ?? [];
  const options = [['clones', 'Clones and builds'], ['branches', 'Branches and migrations'], ['records', `Records · ${d.records.length}`], ['notread', `Not read · ${d.notRead.length}`]] as const;
  return (
    <div className={tab === 'records' ? 'fillpage' : undefined}>
      <PageHead title="Development" about={about}>
        <Tabs label="Part of the page" value={tab} options={options} onChange={setTab} />
      </PageHead>
      {r.error && <p className="err" role="alert">{r.error}</p>}
      {tab === 'clones' ? (
        <>
          <div className="grid2">{d.repos.map((x) => <Clone key={x.name} r={x} now={now} />)}</div>
          <p className="note devnote" data-clone-note>Both are read from the clone's own files on this PC. Git is not run and nothing is fetched: this is what git wrote down the last time a person or a session fetched. "Not at origin's head" means the commit checked out is not the one origin's main branch pointed at then; whether it is behind or ahead is not known.</p>
          <Builds b={d.builds} now={now} />
        </>
      ) : null}
      {tab === 'branches' ? (
        <div className="grid2">
          <section className="card" data-card="branches">
            <div className="hd"><h2>Branches at origin</h2><span className="sp" /><span className="note">MarketMaking{mm?.fetchedAt ? ` · as of ${age(mm.fetchedAt, now)}` : ''}</span></div>
            <div className="scroll"><table className="tbl" data-table="branches">
              <thead><tr><th>Branch</th><th>Commit</th><th>Record</th></tr></thead>
              <tbody>
                {(mm?.branches ?? []).map((b) => { const rec = byName.get(b.name.toLowerCase()); return (
                  <tr key={b.name}><td className="mono">{b.name}</td><td><span className="mono">{short(b.sha)}</span>{b.atMaster ? <span className="pill off">same as master</span> : null}</td>
                    <td>{rec ? <a href={`#/knowledge/doc/${rec.id}`}>{rec.title}</a> : <span className="note">no record with this name in the index</span>}</td></tr>
                ); })}
                {mm?.present && mm.branches.length === 0 ? <tr><td colSpan={3} className="note">origin had no branch but master at the last fetch.</td></tr> : null}
                {!mm?.present ? <tr><td colSpan={3} className="note">The MarketMaking clone is not read.</td></tr> : null}
              </tbody>
            </table></div>
            <div className="bd note">A program's work is a branch and a pull request. The pull requests themselves are not read (see "Not read"); these are the branches origin had when the clone last fetched{(mm?.branchesLeftOut ?? 0) > 0 ? `, without ${mm?.branchesLeftOut} more` : ''}. "Same as master": the branch points at the commit master points at, so it is merged or not started.</div>
          </section>
          <section className="card" data-card="migrations">
            <div className="hd"><h2>Migrations in the clone</h2><span className="sp" />{d.migrations.present ? <span className="note">{d.migrations.count} files · highest {d.migrations.highest ?? '—'}</span> : <span className="pill off">not read</span>}</div>
            <div className="scroll"><table className="tbl" data-table="migrations">
              <thead><tr><th>Number</th><th>Name</th></tr></thead>
              <tbody>{d.migrations.newest.map((m) => <tr key={`${m.n} ${m.name}`}><td className="mono">{String(m.n).padStart(3, '0')}</td><td className="mono">{m.name}</td></tr>)}
                {!d.migrations.present ? <tr><td colSpan={2} className="note">The clone has no migrations folder at its place.</td></tr> : null}</tbody>
            </table></div>
            <div className="bd note">The newest twelve, by file name, in the working tree of the clone as it is checked out now. Which of them each box has applied is not read (see "Not read").</div>
          </section>
        </div>
      ) : null}
      {tab === 'records' ? (
        <section className="card fillcard" data-card="records">
          <div className="hd"><h2>Program records</h2><span className="sp" /><span className="note">{d.records.length} in the index{d.index.builtAt ? ` · built ${age(d.index.builtAt, now)}` : ''}</span></div>
          <div className="bd row" style={{ gap: 6 }}>
            <Find value={find} onChange={setFind} label="Find a record by name" width={220} />
            {!needle ? months.slice(0, 18).map(([m, recs]) => <button key={m} className="tbtn" aria-pressed={m === shownMonth} onClick={() => { setMonth(m); }}>{m} · {recs.length}</button>) : <span className="note" role="status">{list.length} match</span>}
          </div>
          <div className="scroll"><table className="tbl" data-table="records">
            <thead><tr><th>Record</th><th>Title</th><th className="num">Lines</th><th>Changed</th></tr></thead>
            <tbody>{list.slice(0, 200).map((rec) => <tr key={rec.id}><td className="mono"><a href={`#/knowledge/doc/${rec.id}`}>{recordName(rec.path)}</a></td><td>{rec.title}</td><td className="num">{rec.lines}</td><td className="note nw">{when(rec.mtime)}</td></tr>)}
              {list.length === 0 ? <tr><td colSpan={4} className="note">{d.index.ready ? 'No record here.' : 'The knowledge index is not built yet: open the Knowledge page.'}</td></tr> : null}</tbody>
          </table></div>
          <div className="bd note">{list.length > 200 ? `The first 200 of ${list.length}. ` : ''}From the knowledge index of this PC: the records as they are in the clone's working tree. A record opens in <a href="#/knowledge">Knowledge</a>, cleaned as every indexed file is.</div>
        </section>
      ) : null}
      {tab === 'notread' ? (
        <section className="card" data-card="not-read">
          <div className="hd"><h2>Not read</h2><span className="sp" /><span className="note">what this page cannot know from this PC, and why</span></div>
          <div className="bd"><dl className="kv wide">{d.notRead.map((x) => <div key={x.what} style={{ display: 'contents' }}><dt>{x.what}</dt><dd className="note">{x.why}</dd></div>)}</dl></div>
        </section>
      ) : null}
    </div>
  );
}
