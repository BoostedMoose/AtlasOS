// Writes the app icons into apps/web/public using only Node built-ins.
// Run: node apps/server/src/modules/notify/make-icons.mjs
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const OUT = resolve(import.meta.dirname, '../../../../web/public');
const BG = [0x0e, 0x0e, 0x11];
const FG = [0x61, 0xd1, 0xc2];

// The mark on a 100x100 canvas: three nodes joined by lines, inside a ring. Calm, map-like.
const nodes = [[30, 62], [52, 32], [72, 58]];
const lines = [[0, 1], [1, 2], [0, 2]];
const ring = { cx: 50, cy: 50, r: 36, w: 3.5 };

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <rect width="100" height="100" fill="#0e0e11"/>
  <circle cx="50" cy="50" r="${ring.r}" fill="none" stroke="#61d1c2" stroke-opacity=".45" stroke-width="${ring.w}"/>
  <g stroke="#61d1c2" stroke-width="3.5" stroke-linecap="round">
${lines.map(([a, b]) => `    <line x1="${nodes[a][0]}" y1="${nodes[a][1]}" x2="${nodes[b][0]}" y2="${nodes[b][1]}"/>`).join('\n')}
  </g>
  <g fill="#61d1c2">
${nodes.map(([x, y]) => `    <circle cx="${x}" cy="${y}" r="6"/>`).join('\n')}
  </g>
</svg>
`;

const distSeg = (px, py, [x1, y1], [x2, y2]) => {
  const dx = x2 - x1, dy = y2 - y1;
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
};

/** coverage 0..1 of the mark at a point of the 100x100 canvas */
function cover(x, y) {
  let c = 0;
  const ringD = Math.abs(Math.hypot(x - ring.cx, y - ring.cy) - ring.r);
  c = Math.max(c, 0.45 * Math.max(0, Math.min(1, ring.w / 2 + 0.5 - ringD)));
  for (const [a, b] of lines) c = Math.max(c, Math.max(0, Math.min(1, 1.75 + 0.5 - distSeg(x, y, nodes[a], nodes[b]))));
  for (const [nx, ny] of nodes) c = Math.max(c, Math.max(0, Math.min(1, 6.5 - Math.hypot(x - nx, y - ny))));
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
  const SS = 3; // supersampling
  const raw = Buffer.alloc(size * (size * 3 + 1));
  let o = 0;
  for (let py = 0; py < size; py++) {
    raw[o++] = 0;
    for (let px = 0; px < size; px++) {
      let a = 0;
      for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) a += cover(((px + (sx + 0.5) / SS) / size) * 100, ((py + (sy + 0.5) / SS) / size) * 100);
      a /= SS * SS;
      for (let k = 0; k < 3; k++) raw[o++] = Math.round(BG[k] + (FG[k] - BG[k]) * a);
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'icon.svg'), svg);
for (const size of [180, 192, 512]) writeFileSync(join(OUT, `icon-${size}.png`), png(size));
console.log('icons written to', OUT);
