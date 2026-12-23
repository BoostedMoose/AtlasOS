// Where the phone's sheet stops and how it gives way, without any interface around it (Sheet.tsx).
export type Snap = 'closed' | 'peek' | 'half' | 'full';
/** a stop and how much of the sheet is to be seen there, px; lowest first, beginning with closed: 0 */
export type Stops = [Snap, number][];

/** px that the sheet can be pulled past its last stop at most */
const GIVE = 90;
/** a throw goes on for this long, s */
const THROW = 0.18;
/** faster than this the sheet leaves for the next stop, however short the way was, px/s */
const FLICK = 450;

/** Past the last stop the sheet follows the finger less and less. */
export function rubber(v: number, max: number): number {
  if (v <= max) return Math.max(0, v);
  const over = (v - max) * 0.55;
  return max + over / (1 + over / GIVE);
}

/** The stop a sheet let go of at `v` comes to rest at; `vel`: px/s, positive upwards. */
export function land(v: number, vel: number, stops: Stops): Snap {
  if (Math.abs(vel) > FLICK) {
    const on = vel > 0 ? stops.find(([, at]) => at > v + 1) : stops.findLast(([, at]) => at < v - 1);
    if (!on) return stops[vel > 0 ? stops.length - 1 : 0][0];
    const thrown = v + vel * THROW;
    // a hard throw passes the next stop when it reaches nearer to the one behind it
    const ahead = stops.filter(([, at]) => (vel > 0 ? at >= on[1] : at <= on[1]));
    return nearest(thrown, ahead);
  }
  return nearest(v, stops);
}

function nearest(v: number, stops: Stops): Snap {
  let best = stops[0];
  for (const s of stops) if (Math.abs(s[1] - v) < Math.abs(best[1] - v)) best = s;
  return best[0];
}

/** Speed of the finger over the last moment, px/s, positive upwards. A finger that rested before it let go throws nothing. */
export class Speed {
  private at: [number, number][] = [];
  add(y: number, t: number) {
    this.at.push([y, t]);
    while (this.at.length > 2 && t - this.at[0][1] > 90) this.at.shift();
  }
  clear() { this.at = []; }
  get(now: number): number {
    const a = this.at[0], b = this.at.at(-1);
    if (!a || !b || b[1] <= a[1] || now - b[1] > 60) return 0;
    return ((a[0] - b[0]) / (b[1] - a[1])) * 1000;
  }
}

/**
 * While the sheet moves its content keeps its full height and is only shifted; this is the scroll position it would
 * have if it were cut to what is to be seen. glued: at the end, and to stay there.
 */
export function scrollAt(o: { top: number; content: number; client: number; cut: number; glued: boolean }): number {
  const max = Math.max(0, o.content - (o.client - o.cut));
  return o.glued ? max : Math.min(o.top, max);
}
