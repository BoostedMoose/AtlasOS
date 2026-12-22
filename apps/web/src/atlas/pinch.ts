// Two fingers on the map. The camera follows them all the way; what is decided here is only when the way has led into
// the next level or out of this one. Distances are the camera's (smaller is closer). Pure, so that it can be tested
// without a page.
import { clamp } from './util.ts';

/** turning round must lead this much further before the level changes back: no flicker between two levels */
const TURN = 1.25;
/** an element of the level a little beside the fingers still counts as the one they mean, px */
export const PINCH_NEAR = 90;

/**
 * Closer than this leads into the element under the fingers. here: the distance the level is shown from, child: the
 * one the element would be, farthest: the farthest the camera was since the level or the gesture began.
 */
export const enterAt = (here: number, child: number, farthest: number) =>
  Math.min(clamp(Math.sqrt(here * child), here * 0.6, here * 0.8), farthest / TURN);

/** Farther than this leads out of the level; nearest: the nearest the camera was since the level or the gesture began. */
export const leaveAt = (here: number, nearest: number) => Math.max(here * 1.4, nearest * TURN);

/** Where a gesture was heading when the fingers let go: a short quick pinch counts as much as a long slow one. */
export const carried = (dist: number, speed: number) => dist * Math.exp(clamp(speed * 0.2, -0.5, 0.5));

/** The speed of a gesture, from the last one and a new step of `log` in `dt` seconds. */
export const paced = (speed: number, log: number, dt: number) => (dt > 0.1 ? 0 : speed * 0.6 + (log / Math.max(dt, 0.004)) * 0.4);
