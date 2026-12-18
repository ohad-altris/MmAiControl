// The estate map: a 2D isometric drawing on two canvases. No WebGL.
//
// The lower canvas holds everything that is a state: it is drawn when its data, its size or the
// hovered object changes, and at no other time. The upper canvas holds only what moves: reads
// travelling on a link, books on the relay, a fill on its way to a seat. It is drawn at the frame
// rate a person set (30 a second at the most), stops while the page is hidden or scrolled away, and
// is never drawn when motion is off or the browser asks for reduced motion.
//
// Movement never carries a fact alone. A link's traffic and round-trip time are written beside it,
// the relay's lag is written on it, and the fills of the last minute are counted beside each seat.
// Every state has a shape as well as a colour: a service that does not answer is a hollow slab, a
// closed gateway a broken ring, a link that is down a broken line with a cross.
import { useEffect, useRef, useState } from 'react';
import type { Display, Estate, Pulse, SeatCard, SeatView, SiteView } from './api';
import { Fold } from './live';

export type Picked = { kind: 'site'; site: string } | { kind: 'seat'; site: string; group: string } | { kind: 'control' } | { kind: 'relay' } | { kind: 'venue'; site: string };
interface Hit { x: number; y: number; w: number; h: number; pick: Picked; title: string; lines: string[] }
/** An open incident on an object of the map: the worst of those about it, and how many. */
export interface MapMark { pick: Picked; severity: 'critical' | 'high' | 'medium' | 'low'; count: number }
const MARK_COLOR: Record<MapMark['severity'], string> = { critical: '#ff4d5a', high: '#ff8f3f', medium: '#f5a623', low: '#8b97ad' };
interface P { x: number; y: number }
type Tower = P & { top: number };
/** Where things are, shared by the drawing of states and the drawing of movement. */
interface Layout {
  narrow: boolean; control: P; plat: { rx: number; ry: number }; pa: P; pn: P;
  linkEnd: Record<string, P>; tower: Record<string, Tower>; pod: Record<string, P>; gate: Record<string, P>; relay: { from: P; to: P; mid: P };
}

const C = { bg: '#05070b', line: 'rgba(255,255,255,.16)', ink: '#e8ecf4', mut: '#8b97ad', dim: '#7a8599', ok: '#00c87a', warn: '#f5a623', bad: '#ff4d5a', accent: '#38bdf8', aur: '#f5a623', ny51: '#ff5d73', ny5: '#a78bfa' } as const;
const SITE_COLOR: Record<string, string> = { aur: C.aur, ny51: C.ny51, ny5: C.ny5 };
const SHORT: Record<string, string> = { MM: 'MM', SP_SECTORS: 'SP', CREDIT_FUTURES: 'Credit', ROLL: 'Roll', CRYPTO_CFE: 'Crypto' };
/** The colour of the card the map lies in (`--panel` of the stylesheet). */
const PANEL = '#0d121b';
const FONT = '"IBM Plex Sans", system-ui, sans-serif';
const MONO = '"JetBrains Mono", ui-monospace, monospace';
const slab = (narrow: boolean): { rx: number; ry: number; h: number; gap: number } => ({ rx: narrow ? 20 : 26, ry: narrow ? 9 : 12, h: narrow ? 7 : 9, gap: 3 });
/** A relay that runs later than this is marked late; later than the second, bad. Milliseconds. */
const RELAY_LATE_MS = 50; const RELAY_BAD_MS = 250;
const CARDS_SHOWN = 8;
const podKey = (site: string, group: string): string => `${site}/${group}`;

function diamond(g: CanvasRenderingContext2D, cx: number, cy: number, rx: number, ry: number): void {
  g.beginPath(); g.moveTo(cx, cy - ry); g.lineTo(cx + rx, cy); g.lineTo(cx, cy + ry); g.lineTo(cx - rx, cy); g.closePath();
}

/** A box seen from above and the front: a diamond top and two side faces. `cy` is the centre of its base. */
function block(g: CanvasRenderingContext2D, cx: number, cy: number, rx: number, ry: number, h: number, color: string, mode: 'solid' | 'hollow' | 'ghost'): void {
  g.save();
  g.lineWidth = 1;
  g.strokeStyle = mode === 'ghost' ? C.dim : color;
  if (mode === 'ghost') g.setLineDash([3, 3]);
  const face = (pts: [number, number][], alpha: number): void => {
    g.beginPath(); pts.forEach(([x, y], i) => { if (i) g.lineTo(x, y); else g.moveTo(x, y); }); g.closePath();
    if (mode === 'solid') { g.globalAlpha = alpha; g.fillStyle = color; g.fill(); g.globalAlpha = 1; } else { g.fillStyle = C.bg; g.fill(); }
    g.stroke();
  };
  face([[cx - rx, cy], [cx, cy + ry], [cx, cy + ry - h], [cx - rx, cy - h]], 0.28);
  face([[cx + rx, cy], [cx, cy + ry], [cx, cy + ry - h], [cx + rx, cy - h]], 0.16);
  face([[cx, cy - ry - h], [cx + rx, cy - h], [cx, cy + ry - h], [cx - rx, cy - h]], 0.5);
  g.restore();
}

/**
 * The fixed drawing falls on the pixel grid: the end of every line on the middle of a pixel, every rectangle on whole
 * pixels. A 1 px line drawn between two pixels is spread over both and looks soft; on the grid it is one sharp pixel
 * row. Only the layer of the states is snapped: what moves on the other layer must be free to be between pixels.
 */
const SNAPPED = new WeakSet<CanvasRenderingContext2D>();
function snap(g: CanvasRenderingContext2D): void {
  if (SNAPPED.has(g)) return;
  SNAPPED.add(g);
  // In device pixels: the context is scaled by the display's ratio (125 % or 150 % scaling, a zoomed page), read at each call.
  const d = (): number => g.getTransform().a || 1;
  const h = (v: number): number => { const k = d(); return (Math.round(v * k - 0.5) + 0.5) / k; };
  const w0 = (v: number): number => { const k = d(); return Math.round(v * k) / k; };
  const moveTo = g.moveTo.bind(g); const lineTo = g.lineTo.bind(g); const fillRect = g.fillRect.bind(g); const strokeRect = g.strokeRect.bind(g); const rect = g.rect.bind(g);
  g.moveTo = (x, y) => { moveTo(h(x), h(y)); };
  g.lineTo = (x, y) => { lineTo(h(x), h(y)); };
  g.fillRect = (x, y, w, hh) => { fillRect(w0(x), w0(y), Math.max(1 / d(), w0(w)), Math.max(1 / d(), w0(hh))); };
  g.strokeRect = (x, y, w, hh) => { strokeRect(h(x), h(y), w0(w), w0(hh)); };
  g.rect = (x, y, w, hh) => { rect(h(x), h(y), w0(w), w0(hh)); };
}

function text(g: CanvasRenderingContext2D, s: string, x: number, y: number, color: string, font: string, align: CanvasTextAlign = 'center'): void {
  g.font = font; g.textAlign = align; g.textBaseline = 'middle';
  // A plate of the card's own colour behind the words, so that an edge of the floor or a link never runs through them.
  const w = g.measureText(s).width; const left = align === 'center' ? x - w / 2 : align === 'right' || align === 'end' ? x - w : x;
  g.fillStyle = 'rgba(13,18,27,.86)'; g.fillRect(Math.round(left) - 4, Math.round(y) - 8, Math.ceil(w) + 8, 17);
  // Whole pixels: a label that starts between two pixels is soft.
  g.fillStyle = color; g.fillText(s, align === 'center' ? Math.round(left) + w / 2 : Math.round(x), Math.round(y));
}

function layout(w: number, h: number, estate: Estate): Layout {
  const narrow = w < 720;
  const control = { x: w / 2, y: h - 30 };
  const plat = { rx: Math.min(narrow ? w * 0.24 : 250, w * 0.245), ry: narrow ? 62 : 96 };
  const pa = { x: w * 0.255, y: h * (narrow ? 0.46 : 0.5) }; const pn = { x: w * 0.745, y: h * (narrow ? 0.46 : 0.5) };
  const back = plat.ry * 0.34; const sl = slab(narrow);
  const towerAt = (cx: number, baseY: number): Tower => ({ x: cx, y: baseY, top: baseY - 6 * (sl.h + sl.gap) - sl.ry });
  const tower = { aur: towerAt(pa.x, pa.y - back), ny51: towerAt(pn.x - (narrow ? 30 : 56), pn.y - back), ny5: towerAt(pn.x + (narrow ? 34 : 70), pn.y - back + 6) };
  const pod: Record<string, P> = {};
  const place = (seats: SeatView[], c: P): void => {
    const step = Math.min(narrow ? 46 : 74, (plat.rx * 1.25) / Math.max(1, seats.length));
    seats.forEach((s, i) => { const off = (i - (seats.length - 1) / 2) * step; pod[podKey(s.site, s.group)] = { x: c.x + off, y: c.y + plat.ry * 0.5 - Math.abs(off) * 0.2 }; });
  };
  const by = (id: string): SiteView | undefined => estate.sites.find((s) => s.site === id);
  place(by('aur')?.seats ?? [], { x: pa.x - plat.rx * 0.12, y: pa.y }); place(by('ny51')?.seats ?? [], { x: pn.x - plat.rx * 0.1, y: pn.y });
  // The gates stand on the back edges of the platforms, away from the seats and the towers.
  const gate = { aur: { x: pa.x - plat.rx * 0.56, y: pa.y - plat.ry * 0.6 }, ny51: { x: pn.x + plat.rx * (narrow ? 0.62 : 0.76), y: pn.y - plat.ry * (narrow ? 0.56 : 0.44) } };
  const from = { x: tower.ny51.x, y: tower.ny51.top - 34 }; const to = { x: tower.aur.x, y: tower.aur.top - 34 };
  return {
    narrow, control, plat, pa, pn, tower, pod, gate,
    linkEnd: { aur: { x: pa.x + plat.rx * 0.42, y: pa.y + plat.ry * 0.58 }, ny51: { x: pn.x - plat.rx * 0.5, y: pn.y + plat.ry * 0.5 }, ny5: { x: pn.x + plat.rx * 0.3, y: pn.y + plat.ry * 0.7 } },
    relay: { from, to, mid: { x: (from.x + to.x) / 2, y: Math.max(10, Math.min(from.y, to.y) - (narrow ? 14 : 26)) } },
  };
}
const curve = (a: P, c: P, b: P, t: number): P => ({ x: (1 - t) * (1 - t) * a.x + 2 * (1 - t) * t * c.x + t * t * b.x, y: (1 - t) * (1 - t) * a.y + 2 * (1 - t) * t * c.y + t * t * b.y });
const lerp = (a: P, b: P, t: number): P => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

/** What the relay says, in words: the same for the label on the map, the hover and the side panel. */
export function relayWords(aur: SiteView | undefined): { state: 'ok' | 'late' | 'bad' | 'old' | 'none'; text: string } {
  if (!aur || aur.relay === null) return { state: 'none', text: aur?.relayStamp && aur.relayStamp.at !== null && !aur.relayStamp.stale ? 'relay: the engine reports none' : 'relay not read' };
  const r = aur.relay;
  const words = `relay ${r.srcP99Ms} ms late (p99) · ${r.fed} book${r.fed === 1 ? '' : 's'}${r.clockLocked === false ? ' · clock not locked' : ''}`;
  if (!aur.relayStamp || aur.relayStamp.stale) return { state: 'old', text: `${words} (old reading)` };
  return { state: r.srcP99Ms >= RELAY_BAD_MS ? 'bad' : r.srcP99Ms >= RELAY_LATE_MS || r.clockLocked === false ? 'late' : 'ok', text: words };
}
/** The fills of the last minute at a site or a seat, counted: the text that says what the pulses show. */
export function fillCount(pulses: readonly Pulse[], site: string, group: string | null): { buys: number; sells: number } {
  const mine = pulses.filter((p) => p.site === site && (group === null || p.seat === group));
  return { buys: mine.filter((p) => p.side === 'BUY').length, sells: mine.filter((p) => p.side === 'SELL').length };
}

function draw(g: CanvasRenderingContext2D, w: number, h: number, estate: Estate, hover: Hit | null, selected: Picked | null): Hit[] {
  const hits: Hit[] = [];
  // The layer of the states is opaque, in the colour of its card: on an opaque canvas the browser may draw letters as it draws
  // those of the page (sub-pixel, where the display has it), and nothing behind can show through a half-drawn frame.
  g.fillStyle = PANEL; g.fillRect(0, 0, w, h);
  const L = layout(w, h, estate);
  const { narrow, control, plat, pa, pn } = L;
  const by = (id: string): SiteView | undefined => estate.sites.find((s) => s.site === id);
  const aur = by('aur'); const ny51 = by('ny51'); const ny5 = by('ny5');
  const isSel = (p: Picked): boolean => selected !== null && JSON.stringify(selected) === JSON.stringify(p);
  const isHover = (p: Picked): boolean => hover !== null && JSON.stringify(hover.pick) === JSON.stringify(p);

  const platform = (c: P, title: string, color: string, live: boolean, side: 'left' | 'right'): void => {
    g.save();
    diamond(g, c.x, c.y, plat.rx, plat.ry);
    g.fillStyle = 'rgba(255,255,255,.025)'; g.fill();
    g.strokeStyle = color; g.globalAlpha = live ? 0.9 : 0.35; g.lineWidth = live ? 2 : 1; if (!live) g.setLineDash([5, 4]);
    g.stroke(); g.restore();
    if (narrow) text(g, title, c.x, c.y + plat.ry + 16, live ? color : C.dim, `600 12px ${FONT}`);
    // In the outer lower corner of its floor, where no seat, link or figure is drawn.
    else text(g, title, side === 'left' ? c.x - plat.rx + 4 : c.x + plat.rx - 4, c.y + plat.ry - 6, live ? color : C.dim, `600 12px ${FONT}`, side);
  };
  platform(pa, 'CHICAGO · AUR', C.aur, aur?.verdict === 'up' || aur?.verdict === 'degraded', 'left');
  platform(pn, 'NEW YORK', C.ny51, ny51?.verdict === 'up' || ny51?.verdict === 'degraded', 'right');

  // ---- the relay of New York books to Chicago: a line over both platforms, with its lag written on it
  {
    const rw = relayWords(aur); const pick: Picked = { kind: 'relay' };
    const color = rw.state === 'ok' ? C.ok : rw.state === 'late' ? C.warn : rw.state === 'bad' ? C.bad : C.dim;
    g.save();
    g.strokeStyle = color; g.lineWidth = isSel(pick) || isHover(pick) ? 2 : 1; g.globalAlpha = 0.85;
    if (rw.state === 'none') g.setLineDash([2, 6]); else if (rw.state === 'old') g.setLineDash([6, 5]); else if (rw.state === 'bad') g.setLineDash([10, 4]);
    g.beginPath(); g.moveTo(L.relay.from.x, L.relay.from.y); g.quadraticCurveTo(L.relay.mid.x, L.relay.mid.y, L.relay.to.x, L.relay.to.y); g.stroke();
    // An arrow head at the Chicago end: the books flow one way.
    g.setLineDash([]); g.beginPath(); g.moveTo(L.relay.to.x, L.relay.to.y); g.lineTo(L.relay.to.x + 9, L.relay.to.y - 7); g.moveTo(L.relay.to.x, L.relay.to.y); g.lineTo(L.relay.to.x + 10, L.relay.to.y + 2); g.stroke();
    g.restore();
    const mid = curve(L.relay.from, L.relay.mid, L.relay.to, 0.5);
    const label = narrow ? rw.text.replace(' late (p99)', '').replace(' · clock not locked', '') : `${rw.state === 'bad' ? '✕ ' : rw.state === 'late' ? '▲ ' : ''}${rw.text}`;
    text(g, label, mid.x, mid.y - 9, rw.state === 'none' ? C.dim : rw.state === 'ok' ? C.mut : color, `500 12px ${MONO}`);
    hits.push({ x: mid.x - 120, y: mid.y - 20, w: 240, h: 26, pick, title: 'Relay · New York books to Chicago', lines: [rw.text,
      aur?.relay ? `on the wire ${aur.relay.transportP99Ms ?? '?'} ms (p99)` : 'read with the metrics of the engine at AUR',
      aur?.relay ? `clock at AUR ${aur.relay.clockLocked === null ? 'not read' : aur.relay.clockLocked ? 'locked' : 'not locked: the lag cannot be measured across hosts'}` : ''].filter(Boolean) });
  }

  const sitePnlRead = (site: string): boolean => estate.sites.find((x) => x.site === site)?.pnl != null;
  const sitePnlOld = (site: string): boolean => estate.sites.find((x) => x.site === site)?.pnlStamp.stale ?? true;
  /** A count of fills is a statement only where the fills were read on time. */
  const fillsSaid = (s: SiteView | undefined, words: string): string => (!s || s.fillsToday === null ? 'fills not read' : s.fillsStamp.stale ? `${words} (old reading)` : words);

  // ---- links from this PC to each box
  const link = (s: SiteView | undefined, to: P | undefined): void => {
    if (!s || !to) return;
    // A box this PC never reached is drawn as not read (dotted, grey, no cross): only a link that was up and failed is red.
    const never = s.verdict === 'not reachable';
    const up = s.link.phase === 'up'; const failed = s.link.phase === 'failed' && !never;
    g.save();
    g.strokeStyle = up ? SITE_COLOR[s.site] ?? C.mut : failed ? C.bad : C.dim; g.lineWidth = up ? 2 : 1; g.globalAlpha = up ? 0.75 : 0.9;
    if (!up) g.setLineDash(failed ? [7, 6] : [2, 5]);
    g.beginPath(); g.moveTo(control.x, control.y - 10); g.lineTo(to.x, to.y); g.stroke();
    g.beginPath(); g.arc(to.x, to.y, 3, 0, Math.PI * 2); g.setLineDash([]); if (up) { g.fillStyle = g.strokeStyle; g.fill(); } g.stroke();
    if (failed) { const m = lerp({ x: control.x, y: control.y - 10 }, to, 0.5); g.globalAlpha = 1; g.strokeStyle = C.bad; g.lineWidth = 2; g.beginPath(); g.moveTo(m.x - 6, m.y - 6); g.lineTo(m.x + 6, m.y + 6); g.moveTo(m.x + 6, m.y - 6); g.lineTo(m.x - 6, m.y + 6); g.stroke(); }
    g.restore();
    // Each label beside its own line and clear of the others: AUR and NY51 to the left of theirs, NY5 to the right.
    const [along, aside] = s.site === 'ny5' ? [0.42, 52] : s.site === 'ny51' ? [0.66, -50] : [0.5, -46];
    const on = lerp({ x: control.x, y: control.y - 10 }, to, along);
    const mx = on.x + (narrow ? aside * 0.7 : aside); const my = on.y - 2;
    const sent = estate.lastMinute?.[s.site]?.sent ?? 0;
    const label = estate.paused ? 'paused' : up ? `${s.link.rttMs === null ? 'link up' : `${s.link.rttMs} ms`}${narrow ? '' : ` · ${sent}/min`}` : failed ? '✕ link down' : never ? 'no route from this PC' : s.link.phase === 'opening' ? 'opening…' : 'not read';
    text(g, label, mx, my + (failed ? 16 : 0), up ? C.mut : failed ? C.bad : C.dim, `500 12px ${MONO}`);
  };

  // ---- a box: a tower with one slab per service, a mark for its engine and one for its clock
  const tower = (s: SiteView | undefined, at: Tower | undefined, name: string): void => {
    if (!at) return;
    const sl = slab(narrow); const cx = at.x; const baseY = at.y;
    const pick: Picked = { kind: 'site', site: s?.site ?? name };
    const services = s?.health ?? [];
    const n = Math.max(services.length, 6);
    const color = SITE_COLOR[s?.site ?? ''] ?? C.mut;
    if (isSel(pick) || isHover(pick)) { g.save(); diamond(g, cx, baseY, sl.rx + 12, sl.ry + 6); g.strokeStyle = C.accent; g.lineWidth = isSel(pick) ? 2 : 1; g.stroke(); g.restore(); }
    for (let i = 0; i < n; i++) {
      const hlt = services[i];
      const y = baseY - i * (sl.h + sl.gap);
      const mode = !hlt || hlt.state === 'not read' || hlt.stale ? 'ghost' : hlt.state === '200' ? 'solid' : 'hollow';
      block(g, cx, y, sl.rx, sl.ry, sl.h, mode === 'solid' ? C.ok : mode === 'hollow' ? C.bad : C.dim, mode);
    }
    const top = baseY - n * (sl.h + sl.gap) - sl.ry;
    // The engine: a mark on top, filled when it runs.
    g.save(); g.beginPath(); g.arc(cx, top + 2, 4, 0, Math.PI * 2); g.strokeStyle = color; g.lineWidth = 1;
    if (s?.engineStamp?.stale) g.setLineDash([2, 3]);
    if (s?.engine === 'running' && !s.engineStamp?.stale) { g.fillStyle = color; g.fill(); } g.stroke(); g.restore();
    // The clock: a small square beside the base, filled when it is locked, open when it is not, dashed when not read.
    const locked = s && !s.clockStamp.stale ? s.clockLocked : null;
    g.save(); g.strokeStyle = locked === null ? C.dim : locked ? C.ok : C.warn; g.lineWidth = 1; if (locked === null) g.setLineDash([2, 2]);
    g.beginPath(); g.rect(cx + sl.rx + 5, baseY - 4, 7, 7); if (locked === true) { g.fillStyle = C.ok; g.fill(); } g.stroke(); g.restore();
    // Services on different builds: a mark beside the tower, and the words in the label.
    if (s?.buildsDiffer) text(g, '≠', cx - sl.rx - 9, baseY - 14, C.warn, `600 14px ${MONO}`);
    text(g, name, cx, top - 12, s && s.verdict !== 'not read' ? C.ink : C.dim, `600 13px ${MONO}`);
    text(g, s?.verdict ?? 'not read', cx, top - 26, s?.verdict === 'up' ? C.ok : s?.verdict === 'degraded' ? C.warn : s?.verdict === 'link failed' || s?.verdict === 'unreachable' ? C.bad : C.mut, `500 12px ${MONO}`);
    if (s) {
      const down = s.health.filter((x) => x.state !== '200' && x.state !== 'not read').map((x) => x.label);
      hits.push({ x: cx - sl.rx - 14, y: top - 34, w: sl.rx * 2 + 30, h: baseY + sl.ry + 6 - (top - 34), pick, title: `${name} · ${s.verdict}`, lines: [
        `engine ${s.engine}${s.engineStamp?.stale ? ' (old reading)' : ''} · gateway ${s.gateway ?? 'not read'}${s.gateway !== null && s.gatewayStamp.stale ? ' (old reading)' : ''}`, `build ${s.build ?? 'not read'}${s.buildsDiffer ? ' (services differ)' : ''}`,
        `clock ${s.clock ?? 'not read'}${s.clock !== null && s.clockStamp.stale ? ' (old reading)' : ''}`,
        s.health.some((x) => x.stale && x.state !== 'not read') ? 'service readings are old' : down.length ? `not answering: ${down.join(', ')}` : s.health.length ? 'every service answers' : 'services not read',
        s.pnl ? `P&L ${Math.round(s.pnl.total).toLocaleString('en-US')} · ${s.openPositions} open positions${s.pnlStamp.stale ? ' (old reading)' : ''}` : 'P&L not read',
        s.link.phase === 'up' ? `link ${s.link.rttMs ?? '?'} ms · ${estate.lastMinute?.[s.site]?.sent ?? 0} reads in the last minute` : `link: ${s.link.detail}`,
      ] });
    }
  };

  // ---- the venues of a site: a gate at the edge of the platform. What is read of it is the feeds and the fills that came through.
  const gate = (s: SiteView | undefined, at: P | undefined): void => {
    if (!s || !at) return;
    const pick: Picked = { kind: 'venue', site: s.site };
    // "Feeds alive" rests on the reading of the resting orders: when that is old or was never made, nothing is said of the feeds.
    const known = s.staleFeeds !== null && s.staleFeeds !== undefined && s.quoting.stamp.at !== null;
    const old = known && s.quoting.stamp.stale;
    const read = known && !old; const stale = read && (s.staleFeeds ?? 0) > 0;
    const venues = s.venues ?? [];
    const color = !read ? C.dim : stale ? C.warn : C.ok;
    g.save(); g.strokeStyle = color; g.lineWidth = isSel(pick) || isHover(pick) ? 2 : 1; if (!read) g.setLineDash([3, 3]);
    g.beginPath(); g.moveTo(at.x - 11, at.y + 8); g.lineTo(at.x - 11, at.y - 12); g.lineTo(at.x + 11, at.y - 18); g.lineTo(at.x + 11, at.y + 2); g.stroke();
    if (stale) { g.setLineDash([]); g.beginPath(); g.moveTo(at.x - 5, at.y - 8); g.lineTo(at.x + 5, at.y - 2); g.moveTo(at.x + 5, at.y - 8); g.lineTo(at.x - 5, at.y - 2); g.stroke(); }
    g.restore();
    const names = venues.length ? venues.slice(0, 2).join(' · ') + (venues.length > 2 ? ` +${venues.length - 2}` : '') : 'venues';
    text(g, names, at.x, at.y - 28, read ? C.mut : C.dim, `500 12px ${MONO}`);
    if (!narrow) text(g, !known ? 'feeds not read' : old ? 'feeds: old reading' : stale ? `▲ ${s.staleFeeds} quoted, feed stale` : 'feeds alive', at.x, at.y + 19, color === C.ok ? C.mut : color, `500 12px ${MONO}`);
    const f = fillCount(estate.pulses, s.site, null);
    hits.push({ x: at.x - 44, y: at.y - 36, w: 88, h: 64, pick, title: `Venues · ${s.site.toUpperCase()}`, lines: [
      venues.length ? `fills came through ${venues.join(', ')}` : 'no fill was read, so no venue is named',
      !known ? 'market-data feeds not read' : old ? 'market-data feeds: the reading is old, so nothing is said of them now' : stale ? `${s.staleFeeds} instrument${s.staleFeeds === 1 ? '' : 's'} we quote ${s.staleFeeds === 1 ? 'has' : 'have'} stale market data` : 'every instrument we quote has live market data',
      ...(s.quietFeeds ? [`${s.quietFeeds} instruments quiet for a minute (closed or illiquid lines included)`] : []),
      fillsSaid(s, `${f.buys} buys and ${f.sells} sells in the last minute`), 'order sessions per venue are not read by this application',
    ] });
  };

  // ---- the quoter cards of a seat: solid bars above its pod, one for each card that quotes or is held. Height is resting size.
  // A card that is off is counted in words, not drawn: a row of sixteen empty marks three pixels wide reads as broken letters.
  // Every mark is a filled rectangle on whole pixels: no outline, no dashes, nothing a scaled display can smear.
  const columns = (cards: SeatCard[] | null, cx: number, cy: number): void => {
    if (!cards || cards.length === 0 || narrow) return;
    const rank: Record<SeatCard['state'], number> = { both: 0, one: 1, held: 2, off: 3 };
    const active = cards.filter((c) => c.state !== 'off').sort((a, b) => rank[a.state] - rank[b.state]);
    const off = cards.length - active.length;
    const shown = active.slice(0, CARDS_SHOWN);
    const max = Math.max(1, ...shown.map((c) => c.size));
    const BAR = 4; const PITCH = 7; const base = Math.round(cy) - 32;
    const x0 = Math.round(cx - ((shown.length - 1) * PITCH + BAR) / 2);
    let top = base;
    shown.forEach((c, i) => {
      const x = x0 + i * PITCH;
      const hgt = c.state === 'held' ? 6 : c.size > 0 ? 6 + Math.round(12 * Math.sqrt(c.size / max)) : 6;
      top = Math.min(top, base - hgt);
      g.save();
      if (c.state === 'both') { g.fillStyle = C.ok; g.fillRect(x, base - hgt, BAR, hgt); }
      else if (c.state === 'one') { const half = Math.round(hgt / 2); g.fillStyle = C.ok; g.globalAlpha = 0.3; g.fillRect(x, base - hgt, BAR, hgt - half); g.globalAlpha = 1; g.fillRect(x, base - half, BAR, half); }
      else { g.fillStyle = C.warn; g.fillRect(x, base - hgt, BAR, hgt); g.fillStyle = C.bg; g.fillRect(x, base - 4, BAR, 2); }
      g.restore();
    });
    const more = active.length - shown.length;
    // The words stay over their own seat: when both do not fit (seats stand about 60 px apart), the first is drawn and the hover says the rest.
    const parts = [more > 0 ? `+${more}` : '', off > 0 ? `${off} off` : ''].filter(Boolean);
    g.save(); g.font = `500 12px ${MONO}`;
    const words = parts.length > 1 && g.measureText(parts.join(' · ')).width > 52 ? parts[0] ?? '' : parts.join(' · ');
    g.restore();
    if (words) text(g, words, cx, (shown.length ? top : base) - 10, C.dim, `500 12px ${MONO}`);
  };

  // ---- a seat: a pod with a presence beacon, a gateway ring, a base for TRADER, and its cards
  const pod = (seat: SeatView, at: P): void => {
    const cx = at.x; const cy = at.y;
    const pick: Picked = { kind: 'seat', site: seat.site, group: seat.group };
    const color = SITE_COLOR[seat.site] ?? C.mut;
    const oldWin = seat.windows !== null && seat.windowsStamp.stale; const oldGw = seat.gateway !== null && seat.gatewayStamp.stale;
    const present = seat.windows !== null && seat.windows > 0 && !oldWin;
    const tr = seat.trader !== null && !seat.traderStamp.stale ? seat.trader : null;
    const traderOn = tr === null ? null : tr.site === false || tr.seat === false ? false : tr.seat === true || tr.site === true ? true : null;
    const blackout = seat.blackout !== null && !seat.blackoutStamp.stale && seat.blackout.enabled === true && seat.blackout.locked === true;
    // TRADER: a second, wider base under the pod. Filled when on, open when off, absent when not read.
    if (traderOn !== null) { g.save(); diamond(g, cx, cy + 3, 23, 11.5); g.strokeStyle = traderOn ? C.ok : C.warn; g.lineWidth = 1; if (traderOn) { g.globalAlpha = 0.16; g.fillStyle = C.ok; g.fill(); g.globalAlpha = 0.8; } else g.setLineDash([2, 3]); g.stroke(); g.restore(); }
    g.save();
    if (blackout) g.globalAlpha = 0.45;
    diamond(g, cx, cy, 19, 9.5);
    g.strokeStyle = seat.gateway === null || oldGw || seat.gateway.open === null ? C.dim : seat.gateway.open ? C.ok : C.warn; g.lineWidth = 1;
    if (seat.gateway === null || oldGw || seat.gateway.open === null) g.setLineDash([2, 3]); else if (!seat.gateway.open) g.setLineDash([5, 4]);
    g.stroke(); g.restore();
    if (isSel(pick) || isHover(pick)) { g.save(); diamond(g, cx, cy, 27, 14); g.strokeStyle = C.accent; g.lineWidth = isSel(pick) ? 2 : 1; g.stroke(); g.restore(); }
    g.save(); if (blackout) g.globalAlpha = 0.45;
    block(g, cx, cy, 11, 5.5, 12, color, seat.windows === null || oldWin ? 'ghost' : present ? 'solid' : 'hollow');
    g.beginPath(); g.arc(cx, cy - 24, 3.2, 0, Math.PI * 2); g.strokeStyle = present ? C.ok : C.dim; g.lineWidth = 1; if (present) { g.fillStyle = C.ok; g.fill(); } g.stroke(); g.restore();
    if (blackout) text(g, '‖', cx + 17, cy - 14, C.warn, `600 13px ${MONO}`);
    columns(seat.cards ?? null, cx, cy);
    text(g, SHORT[seat.group] ?? seat.label, cx, cy + 23, C.ink, `500 12px ${FONT}`);
    const f = fillCount(estate.pulses, seat.site, seat.group);
    if (f.buys + f.sells > 0) text(g, `${f.buys ? `▲${f.buys}` : ''}${f.buys && f.sells ? ' ' : ''}${f.sells ? `▼${f.sells}` : ''}`, cx, cy + 35, C.mut, `500 12px ${MONO}`);
    const cards = seat.cards ?? [];
    const count = (st: SeatCard['state']): number => cards.filter((c) => c.state === st).length;
    hits.push({ x: cx - 30, y: cy - 52, w: 60, h: 92, pick, title: `${seat.label} · ${seat.site.toUpperCase()}`, lines: [
      seat.windows === null ? 'windows not read' : `${seat.windows} window${seat.windows === 1 ? '' : 's'} logged in${oldWin ? ' (old reading)' : ''}`,
      seat.gateway === null || seat.gateway.open === null ? 'gateway not read' : `gateway ${seat.gateway.open ? 'open' : 'closed'}${oldGw ? ' (old reading)' : ''}`,
      traderOn === null ? 'TRADER not read' : `TRADER ${traderOn ? 'on' : 'off'}${blackout ? ' · a blackout window is on' : ''}`,
      seat.pnl ? `P&L ${Math.round(seat.pnl.total).toLocaleString('en-US')} · ${seat.openPositions} open positions${sitePnlOld(seat.site) ? ' (old reading)' : ''}` : sitePnlRead(seat.site) ? `no positions${sitePnlOld(seat.site) ? ' (old reading)' : ''}` : 'P&L not read',
      seat.cards == null ? 'resting orders not read' : `cards: ${count('both')} both sides, ${count('one')} one side${seat.cardsRead ? `, ${count('held')} held, ${count('off')} off` : ''}${seat.cardsLeftOut ? ` (+${seat.cardsLeftOut} not listed)` : ''}`,
      fillsSaid(estate.sites.find((x) => x.site === seat.site), `${f.buys} buys and ${f.sells} sells in the last minute · ${seat.fills} fills in the last day`),
    ] });
  };

  link(aur, L.linkEnd['aur']); link(ny51, L.linkEnd['ny51']); link(ny5, L.linkEnd['ny5']);
  gate(aur, L.gate['aur']); gate(ny51, L.gate['ny51']);
  tower(aur, L.tower['aur'], 'aur-01'); tower(ny51, L.tower['ny51'], 'ny51'); tower(ny5, L.tower['ny5'], 'ny5');
  for (const s of [...(aur?.seats ?? []), ...(ny51?.seats ?? [])]) { const at = L.pod[podKey(s.site, s.group)]; if (at) pod(s, at); }

  // ---- this PC
  const cp: Picked = { kind: 'control' };
  block(g, control.x, control.y, 16, 8, 10, C.accent, 'solid');
  if (isSel(cp) || isHover(cp)) { g.save(); diamond(g, control.x, control.y, 26, 13); g.strokeStyle = C.accent; g.stroke(); g.restore(); }
  text(g, estate.paused ? 'Control · PAUSED' : 'Control · this PC', control.x, control.y + 22, estate.paused ? C.warn : C.mut, `500 12px ${FONT}`);
  const sent = Object.values(estate.lastMinute ?? {}).reduce((a, x) => a + x.sent, 0);
  hits.push({ x: control.x - 34, y: control.y - 24, w: 68, h: 56, pick: cp, title: 'Control center (this PC)', lines: [estate.paused ? `collection paused${estate.pausedBy ? ` by ${estate.pausedBy}` : ''}` : `${sent} reads in the last minute`, `source: ${estate.source}`] });

  // The words beside the pointer are those of this drawing, not of the one the pointer came in on.
  const said = hover ? hits.find((x) => JSON.stringify(x.pick) === JSON.stringify(hover.pick)) ?? null : null;
  if (hover && said) {
    const lines = [said.title, ...said.lines];
    g.font = `12px ${FONT}`;
    const tw = Math.min(w - 16, Math.max(...lines.map((l) => g.measureText(l).width)) + 20); const th = lines.length * 17 + 12;
    const tx = Math.max(8, Math.min(w - tw - 8, hover.x + hover.w / 2 - tw / 2)); const ty = hover.y - th - 6 < 4 ? hover.y + hover.h + 6 : hover.y - th - 6;
    g.save(); g.fillStyle = 'rgba(10,14,21,.96)'; g.strokeStyle = C.line; g.beginPath(); g.rect(tx, ty, tw, th); g.fill(); g.stroke(); g.restore();
    lines.forEach((l, i) => { text(g, l, tx + 10, ty + 15 + i * 17, i === 0 ? C.ink : C.mut, `${i === 0 ? '600 ' : ''}12px ${FONT}`, 'left'); });
  }
  return hits;
}

const DENSITY: Record<Display['density'], number> = { low: 0.5, normal: 1, high: 2 };
const PULSE_MS = 2200;
/** A fill travels when it is this new at the moment shown, and the moment shown moved on by no more than this since the last drawing. */
const FLOW_MS = 20_000;
/** The reads and the books move only while the estate shown was read this recently: a page the Core stopped answering does not go on moving. */
const MOVING_MS = 20_000;

/**
 * One frame of what moves. `t` is a clock in milliseconds; `born` says when each fill was first seen
 * by this page, so that a fill travels once. Returns how many things were drawn.
 */
function drawMotion(g: CanvasRenderingContext2D, w: number, h: number, estate: Estate, t: number, born: Map<string, number>): number {
  g.clearRect(0, 0, w, h);
  const L = layout(w, h, estate);
  const k = DENSITY[estate.display.density];
  let n = 0;
  const dot = (p: P, r: number, color: string, alpha: number): void => { g.globalAlpha = alpha; g.fillStyle = color; g.beginPath(); g.arc(p.x, p.y, r, 0, Math.PI * 2); g.fill(); n += 1; };
  // Reads on a link: out to the box and back. More reads a minute, more dots; a longer round trip, slower dots.
  if (!estate.paused) {
    for (const s of estate.sites) {
      const end = L.linkEnd[s.site];
      if (!end || s.link.phase !== 'up') continue;
      const sent = estate.lastMinute?.[s.site]?.sent ?? 0;
      // Reads that all failed are not traffic: dots go out and come back only for answers.
      const lm = estate.lastMinute?.[s.site];
      if (sent === 0 || (lm !== undefined && lm.failed >= lm.sent)) continue;
      const count = Math.max(1, Math.min(14, Math.round((sent / 60) * k)));
      const period = Math.max(900, Math.min(5000, 900 + (s.link.rttMs ?? 0) * 25));
      const a = { x: L.control.x, y: L.control.y - 10 };
      for (let i = 0; i < count; i++) {
        const ph = ((t / period) + i / count) % 1;
        const out = ph < 0.5;
        dot(lerp(a, end, out ? ph * 2 : 2 - ph * 2), out ? 1.8 : 1.4, SITE_COLOR[s.site] ?? C.mut, out ? 0.95 : 0.55);
      }
    }
  }
  // Books on the relay, New York to Chicago: more books, more dots; later, slower.
  const aur = estate.sites.find((s) => s.site === 'aur');
  const rw = relayWords(aur);
  if (!estate.paused && aur?.relay && (rw.state === 'ok' || rw.state === 'late' || rw.state === 'bad')) {
    const count = Math.max(1, Math.min(12, Math.round(aur.relay.fed * 0.6 * k)));
    const period = Math.max(1400, Math.min(7000, 1400 + aur.relay.srcP99Ms * 12));
    const color = rw.state === 'ok' ? C.ok : rw.state === 'late' ? C.warn : C.bad;
    for (let i = 0; i < count; i++) dot(curve(L.relay.from, L.relay.mid, L.relay.to, ((t / period) + i / count) % 1), 1.7, color, 0.9);
  }
  // Fills: from the venue gate to the box to the seat. A buy is a triangle pointing up, a sell one pointing down; size by quantity.
  for (const p of estate.pulses) {
    const b = born.get(p.id);
    if (b === undefined) continue;
    const ph = (t - b) / PULSE_MS;
    if (ph < 0 || ph > 1) continue;
    const gate = L.gate[p.site]; const tower = L.tower[p.site]; const seat = p.seat ? L.pod[podKey(p.site, p.seat)] : undefined;
    if (!gate || !tower) continue;
    const mid = { x: tower.x, y: tower.y - 20 };
    const at = seat ? (ph < 0.5 ? lerp(gate, mid, ph * 2) : lerp(mid, { x: seat.x, y: seat.y - 14 }, ph * 2 - 1)) : lerp(gate, mid, ph);
    const r = Math.max(3.5, Math.min(8, 3 + Math.sqrt(Math.max(0, p.qty))));
    const up = p.side === 'BUY'; const known = up || p.side === 'SELL';
    g.globalAlpha = ph > 0.85 ? (1 - ph) / 0.15 : 1; g.fillStyle = up ? C.ok : known ? C.bad : C.mut; g.strokeStyle = C.bg; g.lineWidth = 1;
    g.beginPath();
    if (!known) g.rect(at.x - r * 0.7, at.y - r * 0.7, r * 1.4, r * 1.4);
    else { const d = up ? -1 : 1; g.moveTo(at.x, at.y + d * r); g.lineTo(at.x - r, at.y - d * r * 0.8); g.lineTo(at.x + r, at.y - d * r * 0.8); g.closePath(); }
    g.fill(); g.stroke(); n += 1;
  }
  g.globalAlpha = 1;
  return n;
}

/**
 * The marks of the open incidents, on the canvas of the states: drawn when a reading or the list changes, never
 * animated. The shape says the severity as the colour does (diamond, triangle, disc, ring), and every incident
 * is also a line of text under the map.
 */
function drawMarks(g: CanvasRenderingContext2D, hits: readonly Hit[], marks: readonly MapMark[]): void {
  for (const m of marks) {
    const h = hits.find((x) => JSON.stringify(x.pick) === JSON.stringify(m.pick));
    if (!h) continue;
    const cx = h.x + h.w - 10; const cy = h.y + 10; const r = 9;
    g.save();
    g.lineWidth = 2; g.strokeStyle = MARK_COLOR[m.severity]; g.fillStyle = m.severity === 'low' ? '#0b0f17' : MARK_COLOR[m.severity];
    g.beginPath();
    if (m.severity === 'critical') { g.moveTo(cx, cy - r - 1); g.lineTo(cx + r + 1, cy); g.lineTo(cx, cy + r + 1); g.lineTo(cx - r - 1, cy); g.closePath(); }
    else if (m.severity === 'high') { g.moveTo(cx, cy - r); g.lineTo(cx + r, cy + r - 1); g.lineTo(cx - r, cy + r - 1); g.closePath(); }
    else g.arc(cx, cy, r - 1, 0, Math.PI * 2);
    g.fill(); g.stroke();
    g.fillStyle = m.severity === 'low' ? MARK_COLOR.low : '#0b0f17'; g.font = `600 12px ${MONO}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(m.count > 9 ? '9+' : m.count > 1 ? String(m.count) : '!', cx, cy + (m.severity === 'high' ? 2 : 0.5));
    g.restore();
  }
}

/** What stands around the map in the window: the top bar, the head of the page, the legend's heading and the scrubber. */
const MAP_AROUND = 330;

export function EstateMap({ estate, selected, onSelect, marks = [] }: { estate: Estate; selected: Picked | null; onSelect: (p: Picked | null) => void; marks?: readonly MapMark[] }): JSX.Element {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const over = useRef<HTMLCanvasElement>(null);
  const hits = useRef<Hit[]>([]);
  const [size, setSize] = useState({ w: 900, h: 460 });
  const [hover, setHover] = useState<Hit | null>(null);
  const [fps, setFps] = useState<number | null>(null);
  const latest = useRef(estate);
  const arrived = useRef(Date.now());
  if (latest.current !== estate) { latest.current = estate; arrived.current = Date.now(); }
  const born = useRef(new Map<string, number>());
  const marksKey = marks.map((m) => `${JSON.stringify(m.pick)}${m.severity}${m.count}`).join('|');
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const moving = estate.display.motion && !reduced;

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    // The height follows the window: what is left under the bars of the page, between 460 and 720 px (a narrow map keeps 360).
    const fit = (): void => {
      const w = Math.max(300, Math.floor(el.clientWidth)); const h = w < 720 ? 360 : Math.max(460, Math.min(720, Math.floor(window.innerHeight) - MAP_AROUND));
      setSize((was) => (was.w === w && was.h === h ? was : { w, h }));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    addEventListener('resize', fit);
    return () => { ro.disconnect(); removeEventListener('resize', fit); };
  }, []);

  // The states are drawn again when the page's own fonts have loaded (a first drawing may have been made in the stand-in
  // font, and it would stay until the next reading changed) and when the display's scale changes (a zoom, another monitor,
  // a Remote Desktop session at another scale): a canvas kept at the old scale is stretched and soft.
  const [sharp, setSharp] = useState(0);
  useEffect(() => {
    const again = (): void => { setSharp((n) => n + 1); };
    const fonts = document.fonts as FontFaceSet | undefined;
    void fonts?.ready.then(again);
    fonts?.addEventListener('loadingdone', again);
    let mq: MediaQueryList | null = null;
    const watch = (): void => { mq?.removeEventListener('change', onScale); mq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`); mq.addEventListener('change', onScale); };
    const onScale = (): void => { again(); watch(); };
    watch();
    return () => { fonts?.removeEventListener('loadingdone', again); mq?.removeEventListener('change', onScale); };
  }, []);

  const scaled = (c: HTMLCanvasElement | null, opaque = false): CanvasRenderingContext2D | null => {
    const g = c?.getContext('2d', opaque ? { alpha: false } : undefined);
    if (!c || !g) return null;
    // The states are drawn once a reading and may be as fine as the screen (up to 3); what moves is drawn 30 times a second
    // in software under Remote Desktop and stays at 2 at most, the size its cost was measured at.
    const dpr = Math.min(opaque ? 3 : 2, window.devicePixelRatio || 1);
    const cw = Math.round(size.w * dpr); const ch = Math.round(size.h * dpr);
    if (c.width !== cw || c.height !== ch) { c.width = cw; c.height = ch; }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    return g;
  };

  useEffect(() => {
    const g = scaled(canvas.current, true);
    if (g) { snap(g); hits.current = draw(g, size.w, size.h, estate, hover, selected); drawMarks(g, hits.current, marks); }
    // Drawn when what it shows changes, and at no other time. `scaled` reads the size, which is a dependency already.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [estate, size, hover, selected, marksKey, sharp]);

  // A fill travels once, from the first time this page sees it. Those already there when the page opens do not travel: they are counted beside the seat.
  const opened = useRef(false);
  const shownNow = useRef(0);
  useEffect(() => {
    const t = performance.now(); const seen = new Set<string>();
    // A jump of the moment shown (the scrubber, "Back to now", a tab that was hidden) is not time passing: nothing travels for it.
    const flowing = opened.current && Math.abs(estate.now - shownNow.current) <= FLOW_MS;
    let fresh = 0;
    for (const p of estate.pulses) {
      seen.add(p.id);
      if (born.current.has(p.id)) continue;
      const isNew = flowing && estate.now - p.ts <= FLOW_MS;
      born.current.set(p.id, isNew ? t + Math.min(1500, fresh * 180) : t - PULSE_MS * 2);
      if (isNew) fresh += 1;
    }
    for (const id of [...born.current.keys()]) if (!seen.has(id)) born.current.delete(id);
    opened.current = true; shownNow.current = estate.now;
  }, [estate.pulses, estate.now]);

  // The loop of what moves. It runs only while the map is on screen and the page is visible, at the set rate.
  const rate = Math.max(1, Math.min(30, estate.display.fps));
  useEffect(() => {
    const g = scaled(over.current);
    if (!g) return;
    if (!moving) { g.clearRect(0, 0, size.w, size.h); setFps(null); return; }
    const every = 1000 / rate;
    let raf = 0; let last = 0; let frames = 0; let mark = performance.now(); let onScreen = true; let stopped = false;
    const frame = (t: number): void => {
      if (stopped) return;
      raf = requestAnimationFrame(frame);
      if (t - last < every - 2) return;
      last = t;
      // What is shown as now but was answered long ago is not known to be still so: nothing moves on it.
      const e = latest.current;
      if (!e.replay && Date.now() - arrived.current > MOVING_MS) g.clearRect(0, 0, size.w, size.h);
      else drawMotion(g, size.w, size.h, e, t, born.current);
      frames += 1;
      if (t - mark >= 2000) { setFps(Math.round((frames * 1000) / (t - mark))); frames = 0; mark = t; }
    };
    const start = (): void => { if (raf === 0 && !document.hidden && onScreen && !stopped) { last = 0; frames = 0; mark = performance.now(); raf = requestAnimationFrame(frame); } };
    const stop = (): void => { if (raf !== 0) { cancelAnimationFrame(raf); raf = 0; } };
    const vis = (): void => { if (document.hidden) stop(); else start(); };
    document.addEventListener('visibilitychange', vis);
    const io = new IntersectionObserver((e) => { onScreen = e.some((x) => x.isIntersecting); if (onScreen) start(); else stop(); });
    if (wrap.current) io.observe(wrap.current);
    start();
    return () => { stopped = true; stop(); document.removeEventListener('visibilitychange', vis); io.disconnect(); };
    // `scaled` reads the size, which is a dependency already; `sharp` changes when the display scale does, and the layer is sized again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moving, rate, size, sharp]);

  const at = (e: React.MouseEvent): Hit | null => {
    const r = canvas.current?.getBoundingClientRect();
    if (!r) return null;
    const x = e.clientX - r.left; const y = e.clientY - r.top;
    // Seats are drawn over the platform and listed after the towers: the last match is the one on top.
    return [...hits.current].reverse().find((h) => x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h) ?? null;
  };
  const same = (a: Hit | null, b: Hit | null): boolean => (a === null || b === null ? a === b : JSON.stringify(a.pick) === JSON.stringify(b.pick));
  const summary = estate.sites.map((s) => `${s.site.toUpperCase()} ${s.verdict}, link ${s.link.phase === 'up' ? 'up' : s.link.phase === 'failed' ? 'down' : 'not read'}`).join('; ');
  const relay = relayWords(estate.sites.find((s) => s.site === 'aur')).text;
  const open = (p: Picked | undefined): void => {
    if (p?.kind === 'site') location.hash = `#/sites/${p.site}`; else if (p?.kind === 'seat') location.hash = '#/seats'; else if (p?.kind === 'control') location.hash = '#/access';
    else if (p?.kind === 'relay') location.hash = '#/sites/aur'; else if (p?.kind === 'venue') location.hash = '#/trading/fills';
  };
  // Said in the legend, and beside its heading so that it is still on the page when the legend is folded.
  const motionSays = moving ? `motion on${fps === null ? '' : ` · ${fps} frames a second`}` : reduced && estate.display.motion ? 'motion off: this browser asks for reduced motion' : 'motion off';
  return (
    <div className="map" ref={wrap} data-motion={moving ? 'on' : 'off'} data-fps={fps ?? ''}>
      <div className="mapstack" style={{ width: size.w, height: size.h }}>
        <canvas ref={canvas} style={{ width: size.w, height: size.h, cursor: hover ? 'pointer' : 'default' }} role="img" aria-label={`Estate map${estate.replay ? `, as it was at ${new Date(estate.replay.at).toISOString().slice(0, 19).replace('T', ' ')} UTC, not now` : ''}. ${summary}. ${relay}. The same information is in the cards below.`}
          onMouseMove={(e) => { const h = at(e); if (!same(h, hover)) setHover(h); }} onMouseLeave={() => { setHover(null); }}
          onClick={(e) => { onSelect(at(e)?.pick ?? null); }} onDoubleClick={(e) => { open(at(e)?.pick); }} />
        <canvas ref={over} className="motion" style={{ width: size.w, height: size.h }} aria-hidden="true" />
      </div>
      <Fold id="estate.legend" title="Legend" open note={motionSays}>
      <div className="legend">
        <span><i className="lg-solid" /> service answers</span><span><i className="lg-hollow" /> does not answer</span><span><i className="lg-ghost" /> not read</span>
        <span><i className="lg-ring" /> gateway open</span><span><i className="lg-ring broken" /> closed</span><span><i className="lg-dot" /> seat has windows logged in</span>
        <span><i className="lg-col" /> card quotes both sides</span><span><i className="lg-col half" /> one side</span><span><i className="lg-col held" /> held</span><span>“n off”: cards that do not quote</span>
        <span>▲ buy ▼ sell: fills of the last minute</span>
        <span>◆ ▲ ● ○ in a corner: an open incident (critical, high, medium, low)</span>
        <span className="sp" />
        <span className="sr">{motionSays}</span>
      </div>
      </Fold>
    </div>
  );
}
