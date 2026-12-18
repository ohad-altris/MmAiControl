// Small parts every estate page uses: how old a value is, a state pill, a line chart, numbers.
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { useReplay, useStored, useWidth } from './hooks';
import type { LoginView, Point, Stamp } from './api';

export const SITE_NAME: Record<string, string> = { aur: 'AUR · Chicago', ny51: 'NY51 · New York main', ny5: 'NY5 · New York standby' };

export function age(at: number | null, now: number): string {
  if (at === null) return 'not read';
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 90) return `${s} s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129_600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86_400)} d ago`;
}

/**
 * A value with its age. A value read on time shows plain. One older than its rate allows is marked
 * "stale" with its age, so an old number is never shown as if it were live; one never read says so.
 */
export function V({ stamp, now, children }: { stamp: Stamp; now: number; children: ReactNode }): JSX.Element {
  if (stamp.at === null) return <span className="pill off">not read</span>;
  if (!stamp.stale) return <>{children}</>;
  return <span className="stale" title={`read ${age(stamp.at, now)}`}>{children} <span className="pill warn">stale · {age(stamp.at, now)}</span></span>;
}

/** As `V`, for a stamp that an older Core or an old written-down moment does not send: the value then shows as it is. */
export function VO({ stamp, now, children }: { stamp: Stamp | undefined; now: number; children: ReactNode }): JSX.Element {
  return stamp ? <V stamp={stamp} now={now}>{children}</V> : <>{children}</>;
}

const VERDICT: Record<string, [string, string]> = {
  up: ['ok', '●'], degraded: ['warn', '▲'], 'no stack': ['off', '○'], unreachable: ['bad', '✕'], 'link failed': ['bad', '✕'], 'not reachable': ['off', '○'], paused: ['warn', '‖'], 'not read': ['off', '○'],
};
/** A state as a pill. The mark in front means the same as the colour, for those who cannot tell the colours apart. */
export function Verdict({ v }: { v: string }): JSX.Element {
  const [cls, mark] = VERDICT[v] ?? ['off', '○'];
  return <span className={`pill ${cls}`}><span aria-hidden="true">{mark} </span>{v}</span>;
}
export const verdictClass = (v: string): string => (VERDICT[v] ?? ['off'])[0];

export function OnOff({ on, yes = 'on', no = 'off' }: { on: boolean | null | undefined; yes?: string; no?: string }): JSX.Element {
  if (on === null || on === undefined) return <span className="pill off">not read</span>;
  return on ? <span className="pill ok"><span aria-hidden="true">● </span>{yes}</span> : <span className="pill warn"><span aria-hidden="true">○ </span>{no}</span>;
}

/** A switch in words, inside a sentence: what it says when on, when off, and "not read" when the box did not say. */
export const tri = (v: boolean | null | undefined, yes = 'on', no = 'off'): string => (v === true ? yes : v === false ? no : 'not read');

const NUM = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
export const n0 = (v: number | null | undefined): string => (v === null || v === undefined ? '—' : NUM.format(v));
export const price = (v: number | null | undefined): string => (v === null || v === undefined ? '—' : new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 }).format(v));
/** Money with its sign, and a class so that a loss is red and also carries a minus. */
export function Money({ v }: { v: number | null | undefined }): JSX.Element {
  // A figure that changed since it was last drawn lights its ground for a moment (the key makes the mark new, so it plays again).
  // Only while the page shows now: a step of the scrubber changes every figure, and that is not news.
  const moment = useReplay();
  const was = useRef<number | null | undefined>(v);
  const turn = useRef(0);
  const lit = useRef(false);
  const at = useRef(moment);
  const moved = at.current !== moment; at.current = moment;
  const r0 = v === null || v === undefined ? null : Math.round(v);
  const w0 = was.current === null || was.current === undefined ? null : Math.round(was.current);
  if (r0 !== w0) { lit.current = w0 !== null && r0 !== null && moment === null && !moved; if (lit.current) turn.current += 1; was.current = v; }
  else if (moved) lit.current = false;
  if (v === null || v === undefined) return <span className="dim">—</span>;
  const r = Math.round(v);
  return <span key={turn.current} className={`mono ${lit.current ? 'chg ' : ''}${r > 0 ? 'pos' : r < 0 ? 'neg' : ''}`}>{r > 0 ? '+' : r < 0 ? '−' : ''}{NUM.format(Math.abs(r))}</span>;
}

export function time(ts: number | null, zone = 'Asia/Jerusalem'): string {
  if (ts === null) return '—';
  return new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(ts);
}

/** A small line chart in SVG. It draws once per data change and never animates. */
export function Spark(p: { points: Point[]; width?: number; height?: number; unit?: string; label: string; zero?: boolean; fit?: boolean }): JSX.Element {
  // `fit`: drawn at the width of its box, one unit for one pixel, instead of at a fixed width.
  const [box, boxW] = useWidth<HTMLDivElement>();
  if (!p.fit) return <SparkAt {...p} />;
  return <div ref={box}><SparkAt {...p} width={Math.max(120, boxW || p.width || 240)} /></div>;
}

function SparkAt({ points, width = 240, height = 44, unit = '', label, zero = false }: { points: Point[]; width?: number; height?: number; unit?: string; label: string; zero?: boolean }): JSX.Element {
  if (points.length < 2) return <div className="spark none" style={{ width, height }} role="img" aria-label={`${label}: not enough readings yet`}>not enough readings yet</div>;
  const xs = points.map((p) => p.ts); const ys = points.map((p) => p.value);
  const x0 = Math.min(...xs); const x1 = Math.max(...xs);
  let y0 = Math.min(...ys); let y1 = Math.max(...ys);
  if (zero) { y0 = Math.min(0, y0); y1 = Math.max(0, y1); }
  if (y1 === y0) { y1 += 1; y0 -= 1; }
  const px = (t: number): number => 2 + ((t - x0) / Math.max(1, x1 - x0)) * (width - 4);
  const py = (v: number): number => height - 3 - ((v - y0) / (y1 - y0)) * (height - 6);
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${px(p.ts).toFixed(1)} ${py(p.value).toFixed(1)}`).join(' ');
  const last = points[points.length - 1] as Point;
  return (
    <svg className="spark" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${label}: from ${NUM.format(y0)} to ${NUM.format(y1)}${unit}, now ${NUM.format(last.value)}${unit}`}>
      {zero && <line x1="0" x2={width} y1={py(0)} y2={py(0)} className="axis" />}
      <path d={d} />
      <circle cx={px(last.ts)} cy={py(last.value)} r="2.2" />
    </svg>
  );
}

export function Tabs<T extends string>({ value, options, onChange, label }: { value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void; label: string }): JSX.Element {
  return (
    <div className="tabs" role="tablist" aria-label={label}
      // As a list of tabs is used with a keyboard: Tab reaches the chosen one, the arrows, Home and End move the choice.
      onKeyDown={(e) => {
        const i = options.findIndex(([v]) => v === value);
        const to = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? options.length - 1 : null;
        if (to === null || options.length === 0) return;
        e.preventDefault();
        const next = options[(to + options.length) % options.length];
        if (!next) return;
        onChange(next[0]);
        const box = e.currentTarget;
        requestAnimationFrame(() => { box.querySelector<HTMLElement>('button[aria-selected="true"]')?.focus(); });
      }}>
      {options.map(([v, text]) => <button key={v} role="tab" aria-selected={v === value} tabIndex={v === value || !options.some(([o]) => o === value) ? 0 : -1} className={v === value ? 'on' : ''} onClick={() => { onChange(v); }}>{text}</button>)}
    </div>
  );
}

/** What to say instead of a page of empty tables when nothing is being read. */
export function NoSource({ source, paused }: { source: string; paused: boolean }): JSX.Element | null {
  const replay = useReplay();
  if (source === 'off') return <p className="banner2">The Core was started without a source, so nothing is read. Start it with <span className="mono">--live</span>, or with <span className="mono">--replay fixtures/live-sample.json</span> to see made-up data.</p>;
  if (paused && replay !== null) return <p className="banner2 warn">At the moment shown, collection was paused: nothing was being read then. What is shown is what had last been read before it.</p>;
  if (paused) return <p className="banner2 warn">Collection is paused: nothing is being read and every link is closed. What is shown is what was last read. Press Resume in the top bar to read again.</p>;
  // Said on the page too: the top bar says "fixture" only while collection runs and the window is wide.
  if (source === 'replay') return <p className="banner2 slim">This is a recorded fixture, not the estate. The numbers do not change.</p>;
  return null;
}

const LOGIN_SAYS: Record<LoginView['state'], string> = {
  'no password': 'is not set up for this site', 'not tried': 'has not been tried yet', 'logged in': 'works', waiting: 'is waiting: Sentinel is limiting logins',
  refused: 'was refused by Sentinel, and is not tried again until it is set anew', failed: 'failed and is tried again later',
};
/** What a page that rests on the read-only login says when there is none: its tables are then empty because nothing was read, not because nothing is there. */
export function LoginNote({ login, site, needs }: { login: LoginView | undefined; site: string; needs: string }): JSX.Element | null {
  if (!login || login.state === 'logged in') return login && !login.meridian ? <p className="banner2 warn">Meridian at {site.toUpperCase()} does not accept the token Sentinel gave: what Meridian serves with the login is not read.</p> : null;
  return <p className="banner2 warn" data-login={login.state}>The read-only login at {site.toUpperCase()} {LOGIN_SAYS[login.state]}. {needs} is not read. See Settings for the state of the login and how it is set.</p>;
}
export function loginPill(l: LoginView): JSX.Element {
  const cls = l.state === 'logged in' ? 'ok' : l.state === 'refused' || l.state === 'failed' ? 'bad' : l.state === 'waiting' ? 'warn' : 'off';
  return <span className={`pill ${cls}`}>{l.state === 'logged in' ? '● logged in' : l.state === 'no password' ? '○ not set up' : l.state}</span>;
}
/** The head of a card that shows one part of a view: its name, when it was read, and why the last read failed. */
export function PartHead({ title, stamp, error, now, children }: { title: string; stamp: Stamp; error: string | null; now: number; children?: ReactNode }): JSX.Element {
  return (
    <div className="hd"><h2>{title}</h2>{children}<span className="sp" />
      {error && stamp.at !== null ? <><span className="pill warn">last read failed</span><span className="note" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{error.length > 160 ? `${error.slice(0, 160)}…` : error}</span></> : null}
      {stamp.at === null ? <span className="pill off">{error ? `not read: ${error}` : 'not read'}</span> : stamp.stale ? <span className="pill warn">stale · {age(stamp.at, now)}</span> : <span className="note">read {age(stamp.at, now)}</span>}</div>
  );
}
export const SEAT_LABEL: Record<string, string> = { physical: 'Whole desk', MM: 'MM', SP_SECTORS: 'SP Sectors', CREDIT_FUTURES: 'Credit Futures', ROLL: 'Roll', CRYPTO_CFE: 'Crypto CFE' };
export const seatName = (g: string | null | undefined): string => (g ? SEAT_LABEL[g] ?? g : '—');
export function when(ts: number | null, zone = 'Asia/Jerusalem'): string {
  if (ts === null) return '—';
  return new Intl.DateTimeFormat('en-GB', { timeZone: zone, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(ts);
}

/**
 * The head of a page: its name on one line, its controls beside it, and what the page is behind "About this page".
 * The text is real text of the page, shown or not as a person last chose; it is never only a tooltip.
 */
export function PageHead({ title, about, children }: { title: string; about?: ReactNode; children?: ReactNode }): JSX.Element {
  const [open, setOpen] = useStored('about', false);
  return (
    <>
      <div className="phead">
        <h1>{title}</h1>
        {children}
        <span className="sp" />
        {about ? <button className="tbtn quiet" aria-expanded={open} aria-controls={open ? 'page-about' : undefined} onClick={() => { setOpen(!open); }}>{open ? 'Hide the notes' : 'About this page'}</button> : null}
      </div>
      {about && open ? <div className="about" id="page-about">{about}</div> : null}
    </>
  );
}

/** A part of a page that folds, remembered by its key. Its heading is a button with a name; what it holds is real text. */
export function Fold({ id, title, note, open: first = false, children }: { id: string; title: ReactNode; note?: ReactNode; open?: boolean; children: ReactNode }): JSX.Element {
  const [open, setOpen] = useStored(`fold.${id}`, first);
  return (
    <div className={`fold ${open ? 'open' : ''}`}>
      <button className="foldhead" aria-expanded={open} onClick={() => { setOpen(!open); }}><span className="chev" aria-hidden="true">{open ? '▾' : '▸'}</span><span className="foldtitle">{title}</span>{note ? <span className="note">{note}</span> : null}</button>
      {open ? <div className="foldbody">{children}</div> : null}
    </div>
  );
}

/** A box to find rows by a word. `/` reaches it from anywhere on the page (see `App`). */
export function Find({ value, onChange, label, width = 200 }: { value: string; onChange: (v: string) => void; label: string; width?: number }): JSX.Element {
  return <input className="find" data-find type="search" aria-label={label} placeholder={`${label}…  ( / )`} maxLength={60} style={{ width }} value={value} onChange={(e) => { onChange(e.target.value); }} />;
}

type SortGet<T> = (row: T) => number | string | null | undefined;
/**
 * The rows of a table in the order a person chose by its headings. A row with no value sorts last, whichever way.
 * `th(key, label, cls)` is the heading: a button, with the order said to a screen reader.
 */
export function useSort<T>(rows: readonly T[], gets: Readonly<Record<string, SortGet<T>>>, first: { key: string; desc?: boolean } | null = null): { rows: T[]; th: (key: string, label: ReactNode, cls?: string) => JSX.Element } {
  const [by, setBy] = useState<{ key: string; desc: boolean } | null>(first ? { key: first.key, desc: first.desc ?? false } : null);
  const sorted = useMemo(() => {
    const get = by ? gets[by.key] : undefined;
    if (!by || !get) return [...rows];
    const dir = by.desc ? -1 : 1;
    return [...rows].sort((a, b) => {
      const x = get(a); const y = get(b);
      const nx = x === null || x === undefined || x === ''; const ny = y === null || y === undefined || y === '';
      if (nx || ny) return nx === ny ? 0 : nx ? 1 : -1;
      return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'en', { numeric: true })) * dir;
    });
    // The readers are fixed functions of a page: the rows and the choice are what changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, by]);
  const th = (key: string, label: ReactNode, cls?: string): JSX.Element => {
    const on = by?.key === key;
    return (
      <th key={key} className={cls} aria-sort={on ? (by.desc ? 'descending' : 'ascending') : 'none'}>
        <button className="sortb" onClick={() => { setBy(on ? (by.desc ? null : { key, desc: true }) : { key, desc: false }); }}>{label}<span aria-hidden="true">{on ? (by.desc ? ' ▼' : ' ▲') : ''}</span></button>
      </th>
    );
  };
  return { rows: sorted, th };
}
