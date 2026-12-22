// Writes the app icons into apps/web/public using only Node built-ins.
// Run: node apps/server/src/modules/notify/make-icons.mjs
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const OUT = resolve(import.meta.dirname, '../../../../web/public');

// The mark on a 100x100 canvas, after the logo in the top bar: a tilted map plate with its bedrock below and a
// node standing above it. No outer frame and no transparency: iOS cuts the corners itself and turns clear pixels black.
const BG = ['#1b2426', '#0e0e11']; // top, bottom
const plate = (cy, w, h) => [[50, cy - h], [50 + w, cy], [50, cy + h], [50 - w, cy]];
const shapes = [
  { poly: plate(70, 33, 16.5), fill: '#0f3f3a', stroke: '#1f7469', width: 2.4 },
  { poly: plate(57, 33, 16.5), fill: '#109482', stroke: '#61d1c2', width: 2.8 },
  { line: [[33.5, 48.75], [66.5, 65.25]], stroke: '#61d1c2', width: 1.6, alpha: 0.55 },
  { line: [[66.5, 48.75], [33.5, 65.25]], stroke: '#61d1c2', width: 1.6, alpha: 0.55 },
  { line: [[50, 57], [50, 28]], stroke: '#f2f1f4', width: 3.6 },
  { circle: [50, 26], r: 9, fill: '#f2f1f4' },
];

const pts = (p) => p.map((q) => q.join(',')).join(' ');
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${BG[0]}"/><stop offset="1" stop-color="${BG[1]}"/></linearGradient></defs>
  <rect width="100" height="100" fill="url(#g)"/>
${shapes.map((s) => (s.poly ? `  <polygon points="${pts(s.poly)}" fill="${s.fill}" stroke="${s.stroke}" stroke-width="${s.width}" stroke-linejoin="round"/>`
    : s.line ? `  <polyline points="${pts(s.line)}" stroke="${s.stroke}" stroke-width="${s.width}" stroke-linecap="round" opacity="${s.alpha ?? 1}"/>`
      : `  <circle cx="${s.circle[0]}" cy="${s.circle[1]}" r="${s.r}" fill="${s.fill}"/>`)).join('\n')}
</svg>
`;

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const distSeg = (px, py, [x1, y1], [x2, y2]) => {
  const dx = x2 - x1, dy = y2 - y1;
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
};
const inside = (x, y, p) => p.every(([x1, y1], i) => {
  const [x2, y2] = p[(i + 1) % p.length];
  return (x2 - x1) * (y - y1) - (y2 - y1) * (x - x1) >= 0;
});

const [top, bottom] = BG.map(rgb);
const layers = shapes.map((s) => ({ ...s, f: s.fill && rgb(s.fill), s: s.stroke && rgb(s.stroke) }));

/** colour of one point of the canvas; edges are smoothed by supersampling */
function colour(x, y) {
  let c = top.map((v, k) => v + (bottom[k] - v) * (y / 100));
  const over = (col, a = 1) => { c = c.map((v, k) => v + (col[k] - v) * a); };
  for (const l of layers) {
    if (l.circle) { if (Math.hypot(x - l.circle[0], y - l.circle[1]) <= l.r) over(l.f); continue; }
    if (l.poly && inside(x, y, l.poly)) over(l.f);
    const p = l.poly ? [...l.poly, l.poly[0]] : l.line;
    if (p.slice(1).some((q, i) => distSeg(x, y, p[i], q) <= l.width / 2)) over(l.s, l.alpha);
  }
  return c;
}

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body));
  return Buffer.concat([len, body, sum]);
};

function png(size) {
  const SS = 5; // supersampling
  const raw = Buffer.alloc(size * (size * 3 + 1));
  let o = 0;
  for (let py = 0; py < size; py++) {
    raw[o++] = 0;
    for (let px = 0; px < size; px++) {
      const sum = [0, 0, 0];
      for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
        const c = colour(((px + (sx + 0.5) / SS) / size) * 100, ((py + (sy + 0.5) / SS) / size) * 100);
        for (let k = 0; k < 3; k++) sum[k] += c[k];
      }
      for (let k = 0; k < 3; k++) raw[o++] = Math.round(sum[k] / (SS * SS));
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'icon.svg'), svg);
for (const size of [180, 192, 512]) writeFileSync(join(OUT, `icon-${size}.png`), png(size));
// iOS also asks for this name by itself, without looking at the page
writeFileSync(join(OUT, 'apple-touch-icon.png'), png(180));
console.log('icons written to', OUT);
