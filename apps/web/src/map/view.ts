// The camera: a point of the ground, a scale and a tilt, projected with a mild perspective. There is no turning, so
// lines from left to right stay level and text can stand on them. Pure maths, no canvas state of its own.
import type { Pt, Rect } from './types.ts';

/** distance of the eye from the screen, px; the larger, the flatter the perspective */
const EYE = 1500;
/** nothing comes nearer to the eye than this share of the distance */
const NEAR = 0.12;
export const MAX_TILT = 0.62;

export interface Cam { x: number; y: number; /** px per world unit at the middle of the view */ zoom: number; /** 0: from straight above */ tilt: number }
export interface Q { x: number; y: number; /** px per world unit there */ s: number }
/** a box on the screen; its top and bottom edges are level */
export interface Quad { x0: number; x1: number; y0: number; x2: number; x3: number; y1: number }

export class View {
  cam: Cam = { x: 0, y: 0, zoom: 1, tilt: 0 };
  /** size of the canvas and the point of the screen the camera looks at, CSS px */
  w = 1;
  h = 1;
  cx = 0;
  cy = 0;
  /** the part of the ground that is on the screen, with a margin */
  bounds: Rect = { x: 0, y: 0, w: 0, h: 0 };
  private c = 1;
  private s = 0;

  set(cam: Cam, w: number, h: number, cx: number, cy: number) {
    this.cam = cam; this.w = w; this.h = h; this.cx = cx; this.cy = cy;
    this.c = Math.cos(cam.tilt);
    this.s = Math.sin(cam.tilt);
    const m = 80;
    const tl = this.ground(-m, -m), tr = this.ground(w + m, -m), bl = this.ground(-m, h + m), br = this.ground(w + m, h + m);
    const x0 = Math.min(tl.x, bl.x), x1 = Math.max(tr.x, br.x);
    this.bounds = { x: x0, y: tl.y, w: x1 - x0, h: bl.y - tl.y };
  }

  /** a point of the world on the screen; up: height above the ground, world units */
  at(x: number, y: number, up = 0): Q {
    const z = this.cam.zoom, dx = (x - this.cam.x) * z, dy = (y - this.cam.y) * z, dh = up * z;
    const k = EYE / Math.max(EYE * NEAR, EYE - dy * this.s - dh * this.c);
    return { x: this.cx + dx * k, y: this.cy + (dy * this.c - dh * this.s) * k, s: z * k };
  }

  /** the point of the ground under a point of the screen */
  ground(sx: number, sy: number): Pt {
    const Y = sy - this.cy, z = this.cam.zoom;
    const dy = (Y * EYE) / Math.max(1, this.c * EYE + Y * this.s);
    const k = EYE / Math.max(EYE * NEAR, EYE - dy * this.s);
    return { x: this.cam.x + (sx - this.cx) / k / z, y: this.cam.y + dy / z };
  }

  sees(r: Rect): boolean {
    const b = this.bounds;
    return r.x < b.x + b.w && r.x + r.w > b.x && r.y < b.y + b.h && r.y + r.h > b.y;
  }

  /** a box on the screen, cut off where it leaves the view (so that huge boxes stay exact); null: not in view */
  quad(r: Rect, up = 0): Quad | null {
    if (!this.sees(r)) return null;
    const b = this.bounds;
    const x0 = Math.max(r.x, b.x - b.w * 0.2), x1 = Math.min(r.x + r.w, b.x + b.w * 1.2);
    const y0 = Math.max(r.y, b.y - b.h * 0.1), y1 = Math.min(r.y + r.h, b.y + b.h * 1.1);
    const a = this.at(x0, y0, up), c = this.at(x1, y0, up), d = this.at(x1, y1, up), e = this.at(x0, y1, up);
    return { x0: a.x, x1: c.x, y0: a.y, x2: d.x, x3: e.x, y1: d.y };
  }

  /** begin a path around a box with round corners (radius in px) */
  trace(ctx: CanvasRenderingContext2D, q: Quad, radius: number) {
    const r = Math.max(0, Math.min(radius, (q.x1 - q.x0) / 2, (q.y1 - q.y0) / 2));
    ctx.beginPath();
    ctx.moveTo((q.x0 + q.x1) / 2, q.y0);
    ctx.arcTo(q.x1, q.y0, q.x2, q.y1, r);
    ctx.arcTo(q.x2, q.y1, q.x3, q.y1, r);
    ctx.arcTo(q.x3, q.y1, q.x0, q.y0, r);
    ctx.arcTo(q.x0, q.y0, q.x1, q.y0, r);
    ctx.closePath();
  }

  /** move the camera so that the point `p` of the ground lies under (sx, sy) again, after zoom or tilt changed */
  pin(p: Pt, sx: number, sy: number) {
    const now = this.ground(sx, sy);
    this.cam.x += p.x - now.x;
    this.cam.y += p.y - now.y;
    this.set(this.cam, this.w, this.h, this.cx, this.cy);
  }
}

export const inQuad = (q: Quad, x: number, y: number): boolean => {
  if (y < q.y0 || y > q.y1) return false;
  const k = (y - q.y0) / Math.max(1e-6, q.y1 - q.y0);
  return x >= q.x0 + (q.x3 - q.x0) * k && x <= q.x1 + (q.x2 - q.x1) * k;
};
