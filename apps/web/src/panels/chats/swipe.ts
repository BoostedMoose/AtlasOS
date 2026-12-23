// The arithmetic of a row that is swiped away to the left (SwipeRow.tsx).

/** a finger strays this far before it means something, px */
const SLOP = 10;

/** What a finger that began here is up to: 'swipe' to the left, 'other' (scrolling, to the right), or not known yet. */
export function intent(dx: number, dy: number): 'swipe' | 'other' | null {
  if (Math.hypot(dx, dy) < SLOP) return null;
  return dx < 0 && -dx > Math.abs(dy) * 1.3 ? 'swipe' : 'other';
}

/** Let go beyond this, the row goes: two fifths of its width, on a wide one no further than a thumb reaches. */
export const threshold = (width: number) => Math.min(180, Math.max(90, width * 0.4));

/** Where the row lies: with the finger, but never to the right of its place. */
export const offset = (dx: number, width: number) => Math.max(-width, Math.min(0, dx));
