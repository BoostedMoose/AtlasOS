// How the camera gets from one view to another, and which view shows a box well. Pure maths, tested without a page.
import { clamp } from './theme.ts';
import type { Rect } from './types.ts';
import { View, type Cam } from './view.ts';

/** how strongly a long way leads up and over instead of straight across */
const RHO = 1.2;

export interface Path { /** length of the way, about 1 for a zoom by e */ len: number; at(t: number): { x: number; y: number; zoom: number } }

/**
 * The way between two views that feels shortest: out, across and in again, in one curve (van Wijk and Nuij, "Smooth and
 * efficient zooming and panning"). span: size of the view in px, so that zoom becomes a width of ground.
 */
export function path(from: Cam, b: { x: number; y: number; zoom: number }, span: number): Path {
  // a copy: the camera moves on while the path is flown
  const a = { ...from }, w0 = span / a.zoom, w1 = span / b.zoom, dx = b.x - a.x, dy = b.y - a.y, u1 = Math.hypot(dx, dy);
  if (u1 < Math.min(w0, w1) * 1e-3) {
    const l = Math.log(w1 / w0);
    return { len: Math.abs(l) / RHO, at: (t) => ({ x: a.x + dx * t, y: a.y + dy * t, zoom: a.zoom * Math.exp(-l * t) }) };
  }
  const r2 = RHO * RHO, r4 = r2 * r2;
  const b0 = (w1 * w1 - w0 * w0 + r4 * u1 * u1) / (2 * w0 * r2 * u1), b1 = (w1 * w1 - w0 * w0 - r4 * u1 * u1) / (2 * w1 * r2 * u1);
  // -asinh(b) keeps its digits where log(sqrt(b² + 1) - b) runs out of them
  const r0 = -Math.asinh(b0), r1 = -Math.asinh(b1), S = (r1 - r0) / RHO;
  if (!Number.isFinite(S)) return { len: 1, at: (t) => ({ x: a.x + dx * t, y: a.y + dy * t, zoom: a.zoom * Math.pow(b.zoom / a.zoom, t) }) };
  const c0 = Math.cosh(r0), s0 = Math.sinh(r0);
  return {
    len: Math.abs(S),
    at(t) {
      if (t >= 1) return { x: b.x, y: b.y, zoom: b.zoom };
      const s = t * S, k = clamp((w0 * (c0 * Math.tanh(RHO * s + r0) - s0)) / (r2 * u1), 0, 1);
      return { x: a.x + dx * k, y: a.y + dy * k, zoom: span / ((w0 * c0) / Math.cosh(RHO * s + r0)) };
    },
  };
}

/** seconds a way takes: short ones are quick, long ones do not drag on */
export const lasts = (len: number) => clamp(0.3 + len * 0.19, 0.32, 1.25);

/** time to share of the way. moving: the camera is under way already and does not start from rest */
export const pace = (t: number, moving: boolean) => (moving ? 1 - (1 - t) ** 3 : 1 - (1 - t ** 1.6) ** 3);

export interface Frame { l: number; t: number; r: number; b: number }
export interface FitOpts {
  /** the canvas */
  w: number; h: number;
  /** px to keep free inside the area */
  pad: number;
  tiltOf: (zoom: number) => number;
  /** no closer than this */
  maxZoom?: number;
  /** true: fill the width and begin at the top, for a box much taller than the area */
  column?: boolean;
}

const probe = new View();
/** the camera that shows a box within the area, with the tilt it will have there */
export function fitCam(r: Rect, area: Frame, o: FitOpts): Cam {
  const cx = (area.l + area.r) / 2, cy = (area.t + area.b) / 2;
  const aw = Math.max(40, area.r - area.l - 2 * o.pad), ah = Math.max(40, area.b - area.t - 2 * o.pad);
  const w = Math.max(1e-9, r.w), h = Math.max(1e-9, r.h);
  const cam: Cam = { x: r.x + w / 2, y: r.y + h / 2, zoom: o.column ? aw / w : Math.min(aw / w, ah / h), tilt: 0 };
  for (let i = 0; i < 12; i++) {
    cam.tilt = o.tiltOf(cam.zoom);
    probe.set(cam, o.w, o.h, cx, cy);
    if (o.column) {
      // only what the area shows counts for the width: the rest of the column lies above or below it
      const top = probe.ground(cx, area.t + o.pad);
      cam.y += r.y - top.y;
      probe.set(cam, o.w, o.h, cx, cy);
      const y1 = Math.min(r.y + h, probe.ground(cx, area.b).y);
      const s = Math.max(probe.at(r.x, r.y).s, probe.at(r.x, y1).s);
      cam.zoom *= aw / Math.max(1e-6, s * w);
      continue;
    }
    const tl = probe.at(r.x, r.y), tr = probe.at(r.x + w, r.y), bl = probe.at(r.x, r.y + h), br = probe.at(r.x + w, r.y + h);
    const k = Math.min(aw / Math.max(1e-6, Math.max(tr.x, br.x) - Math.min(tl.x, bl.x)), ah / Math.max(1e-6, bl.y - tl.y));
    cam.y += ((tl.y + bl.y) / 2 - cy) / (cam.zoom * Math.cos(cam.tilt));
    cam.zoom *= k;
    if (o.maxZoom && cam.zoom > o.maxZoom) cam.zoom = o.maxZoom;
  }
  cam.tilt = o.tiltOf(cam.zoom);
  return cam;
}

/** the box around some boxes */
export function around(l: Rect[]): Rect {
  const x = Math.min(...l.map((r) => r.x)), y = Math.min(...l.map((r) => r.y));
  return { x, y, w: Math.max(...l.map((r) => r.x + r.w)) - x, h: Math.max(...l.map((r) => r.y + r.h)) - y };
}

/** a box lies within the area as this camera sees it, all of it */
export function shows(c: Cam, r: Rect, area: Frame, o: { w: number; h: number }): boolean {
  probe.set(c, o.w, o.h, (area.l + area.r) / 2, (area.t + area.b) / 2);
  const tl = probe.at(r.x, r.y), tr = probe.at(r.x + r.w, r.y), bl = probe.at(r.x, r.y + r.h), br = probe.at(r.x + r.w, r.y + r.h);
  return Math.min(tl.x, bl.x) >= area.l - 1 && Math.max(tr.x, br.x) <= area.r + 1 && tl.y >= area.t - 1 && bl.y <= area.b + 1;
}

/** a point of the screen lies in the area */
export const within = (p: { x: number; y: number }, area: Frame) => p.x >= area.l && p.x <= area.r && p.y >= area.t && p.y <= area.b;

/**
 * The camera that shows the place of an agent together with those of its subagents. own: how the agent alone is framed; it
 * stays that way as long as this shows all of them. The place of the agent keeps `least` px along its longer side: the
 * subagents that would make it smaller are left out, the furthest first. box: what is framed; null: the agent alone.
 */
export function fitGroup(own: Cam, main: Rect, others: Rect[], area: Frame, o: FitOpts & { least: number }): { cam: Cam; box: Rect | null } {
  const alone = { cam: own, box: null }, out = others.filter((r) => !shows(own, r, area, o));
  if (!out.length) return alone;
  const floor = Math.min(own.zoom, o.least / Math.max(1e-9, main.w, main.h));
  const far = (r: Rect) => { const u = around([main, r]); return Math.max(u.w, u.h); };
  let best: { cam: Cam; box: Rect } | null = null, box = around([main, ...others.filter((r) => !out.includes(r))]);
  for (const r of out.sort((a, b) => far(a) - far(b))) {
    const next = around([box, r]), cam = fitCam(next, area, { ...o, column: false });
    if (cam.zoom >= floor) { box = next; best = { cam, box }; }
  }
  return best ?? alone;
}

/** how much two views differ, in px */
export const apart = (a: Cam, b: Cam) => Math.hypot(a.x - b.x, a.y - b.y) * a.zoom + Math.abs(Math.log(a.zoom / b.zoom)) * 400;

/** The camera may stay where it is: it shows the box that is to be framed, and hardly further away than it has to be.
 *  Subagents go from place to place all the time, and the map must not breathe with every step. */
export const keeps = (now: Cam, goal: { cam: Cam; box: Rect | null }, area: Frame, o: { w: number; h: number }): boolean =>
  goal.box ? goal.cam.zoom < now.zoom * 1.35 && shows(now, goal.box, area, o) : apart(goal.cam, now) < 1.5;

/** where a value may go: free up to the limits, then harder and harder, never further than `room` beyond them */
export function rubber(v: number, lo: number, hi: number, room: number): number {
  if (v < lo) return lo - room * (1 - 1 / (1 + (lo - v) / room));
  if (v > hi) return hi + room * (1 - 1 / (1 + (v - hi) / room));
  return v;
}
