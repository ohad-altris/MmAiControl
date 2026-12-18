// The trading views that the read-only login adds (iteration 4): each seat's own book, hunters, rolls, VolBot.
// Every table says when it was read. A table that is empty because nothing was read says so.
import type { ReactNode } from 'react';
import { api, type Books, type Checks, type PositionRow, type VolbotParams } from '../api';
import { useNow, usePoll } from '../hooks';
import { Fold, LoginNote, Money, OnOff, PartHead, SITE_NAME, Spark, V, age, n0, price, seatName, time, tri, when } from '../live';

/**
 * What the Trading page hands each of its views: the view and site tabs for the one toolbar row, and the head of the page,
 * which takes the view's own notes behind "About this page".
 */
export interface TradingFrame { nav: ReactNode; head: (notes: ReactNode) => JSX.Element }
/** To a part of a long view. Nothing glides: the part is there at once. */
const jump = (id: string): void => { document.getElementById(id)?.scrollIntoView({ block: 'start' }); };
const none = (read: boolean, cols: number, text: string): JSX.Element => <tr><td colSpan={cols} className="note">{read ? text : 'Not read.'}</td></tr>;
const yn = (v: boolean | null | undefined): string => (v === true ? 'yes' : v === false ? 'no' : '—');

function net(p: PositionRow): string {
  const parts: string[] = [];
  if (p.netFutures) parts.push(`${n0(p.netFutures)} fut`);
  if (p.netEtf) parts.push(`${n0(p.netEtf)} ETF`);
  if (p.netRevcon) parts.push(`${n0(p.netRevcon)} revcon`);
  if (p.netRevconStock) parts.push(`${n0(p.netRevconStock)} revcon stock`);
  return parts.join(' · ') || 'flat';
}

function SeatBook({ b, now }: { b: Books['seats'][number]; now: number }): JSX.Element {
  return (
    <section className="card" data-book={b.group}>
      <PartHead title={`${seatName(b.group)} · own book`} stamp={b.stamp} error={b.error} now={now} />
      <div className="bd">
        {b.pnl === null ? <p className="note" style={{ margin: 0 }}>Not read.</p> : (
          <>
            <div className="big"><V stamp={b.stamp} now={now}><Money v={b.pnl.total} /></V></div>
            <div className="note">realised <Money v={b.pnl.realised} /> · open <Money v={b.pnl.unrealised} /> · {b.open} open position{b.open === 1 ? '' : 's'}{' '}{b.staleMarks > 0 ? <span className="pill warn">{b.staleMarks} stale mark{b.staleMarks === 1 ? '' : 's'}</span> : null}</div>
          </>
        )}
      </div>
      {b.rows.length > 0 ? (
        <div className="scroll" style={{ maxHeight: 260 }}><table className="tbl">
          <thead><tr><th>Instrument</th><th>Net</th><th className="num">Avg entry</th><th className="num">Total</th></tr></thead>
          <tbody>{b.rows.map((p) => <tr key={p.instrumentId}><td><b>{p.symbol}</b></td><td className="mono nw">{net(p)}</td><td className="num mono">{price(p.avgEntry === 0 ? null : p.avgEntry)}</td><td className="num"><Money v={p.total} />{p.markStale ? <span className="pill warn">mark stale</span> : null}</td></tr>)}</tbody>
        </table></div>
      ) : null}
    </section>
  );
}

const BOOK_PARTS = [['books-seats', 'Books'], ['books-recon', 'Reconciliation'], ['books-clearer', 'Clearer'], ['books-credit', 'Credit'], ['books-forward', 'Forward'], ['books-otc', 'OTC']] as const;

export function BooksView({ site, frame }: { site: string; frame: TradingFrame }): JSX.Element {
  const now = useNow(1000);
  const r = usePoll(() => api.books(site), 5000, true, site);
  const d = r.data;
  const c = d?.credit.value; const k = d?.posCheck.value;
  return (
    <>
      {frame.head(<p>A seat's own book is the book Meridian keeps for that seat; the Positions tab shows the desk's positions by the seat that owns each instrument, which can differ. Prices here are the desk's own: what it was filled at and what it booked a deal at. No market price is shown or kept.</p>)}
      <div className="toolbar stick">
        {frame.nav}
        <span className="row jumps" role="group" aria-label="Go to a part of this view">{BOOK_PARTS.map(([id, text]) => <button key={id} className="tbtn quiet" onClick={() => { jump(id); }}>{text}</button>)}</span>
      </div>
      {r.error && <p className="err" role="alert">{r.error}</p>}
      <LoginNote login={d?.login} site={site} needs="The reconciliation, the credit line, the position check, forward bookings and OTC deals" />
      {d ? (
        <>
          <div className="grid4 jumpto" id="books-seats" data-view="books">{d.seats.map((b) => <SeatBook key={b.group} b={b} now={now} />)}</div>
          {d.seats.length === 0 ? <p className="note">No seat of {SITE_NAME[site]} is in what has been read so far.</p> : null}
          <div className="grid2 top" style={{ marginTop: 16 }}>
            <section className="card jumpto" id="books-recon">
              <PartHead title="Books against the physical position" stamp={d.breakdown.stamp} error={d.breakdown.error} now={now}>{d.breakdown.stamp.at !== null ? d.breakdown.drift > 0 ? <span className="pill bad">✕ {d.breakdown.drift} do not add up</span> : <span className="pill ok">● they add up</span> : null}</PartHead>
              <div className="scroll" style={{ maxHeight: 300 }}><table className="tbl" data-table="breakdown">
                <thead><tr><th>Instrument</th><th>Physical</th><th>By seat</th><th /></tr></thead>
                <tbody>
                  {d.breakdown.rows.map((x) => <tr key={x.instrumentId}><td><b>{x.symbol}</b></td><td className="mono">{n0(x.physical.futures)} fut · {n0(x.physical.etf)} ETF</td><td className="mono">{Object.entries(x.books).map(([g, v]) => `${seatName(g)} ${n0(v.futures)}/${n0(v.etf)}`).join(' · ') || '—'}</td><td>{x.drift ? <span className="pill bad">✕ drift</span> : null}</td></tr>)}
                  {d.breakdown.rows.length === 0 ? none(d.breakdown.stamp.at !== null, 4, 'No position in any book.') : null}
                </tbody>
              </table></div>
            </section>
            <section className="card jumpto" id="books-clearer">
              <PartHead title="Position check against the clearer" stamp={d.posCheck.stamp} error={d.posCheck.error} now={now}>{k ? k.available === false ? <span className="pill off">not available</span> : k.ok === true ? <span className="pill ok">● matches</span> : k.ok === false ? <span className="pill bad">✕ does not match</span> : null : null}</PartHead>
              <div className="bd">{k ? <p className="note" style={{ margin: 0 }}>{k.available === false ? `Not available: ${k.reason ?? 'no reason given'}.` : <>Made by {k.lastRun?.pressedBy ?? '—'} at {when(k.lastRun?.pressedAt ?? null)} for {k.lastRun?.businessDate ?? '—'}: {k.lastRun?.result ?? '—'}. {n0(k.rowsNotMatch)} of {n0(k.rowsTotal)} rows differ.{k.lastRun?.stale ? ' The run is of an earlier day.' : ''}</>}</p> : <p className="note" style={{ margin: 0 }}>Not read.</p>}</div>
              {k && k.rows.length > 0 ? <div className="scroll" style={{ maxHeight: 220 }}><table className="tbl"><thead><tr><th>Instrument</th><th className="num">Clearer</th><th className="num">Ours</th><th className="num">Diff</th><th>Status</th></tr></thead>
                <tbody>{k.rows.map((x, i) => <tr key={i}><td><b>{x.instrument}</b> <span className="note">{x.type ?? ''}</span></td><td className="num mono">{n0(x.abnNet)}</td><td className="num mono">{n0(x.oursNet)}</td><td className="num mono">{n0(x.diff)}</td><td>{x.status}{x.explanation ? <span className="note"> · {x.explanation}</span> : null}</td></tr>)}</tbody></table></div> : null}
            </section>
            <section className="card jumpto" id="books-credit">
              <PartHead title="Credit line" stamp={d.credit.stamp} error={d.credit.error} now={now}>{c ? c.available === false ? <span className="pill off">not available</span> : <span className={`pill ${c.level === 'ok' ? 'ok' : c.level === 'warn' ? 'warn' : 'bad'}`}>{c.level ?? c.state ?? '—'}</span> : null}</PartHead>
              <div className="bd">{c ? c.available === false ? <p className="note" style={{ margin: 0 }}>Not available: {c.reason ?? 'no reason given'}.</p> : (
                <>
                  {c.utilPct === null || c.utilPct === undefined ? <p className="note" style={{ margin: 0 }}><span className="pill off">not read</span> How much of the credit line is used was not in the answer.</p>
                    : <div className="bar" role="meter" aria-label="Credit line used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(c.utilPct)} aria-valuetext={`${c.utilPct.toFixed(1)} %`}><i style={{ width: `${Math.min(100, Math.max(1, c.utilPct))}%` }} /></div>}
                  <dl className="kv" style={{ marginTop: 12 }}>
                    <dt>Used</dt><dd>{c.utilPct === null || c.utilPct === undefined ? 'not read' : `${c.utilPct.toFixed(1)}%`} of {n0(c.limitUsd)}</dd>
                    <dt>Long</dt><dd>{n0(c.long)}</dd><dt>Short</dt><dd>{n0(c.short)}</dd>
                    <dt>File</dt><dd>{c.fileDate ?? '—'}{' '}{c.fileStale ? <span className="pill warn">stale file</span> : null}{c.remote ? <span className="note"> · relayed from the other site</span> : null}</dd>
                    {c.groups.map((g) => <span key={g.name} style={{ display: 'contents' }}><dt>{g.name}</dt><dd>{g.utilPct === null ? '—' : `${g.utilPct.toFixed(1)}%`} of {n0(g.limitUsd)} · {g.level ?? '—'}</dd></span>)}
                  </dl>
                </>
              ) : <p className="note" style={{ margin: 0 }}>Not read.</p>}</div>
            </section>
            <section className="card jumpto" id="books-forward">
              <PartHead title="Forward bookings" stamp={d.forward.stamp} error={d.forward.error} now={now}>{d.forward.gateMode ? <span className="note"> · gate: {d.forward.gateMode}</span> : null}</PartHead>
              <div className="scroll" style={{ maxHeight: 220 }}><table className="tbl"><thead><tr><th>Instrument</th><th className="num">Lots</th><th>Open entries</th></tr></thead>
                <tbody>
                  {d.forward.rows.map((x) => <tr key={x.instrumentId}><td><b>{x.symbol}</b></td><td className="num mono">{n0(x.lots)}</td><td className="note">{x.entries.map((e) => `${e.type ?? ''} ${n0(e.lots)} · ${seatName(e.seat)} · ${e.expiry ?? ''} · ${e.bookedBy ?? ''}`).join(' | ') || n0(x.openEntries)}</td></tr>)}
                  {d.forward.rows.length === 0 ? none(d.forward.stamp.at !== null, 3, 'No open forward booking.') : null}
                </tbody></table></div>
            </section>
          </div>
          <section className="card jumpto" id="books-otc" style={{ marginTop: 16 }}>
            <PartHead title="OTC deals of the session" stamp={d.otc.stamp} error={d.otc.error} now={now} />
            <div className="scroll" style={{ maxHeight: 260 }}><table className="tbl" data-table="otc"><thead><tr><th>Booked (Israel)</th><th>Seat</th><th>Instrument</th><th className="num">ETF qty</th><th className="num">ETF price</th><th className="num">Fut qty</th><th className="num">Fut price</th><th>By</th><th>Engine</th></tr></thead>
              <tbody>
                {(d.otc.value ?? []).map((x) => <tr key={x.id} className={x.voided ? 'dim' : ''}><td className="mono">{when(x.bookedAt)}</td><td>{seatName(x.seat)}</td><td><b>{x.symbol}</b> <span className="note">{x.kind ?? ''}</span></td><td className="num mono">{n0(x.etfQty)}</td><td className="num mono">{price(x.etfPrice)}</td><td className="num mono">{n0(x.futuresQty)}</td><td className="num mono">{price(x.futuresPrice)}</td><td>{x.bookedBy ?? '—'}</td><td>{x.voided ? <span className="pill off">voided</span> : x.engineAck ?? '—'}</td></tr>)}
                {(d.otc.value ?? []).length === 0 ? none(d.otc.stamp.at !== null, 9, 'No OTC deal in this session.') : null}
              </tbody></table></div>
          </section>
        </>
      ) : r.error ? null : <p className="note">Loading…</p>}
    </>
  );
}

export function HuntersView({ site, frame }: { site: string; frame: TradingFrame }): JSX.Element {
  const now = useNow(1000);
  const r = usePoll(() => api.hunters(site), 5000, true, site);
  const d = r.data;
  const read = d?.hunter.stamp.at !== null;
  // The count of armed hunters over time is drawn only when it changed: a flat line says nothing the figure beside it does not.
  const moved = d ? new Set(d.series.map((p) => p.value)).size >= 2 : false;
  return (
    <>
      {frame.head(<>
        <p>The prices at a hunt's trigger and the profit computed from them are market data and are not read. A hunt is shown as what was done: side and lots.</p>
        <p>The columns of the hunters table:</p>
        <dl className="kv wide colkey">
          <dt>Set</dt><dd>armed or off, as the desk set it</dd>
          <dt>Engine</dt><dd>armed, off or halted, as the engine reports it; "no word yet" where the engine has not reported on a configured card</dd>
          <dt>Order</dt><dd>lots per order</dd>
          <dt>Buy stack, Sell stack</dt><dd>what is left of the stack on that side: available / maximum (used)</dd>
          <dt>Uncovered</dt><dd>lots uncovered now, and in total this session</dd>
          <dt>Steps</dt><dd>steps as the desk set them, buy / sell</dd>
          <dt>Alarm</dt><dd>the alarm thresholds the desk set, buy / sell, and whether each is armed</dd>
        </dl>
        <p>Automatic thresholds: "Sessions" is the number of sessions in the study; "Position" is the position in lots when the threshold was written. Executed hunts come from the box's database.</p>
        <p>The small chart beside the counts is the number of armed hunters as this application read it; it is drawn only when that number changed.</p>
      </>)}
      <div className="toolbar stick">{frame.nav}</div>
      {r.error && <p className="err" role="alert">{r.error}</p>}
      <LoginNote login={d?.login} site={site} needs="Hunter state, the automatic thresholds and hedge-auto" />
      {d ? (
        <>
          <section className="card" data-view="hunters">
            <PartHead title={`${SITE_NAME[site]} · hunters`} stamp={d.hunter.stamp} error={d.hunter.error} now={now}>
              {read ? <span className="row" style={{ gap: 8, marginLeft: 12 }}><span className="pill ok">{d.hunter.armed} armed</span>{d.hunter.halted > 0 ? <span className="pill bad">✕ {d.hunter.halted} halted</span> : null}{d.hunter.uncovered > 0 ? <span className="pill warn">{d.hunter.uncovered} uncovered</span> : null}{(d.hunter.noFrame ?? 0) > 0 ? <span className="pill off">{d.hunter.noFrame} configured, no word from the engine yet</span> : null}{moved ? <Spark points={d.series} width={160} height={24} label="Hunters armed, as this application read it" /> : null}</span> : null}</PartHead>
            <div className="scroll tallscroll"><table className="tbl" data-table="hunters">
              <thead><tr><th>Instrument</th><th>Seat</th><th title="As the desk set it">Set</th><th title="As the engine reports it">Engine</th><th className="num" title="Lots per order">Order</th><th className="num" title="Left of the stack, buy side: available / maximum (used)">Buy stack</th><th className="num" title="Left of the stack, sell side: available / maximum (used)">Sell stack</th><th className="num" title="Now, and in total this session">Uncovered</th><th className="num">Misses</th><th className="num" title="Steps as the desk set them, buy / sell">Steps</th><th title="The alarm thresholds the desk set, buy / sell, and whether each is armed">Alarm</th></tr></thead>
              <tbody>
                {d.hunter.rows.map((x) => (
                  <tr key={x.instrumentId}><td><b>{x.symbol}</b></td><td>{seatName(x.seat)}</td><td><OnOff on={x.set?.armed ?? x.armed} yes="armed" no="off" /></td>
                    <td>{x.frame === false ? <span className="pill off">no word yet</span> : x.halted ? <span className="pill bad">✕ halted{x.haltReason ? ` (${x.haltReason})` : ''}</span> : <OnOff on={x.engineArmed} yes="armed" no="off" />}{x.profitValid === false ? <span className="pill warn">profit not valid</span> : null}</td>
                    <td className="num mono">{n0(x.orderAmount ?? x.set?.orderAmount)}</td>
                    <td className="num mono">{x.frame === false ? `— / ${n0(x.set?.stack)}` : <>{n0(x.availBuy)} / {n0(x.stackMax)} <span className="note">({n0(x.usedBuy)} used)</span></>}</td>
                    <td className="num mono">{x.frame === false ? `— / ${n0(x.set?.sellStack ?? x.set?.stack)}` : <>{n0(x.availSell)} / {n0(x.sellStackMax)} <span className="note">({n0(x.usedSell)} used)</span></>}</td>
                    <td className="num mono">{x.uncoveredNow ? <span className="neg">{n0(x.uncoveredNow)}</span> : n0(x.uncoveredNow)}{x.uncoveredTotal ? <span className="note"> · {n0(x.uncoveredTotal)} in all</span> : null}</td><td className="num mono">{n0(x.misses)}</td><td className="num mono">{x.set ? `${x.set.buySteps ?? '—'} / ${x.set.sellSteps ?? '—'}` : '—'}</td>
                    <td className="mono">{x.set && (x.set.alarmBuy || x.set.alarmSell || x.set.alarmBuyArmed || x.set.alarmSellArmed) ? <>{x.set.alarmBuy ?? '—'} / {x.set.alarmSell ?? '—'}{x.set.alarmBuyArmed || x.set.alarmSellArmed ? <span className="pill acc">{x.set.alarmBuyArmed && x.set.alarmSellArmed ? 'both armed' : x.set.alarmBuyArmed ? 'buy armed' : 'sell armed'}</span> : <span className="note"> not armed</span>}</> : '—'}</td></tr>
                ))}
                {d.hunter.rows.length === 0 ? none(read, 11, 'No hunter at this site.') : null}
              </tbody>
            </table></div>
          </section>
          <div className="stackcol" style={{ marginTop: 16 }}>
            <section className="card">
              <PartHead title="Executed hunts" stamp={d.hunts.stamp} error={d.hunts.error} now={now}><span className="note"> · from the database: {d.hunts.database}</span></PartHead>
              <div className="scroll" style={{ maxHeight: 280 }}><table className="tbl" data-table="hunts"><thead><tr><th>Time (Israel)</th><th>Seat</th><th>Instrument</th><th>Hunt</th></tr></thead>
                <tbody>
                  {d.hunts.rows.map((x) => <tr key={x.id}><td className="mono">{when(x.ts)}</td><td>{seatName(x.seat)}</td><td><b>{x.instrument}</b></td><td>{x.text}</td></tr>)}
                  {d.hunts.rows.length === 0 ? none(d.hunts.database === 'reading', 4, 'No hunt in what was read.') : null}
                </tbody></table></div>
            </section>
            <section className="card">
              <PartHead title="Automatic thresholds" stamp={d.auto.stamp} error={d.auto.error} now={now}>{d.auto.stamp.at !== null ? <span className="note"> · {tri(d.auto.enabled)} · study of {d.auto.studyDate ?? '—'}</span> : null}</PartHead>
              <div className="scroll" style={{ maxHeight: 360 }}><table className="tbl" data-table="auto"><thead><tr><th>Quoter</th><th>Seat</th><th className="num">Buy</th><th className="num">Sell</th><th>Rule</th><th className="num" title="Sessions in the study">Sessions</th><th className="num" title="Position in lots when it was written">Position</th><th>Written</th><th>Flags</th></tr></thead>
                <tbody>
                  {d.auto.rows.map((x) => <tr key={x.quoter}><td><b>{x.quoter}</b></td><td>{seatName(x.seat)}</td><td className="num mono">{x.buyWritten ?? '—'} <span className="note">{x.buySource ?? ''}</span></td><td className="num mono">{x.sellWritten ?? '—'} <span className="note">{x.sellSource ?? ''}</span></td><td>{x.rule ?? '—'}</td><td className="num mono">{n0(x.sessions)}</td><td className="num mono">{n0(x.positionLots)}</td><td className="mono">{when(x.writtenAt)}</td><td>{x.flags.map((f) => <span key={f} className="pill warn">{f}</span>)}</td></tr>)}
                  {d.auto.rows.length === 0 ? none(d.auto.stamp.at !== null, 9, 'No automatic threshold.') : null}
                </tbody></table></div>
              <div className="bd"><b>Hedge-auto</b> <V stamp={d.hedgeAuto.stamp} now={now}>{d.hedgeAuto.value?.known ? Object.entries(d.hedgeAuto.value.groups).map(([g, on]) => <span key={g} className={`pill ${on ? 'ok' : 'off'}`}>{seatName(g)} {on ? 'on' : 'off'}</span>) : <span className="pill off">the engine has not reported it</span>}</V></div>
            </section>
          </div>
        </>
      ) : r.error ? null : <p className="note">Loading…</p>}
    </>
  );
}

function CheckCell({ c }: { c: Checks }): JSX.Element {
  return <>{c.overall === 'PASS' ? <span className="pill ok">● pass</span> : <span className="pill bad">✕ {c.overall ?? '—'}</span>}{c.failed.length ? <span className="note"> {c.failed.join(', ')}</span> : null}{c.blocked ? <span className="pill bad">blocked</span> : null}{c.released ? <span className="pill warn">released by {c.releasedBy ?? '—'}</span> : null}</>;
}

export function RollsView({ site, frame }: { site: string; frame: TradingFrame }): JSX.Element {
  const now = useNow(1000);
  const r = usePoll(() => api.rolls(site), 8000, true, site);
  const d = r.data;
  return (
    <>
      {frame.head(<>
        <p>The inputs of a pair's fair value are market prices and are not read. What is shown is which pair is saved, which version the engine applied, and whether the day's checks passed; the day of the checks, and whether a failed check blocks, are said beside the heading of the pairs.</p>
        <p>The columns of the roll hunter: "Buy" and "Sell" are what is left of the stack on that side, available / cap; "Order" is lots per order, as the desk set it; "Version" is the version of the card the engine applied, against the one saved; "Alarm" is the alarms the desk armed. Roll hedge: "Age" is the age of what the hedge was worked out from.</p>
      </>)}
      <div className="toolbar stick">{frame.nav}</div>
      {r.error && <p className="err" role="alert">{r.error}</p>}
      <LoginNote login={d?.login} site={site} needs="Roll pairs, their checks, the roll hunter and the roll hedge" />
      {d ? (
        <>
          <section className="card" data-view="rolls">
            <PartHead title={`${SITE_NAME[site]} · roll pairs`} stamp={d.pairs.stamp} error={d.pairs.error} now={now}>{d.checks.value ? <span className="note"> · checks of {d.checks.value.sessionDay ?? '—'}, block {tri(d.checks.value.blockEnforced, 'enforced', 'not enforced')}</span> : <span className="note"> · the day's checks: <span className="pill off">not read</span></span>}</PartHead>
            <div className="scroll"><table className="tbl" data-table="pairs"><thead><tr><th>Pair</th><th>Roll</th><th>Near</th><th>Far</th><th>ETF</th><th className="num">Days</th><th>Saved</th><th>Applied</th><th>Check</th></tr></thead>
              <tbody>
                {d.pairs.rows.map((x) => { const c = d.checks.value?.checks.find((y) => y.pairId === x.pairId); return (
                  <tr key={x.pairId}><td><b>{x.pairId}</b></td><td>{x.roll ?? '—'}</td><td>{x.near ?? '—'} <span className="note">{x.nearSettlement ?? ''}</span></td><td>{x.far ?? '—'} <span className="note">{x.farSettlement ?? ''}</span></td><td>{x.etf ?? '—'}</td><td className="num mono">{n0(x.rollDays)}</td>
                    <td>v{x.version ?? '—'} <span className="note">{x.updatedBy ?? ''} · {when(x.updatedAt)}</span></td><td>v{x.appliedVersion ?? '—'}{' '}{x.pending ? <span className="pill warn">saved change not applied</span> : null}</td><td>{c ? <CheckCell c={c} /> : <span className="note">—</span>}</td></tr>
                ); })}
                {d.pairs.rows.length === 0 ? none(d.pairs.stamp.at !== null, 9, 'No roll pair at this site.') : null}
              </tbody></table></div>
          </section>
          <div className="stackcol" style={{ marginTop: 16 }}>
            <section className="card">
              <PartHead title="Roll hunter" stamp={d.hunter.stamp} error={d.hunter.error} now={now} />
              <div className="scroll" style={{ maxHeight: 420 }}><table className="tbl" data-table="roll-hunter"><thead><tr><th>Instrument</th><th>Seat</th><th>State</th><th>Rates</th><th>Two-sided</th><th className="num" title="Left of the stack: available / cap">Buy</th><th className="num">Sell</th><th className="num" title="Lots per order, as the desk set it">Order</th><th title="The version of the card the engine applied, against the one saved">Version</th><th title="Alarms the desk armed">Alarm</th></tr></thead>
                <tbody>
                  {(d.hunter.value ?? []).map((x, i) => <tr key={x.instrumentId ?? `row${i}`}><td><b>{x.symbol}</b>{x.pairId ? <div className="note">{x.pairId}</div> : null}</td><td>{seatName(x.seat ?? null)}</td>
                    <td>{x.frame === false ? <span className="pill off">no word yet</span> : <>{x.state ?? '—'}{' '}{x.stale ? <span className="pill warn">stale</span> : null}{x.ownAtTouch ? <span className="pill acc">own at touch</span> : null}{x.unbound ? <span className="pill warn">unbound</span> : null}{x.at ? <div className="note">said {age(x.at, now)}</div> : null}</>}</td>
                    <td>{yn(x.ratesValid)}</td><td>{yn(x.twoSided)}</td><td className="num mono">{n0(x.buyAvail)} / {n0(x.buyCap ?? x.set?.buyStack)}</td><td className="num mono">{n0(x.sellAvail)} / {n0(x.sellCap ?? x.set?.sellStack)}</td><td className="num mono">{n0(x.set?.orderAmount)}</td>
                    <td className="mono">{x.appliedVersion === null ? '—' : `v${x.appliedVersion}`}{x.appliedVersion !== null && x.savedVersion !== null && x.savedVersion !== undefined && x.appliedVersion !== x.savedVersion ? <span className="pill warn">saved v{x.savedVersion} not applied</span> : null}</td>
                    <td>{x.set?.alarmBuyArmed || x.set?.alarmSellArmed ? <span className="pill acc">{x.set.alarmBuyArmed && x.set.alarmSellArmed ? 'both armed' : x.set.alarmBuyArmed ? 'buy armed' : 'sell armed'}</span> : <span className="note">—</span>}</td></tr>)}
                  {(d.hunter.value ?? []).length === 0 ? none(d.hunter.stamp.at !== null, 10, 'No roll hunter.') : null}
                </tbody></table></div>
            </section>
            <section className="card">
              <PartHead title="Roll hedge" stamp={d.hedge.stamp} error={d.hedge.error} now={now} />
              <div className="scroll" style={{ maxHeight: 420 }}><table className="tbl" data-table="roll-hedge"><thead><tr><th>Pair</th><th>ETF</th><th>State</th><th>Reference data</th><th className="num">ETF per future</th><th className="num">ETF per roll</th><th className="num">Roll days</th><th className="num" title="Age of what the hedge was worked out from">Age</th><th>Saved</th></tr></thead>
                <tbody>
                  {(d.hedge.value ?? []).map((x, i) => <tr key={x.pairId ?? i}><td><b>{x.pairId}</b></td><td>{x.etfSymbol ?? '—'}</td><td>{x.state ?? '—'}{' '}{x.flag ? <span className="pill warn">{x.flag}</span> : null}</td><td>{x.rdState ?? '—'}</td><td className="num mono">{x.etfPerFuture ?? '—'}</td><td className="num mono">{x.etfPerRoll ?? '—'}</td><td className="num mono">{x.rollDays ?? '—'}</td><td className="num mono">{x.ageMs === null ? '—' : `${Math.round(x.ageMs / 1000)} s`}</td><td className="mono">{x.savedVersion === null ? '—' : `v${x.savedVersion}`}</td></tr>)}
                  {(d.hedge.value ?? []).length === 0 ? none(d.hedge.stamp.at !== null, 9, 'No roll hedge.') : null}
                </tbody></table></div>
            </section>
          </div>
        </>
      ) : r.error ? null : <p className="note">Loading…</p>}
    </>
  );
}

/** Whether the box said any of the parameters: a set of parameters that are all empty is "not reported", not a row of dashes. */
const anyParam = (p: VolbotParams): boolean => [p.sizePerIteration, p.maxVolume, p.maxNetPosition, p.minVolume, p.minDirectionChanges, p.timeWindowSec, p.eventTimeoutSec].some((v) => v !== null && v !== undefined);

export function VolBotView({ site, frame }: { site: string; frame: TradingFrame }): JSX.Element {
  const now = useNow(1000);
  const r = usePoll(() => api.volbot(site), 5000, true, site);
  const d = r.data;
  const reg = d?.regulation.value;
  return (
    <>
      {frame.head(<>
        <p>A manual fair value and the lines VolBot bids at are prices and are not read.</p>
        <p>The columns of the VolBot table: "Volume" is this round, and the session; "Iter." is the iterations of this round; "Part." is the participations this session. "Applied parameters" are the parameters the engine applied: size per iteration, maximum volume, maximum net position, minimum volume and direction changes inside the window, event timeout. Where the engine has not said what it applied, the parameters as the desk set them are shown and marked so; "not reported" where neither is known.</p>
      </>)}
      <div className="toolbar stick">{frame.nav}</div>
      {r.error && <p className="err" role="alert">{r.error}</p>}
      <LoginNote login={d?.login} site={site} needs="VolBot, auto-centre and the quoting obligation" />
      {d ? (
        <>
          <section className="card" data-view="volbot">
            <PartHead title={`${SITE_NAME[site]} · VolBot`} stamp={d.volbot.stamp} error={d.volbot.error} now={now} />
            <div className="scroll"><table className="tbl" data-table="volbot"><thead><tr><th>Instrument</th><th>Seat</th><th>State</th><th className="num">Net</th><th className="num" title="This round, and the session">Volume</th><th className="num" title="Iterations of this round">Iter.</th><th className="num" title="Participations this session">Part.</th><th>Resting</th><th className="num">Timeouts</th><th title="The parameters the engine applied: size per iteration, maximum volume, maximum net position, minimum volume and direction changes inside the window, event timeout">Applied parameters</th><th>Flags</th></tr></thead>
              <tbody>
                {d.volbot.rows.map((x, i) => <tr key={x.instrumentId ?? `row${i}`}><td><b>{x.symbol}</b></td><td>{seatName(x.seat)}</td><td>{x.frame === false ? <span className="pill off">no word yet</span> : <>{x.state ?? '—'} <OnOff on={x.active} yes="active" no="idle" />{x.at ? <div className="note">said {age(x.at, now)}{x.ladderMode ? ` · ${x.ladderMode}` : ''}{x.startingSideMode ? ` · ${x.startingSideMode}` : ''}</div> : null}</>}</td><td className="num mono">{n0(x.netPosition)}</td><td className="num mono">{n0(x.totalVolume)}<span className="note"> · {n0(x.sessionVolume)}</span></td><td className="num mono">{n0(x.iterations)}</td><td className="num mono">{n0(x.participation)}</td><td className="mono">{x.restingSide ? `${x.restingSide} ${n0(x.restingQty)}` : '—'}</td><td className="num mono">{n0(x.timeouts)}</td>
                  <td className="note">{((p) => (p && anyParam(p) ? <>size {n0(p.sizePerIteration)} · max {n0(p.maxVolume)} · net {p.maxNetPosition === null || p.maxNetPosition === undefined ? '—' : p.maxNetPosition ? n0(p.maxNetPosition) : 'no limit'} · {n0(p.minVolume)} lots and {n0(p.minDirectionChanges)} turns in {n0(p.timeWindowSec)} s · timeout {n0(p.eventTimeoutSec)} s{x.applied ? '' : ' (as set; the engine has not said what it applied)'}{x.configVersion && x.savedVersion && x.configVersion !== x.savedVersion ? <span className="pill warn">saved v{x.savedVersion} not applied</span> : null}</> : <span className="pill off">not reported</span>))(x.applied ?? x.set ?? null)}</td>
                  <td>{(x.flags ?? []).map((f) => <span key={f} className={`pill ${f === 'order resting' || f.startsWith('manual') ? 'off' : 'warn'}`}>{f}</span>)}{x.orphanRemaining ? <span className="pill bad">orphan: {n0(x.orphanRemaining)} left</span> : null}{x.killSwitch ? <span className="pill bad">✕ kill switch</span> : null}{x.hasOrphan ? <span className="pill bad">✕ orphan order</span> : null}{x.sessionLimit ? <span className="pill warn">session limit</span> : null}{x.degradedTape ? <span className="pill warn">tape degraded</span> : null}{x.lastAbort ? <span className="note"> last abort: {x.lastAbort}</span> : null}</td></tr>)}
                {d.volbot.rows.length === 0 ? none(d.volbot.stamp.at !== null, 11, 'No VolBot at this site.') : null}
              </tbody></table></div>
          </section>
          <div className="grid2 top" style={{ marginTop: 16 }}>
            <section className="card">
              <PartHead title="Auto-centre" stamp={d.autoCenter.stamp} error={d.autoCenter.error} now={now} />
              <div className="scroll" style={{ maxHeight: 280 }}><table className="tbl"><thead><tr><th>Instrument</th><th>Seat</th><th>State</th><th className="num">Ticks</th><th /></tr></thead>
                <tbody>
                  {d.autoCenter.rows.map((x, i) => <tr key={x.instrumentId ?? `row${i}`}><td><b>{x.symbol}</b></td><td>{seatName(x.seat)}</td><td>{x.state ?? '—'} <OnOff on={x.autoOn} /></td><td className="num mono">{n0(x.appliedTicks)} / {n0(x.capTicks)}</td><td>{x.frozen ? <span className="pill bad">✕ frozen</span> : null}{x.saturated ? <span className="pill warn">saturated</span> : null}{x.warn ? <span className="pill warn">warning</span> : null}</td></tr>)}
                  {d.autoCenter.rows.length === 0 ? none(d.autoCenter.stamp.at !== null, 5, 'No auto-centre.') : null}
                </tbody></table></div>
            </section>
            <section className="card">
              <PartHead title="Quoting obligation" stamp={d.regulation.stamp} error={d.regulation.error} now={now}>{reg ? reg.available === false ? <span className="pill off">not available</span> : <span className="note"> · {reg.cards.filter((c) => c.enabled && c.compliantNow === false).length} not compliant now</span> : null}</PartHead>
              <div className="scroll" style={{ maxHeight: 280 }}><table className="tbl" data-table="regulation"><thead><tr><th>Instrument</th><th>Seat</th><th>Now</th><th>Spread</th><th>Amount</th><th className="num">Out (s)</th></tr></thead>
                <tbody>
                  {(reg?.cards ?? []).map((x) => <tr key={x.id}><td><b>{x.symbol ?? x.id}</b></td><td>{seatName(x.seat)}</td><td>{x.enabled === false ? <span className="pill off">off</span> : x.enabled !== true ? <span className="pill off">not read</span> : x.inSession === false ? <span className="pill off">out of session</span> : x.inSession !== true ? <span className="pill off">session not read</span> : <OnOff on={x.compliantNow} yes="compliant" no="NOT compliant" />}</td><td>{x.spread ?? '—'}</td><td>{x.amount ?? '—'}</td><td className="num mono">{n0(x.outSeconds)}</td></tr>)}
                  {(reg?.cards ?? []).length === 0 ? none(d.regulation.stamp.at !== null, 6, reg?.available === false ? `Not available: ${reg.reason ?? ''}` : 'No obligation is watched.') : null}
                </tbody></table></div>
              {reg && reg.events.length > 0 ? <Fold id="volbot.events" title="Obligation events" note={`${reg.events.length} in what was read`}><div className="bd note">{reg.events.slice(0, 40).map((e, i) => <div key={i}>{time(e.at)} · {e.symbol} · {seatName(e.seat)} · {e.event} · {e.severity}</div>)}{reg.events.length > 40 ? <div>and {reg.events.length - 40} older ones, not listed here</div> : null}</div></Fold> : null}
            </section>
          </div>
        </>
      ) : r.error ? null : <p className="note">Loading…</p>}
    </>
  );
}
