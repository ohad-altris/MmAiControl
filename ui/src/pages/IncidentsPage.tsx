// Incidents (iteration 6): what the Watcher's fixed rules found in what the Core read. The Watcher detects and
// tells; it acts on nothing. A first diagnosis is the one-shot answer of the AI, with no tool, from evidence the
// Core gathered: text for a person to read, never something that is carried out.
import { useEffect, useRef, useState, type MouseEvent as RowClick } from 'react';
import { ApiError, api, setReplay, type Estate, type Incident, type IncidentItem } from '../api';
import { typing, useNow, usePoll, useRealNow, useReplay, useStored } from '../hooks';
import { IncidentState, Moment, SEVERITIES, Sev, WATCHER, noneOpen, watchNote } from '../incidents';
import { NoSource, PageHead, SEAT_LABEL, age, seatName, when } from '../live';
import { Markdown } from '../Markdown';

const STATES = [['true', 'Open'], ['false', 'Closed'], ['', 'All']] as const;
const said = (e: unknown, fallback: string): string => (e instanceof ApiError ? e.message : fallback);

/** A message for a chat: the start, as much of the evidence as fits, and always the end, where the question and the limits are. */
function draft(head: string, evidence: readonly string[], tail: string): string {
  const room = Math.max(0, 1900 - head.length - tail.length);
  const ev = evidence.join('; ');
  return `${head}${ev.length > room ? `${ev.slice(0, Math.max(0, room - 2))}… ` : ev}${tail}`.slice(0, 1900);
}

function DiagnosisBlock({ d, busy, canAsk, why, ask, now, live }: { d: IncidentItem['diagnosis']; busy: boolean; canAsk: boolean; why: string | null; ask: () => void; now: number; live: boolean }): JSX.Element {
  const awaited = d !== null && (d.state === 'asked' || d.state === 'waiting');
  return (
    <div className="bd" data-diagnosis={d?.state ?? 'none'}>
      <div className="row"><h2>First diagnosis</h2><span className="sp" />
        {canAsk ? <button className="tbtn" disabled={busy || awaited} onClick={ask}>{awaited ? 'Awaited…' : d?.state === 'done' || d?.state === 'failed' ? 'Ask again' : 'Ask for a first diagnosis'}</button> : why ? <span className="note">{why}</span> : null}</div>
      {d === null && !live ? <p className="note">No diagnosis is shown for that moment: only the latest one of an incident is kept, and it was asked later or never.</p>
        : d === null ? <p className="note">Not asked. A first diagnosis is one answer of the AI from the readings the Core gathers for it. It has no tool and can do nothing; what it sends to Anthropic is the question and those readings.</p>
        : d.state === 'asked' ? <p className="note" role="status">Asked {age(d.at, now)} by {d.by}. The answer is awaited.</p>
        : d.state === 'waiting' ? <p className="note" role="status">Waiting since {age(d.at, now)}: {d.error ?? 'the AI is busy'}. It is tried again by itself for ten minutes.</p>
        : d.state === 'not asked' ? <p className="note">Not asked: {d.error ?? 'no reason was kept'}</p>
        : d.state === 'failed' ? <p className="err">The diagnosis failed: {d.error ?? 'no reason was kept'}</p>
        : (
          <>
            <p className="note">Asked {age(d.at, now)} by {d.by}{d.model ? ` · ${d.model}` : ''}{d.account ? ` · ${d.account}` : ''}. This is the AI's reading of the evidence, not a reading of the estate: check it before acting on it.</p>
            {d.warnings.map((w, i) => <p key={i} className="banner2 warn">{w}</p>)}
            <div className="diag"><Markdown text={d.answer ?? ''} /></div>
            {d.cards.length > 0 ? <p className="note">Evidence it was given: {d.cards.map((c) => `[${c.id}] ${c.title}`).join(' · ')}</p> : null}
          </>
        )}
    </div>
  );
}

function Detail({ id, replay, reload, source, clearS }: { id: number; replay: number | null; reload: () => void; source: string; clearS: number }): JSX.Element {
  const now = useNow(1000);
  const r = usePoll(() => api.incident(id), 3000, true, String(id));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [note, setNote] = useState('');
  // What a person just did shows at once; the next poll says the same.
  const [mine, setMine] = useState<IncidentItem | null>(null);
  const polled = r.data;
  const d = mine && polled && mine.id === polled.id && replay === null ? (polled.now >= mine.now ? polled : mine) : polled;
  if (!d) return <section className="card"><div className="bd note">{r.error ?? 'Reading…'}</div></section>;
  const act = (what: Promise<IncidentItem>, failed: string, then?: () => void): void => {
    setBusy(true); setMsg(null);
    what.then((x) => { setMine(x); then?.(); reload(); r.reload(); }, (e: unknown) => { setMsg(said(e, failed)); r.reload(); }).finally(() => { setBusy(false); });
  };
  const where = `${d.site ? d.site.toUpperCase() : 'this PC'}${d.seat ? `, seat ${seatName(d.seat)}` : ''}`;
  const live = replay === null;
  return (
    <section className="card" data-incident={d.id}>
      <div className="hd"><Sev s={d.severity} /><h2>{d.ruleName}</h2><IncidentState i={d} now={now} replay={!live} /><span className="sp" />
        {live ? (
          <>
            <button className="tbtn" disabled={busy || d.acked !== null} onClick={() => { act(api.incidentAck(d.id), 'Not saved.'); }}>{d.acked !== null ? 'Acknowledged' : 'Acknowledge'}</button>
            <button className="tbtn" disabled={busy || d.closed !== null}
              onClick={() => { if (confirm('Close this incident by hand? While its condition still holds, the Watcher will not open it again.')) act(api.incidentClose(d.id), 'Not closed.'); }}>Close</button>
            <button className="tbtn" onClick={() => { sessionStorage.setItem('mmctl.askDraft', draft(`The Watcher opened an incident at ${where}: "${d.title}". It read: `, d.evidence, '. What do the readings show about it now, and what should be checked first?')); location.hash = '#/ask'; }}>Ask about this</button>
            <button className="tbtn" onClick={() => { sessionStorage.setItem('mmctl.devDraft', draft(`The control center's Watcher opened an incident at ${where}: "${d.title}" (rule "${d.ruleName}": ${d.when ?? d.rule}). It read: `, d.evidence, '. Find in the MarketMaking source and its program records what can cause this, and what an operator should check. Do not change or run anything.')); location.hash = '#/code'; }}>Open a development chat</button>
          </>
        ) : null}
        <a className="tbtn quiet" href="#/incidents" aria-label="Close this view and show the whole list">✕ List</a></div>
      {msg ? <div className="bd err" role="alert" style={{ paddingBottom: 0 }}>{msg}</div> : null}
      {!live ? <div className="bd note" style={{ paddingBottom: 0 }}>A moment shown again: what a person can do to an incident is done now. <button className="tbtn" onClick={() => { setReplay(null); }}>Back to now</button></div> : null}
      <div className="bd">
        <p style={{ margin: '0 0 8px', fontSize: 15 }}>{d.title}</p>
        <dl className="kv">
          <dt>Where</dt><dd>{d.site ? <span className={`pill ${d.site}`}>{d.site.toUpperCase()}</span> : 'this PC'}{d.seat ? ` seat ${seatName(d.seat)}` : ''}</dd>
          <dt>Opened</dt><dd><Moment ts={d.opened} source={source} /> · {age(d.opened, now)}</dd>
          {d.closed !== null ? <><dt>Closed</dt><dd><Moment ts={d.closed} source={source} /> · {d.closedBy === WATCHER ? `by the Watcher: the condition was clear for ${clearS} seconds of fresh readings` : d.closedBy === 'rule switched off' ? 'because its rule was switched off' : `by ${d.closedBy ?? 'someone'}, by hand`}</dd></> : null}
          <dt>Acknowledged</dt><dd>{d.acked === null ? 'no' : `${age(d.acked, now)} by ${d.ackedBy ?? 'someone'}`}</dd>
          <dt>Rule</dt><dd>{d.when ?? d.rule}</dd>
          {d.notSeen ? <><dt>Not seen</dt><dd className="note">{d.notSeen}</dd></> : null}
        </dl>
      </div>
      <div className="bd">
        <h2>What was read</h2>
        <ul className="evidence">{d.evidence.map((l, i) => <li key={i}>{l}</li>)}</ul>
        <p className="note">These are the words of the last time the condition was seen, {!live && d.wordsAt > (replay ?? 0) ? `${when(d.wordsAt)}: that is after the moment shown, the words of the moment itself are not kept` : age(d.wordsAt, now)}.
          {d.closed === null && d.unknownSince !== null ? ' Since then the reading has been old or collection paused: whether the condition still holds is not known.' : ''}</p>
      </div>
      <DiagnosisBlock d={d.diagnosis} busy={busy} now={now} live={live} canAsk={live && d.canDiagnose} why={!live ? null : 'No AI is wired to this Core.'} ask={() => { act(api.incidentDiagnose(d.id), 'It could not be asked.'); }} />
      <div className="bd">
        <h2>Notes</h2>
        {d.noteList.length === 0 ? <p className="note">No note.</p> : <ul className="notes">{d.noteList.map((n) => <li key={n.id}><span className="note">{when(n.ts)} · {n.by}</span><br />{n.text}</li>)}</ul>}
        {live ? (
          <form className="row" onSubmit={(e) => { e.preventDefault(); const t = note.trim(); if (t) act(api.incidentNote(d.id, t), 'The note was not saved.', () => { setNote((cur) => (cur.trim() === t ? '' : cur)); }); }}>
            <input aria-label="A note on this incident" placeholder="Add a note (what was checked, who was told)" maxLength={1000} value={note} onChange={(e) => { setNote(e.target.value); }} style={{ flex: 1, minWidth: 200 }} />
            <button className="tbtn" type="submit" disabled={busy || note.trim().length === 0}>Add note</button>
          </form>
        ) : null}
      </div>
    </section>
  );
}

export function IncidentsPage({ estate, selected }: { estate: Estate | null; selected: string | null }): JSX.Element {
  const now = useNow(1000);
  const real = useRealNow(1000);
  const replay = useReplay();
  const [openS, setOpen] = useStored<string>('incidents.state', 'true'); const [siteS, setSite] = useStored<string>('incidents.site', ''); const [severityS, setSeverity] = useStored<string>('incidents.severity', ''); const [ruleS, setRule] = useStored<string>('incidents.rule', '');
  const rules = usePoll(api.watchRules, 30_000, true, '', false);
  // A remembered choice is used only while it is still one of the choices offered.
  const open = STATES.some(([v]) => v === openS) ? openS : 'true';
  const site = ['aur', 'ny51', 'ny5'].includes(siteS) ? siteS : '';
  const severity = (SEVERITIES as readonly string[]).includes(severityS) ? severityS : '';
  const rule = /^[a-z][a-z0-9-]{0,39}$/.test(ruleS) && (rules.data === null || rules.data.rules.some((x) => x.id === ruleS)) ? ruleS : '';
  const q: Record<string, string> = { limit: '200' };
  if (open) q['open'] = open;
  if (site) q['site'] = site;
  if (severity) q['severity'] = severity;
  if (rule) q['rule'] = rule;
  const r = usePoll(() => api.incidents(q), 3000, true, JSON.stringify(q));
  const d = r.data;
  const note = watchNote(d, real, r.error);
  const id = selected !== null && /^\d{1,9}$/.test(selected) ? Number(selected) : null;
  const rows: Incident[] = d?.rows ?? [];
  const [ackMsg, setAckMsg] = useState<string | null>(null);
  const [acking, setAcking] = useState<number | null>(null);
  const ack = (i: Incident): void => {
    setAcking(i.id); setAckMsg(null);
    api.incidentAck(i.id).then(() => { r.reload(); }, (e: unknown) => { setAckMsg(`"${i.title}" was not acknowledged: ${said(e, 'the Core did not answer')}`); r.reload(); }).finally(() => { setAcking(null); });
  };
  // The keys j and k move a mark down and up the list, Enter opens the marked incident. A key typed into a field is left to the field.
  const [cur, setCur] = useState<number | null>(null);
  const keys = useRef({ rows, cur, id });
  keys.current = { rows, cur, id };
  useEffect(() => {
    const on = (e: KeyboardEvent): void => {
      if (typing(e) || e.altKey || e.ctrlKey || e.metaKey) return;
      const k = keys.current;
      if (e.key === 'j' || e.key === 'k') {
        if (k.rows.length === 0) return;
        const at = k.rows.findIndex((x) => x.id === (k.cur ?? k.id));
        const next = k.rows[at < 0 ? (e.key === 'j' ? 0 : k.rows.length - 1) : Math.min(k.rows.length - 1, Math.max(0, at + (e.key === 'j' ? 1 : -1)))];
        if (!next) return;
        e.preventDefault();
        setCur(next.id);
        document.querySelector(`[data-table="incidents"] tr[data-row="${next.id}"]`)?.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter' && k.cur !== null && k.rows.some((x) => x.id === k.cur)) {
        // Enter on a button, a link or a list of choices is that control's own.
        const t = e.target as HTMLElement | null;
        if (t?.closest('button, a, [role="button"]')) return;
        e.preventDefault();
        location.hash = `#/incidents/${k.cur}`;
      }
    };
    addEventListener('keydown', on);
    return () => { removeEventListener('keydown', on); };
  }, []);
  /** A click anywhere on a row opens it, except on something that does its own thing (a link, a button). */
  const rowClick = (e: RowClick<HTMLTableRowElement>, i: Incident): void => {
    if ((e.target as HTMLElement).closest('a, button, input, select')) return;
    if (getSelection()?.toString()) return;
    setCur(i.id);
    location.hash = `#/incidents/${i.id}`;
  };
  const narrow = id !== null;
  // Not on rows of a past moment either, which stay on the page for an instant after the scrubber returns to now.
  const canAck = (i: Incident): boolean => replay === null && !d?.replay && i.closed === null && i.acked === null;
  const ackBtn = (i: Incident): JSX.Element => <button className="tbtn ackb" disabled={acking !== null} aria-label={`Acknowledge: ${i.title}`} onClick={() => { ack(i); }}>{acking === i.id ? '…' : 'Ack'}</button>;
  const what = (i: Incident): JSX.Element => (
    <><a href={`#/incidents/${i.id}`} aria-current={i.id === id ? 'true' : undefined}>{i.title}</a><div className="note">{i.ruleName}{i.notes > 0 ? ` · ${i.notes} note${i.notes === 1 ? '' : 's'}` : ''}{i.diagnosis?.state === 'done' ? ' · diagnosed' : i.diagnosis?.state === 'asked' || i.diagnosis?.state === 'waiting' ? ' · diagnosis awaited' : ''}</div></>
  );
  const cls = (i: Incident): string => `rowlink${i.id === id ? ' sel' : ''}${i.id === cur ? ' cur' : ''}`;
  const none = d && rows.length === 0 ? (open !== 'true' || site || severity || rule ? 'No incident matches.' : replay !== null ? 'No incident was open at the moment shown.' : noneOpen(d, note)) : null;
  return (
    <>
      <PageHead title="Incidents" about={(
        <>
          <p>What the Watcher's fixed rules found in what the Core read. A rule opens an incident when its condition has held for its time on fresh readings, and closes it when the condition has been clear for {rules.data?.clearS ?? 20} seconds. The Watcher tells; it acts on nothing.</p>
          <p>A click on a row opens the incident; the keys j and k move a mark down and up the list and Enter opens the marked one. "Ack" in a row, and "Acknowledge" on an incident, say that a person has seen it: it stays open. "Close" closes it by hand: while its condition still holds it is not opened again; once the condition has cleared, a new occurrence is a new incident.
            "Ask about this" prepares a question about the incident for the desk chat: it waits in the box of the next desk chat you open, for you to read, change and send. "Open a development chat" opens the Workbench with a message about the incident, for you to read, change and send; a development chat works in the clones on this PC and does not act on the estate.</p>
          {rules.data ? <p>Not watched, because the application reads nothing it could rest on: {rules.data.notWatched.map((n) => n.name).join(' · ')}. {d?.source === 'live' ? 'An incident is kept on this PC for 90 days after it closed.' : 'With this source the incidents are kept in memory only and are gone when the Core stops.'}</p> : null}
        </>
      )} />
      <NoSource source={estate?.source ?? 'live'} paused={estate?.paused ?? false} />
      {d && replay === null && d.blind ? <p className="banner2 warn" data-watch="blind">The Watcher is not judging the estate now: {d.blind}. No incident about the estate opens or closes by itself; one shown as open was open when it was last checked. What is about this PC (collection that stopped itself, the Claude accounts) is still judged.</p> : null}
      {d && replay === null && !d.blind && note !== null ? <p className="banner2 warn" data-watch="behind">What is listed may be behind: {note}.</p> : null}
      {replay !== null ? <p className="banner2">The incidents as they stood at the moment shown: which had been opened and were not closed then, without what was done to them afterwards. The words of an incident are those of the last time its condition was seen. Whether an incident was being checked at that very moment is not kept{d?.replay?.covered === false ? ', and the application was not looking at this moment: nothing was judged then' : ''}.</p> : null}
      <div className="toolbar">
        <div className="tabs" role="group" aria-label="Which incidents">{STATES.map(([v, l]) => <button key={v} aria-pressed={open === v} className={open === v ? 'on' : ''} onClick={() => { setOpen(v); }}>{l}</button>)}</div>
        <label className="tlab">Site<select aria-label="Site" value={site} onChange={(e) => { setSite(e.target.value); }}><option value="">All</option><option value="aur">AUR</option><option value="ny51">NY51</option><option value="ny5">NY5</option></select></label>
        <label className="tlab">Severity<select aria-label="Severity" value={severity} onChange={(e) => { setSeverity(e.target.value); }}><option value="">All</option>{SEVERITIES.map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
        <label className="tlab">Rule<select aria-label="Rule" value={rule} onChange={(e) => { setRule(e.target.value); }}><option value="">All</option>{(rules.data?.rules ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <span className="sp" /><a href="#/settings" className="note">Rules and limits are in Settings</a>
      </div>
      {r.error && <p className="err" role="alert">{r.error}</p>}
      {ackMsg ? <p className="err" role="alert">{ackMsg}</p> : null}
      <div className={narrow ? 'inc2' : ''}>
        <section className={`card${narrow ? ' inclist' : ''}`}>
          <div className="scroll"><table className="tbl" data-table="incidents">
            {narrow ? (
              <>
                <thead><tr><th>Severity</th><th>What</th><th>State</th></tr></thead>
                <tbody>
                  {rows.map((i) => (
                    <tr key={i.id} className={cls(i)} data-rule={i.rule} data-row={i.id} onClick={(e) => { rowClick(e, i); }}>
                      <td><Sev s={i.severity} /></td>
                      <td>{what(i)}</td>
                      <td><IncidentState i={i} now={now} replay={replay !== null} />{canAck(i) ? <div style={{ marginTop: 4 }}>{ackBtn(i)}</div> : null}</td>
                    </tr>
                  ))}
                  {none !== null ? <tr><td colSpan={3} className="note">{none}</td></tr> : null}
                </tbody>
              </>
            ) : (
              <>
                <thead><tr><th>Severity</th><th>What</th><th>Where</th><th>Opened (Israel)</th><th>State</th><th>Seen by</th></tr></thead>
                <tbody>
                  {rows.map((i) => (
                    <tr key={i.id} className={cls(i)} data-rule={i.rule} data-row={i.id} onClick={(e) => { rowClick(e, i); }}>
                      <td><Sev s={i.severity} /></td>
                      <td style={{ minWidth: 220 }}>{what(i)}</td>
                      <td>{i.site ? <span className={`pill ${i.site}`}>{i.site.toUpperCase()}</span> : <span className="pill">this PC</span>}{i.seat ? ` ${SEAT_LABEL[i.seat] ?? i.seat}` : ''}</td>
                      <td><Moment ts={i.opened} source={d?.source ?? 'off'} /></td>
                      <td><IncidentState i={i} now={now} replay={replay !== null} /></td>
                      <td className="note">{canAck(i) ? ackBtn(i) : i.acked === null ? '—' : i.ackedBy}</td>
                    </tr>
                  ))}
                  {none !== null ? <tr><td colSpan={6} className="note">{none}</td></tr> : null}
                </tbody>
              </>
            )}
          </table></div>
          {d?.more ? <div className="bd note">More than 200 match: narrow the filters.</div> : null}
        </section>
        {id !== null ? <Detail key={id} id={id} replay={replay} reload={r.reload} source={d?.source ?? 'off'} clearS={rules.data?.clearS ?? 20} /> : null}
      </div>
    </>
  );
}
