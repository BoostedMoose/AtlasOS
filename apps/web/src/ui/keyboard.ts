// Is the on-screen keyboard up? iOS lays it over the page, Android makes the page shorter: either way a text field has
// the focus and the room is gone.
const FIELD = 'textarea, input:not([type=checkbox], [type=radio], [type=range], [type=button]), [contenteditable=true]';
/** less than this is a bar of the browser, px */
const ROOM = 120;

const subs = new Set<(up: boolean) => void>();
const tallest = new Map<number, number>(); // by width: turning the phone is no keyboard

function look() {
  const vv = window.visualViewport;
  if (vv && vv.scale > 1.01) return; // pinched: what is visible is not what is left
  const h = vv?.height ?? innerHeight, most = Math.max(tallest.get(innerWidth) ?? 0, innerHeight, h);
  tallest.set(innerWidth, most);
  const up = !!document.activeElement?.matches(FIELD) && most - h > ROOM;
  for (const fn of [...subs]) fn(up);
}
const late = () => setTimeout(look, 60); // the focus may only be on its way to another field

/** Tells at once, and whenever the room or the focus changes, whether the keyboard is up. Returns the way to stop. */
export function onKeyboard(fn: (up: boolean) => void): () => void {
  if (!subs.size) {
    window.visualViewport?.addEventListener('resize', look);
    addEventListener('resize', look);
    addEventListener('focusin', look);
    addEventListener('focusout', late);
  }
  subs.add(fn);
  look();
  return () => {
    subs.delete(fn);
    if (subs.size) return;
    window.visualViewport?.removeEventListener('resize', look);
    removeEventListener('resize', look);
    removeEventListener('focusin', look);
    removeEventListener('focusout', late);
  };
}
