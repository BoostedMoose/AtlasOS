// Subagents that have nothing to do at a place of their own circle their agent: who does, and where on the ring.
// Angles in radians, lengths in CSS px, offsets from the agent.
import type { Mate } from './agents-model.ts';

const TAU = Math.PI * 2;
/** How long a subagent stays at a file after it touched it, ms; and when it has gone on to something without a place (a
 *  command, the web). Long enough to fly there and to see what it did. */
export const STAY = 6000, WENT = 3000;
/** one turn around the agent, s */
export const TURN = 16;
/** what the light that runs around a token adds to its radius */
const LIGHT = 4;

type Doing = Pick<Mate, 'mode' | 'file' | 'fileAt' | 'act'>;
const stay = (m: Doing) => (m.act.ts > m.fileAt ? WENT : STAY);

/** The file or folder a subagent stands at; null: nowhere, it circles its agent. age: since it touched it, ms. One that
 *  waits or has ended stays where it was. */
export const placeAt = (m: Doing, age: number): string | null => (m.mode !== 'working' || age < stay(m) ? m.file : null);
/** ms until it leaves its file, if nothing happens; null: it does not */
export const leaves = (m: Doing, age: number): number | null => (m.mode === 'working' && m.file !== null && age < stay(m) ? stay(m) - age : null);

const began = (m: Mate) => (typeof m.thing.attrs.startedAt === 'number' ? m.thing.attrs.startedAt : 0);
/** the order on the ring: the oldest first, whatever they do. Who is there keeps its neighbours. */
export const elder = (a: Mate, b: Mate) => began(a) - began(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** a circle around the agent with n places */
export interface Ring { rad: number; n: number }
/** The rings for n subagents of radius r around an agent of radius R: a second one when the first is full. No more than
 *  two; if they are not enough, the last place counts the rest. */
export function ringsOf(n: number, r: number, R: number): Ring[] {
  const out: Ring[] = [];
  let rad = R + r + LIGHT * 2 + 3;
  for (let left = n; left > 0 && out.length < 2; rad += r * 2 + LIGHT * 2 + 1) {
    const most = Math.floor(Math.PI / Math.asin((r + LIGHT + 0.5) / rad));
    out.push({ rad, n: Math.min(left, most) });
    left -= most;
  }
  return out;
}
/** how far the rings reach from the middle of the agent, tokens and all; 0: there are none */
export const rimOf = (rings: Ring[], r: number) => (rings.length ? rings[rings.length - 1].rad + r + LIGHT : 0);

/** place i of n; the first one is at the top, if the ring is not turned */
export const angleOf = (i: number, n: number, turned = 0) => turned - TAU / 4 + (i / n) * TAU;
/** the short way from one angle to another */
export const turnTo = (from: number, to: number) => { const d = (to - from) % TAU; return d > Math.PI ? d - TAU : d < -Math.PI ? d + TAU : d; };
/** When somebody comes or goes, the places are given out anew: how far the ring is to be turned for those who are there to
 *  have the shortest way. at: where they are, and at which place of n they belong. */
export function settled(at: { ang: number; i: number }[], n: number): number {
  let x = 0, y = 0;
  for (const a of at) { const d = a.ang - angleOf(a.i, n); x += Math.cos(d); y += Math.sin(d); }
  return Math.hypot(x, y) < 1e-6 ? 0 : Math.atan2(y, x);
}
