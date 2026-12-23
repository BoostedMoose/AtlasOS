// How the subagents of an agent stand beside it, when they have no place of their own. Offsets from the agent, CSS px.
import type { Pt } from './types.ts';

/** tree: one above the other with their names; fan: side by side above their agent; tail: in a line behind its pill;
 *  fold: not shown one by one, their agent says how many they are */
export type Kin = 'tree' | 'fan' | 'tail' | 'fold';

/** shown at one agent before the rest is counted, and when the owner looks at them */
export const FEW = 5, ALL = 12;
/** names shown over an agent in a box of overview size; and how wide that is */
export const NAMED = 3, SMALL = 380;
/** how many of n are shown one by one, when there are so many places */
export const shownOf = (n: number, places: number) => (n > places ? places - 1 : n);
export const rowOf = (r: number) => r * 2 + 6;

/** height it takes above the agent */
export const highOf = (way: Kin, n: number, r: number) => (way === 'tree' ? n * rowOf(r) + 2 : way === 'fan' ? rowOf(r) + 5 : 0);

/** how many stand side by side over the lower edge of a box */
export const slotsOf = (wide: number, r: number) => Math.min(FEW, Math.floor((wide - 8) / (r * 2 + 8)));

/** what fits above an agent into a box as wide as that; was: how they stood before, which takes a little less */
export function above(n: number, high: number, wide: number, r: number, was?: Kin): 'tree' | 'fan' | null {
  for (const way of ['tree', 'fan'] as const) {
    // names may cover the line below the name of the box, but not both
    const need = way === 'tree' ? highOf(way, wide < SMALL && n > NAMED ? NAMED + 1 : n, r) + 12 : highOf(way, n, r);
    if (high >= need + (was === way ? 0 : 6) && (way === 'tree' ? wide >= 124 : slotsOf(wide, r) >= Math.min(n, 3))) return way;
  }
  return null;
}

/** the middles of n subagents of radius r beside their agent of radius R; from: where the tail begins; side: of the
 *  pill; down: the tree grows downwards */
export function beside(way: Kin, n: number, r: number, R: number, from = 0, side: 1 | -1 = 1, down = false): Pt[] {
  return Array.from({ length: n }, (_, i): Pt => {
    if (way === 'tree') return { x: R * 0.7 + r, y: (R + 6 + (i + 0.5) * rowOf(r)) * (down ? 1 : -1) };
    if (way === 'fan') return { x: r * 0.8 + i * (r * 2 + 8), y: -(R + 11 + r) };
    if (way === 'tail') return { x: side * (from + 12 + r + i * (r * 2 + 8)), y: 0 };
    return { x: 0, y: 0 };
  });
}
export const tailW = (n: number, r: number) => 12 + n * (r * 2 + 8);

/** the point of a thread that hangs between two tokens at k (0..1) */
export function along(ax: number, ay: number, bx: number, by: number, near: boolean, k: number, out: Pt): Pt {
  const [cx, cy] = bend(ax, ay, bx, by, near), i = 1 - k;
  out.x = i * i * ax + 2 * i * k * cx + k * k * bx;
  out.y = i * i * ay + 2 * i * k * cy + k * k * by;
  return out;
}
/** its control point: a branch beside the agent, a slight arc across the map */
export function bend(ax: number, ay: number, bx: number, by: number, near: boolean): [number, number] {
  return near ? [ax + (bx - ax) * 0.08, by] : [(ax + bx) / 2, (ay + by) / 2 - Math.min(90, Math.hypot(bx - ax, by - ay) * 0.16)];
}
