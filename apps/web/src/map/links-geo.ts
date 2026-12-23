// Geometry of the relation lines: cubic curves, where they leave a box or a pill, and the springs their bodies hang on.
// Pure numbers in screen px; results go into objects handed in, so that a frame allocates next to nothing.
import type { Pt } from './types.ts';

/** a cubic curve as eight numbers: start, two control points, end */
export type Curve = Float64Array;
export const curve = (): Curve => new Float64Array(8);

export function pointAt(c: Curve, t: number, out: Pt): Pt {
  const u = 1 - t, a = u * u * u, b = 3 * u * u * t, d = 3 * u * t * t, e = t * t * t;
  out.x = a * c[0] + b * c[2] + d * c[4] + e * c[6];
  out.y = a * c[1] + b * c[3] + d * c[5] + e * c[7];
  return out;
}

/** direction at t, not normalised */
export function slopeAt(c: Curve, t: number, out: Pt): Pt {
  const u = 1 - t, a = u * u, b = 2 * u * t, d = t * t;
  out.x = a * (c[2] - c[0]) + b * (c[4] - c[2]) + d * (c[6] - c[4]);
  out.y = a * (c[3] - c[1]) + b * (c[5] - c[3]) + d * (c[7] - c[5]);
  return out;
}

const P: Pt = { x: 0, y: 0 }, D: Pt = { x: 0, y: 0 };

/** the piece of c between t0 and t1, itself a cubic */
export function piece(c: Curve, t0: number, t1: number, out: Curve): Curve {
  const h = (t1 - t0) / 3;
  pointAt(c, t0, P); slopeAt(c, t0, D);
  const x0 = P.x, y0 = P.y, x1 = x0 + D.x * 3 * h, y1 = y0 + D.y * 3 * h;
  pointAt(c, t1, P); slopeAt(c, t1, D);
  out[0] = x0; out[1] = y0; out[2] = x1; out[3] = y1;
  out[4] = P.x - D.x * 3 * h; out[5] = P.y - D.y * 3 * h; out[6] = P.x; out[7] = P.y;
  return out;
}

/** near enough: the mean of the chord and the control polygon */
export function lengthOf(c: Curve): number {
  const chord = Math.hypot(c[6] - c[0], c[7] - c[1]);
  return (chord + Math.hypot(c[2] - c[0], c[3] - c[1]) + Math.hypot(c[4] - c[2], c[5] - c[3]) + Math.hypot(c[6] - c[4], c[7] - c[5])) / 2;
}

/** Distance of a point from the curve, Infinity when it is further than `max`. at.x gets the parameter of the nearest point. */
export function distance(c: Curve, x: number, y: number, max: number, at?: Pt): number {
  // the curve stays inside the hull of its points
  if (x < Math.min(c[0], c[2], c[4], c[6]) - max || x > Math.max(c[0], c[2], c[4], c[6]) + max
    || y < Math.min(c[1], c[3], c[5], c[7]) - max || y > Math.max(c[1], c[3], c[5], c[7]) + max) return Infinity;
  const N = 24;
  let best = Infinity, px = c[0], py = c[1];
  for (let i = 1; i <= N; i++) {
    pointAt(c, i / N, P);
    const dx = P.x - px, dy = P.y - py, l = dx * dx + dy * dy || 1;
    const k = Math.max(0, Math.min(1, ((x - px) * dx + (y - py) * dy) / l));
    const d = Math.hypot(x - px - k * dx, y - py - k * dy);
    if (d < best) { best = d; if (at) at.x = (i - 1 + k) / N; }
    px = P.x; py = P.y;
  }
  return best <= max ? best : Infinity;
}

/** Where a ray from the middle of a box (half sizes hw, hh) towards (tx, ty) leaves it, `gap` px further out. */
export function leave(cx: number, cy: number, hw: number, hh: number, tx: number, ty: number, gap: number, out: Pt): Pt {
  const dx = tx - cx, dy = ty - cy, d = Math.hypot(dx, dy);
  if (d < 1e-6) { out.x = cx; out.y = cy; return out; }
  const k = Math.min(hw / Math.max(1e-6, Math.abs(dx)), hh / Math.max(1e-6, Math.abs(dy)));
  // never beyond the target itself
  const f = Math.min(1, k + gap / d);
  out.x = cx + dx * f; out.y = cy + dy * f;
  return out;
}

export interface Frame { l: number; t: number; r: number; b: number }

/**
 * An end that is off the screen comes to a point a little outside of it, on the straight line from the end that is in
 * view: the visible part of the curve then has a sensible shape, however far away the thing really is.
 */
export function pullIn(x: number, y: number, fromX: number, fromY: number, f: Frame, out: Pt): Pt {
  const dx = x - fromX, dy = y - fromY;
  let k = 1;
  if (x < f.l) k = Math.min(k, (f.l - fromX) / dx);
  if (x > f.r) k = Math.min(k, (f.r - fromX) / dx);
  if (y < f.t) k = Math.min(k, (f.t - fromY) / dy);
  if (y > f.b) k = Math.min(k, (f.b - fromY) / dy);
  k = Math.max(0, k);
  out.x = fromX + dx * k; out.y = fromY + dy * k;
  return out;
}

/**
 * How far and to which side a curve bows, as a share of its length: up the screen, so that all lines read as one family;
 * an upright one bows to the side `side` (1 or -1) says.
 */
export function bow(dx: number, dy: number, side: number, out: Pt): Pt {
  const d = Math.hypot(dx, dy) || 1, k = Math.min(0.17, 120 / d);
  const m = Math.abs(dx) > d * 0.12 ? Math.sign(dx) : side;
  out.x = (dy / d) * k * m; out.y = (-dx / d) * k * m;
  return out;
}

/** push so that the point p stays `r` px away from (ox, oy); added to out */
export function dodge(px: number, py: number, ox: number, oy: number, r: number, side: Pt, out: Pt) {
  const dx = px - ox, dy = py - oy, d = Math.hypot(dx, dy);
  if (d >= r) return;
  // right through the middle there is no way out: take the side the curve bows to
  const ux = d > 1 ? dx / d : side.x, uy = d > 1 ? dy / d : side.y, l = Math.hypot(ux, uy) || 1;
  const w = r - d;
  out.x += (ux / l) * w; out.y += (uy / l) * w;
}

const STIFF = 11, DAMP = 0.34;
/**
 * The body of a line: its two control points as offsets from the chord, in shares of the chord's length, so that zooming
 * leaves them alone. Softly damped: a line swings about twice before it hangs still.
 */
export class Body {
  /** x, y of the first and of the second control point */
  o = new Float64Array(4);
  v = new Float64Array(4);
  /** an end moved by (mx, my) px on the ground: the body stays where it was and is pulled after */
  drag(end: 0 | 1, mx: number, my: number, d: number) {
    const near = 0.7 / d, far = 0.3 / d, o = this.o;
    const a = end === 0 ? near : far, b = end === 0 ? far : near;
    o[0] = lim(o[0] - mx * a); o[1] = lim(o[1] - my * a);
    o[2] = lim(o[2] - mx * b); o[3] = lim(o[3] - my * b);
  }
  set(t: Float64Array) { this.o.set(t); this.v.fill(0); }
  /** pull towards t; false: hangs still */
  step(t: Float64Array, dt: number, d: number): boolean {
    const o = this.o, v = this.v;
    // under a third of a pixel nobody sees it move
    const eps = 0.3 / Math.max(1, d);
    let still = true;
    for (let i = 0; i < 4; i++) if (Math.abs(t[i] - o[i]) > eps || Math.abs(v[i]) > eps * 6) { still = false; break; }
    if (still) { this.set(t); return false; }
    for (let left = Math.min(dt, 0.1); left > 1e-6; left -= 1 / 120) {
      const h = Math.min(left, 1 / 120);
      for (let i = 0; i < 4; i++) {
        v[i] += (STIFF * STIFF * (t[i] - o[i]) - 2 * DAMP * STIFF * v[i]) * h;
        o[i] = lim(o[i] + v[i] * h);
      }
    }
    return true;
  }
}
const lim = (v: number) => (v < -0.7 ? -0.7 : v > 0.7 ? 0.7 : v);
