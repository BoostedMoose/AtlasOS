// How boxes share the room of their parent. Two ways: `shelves` fills a region with justified rows of a few kinds of
// boxes (a machine, a region of projects), `Cells` keeps the entries of a folder in the cells of a grid and remembers
// who has which cell, so that one more file moves nobody. Pure: numbers and names only.
import type { Rect } from './types.ts';

export interface Shelf {
  n: number;
  /** width over height a box of this kind should have */
  aspect: number;
  /** size of one box compared with those of the other shelves */
  area: number;
  /** share of its row each box takes; default: all the same */
  weights?: number[];
  /** keeps its shape; what is left over goes to the others */
  stiff?: boolean;
  /** how many stand side by side when the height is free */
  cols?: number;
}

/** n boxes in r rows, as even as it goes, the fuller rows last */
function rowsOf(n: number, r: number): number[] {
  const each = Math.floor(n / r), more = n % r;
  return Array.from({ length: r }, (_, i) => each + (i >= r - more ? 1 : 0));
}

const row = (s: Shelf, r: number, W: number) => (W * r) / s.n / s.aspect;

/** rows and row height of every shelf; H null: as high as the boxes like it */
function plan(list: Shelf[], W: number, H: number | null, gap: number): { r: number; h: number }[] {
  if (H === null) return list.map((s) => { const r = Math.ceil(s.n / Math.max(1, s.cols ?? 2)); return { r, h: row(s, r, W) }; });
  let best: { r: number; h: number }[] = [], least = Infinity;
  const most = list.length > 2 ? 5 : 8;
  const rs = list.map(() => 1);
  for (;;) {
    let stiff = 0, soft = 0, gaps = -gap;
    list.forEach((s, i) => { const h = rs[i] * row(s, rs[i], W); if (s.stiff) stiff += h; else soft += h; gaps += rs[i] * gap; });
    // without anything that gives way, everything does
    const free = H - gaps, all = soft === 0, k = all ? free / stiff : (free - stiff) / soft;
    if (k > 0) {
      const bent = Math.abs(Math.log(k));
      let cost = bent * 1.4 + bent * bent * 1.2;
      const hs = list.map((s, i) => row(s, rs[i], W) * (all || !s.stiff ? k : 1));
      const size = (i: number) => ((W * rs[i]) / list[i].n) * hs[i] / list[i].area;
      for (let i = 1; i < list.length; i++) { const off = Math.log(size(i) / size(0)); cost += off > 0 ? off * 1.6 : -off * 0.45; }
      // rows of different length are livelier than calm
      list.forEach((s, i) => { if (s.n % rs[i]) cost += 0.12; });
      if (cost < least) { least = cost; best = hs.map((h, i) => ({ r: rs[i], h })); }
    }
    let i = 0;
    while (i < rs.length && ++rs[i] > Math.min(most, list[i].n)) rs[i++] = 1;
    if (i >= rs.length) break;
  }
  if (!best.length) { const rows = list.length; best = list.map(() => ({ r: 1, h: Math.max(H * 0.5, H - gap * (rows - 1)) / rows })); }
  return best;
}

/** the height shelves take in a column of width W */
export function shelvesHeight(list: Shelf[], W: number, gap: number): number {
  const on = list.filter((s) => s.n);
  return plan(on, W, null, gap).reduce((sum, p) => sum + p.r * (p.h + gap), -gap);
}

/** The places of all boxes, shelf by shelf. H null: the height is free. */
export function shelves(list: Shelf[], x: number, y: number, W: number, H: number | null, gap: number): Rect[][] {
  const on = list.filter((s) => s.n);
  const plans = plan(on, W, H, gap);
  let at = y;
  const done = on.map((s, i) => {
    const { r, h } = plans[i], out: Rect[] = [];
    let k = 0;
    for (const n of rowsOf(s.n, r)) {
      const w = s.weights?.slice(k, k + n), sum = w ? w.reduce((a, b) => a + b, 0) : n, room = W - gap * (n - 1);
      let left = x;
      for (let j = 0; j < n; j++) {
        const width = (room * (w ? w[j] : 1)) / sum;
        out.push({ x: left, y: at, w: width, h });
        left += width + gap;
      }
      k += n;
      at += h + gap;
    }
    return out;
  });
  let i = 0;
  return list.map((s) => (s.n ? done[i++] : []));
}

/** what is remembered of a folder's grid; plain data, so that it can be kept in the browser */
export interface Cells {
  /** columns and rows */
  c: number;
  r: number;
  /** cell by cell: a folder's name, or the names of up to four files; '' and []: free */
  s: (string | string[])[];
}

/** a folder's cell holds this many files, where there are folders and files */
const PACK = 4;

/** how much wider than the others the boxes of the last row may be */
const SPREAD = 1.8;

const targetOf = (cells: number, tall: boolean) => (tall ? Math.min(2.2, 1.15 * (1 + cells / 36)) : 1.4);

function cost(n: number, c: number, r: number, aspect: number, tall: boolean) {
  const a = (aspect * r) / c, last = n - c * (r - 1), empty = c - last;
  // what the last row cannot fill by spreading out stays empty
  return Math.abs(Math.log(a / targetOf(n, tall))) + (0.3 * empty + 2 * Math.max(0, c - last * SPREAD)) / (c * r);
}
function shape(n: number, aspect: number, tall: boolean): { c: number; r: number; cost: number } {
  let best = { c: 1, r: Math.max(1, n), cost: Infinity };
  for (let c = 1; c <= Math.min(n, 14); c++) {
    const r = Math.ceil(n / c), k = cost(n, c, r, aspect, tall);
    if (k < best.cost) best = { c, r, cost: k };
  }
  return best;
}

export interface Names { folders: string[]; files: string[] }

/** the names a grid was last asked for: mostly nothing has changed */
const asked = new WeakMap<Cells, Names>();
const alike = (a: string[], b: string[]) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };

/** The grid of a folder: as remembered, with newcomers in free cells; made anew only when that no longer fits. `sorted`
 *  is asked for the names in reading order when it is made anew. */
export function cellsFor(was: Cells | undefined, now: Names, aspect: number, tall: boolean, sorted: () => Names): Cells {
  const before = was && asked.get(was);
  if (before && alike(before.folders, now.folders) && alike(before.files, now.files)) return was;
  const g = arrange(was, now, aspect, tall, sorted);
  asked.set(g, now);
  return g;
}

function arrange(was: Cells | undefined, now: Names, aspect: number, tall: boolean, sorted: () => Names): Cells {
  const n = now.folders.length + now.files.length;
  const packed = now.folders.length > 0;
  if (was) {
    const wants = new Set<string>(now.folders), files = new Set<string>(now.files);
    let had = 0, gone = 0;
    const s = was.s.map((cell) => {
      if (typeof cell === 'string') {
        if (!cell) return cell;
        had++;
        if (wants.delete(cell)) return cell;
        gone++;
        return '';
      }
      const left = cell.filter((f) => { had++; return files.delete(f) || (gone++, false); });
      return left.length === cell.length ? cell : left;
    });
    const fresh = wants.size + files.size;
    if (!fresh && !gone) return was;
    if (fresh + gone <= Math.max(3, had * 0.25)) {
      const free = (c: string | string[]) => c.length === 0;
      for (const f of files) {
        const pack = packed ? s.findIndex((c) => Array.isArray(c) && c.length && c.length < PACK) : -1;
        if (pack >= 0) { s[pack] = [...(s[pack] as string[]), f]; continue; }
        const hole = s.findIndex(free);
        if (hole >= 0) s[hole] = [f]; else s.push([f]);
      }
      for (const f of wants) { const hole = s.findIndex(free); if (hole >= 0) s[hole] = f; else s.push(f); }
      while (s.length && free(s[s.length - 1])) s.pop();
      const c = Math.max(1, Math.min(was.c, s.length)), r = Math.max(1, Math.ceil(s.length / c)), holes = s.filter(free).length;
      if (holes <= s.length * 0.3 && cost(s.length, c, r, aspect, tall) < shape(s.length, aspect, tall).cost + 0.55) return { c, r, s };
    }
  }
  if (!n) return { c: 1, r: 1, s: [] };
  const names = sorted(), s: (string | string[])[] = [...names.folders];
  if (packed) for (let i = 0; i < names.files.length; i += PACK) s.push(names.files.slice(i, i + PACK));
  else for (const f of names.files) s.push([f]);
  const { c, r } = shape(s.length, aspect, tall);
  return { c, r, s };
}

/** the rects of a grid's entries by name; boxes that would be too long or too high for their kind leave room free */
export function cellRects(g: Cells, x: number, y: number, W: number, H: number, gap: number, put: (name: string, r: Rect, file: boolean) => void) {
  const h = (H - gap * (g.r - 1)) / g.r;
  for (let i = 0; i < g.s.length; i++) {
    const cell = g.s[i];
    if (!cell.length) continue;
    const at = Math.floor(i / g.c), n = Math.min(g.c, g.s.length - at * g.c);
    // the last row spreads out as far as that looks well
    const even = (W - gap * (g.c - 1)) / g.c, w = Math.min((W - gap * (n - 1)) / n, even * SPREAD);
    const X = x + (i - at * g.c) * (w + gap), Y = y + at * (h + gap);
    if (typeof cell === 'string') { put(cell, { x: X, y: Y, w: Math.min(w, h * 3.2), h: Math.min(h, w * 1.9) }, false); continue; }
    const wide = w / h > 1.1, k = cell.length, cols = k === 1 ? 1 : k === 2 ? (wide ? 2 : 1) : 2, rows = Math.ceil(k / cols);
    const g2 = gap * 0.7, fw = (w - g2 * (cols - 1)) / cols, fh = (h - g2 * (rows - 1)) / rows;
    // a file is a page: it stays in the shape of one
    const pw = Math.min(fw, fh * 2.6), ph = Math.min(fh, fw * 1.5);
    for (let j = 0; j < k; j++) put(cell[j], { x: X + (j % cols) * (pw + g2), y: Y + Math.floor(j / cols) * (ph + g2), w: pw, h: ph }, true);
  }
}
