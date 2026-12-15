// The estate map: a 2D isometric drawing on a canvas. No WebGL and no animation loop: it draws
// when its data, its size or the hovered object changes, and at no other time, so it costs nothing
// while it sits on a software-rendered Remote Desktop window.
//
// Every state has a shape as well as a colour: a service that does not answer is a hollow slab, a
// closed gateway a broken ring, a link that is down a broken line with a cross.
import { useEffect, useRef, useState } from 'react';
import type { Estate, SeatView, SiteView } from './api';

export type Picked = { kind: 'site'; site: string } | { kind: 'seat'; site: string; group: string } | { kind: 'control' };
interface Hit { x: number; y: number; w: number; h: number; pick: Picked; title: string; lines: string[] }

const C = { bg: '#05070b', line: 'rgba(255,255,255,.16)', ink: '#e8ecf4', mut: '#8b97ad', dim: '#5f6b82', ok: '#00c87a', warn: '#f5a623', bad: '#ff4d5a', accent: '#38bdf8', aur: '#f5a623', ny51: '#ff5d73', ny5: '#a78bfa' } as const;
const SITE_COLOR: Record<string, string> = { aur: C.aur, ny51: C.ny51, ny5: C.ny5 };
const SHORT: Record<string, string> = { MM: 'MM', SP_SECTORS: 'SP', CREDIT_FUTURES: 'Credit', ROLL: 'Roll', CRYPTO_CFE: 'Crypto' };
const FONT = '"IBM Plex Sans", system-ui, sans-serif';
const MONO = '"JetBrains Mono", ui-monospace, monospace';

function diamond(g: CanvasRenderingContext2D, cx: number, cy: number, rx: number, ry: number): void {
  g.beginPath(); g.moveTo(cx, cy - ry); g.lineTo(cx + rx, cy); g.lineTo(cx, cy + ry); g.lineTo(cx - rx, cy); g.closePath();
}

/** A box seen from above and the front: a diamond top and two side faces. `cy` is the centre of its base. */
function block(g: CanvasRenderingContext2D, cx: number, cy: number, rx: number, ry: number, h: number, color: string, mode: 'solid' | 'hollow' | 'ghost'): void {
  g.save();
  g.lineWidth = 1.2;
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

function text(g: CanvasRenderingContext2D, s: string, x: number, y: number, color: string, font: string, align: CanvasTextAlign = 'center'): void {
  g.font = font; g.fillStyle = color; g.textAlign = align; g.textBaseline = 'middle'; g.fillText(s, x, y);
}

function draw(g: CanvasRenderingContext2D, w: number, h: number, estate: Estate, hover: Hit | null, selected: Picked | null): Hit[] {
  const hits: Hit[] = [];
  g.clearRect(0, 0, w, h);
  const narrow = w < 720;
  const by = (id: string): SiteView | undefined => estate.sites.find((s) => s.site === id);
  const aur = by('aur'); const ny51 = by('ny51'); const ny5 = by('ny5');
  const control = { x: w / 2, y: h - 30 };
  const plat = { rx: Math.min(narrow ? w * 0.24 : 250, w * 0.245), ry: narrow ? 62 : 96 };
  const pa = { x: w * 0.255, y: h * (narrow ? 0.44 : 0.47) }; const pn = { x: w * 0.745, y: h * (narrow ? 0.44 : 0.47) };
  const isSel = (p: Picked): boolean => selected !== null && JSON.stringify(selected) === JSON.stringify(p);
  const isHover = (p: Picked): boolean => hover !== null && JSON.stringify(hover.pick) === JSON.stringify(p);

  const platform = (c: { x: number; y: number }, title: string, color: string, live: boolean): void => {
    g.save();
    diamond(g, c.x, c.y, plat.rx, plat.ry);
    g.fillStyle = 'rgba(255,255,255,.025)'; g.fill();
    g.strokeStyle = color; g.globalAlpha = live ? 0.9 : 0.35; g.lineWidth = live ? 1.6 : 1; if (!live) g.setLineDash([5, 4]);
    g.stroke(); g.restore();
    if (narrow) text(g, title, c.x, c.y + plat.ry + 16, live ? color : C.dim, `600 11px ${FONT}`);
    else text(g, title, c.x - plat.rx + 4, c.y - plat.ry * 0.62, live ? color : C.dim, `600 12px ${FONT}`, 'left');
  };
  platform(pa, 'CHICAGO · AUR', C.aur, aur?.verdict === 'up' || aur?.verdict === 'degraded');
  platform(pn, 'NEW YORK', C.ny51, ny51?.verdict === 'up' || ny51?.verdict === 'degraded');

  // ---- links from this PC to each box
  const link = (s: SiteView | undefined, to: { x: number; y: number }): void => {
    if (!s) return;
    const up = s.link.phase === 'up'; const failed = s.link.phase === 'failed';
    g.save();
    g.strokeStyle = up ? SITE_COLOR[s.site] ?? C.mut : failed ? C.bad : C.dim; g.lineWidth = up ? 1.6 : 1.2; g.globalAlpha = up ? 0.75 : 0.9;
    if (!up) g.setLineDash(failed ? [7, 6] : [2, 5]);
    g.beginPath(); g.moveTo(control.x, control.y - 10); g.lineTo(to.x, to.y); g.stroke();
    g.beginPath(); g.arc(to.x, to.y, 3, 0, Math.PI * 2); g.setLineDash([]); if (up) { g.fillStyle = g.strokeStyle; g.fill(); } g.stroke();
    g.restore();
    const mx = (control.x + to.x) / 2 + (to.x < control.x ? -30 : 30); const my = (control.y + to.y) / 2 - 2;
    const label = estate.paused ? 'paused' : up ? (s.link.rttMs === null ? 'link up' : `${s.link.rttMs} ms`) : failed ? '✕ link down' : s.link.phase === 'opening' ? 'opening…' : 'not read';
    text(g, label, mx, my, up ? C.mut : failed ? C.bad : C.dim, `11px ${MONO}`);
  };

  // ---- a box: a tower with one slab per service
  const tower = (s: SiteView | undefined, cx: number, baseY: number, name: string): void => {
    const rx = narrow ? 20 : 26; const ry = narrow ? 9 : 12; const slab = narrow ? 7 : 9; const gap = 3;
    const pick: Picked = { kind: 'site', site: s?.site ?? name };
    const services = s?.health ?? [];
    const n = Math.max(services.length, 6);
    const color = SITE_COLOR[s?.site ?? ''] ?? C.mut;
    if (isSel(pick) || isHover(pick)) { g.save(); diamond(g, cx, baseY, rx + 12, ry + 6); g.strokeStyle = C.accent; g.lineWidth = isSel(pick) ? 2 : 1; g.stroke(); g.restore(); }
    for (let i = 0; i < n; i++) {
      const hlt = services[i];
      const y = baseY - i * (slab + gap);
      const mode = !hlt || hlt.state === 'not read' || hlt.stale ? 'ghost' : hlt.state === '200' ? 'solid' : 'hollow';
      block(g, cx, y, rx, ry, slab, mode === 'solid' ? C.ok : mode === 'hollow' ? C.bad : C.dim, mode);
    }
    const top = baseY - n * (slab + gap) - ry;
    // The engine: a mark on top, filled when it runs.
    g.save(); g.beginPath(); g.arc(cx, top + 2, 4, 0, Math.PI * 2); g.strokeStyle = color; g.lineWidth = 1.4;
    if (s?.engineStamp?.stale) g.setLineDash([2, 3]);
    if (s?.engine === 'running' && !s.engineStamp?.stale) { g.fillStyle = color; g.fill(); } g.stroke(); g.restore();
    text(g, name, cx, top - 12, s && s.verdict !== 'not read' ? C.ink : C.dim, `600 12px ${MONO}`);
    text(g, s?.verdict ?? 'not read', cx, top - 26, s?.verdict === 'up' ? C.ok : s?.verdict === 'degraded' ? C.warn : s?.verdict === 'link failed' || s?.verdict === 'unreachable' ? C.bad : C.mut, `11px ${MONO}`);
    if (s) {
      const down = s.health.filter((x) => x.state !== '200' && x.state !== 'not read').map((x) => x.label);
      hits.push({ x: cx - rx - 8, y: top - 34, w: rx * 2 + 16, h: baseY + ry + 6 - (top - 34), pick, title: `${name} · ${s.verdict}`, lines: [
        `engine ${s.engine}${s.engineStamp?.stale ? ' (old reading)' : ''} · gateway ${s.gateway ?? 'not read'}${s.gateway !== null && s.gatewayStamp.stale ? ' (old reading)' : ''}`, `build ${s.build ?? 'not read'}${s.buildsDiffer ? ' (services differ)' : ''}`, `clock ${s.clock ?? 'not read'}`,
        s.health.some((x) => x.stale && x.state !== 'not read') ? 'service readings are old' : down.length ? `not answering: ${down.join(', ')}` : s.health.length ? 'every service answers' : 'services not read',
        s.pnl ? `P&L ${Math.round(s.pnl.total).toLocaleString('en-US')} · ${s.openPositions} open positions` : 'P&L not read',
        s.link.phase === 'up' ? `link ${s.link.rttMs ?? '?'} ms` : `link: ${s.link.detail}`,
      ] });
    }
  };

  // ---- a seat: a pod with a presence beacon and a gateway ring
  const pod = (seat: SeatView, cx: number, cy: number): void => {
    const pick: Picked = { kind: 'seat', site: seat.site, group: seat.group };
    const color = SITE_COLOR[seat.site] ?? C.mut;
    const oldWin = seat.windows !== null && seat.windowsStamp.stale; const oldGw = seat.gateway !== null && seat.gatewayStamp.stale;
    const present = seat.windows !== null && seat.windows > 0 && !oldWin;
    g.save();
    diamond(g, cx, cy, 19, 9.5);
    g.strokeStyle = seat.gateway === null || oldGw || seat.gateway.open === null ? C.dim : seat.gateway.open ? C.ok : C.warn; g.lineWidth = 1.4;
    if (seat.gateway === null || oldGw || seat.gateway.open === null) g.setLineDash([2, 3]); else if (!seat.gateway.open) g.setLineDash([5, 4]);
    g.stroke(); g.restore();
    if (isSel(pick) || isHover(pick)) { g.save(); diamond(g, cx, cy, 25, 13); g.strokeStyle = C.accent; g.lineWidth = isSel(pick) ? 2 : 1; g.stroke(); g.restore(); }
    block(g, cx, cy, 11, 5.5, 12, color, seat.windows === null || oldWin ? 'ghost' : present ? 'solid' : 'hollow');
    g.save(); g.beginPath(); g.arc(cx, cy - 24, 3.2, 0, Math.PI * 2); g.strokeStyle = present ? C.ok : C.dim; g.lineWidth = 1.3; if (present) { g.fillStyle = C.ok; g.fill(); } g.stroke(); g.restore();
    text(g, SHORT[seat.group] ?? seat.label, cx, cy + 21, C.ink, `11px ${FONT}`);
    hits.push({ x: cx - 30, y: cy - 30, w: 60, h: 60, pick, title: `${seat.label} · ${seat.site.toUpperCase()}`, lines: [
      seat.windows === null ? 'windows not read' : `${seat.windows} window${seat.windows === 1 ? '' : 's'} logged in${oldWin ? ' (old reading)' : ''}`,
      seat.gateway === null || seat.gateway.open === null ? 'gateway not read' : `gateway ${seat.gateway.open ? 'open' : 'closed'}${oldGw ? ' (old reading)' : ''}`,
      seat.pnl ? `P&L ${Math.round(seat.pnl.total).toLocaleString('en-US')} · ${seat.openPositions} open positions` : 'no positions',
      `quoting ${seat.quoting.both} both sides, ${seat.quoting.one} one side`, `${seat.fills} fills in the last day`,
    ] });
  };
  const pods = (seats: SeatView[], c: { x: number; y: number }): void => {
    const step = Math.min(narrow ? 46 : 74, (plat.rx * 1.25) / Math.max(1, seats.length));
    seats.forEach((s, i) => { const off = (i - (seats.length - 1) / 2) * step; pod(s, c.x + off, c.y + plat.ry * 0.5 - Math.abs(off) * 0.2); });
  };

  // Links end at the front edge of each platform, so they never cross a seat.
  link(aur, { x: pa.x + plat.rx * 0.42, y: pa.y + plat.ry * 0.58 });
  link(ny51, { x: pn.x - plat.rx * 0.5, y: pn.y + plat.ry * 0.5 });
  link(ny5, { x: pn.x + plat.rx * 0.3, y: pn.y + plat.ry * 0.7 });
  const back = plat.ry * 0.34;
  tower(aur, pa.x, pa.y - back, 'aur-01');
  tower(ny51, pn.x - (narrow ? 30 : 56), pn.y - back, 'ny51');
  tower(ny5, pn.x + (narrow ? 34 : 70), pn.y - back + 6, 'ny5');
  pods(aur?.seats ?? [], { x: pa.x - plat.rx * 0.12, y: pa.y }); pods(ny51?.seats ?? [], { x: pn.x - plat.rx * 0.1, y: pn.y });

  // ---- this PC
  const cp: Picked = { kind: 'control' };
  block(g, control.x, control.y, 16, 8, 10, C.accent, 'solid');
  if (isSel(cp) || isHover(cp)) { g.save(); diamond(g, control.x, control.y, 26, 13); g.strokeStyle = C.accent; g.stroke(); g.restore(); }
  text(g, estate.paused ? 'Control · PAUSED' : 'Control · this PC', control.x, control.y + 22, estate.paused ? C.warn : C.mut, `11px ${FONT}`);
  const sent = Object.values(estate.lastMinute).reduce((a, x) => a + x.sent, 0);
  hits.push({ x: control.x - 34, y: control.y - 24, w: 68, h: 56, pick: cp, title: 'Control center (this PC)', lines: [estate.paused ? `collection paused${estate.pausedBy ? ` by ${estate.pausedBy}` : ''}` : `${sent} reads in the last minute`, `source: ${estate.source}`] });

  if (hover) {
    const lines = [hover.title, ...hover.lines];
    g.font = `12px ${FONT}`;
    const tw = Math.min(w - 16, Math.max(...lines.map((l) => g.measureText(l).width)) + 20); const th = lines.length * 17 + 12;
    const tx = Math.max(8, Math.min(w - tw - 8, hover.x + hover.w / 2 - tw / 2)); const ty = hover.y - th - 6 < 4 ? hover.y + hover.h + 6 : hover.y - th - 6;
    g.save(); g.fillStyle = 'rgba(10,14,21,.96)'; g.strokeStyle = C.line; g.beginPath(); g.rect(tx, ty, tw, th); g.fill(); g.stroke(); g.restore();
    lines.forEach((l, i) => { text(g, l, tx + 10, ty + 15 + i * 17, i === 0 ? C.ink : C.mut, `${i === 0 ? '600 ' : ''}12px ${FONT}`, 'left'); });
  }
  return hits;
}

export function EstateMap({ estate, selected, onSelect }: { estate: Estate; selected: Picked | null; onSelect: (p: Picked | null) => void }): JSX.Element {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const hits = useRef<Hit[]>([]);
  const [size, setSize] = useState({ w: 900, h: 420 });
  const [hover, setHover] = useState<Hit | null>(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const fit = (): void => { const w = Math.max(300, Math.floor(el.clientWidth)); setSize({ w, h: w < 720 ? 340 : 420 }); };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => { ro.disconnect(); };
  }, []);

  useEffect(() => {
    const c = canvas.current;
    const g = c?.getContext('2d');
    if (!c || !g) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (c.width !== size.w * dpr || c.height !== size.h * dpr) { c.width = size.w * dpr; c.height = size.h * dpr; }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    hits.current = draw(g, size.w, size.h, estate, hover, selected);
  }, [estate, size, hover, selected]);

  const at = (e: React.MouseEvent): Hit | null => {
    const r = canvas.current?.getBoundingClientRect();
    if (!r) return null;
    const x = e.clientX - r.left; const y = e.clientY - r.top;
    // Seats are drawn over the platform and listed after the towers: the last match is the one on top.
    return [...hits.current].reverse().find((h) => x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h) ?? null;
  };
  const same = (a: Hit | null, b: Hit | null): boolean => (a === null || b === null ? a === b : JSON.stringify(a.pick) === JSON.stringify(b.pick));
  const summary = estate.sites.map((s) => `${s.site.toUpperCase()} ${s.verdict}`).join(', ');
  return (
    <div className="map" ref={wrap}>
      <canvas ref={canvas} style={{ width: size.w, height: size.h, cursor: hover ? 'pointer' : 'default' }} role="img" aria-label={`Estate map. ${summary}. The same information is in the cards below.`}
        onMouseMove={(e) => { const h = at(e); if (!same(h, hover)) setHover(h); }} onMouseLeave={() => { setHover(null); }}
        onClick={(e) => { onSelect(at(e)?.pick ?? null); }}
        onDoubleClick={(e) => { const p = at(e)?.pick; if (p?.kind === 'site') location.hash = `#/sites/${p.site}`; else if (p?.kind === 'seat') location.hash = '#/seats'; else if (p?.kind === 'control') location.hash = '#/access'; }} />
      <div className="legend" aria-hidden="true">
        <span><i className="lg-solid" /> service answers</span><span><i className="lg-hollow" /> does not answer</span><span><i className="lg-ghost" /> not read</span>
        <span><i className="lg-ring" /> gateway open</span><span><i className="lg-ring broken" /> closed</span><span><i className="lg-dot" /> seat has windows logged in</span>
      </div>
    </div>
  );
}
