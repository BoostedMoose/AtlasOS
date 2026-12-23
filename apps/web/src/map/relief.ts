// The heights of the map. Every box is a slab that stands on the one around it; what the owner goes into rises out of its
// surroundings, and the camera keeps to its surface, so that everything else sinks away below. All of it follows from
// where the camera is, never from time: zooming out plays the same way backwards. Pure maths, tested without a page.
import { bytesOf, clamp, lerp, smooth } from './theme.ts';
import type { Node, NodeKind, Rect } from './types.ts';

/** how far a box rises when it is gone into, as a share of its shorter side */
const RISE = 0.3;
/** share of the view from which on a box begins to rise, and at which it is all the way up */
const LOW = 0.4, HIGH = 0.8;
/** this far beside a box, as a share of its size, it has gone down again */
const ASIDE = 0.35;

/** kinds that rise; the large ones around them are the ground they rise from */
const RISES = new Set<NodeKind>(['place', 'project', 'area', 'folder', 'file']);
const FLAT = new Set<NodeKind>(['world', 'dock', 'app', 'more']);

export interface Area { l: number; t: number; r: number; b: number }

const side = (n: Node) => Math.min(n.live.w, n.live.h);

/** 1 just now, half after a day: which parts are alive, over days */
export const livelyOf = (last: number, now: number) => (last > 0 ? 1 / (1 + Math.max(0, now - last) / 8e7) : 0);

/** How thick a slab is, world units: folders by how recently something happened in them, files by their size. An open one
 *  is a plate for its contents. */
export function thickness(n: Node, now: number): number {
  let shut: number, plate = 0.02;
  switch (n.kind) {
    case 'world': case 'dock': case 'more': return 0;
    case 'machine': return side(n) * 0.012;
    case 'pin': shut = plate = 0.012; break;
    case 'drive': shut = 0.07; break;
    case 'app': shut = 0.16; break;
    case 'file': shut = 0.07 + 0.13 * clamp((Math.log10(Math.max(10, (n.thing && bytesOf(n.thing)) || 10)) - 2) / 4, 0, 1); break;
    default: shut = 0.11 + 0.2 * livelyOf(n.last, now);
  }
  return side(n) * lerp(shut, plate, smooth(n.open));
}

/** how much of the view a box takes, as a weight: 0 one of many, 1 the one that is looked at */
export const fills = (r: Rect, zoom: number, a: Area): number =>
  smooth(clamp((Math.max((r.w * zoom) / Math.max(1, a.r - a.l), (r.h * zoom) / Math.max(1, a.b - a.t)) - LOW) / (HIGH - LOW), 0, 1));

/** the same, fading out where the middle of the view has left the box */
function weight(r: Rect, x: number, y: number, zoom: number, a: Area): number {
  const dx = Math.max(r.x - x, x - r.x - r.w, 0) / r.w, dy = Math.max(r.y - y, y - r.y - r.h, 0) / r.h, off = Math.max(dx, dy) / ASIDE;
  return off >= 1 ? 0 : fills(r, zoom, a) * (1 - smooth(off));
}

/** below this weight a box has hardly risen: nobody notices that it is not in the middle */
const SEEN = 0.1;
/** How far the middle of the view has to get so that every box that rises at this zoom can be the one in the middle: the
 *  frame around their own middles. Nothing rises: the frame is inside out, and widens no limit. */
export function reach(root: Node, zoom: number, a: Area): { x0: number; y0: number; x1: number; y1: number } {
  const out = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  const walk = (n: Node) => {
    for (const c of n.kids) {
      // what lies in a box is smaller than the box
      if (FLAT.has(c.kind) && c.kind !== 'dock' || fills(c.live, zoom, a) < SEEN) continue;
      if (RISES.has(c.kind)) {
        const x = c.live.x + c.live.w / 2, y = c.live.y + c.live.h / 2;
        out.x0 = Math.min(out.x0, x); out.x1 = Math.max(out.x1, x); out.y0 = Math.min(out.y0, y); out.y1 = Math.max(out.y1, y);
      }
      walk(c);
    }
  };
  walk(root);
  return out;
}

/** how far a box has risen from the one around it, world units */
export const rise = (n: Node): number => n.lift * RISE * side(n);

export class Relief {
  /** height of the surface the camera keeps to, above the ground */
  plane = 0;
  /** 0..1: how much a file is looked at; it is read from above */
  page = 0;
  private up: Node[] = [];
  private now = 0;

  /** for a camera above the point (x, y): which boxes have risen, and how high the surface below it lies */
  set(root: Node, x: number, y: number, zoom: number, area: Area, now: number) {
    for (const n of this.up) n.lift = 0;
    this.up.length = 0;
    this.now = now;
    this.page = 0;
    this.plane = this.walk(root, 0, 1, x, y, zoom, area);
  }

  private walk(n: Node, top: number, sure: number, x: number, y: number, zoom: number, area: Area): number {
    let most = 0;
    for (const c of n.kids) {
      if (FLAT.has(c.kind)) continue;
      const w = weight(c.live, x, y, zoom, area);
      if (w <= 0) continue;
      if (RISES.has(c.kind)) { c.lift = w; this.up.push(c); }
      if (c.kind === 'file') this.page = Math.max(this.page, w * sure);
      const own = top + rise(c) + thickness(c, this.now);
      // between two boxes the camera goes over from the one to the other
      most = Math.max(most, w * (this.walk(c, own, sure * w, x, y, zoom, area) - top));
    }
    return top + most;
  }

  /** the surface of a box, above the one the camera keeps to */
  topOf(n: Node | null): number {
    let h = -this.plane;
    for (let c = n; c; c = c.parent) h += rise(c) + thickness(c, this.now);
    return h;
  }
}
