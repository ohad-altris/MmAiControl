// Renders the application's own mark at four sizes and writes them as one .ico (PNG entries).
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';
const svg = (n) => `<svg xmlns="http://www.w3.org/2000/svg" width="${n}" height="${n}" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="#05070b"/><rect x="5" y="5" width="6" height="6" fill="none" stroke="#38bdf8" stroke-width="1.6" transform="rotate(45 8 8)"/></svg>`;
const b = await chromium.launch(); const pngs = [];
for (const n of [16, 32, 48, 256]) {
  const p = await b.newPage({ viewport: { width: n, height: n } });
  await p.setContent(`<body style="margin:0;background:transparent">${svg(n)}</body>`);
  pngs.push([n, await p.screenshot({ omitBackground: true })]); await p.close();
}
await b.close();
const head = Buffer.alloc(6 + 16 * pngs.length); head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
let off = head.length;
pngs.forEach(([n, d], i) => { const o = 6 + 16 * i; head.writeUInt8(n === 256 ? 0 : n, o); head.writeUInt8(n === 256 ? 0 : n, o + 1); head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6); head.writeUInt32LE(d.length, o + 8); head.writeUInt32LE(off, o + 12); off += d.length; });
writeFileSync(process.argv[2], Buffer.concat([head, ...pngs.map((x) => x[1])]));
