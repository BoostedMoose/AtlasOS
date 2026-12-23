// Where agents stand on the screen: at which box, how several share one, and what is done with those out of sight.
// Pure geometry in CSS px.
import type { Node, Pt } from './types.ts';
import type { Quad } from './view.ts';

export interface Area { l: number; t: number; r: number; b: number }
/** the part of a box that can be seen; l and r are taken at its lower edge */
export interface Vis { l: number; t: number; r: number; b: number }

export function visible(q: Quad, a: Area): Vis | null {
  const t = Math.max(q.y0, a.t), b = Math.min(q.y1, a.b);
  const k = (b - q.y0) / Math.max(1e-6, q.y1 - q.y0);
  const l = Math.max(a.l, q.x0 + (q.x3 - q.x0) * k), r = Math.min(a.r, q.x1 + (q.x2 - q.x1) * k);
  // a box may be tiny and still count; of a larger one at least a little has to show
  const min = Math.min(12, (q.y1 - q.y0) / 2, (q.x2 - q.x3) / 2);
  return b - t < min || r - l < min ? null : { l, t, r, b };
}

/** Where somebody stands on a box: at a place of the box itself, also when the owner moves the map and it leaves the view.
 *  Only on something larger than the view that has no parts (a page one reads) do they stay in sight. */
export function ground(q: Quad, a: Area, whole: boolean): Vis {
  const v = { l: q.x3, t: q.y0, r: q.x2, b: q.y1 };
  if (whole && q.y1 - q.y0 > a.b - a.t) { v.t = Math.max(v.t, a.t); v.b = Math.min(v.b, a.b); }
  if (whole && q.x2 - q.x3 > a.r - a.l) { v.l = Math.max(v.l, a.l); v.r = Math.min(v.r, a.r); }
  return v;
}
/** The place of n tokens at a tile that is too small for them, on the box around it: they begin at the tile, not
 *  somewhere on the box. */
export function beginAt(tile: Vis, box: Vis, n: number, token: number): Vis {
  const need = n * (token + GAP) + 22;
  return { l: Math.min(tile.l, box.r - token), t: Math.min(box.t, tile.t), r: Math.max(box.r, tile.r), b: Math.min(box.b, Math.max(tile.b, box.t + need)) };
}

/** the box itself, or the closed one around it that stands for it in this frame */
export function drawnFor(n: Node, frame: number): Node {
  for (let c: Node | null = n; c; c = c.parent) if (c.frame === frame) return c;
  return n;
}

/** boxes that say nothing about where somebody works */
export const vague = (n: Node) => n.kind === 'world' || n.kind === 'machine' || n.kind === 'drive';

/** The place a subagent works in, to be framed with that of its agent (main): the folder of its file. A folder that holds
 *  the agent's place as well says too little about where the subagent is; then it is the file. */
export function placeOf(at: Node, main: Node): Node {
  if (at.kind !== 'file' || !at.parent) return at;
  for (let c: Node | null = main; c; c = c.parent) if (c === at.parent) return at;
  return at.parent;
}

/** the smallest box around that is large enough on the screen for a token to rest on */
export function roomy(n: Node, w: number, h: number): Node {
  while ((n.pw < w || n.ph < h) && n.parent && !vague(n.parent)) n = n.parent;
  return n;
}

export type Way = 'list' | 'grid' | 'row' | 'pack';
const GAP = 6;
/** how many tokens stand side by side without touching */
const across = (w: number, token: number) => Math.max(1, Math.floor((w - 4) / (token + GAP)));

/** How n tokens share a box: one above the other with room for what they say, side by side in one or more lines, a
 *  little over each other, or merged into one. was: how they stood before; to open up again takes a little more room
 *  than to stay. */
export function share(n: number, w: number, h: number, token: number, was?: Way): Way {
  if (n < 2) return 'list';
  const k = (way: Way) => (was === undefined || was === way ? 1 : 1.12), free = h - 22;
  if (free >= n * (token + GAP) * k('list') && w >= (token + 84) * k('list')) return 'list';
  if (Math.ceil(n / across(w / k('grid'), token)) * (token + GAP) * k('grid') <= Math.max(free, token + GAP)) return 'grid';
  if (w >= (token + (n - 1) * token * 0.72) * k('row')) return 'row';
  return 'pack';
}

/** the middles of n tokens in a box, the most urgent first; above: room each one of a list needs over its head */
export function seats(way: Way, n: number, v: Vis, token: number, above: number[] = []): Pt[] {
  const out: Pt[] = [], r = token / 2, w = v.r - v.l;
  // a small box is covered by its token anyway: then the token sits in its middle
  const x = w < token * 1.6 ? (v.l + v.r) / 2 : v.l + r + 5, y = v.b - v.t < token * 1.5 ? (v.t + v.b) / 2 : v.b - r - 5;
  if (way === 'pack') return Array.from({ length: n }, () => ({ x, y }));
  if (way === 'list') { for (let i = n - 1, at = y; i >= 0; i--) { out[i] = { x, y: at }; at -= token + GAP + (above[i] ?? 0); } return out; }
  // the most urgent one stands at the right end of the lowest line, where it has room to speak
  const per = way === 'row' ? n : Math.min(n, across(w, token)), step = way === 'row' ? Math.min(token + GAP, (w - token - 4) / (n - 1)) : token + GAP;
  for (let i = 0; i < n; i++) out.push({ x: x + (i < per ? per - 1 - i : i % per) * step, y: y - Math.floor(i / per) * (token + GAP) });
  return out;
}

/** Tokens of different boxes that lie on each other move apart a little, mostly sideways. */
export function part(all: { x: number; y: number; r: number; group: string }[], rounds = 4) {
  for (let k = 0; k < rounds; k++) {
    let moved = false;
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      const a = all[i], b = all[j];
      if (a.group === b.group) continue;
      const dx = b.x - a.x, dy = b.y - a.y, min = a.r + b.r + 3;
      if (Math.abs(dx) >= min || Math.abs(dy) >= min) continue;
      const d = Math.hypot(dx, dy);
      if (d >= min) continue;
      const ux = d < 1 ? 1 : dx / d, uy = d < 1 ? 0 : dy / d, p = (min - d) / 2;
      a.x -= ux * p; a.y -= uy * p; b.x += ux * p; b.y += uy * p;
      moved = true;
    }
    if (!moved) return;
  }
}

/** Where something waits whose own place is out of sight: at the edge of the area, `pad` px inside, on the straight way
 *  from its middle to that place. In sight it is at the place itself. */
export function docked(a: Area, to: Pt, pad: number): Pt {
  const cx = (a.l + a.r) / 2, cy = (a.t + a.b) / 2, dx = to.x - cx, dy = to.y - cy;
  const k = Math.min(1, Math.max(1, (a.r - a.l) / 2 - pad) / Math.max(1e-6, Math.abs(dx)), Math.max(1, (a.b - a.t) / 2 - pad) / Math.max(1e-6, Math.abs(dy)));
  return { x: cx + dx * k, y: cy + dy * k };
}

export interface Chip { x: number; y: number; w: number; h: number; /** where it points, radians */ dir: number }

/** Chips at the edge of the area that point to what lies outside, side by side where they would overlap.
 *  flat: only above and below, where the view is too narrow to give away its sides. */
export function edge(a: Area, to: Pt[], size: { w: number; h: number }[], flat = false): Chip[] {
  const cx = (a.l + a.r) / 2, cy = (a.t + a.b) / 2;
  const sides: { i: number; at: number }[][] = [[], [], [], []];
  const out = to.map((p, i): Chip => {
    const dx = p.x - cx || 1e-6, dy = p.y - cy || 1e-6, { w, h } = size[i];
    const hw = Math.max(1, (a.r - a.l - w) / 2), hh = Math.max(1, (a.b - a.t - h) / 2);
    const level = flat || hw / Math.abs(dx) > hh / Math.abs(dy), k = level ? hh / Math.abs(dy) : hw / Math.abs(dx);
    const x = Math.max(cx - hw, Math.min(cx + hw, cx + dx * k)), y = cy + dy * k;
    sides[level ? (dy < 0 ? 0 : 1) : dx < 0 ? 2 : 3].push({ i, at: level ? x : y });
    return { x, y, w, h, dir: Math.atan2(dy, dx) };
  });
  sides.forEach((s, n) => {
    const level = n < 2, len = (i: number) => (level ? out[i].w : out[i].h) + 5;
    s.sort((p, q) => p.at - q.at || p.i - q.i);
    // the corners belong to the chips above and below
    const lo = level ? a.l : a.t + 34, hi = level ? a.r : a.b - 34;
    let end = lo;
    for (const c of s) { c.at = Math.max(c.at, end + len(c.i) / 2); end = c.at + len(c.i) / 2; }
    let start = hi;
    for (let j = s.length - 1; j >= 0; j--) { const c = s[j]; c.at = Math.min(c.at, start - len(c.i) / 2); start = c.at - len(c.i) / 2; }
    for (const c of s) if (level) out[c.i].x = c.at; else out[c.i].y = c.at;
  });
  return out;
}
