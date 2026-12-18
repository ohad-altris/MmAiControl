// The time scrubber: the moment every estate page shows. At the right end it is now; dragged back,
// the pages show what the Core wrote down then. A moment that is shown again is always named as such,
// in words, on every page: an old state must never pass for the present one.
import { useEffect, useRef, useState } from 'react';
import { api, setReplay } from './api';
import { usePoll, useRealNow, useReplay, useWidth } from './hooks';
import { age } from './live';

const SPANS = [[3_600_000, '1 hour'], [6 * 3_600_000, '6 hours'], [24 * 3_600_000, '24 hours'], [7 * 86_400_000, '7 days']] as const;
const SPEEDS = [[20, '20×'], [120, '2 min a second'], [600, '10 min a second']] as const;
/** The pages that follow the scrubber. The others (chats, accounts, knowledge, settings) are about now and say so. */
export const REPLAYED_PAGES: ReadonlySet<string> = new Set(['estate', 'sites', 'seats', 'trading', 'reference', 'timeline', 'access', 'incidents']);

export function moment(ts: number, zone = 'Asia/Jerusalem'): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(ts);
}

export function Scrubber({ page, focus = false }: { page: string; focus?: boolean }): JSX.Element | null {
  const now = useRealNow(1000);
  const at = useReplay();
  const [span, setSpan] = useState<number>(SPANS[0][0]);
  const [speed, setSpeed] = useState<number>(SPEEDS[0][0]);
  const [playing, setPlaying] = useState(false);
  // On a page that is always about now the bar has nothing to move: it is one thin line that says so, and opens when asked.
  const [opened, setOpened] = useState(false);
  useEffect(() => { setOpened(false); }, [page]);
  // Opened by its button, which then is gone: the focus goes to the slider.
  const range = useRef<HTMLInputElement>(null);
  useEffect(() => { if (opened) range.current?.focus(); }, [opened]);
  const h = usePoll(api.history, 30_000, true, '', false);
  // When each incident of the kept days opened: a mark on the track that leads to that moment.
  const marks = usePoll(api.incidentMarks, 15_000, true, '', false);
  const step = h.data?.every ?? 10_000;
  const oldest = Math.max(h.data?.from ?? now - 7 * 86_400_000, now - 7 * 86_400_000);
  const from = Math.max(oldest, now - span);
  const runs = h.data?.runs ?? [];
  const go = (t: number | null): void => {
    // The right end is now. The clock of this bar ticks once a second, so the last step before now is now too.
    if (t === null || t >= Date.now() - step - 2000) { setReplay(null); setPlaying(false); return; }
    setReplay(Math.max(oldest, Math.round(t / 1000) * 1000));
  };
  // Playing: the moment moves forward by itself until it reaches now. It stops when the page is hidden.
  const atRef = useRef(at); atRef.current = at;
  // The track is drawn at its own width, one unit for one pixel: a stretch of looking, the moment and a mark stand on whole pixels.
  const [track, trackW] = useWidth<HTMLDivElement>();
  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => { if (document.hidden) return; const cur = atRef.current; if (cur === null) { setPlaying(false); return; } go(cur + speed * 500); }, 500);
    return () => { clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, speed]);
  if (h.data && h.data.source === 'off') return null;
  // The last look of the newest stretch moves with the clock between two reads of the history.
  const looked = (t: number): boolean => runs.some((r, i) => r.from <= t && t <= (i === runs.length - 1 && now - r.to < 3 * step + 30_000 ? now : r.to + 1.5 * step));
  const covered = at === null ? true : looked(at);
  const lastLook = at === null || covered ? null : runs.filter((r) => r.to <= at).reduce<number | null>((a, r) => (a === null || r.to > a ? r.to : a), null);
  const W = Math.max(0, trackW - 16);
  const x = (t: number): number => Math.round(Math.max(0, Math.min(W, ((t - from) / Math.max(1, now - from)) * W)));
  const follows = REPLAYED_PAGES.has(page);
  if (!follows && at === null && !opened) {
    return (
      <div className={`scrub thin${focus ? ' infocus' : ''}`} data-replay="now">
        <span className="note">This page is always about now.</span>
        <button className="tbtn quiet" aria-expanded={false} onClick={() => { setOpened(true); }}>Time scrubber</button>
        <span className="scrubat live">● now</span>
      </div>
    );
  }
  return (
    <div className={`scrub ${at === null ? '' : 'on'}`} data-replay={at === null ? 'now' : String(at)}>
      {at !== null && (
        <div className="scrubnote" role="group" aria-label="Replay">
          <b>Replay</b> · {follows ? 'this page shows' : 'the estate pages show'} <b>{moment(at)}</b> Israel time, {age(at, now)}: not now.
          {!covered ? <span className="pill warn">the application was not looking at this moment: no state of the estate is shown for it, only the lists up to it</span> : null}
          {!covered && lastLook !== null ? <button className="tbtn" onClick={() => { setPlaying(false); go(lastLook); }}>Go to the last look before it ({moment(lastLook)})</button> : null}
          {!follows ? <span className="pill off">this page is always about now</span> : null}
          <button className="tbtn" onClick={() => { go(null); }}>Back to now</button>
        </div>
      )}
      <div className="scrubrow">
        <button className="tbtn" title="Back one minute" aria-label="Back one minute" onClick={() => { go((at ?? now) - 60_000); }}>−1 min</button>
        <button className="tbtn" title="Back one look (ten seconds)" aria-label="Back ten seconds" onClick={() => { go((at ?? now) - step); }}>−10 s</button>
        <div className="scrubtrack" ref={track}>
          {W > 0 ? (
            <svg width={W} height={10} viewBox={`0 0 ${W} 10`} style={{ width: W }} shapeRendering="crispEdges" aria-hidden="true">
              <rect x="0" y="3" width={W} height="4" className="gap" />
              {runs.filter((r) => r.to >= from).map((r, i, all) => { const a = x(r.from); const b = x(i === all.length - 1 && now - r.to < 3 * step + 30_000 ? now : r.to); return <rect key={r.from} x={a} y="3" width={Math.max(2, b - a)} height="4" className="run" />; })}
              {at !== null && at >= from ? <rect x={x(at) - 1} y="0" width="2" height="10" className="at" /> : null}
            </svg>
          ) : null}
          <div className="scrubmarks" role="group" aria-label="Incidents on the scrubber">
            {(marks.data?.rows ?? []).filter((m) => m.opened >= now - span && m.opened >= oldest - 60_000 && m.opened <= now).slice(0, 80).map((m) => (
              <button key={m.id} tabIndex={-1} className={`sev-${m.severity}`} style={{ left: x(m.opened) }} title={`${m.severity}: ${m.title}\nopened ${moment(m.opened)}${m.closed === null ? ', still open' : `, closed ${moment(m.closed)}`}\nClick to see the estate at that moment${now - m.opened < step + 3000 ? ' (it opened just now: that moment is now)' : ''}`}
                aria-label={`Go to ${moment(m.opened)}, when this ${m.severity} incident opened: ${m.title}`} onClick={() => { setPlaying(false); go(Math.ceil(m.opened / 1000) * 1000); }} />
            ))}
          </div>
          <input ref={range} type="range" aria-label="Moment shown" aria-valuetext={at === null ? 'now' : `${moment(at)} Israel time`} min={from} max={now} step={step} value={at === null ? now : Math.max(from, at)}
            onChange={(e) => { setPlaying(false); go(Number(e.target.value)); }} />
        </div>
        <button className="tbtn" title="Forward one look (ten seconds)" aria-label="Forward ten seconds" disabled={at === null} onClick={() => { go((at ?? now) + step); }}>+10 s</button>
        <button className="tbtn" title="Forward one minute" aria-label="Forward one minute" disabled={at === null} onClick={() => { go((at ?? now) + 60_000); }}>+1 min</button>
        <button className="tbtn" aria-pressed={playing} disabled={at === null} title="Let the moment move forward by itself until it reaches now" onClick={() => { setPlaying((p) => !p); }}>{playing ? '‖ Stop' : '▶ Play'}</button>
        <select aria-label="Replay speed" value={speed} onChange={(e) => { setSpeed(Number(e.target.value)); }}>{SPEEDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        <select aria-label="Span of the scrubber" value={span} onChange={(e) => { setSpan(Number(e.target.value)); }}>{SPANS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        <span className={`scrubat ${at === null ? 'live' : ''}`} aria-live="off">{at === null ? '● now' : moment(at)}</span>
      </div>
    </div>
  );
}
