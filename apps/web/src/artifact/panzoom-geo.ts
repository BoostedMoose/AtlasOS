// Where a picture lies in its frame while it is looked at closely. Pure maths, tested without a page.
export interface Size { w: number; h: number }
/** scale, and where the upper left corner of the picture lies in the frame, px */
export interface View { s: number; x: number; y: number }
export interface Point { x: number; y: number }

export const MAX = 40;

/** the whole picture in the middle of the frame; a small one is not blown up unless `grow` */
export function fitted(pic: Size, box: Size, pad: number, grow: boolean): View {
  const s = Math.max(1e-4, Math.min((box.w - pad) / pic.w, (box.h - pad) / pic.h, grow ? Infinity : 1));
  return { s, x: (box.w - pic.w * s) / 2, y: (box.h - pic.h * s) / 2 };
}

/** The picture never leaves the frame: where it is larger it covers it, so that every part can be reached and none is
 *  pushed out of sight; where it is smaller it stays in the middle. */
export function kept(v: View, pic: Size, box: Size): View {
  const axis = (at: number, long: number, room: number) => (long <= room ? (room - long) / 2 : Math.min(0, Math.max(room - long, at)));
  return { s: v.s, x: axis(v.x, pic.w * v.s, box.w), y: axis(v.y, pic.h * v.s, box.h) };
}

/** `f` times as large, and what lay under `from` lies under `to`; never smaller than the whole picture */
export function moved(v: View, f: number, from: Point, to: Point, whole: View, pic: Size, box: Size): View {
  const s = Math.min(Math.max(v.s * f, whole.s), Math.max(MAX, whole.s)), k = s / v.s;
  return kept({ s, x: to.x - (from.x - v.x) * k, y: to.y - (from.y - v.y) * k }, pic, box);
}
