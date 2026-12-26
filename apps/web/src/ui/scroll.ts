// Keep the newest entry of a growing conversation in view, but only while the reader is at the end of it. Following
// ends only when the reader moves up (wheel, finger, keys, scrollbar) and starts again once they are back at the end.
// A tap into the field under a conversation starts it as well: whoever writes sees what they answer, above the keyboard.
// While following, whatever changes a height pins the end again: new entries, late images, the text field, the keyboard.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { onKeyboard } from './keyboard.ts';

/** The element that scrolls `el`. */
export function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let p = el?.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if (o === 'auto' || o === 'scroll') return p;
  }
  return null;
}

const gap = (box: HTMLElement) => box.scrollHeight - box.scrollTop - box.clientHeight;
const AT_END = 48; // this close counts as the end: following starts again
const AWAY = 160; // this far up, the way back is offered
const SETTLE = 1000; // after opening, late heights (images, fonts, the sheet sliding in) still pin
const UP_KEYS = new Set(['PageUp', 'Home', 'ArrowUp']);

/** Something inside the box scrolls up instead of the box: a reasoning or code block. */
function innerScrolls(t: EventTarget | null, box: HTMLElement) {
  for (let el = t instanceof Element ? t : null; el && el !== box; el = el.parentElement) {
    if (el.scrollTop > 0 && el.scrollHeight > el.clientHeight + 1) return true;
  }
  return false;
}

/** The field that writes into the conversation in `box`: the one below it, not one that edits an older message. A named
 *  conversation has its field elsewhere (Composer: data-talk). */
function writesInto(el: Element | null, box: HTMLElement | null, name?: string) {
  if (!el || !box) return false;
  return name ? el.closest<HTMLElement>('[data-talk]')?.dataset.talk === name : box.contains(el) && !!el.closest('.runbar');
}

/** Jumps of named conversations, for a text field that lives elsewhere on the screen (Atlas's). */
const named = new Map<string, Set<() => void>>();
export const jumpToEnd = (name: string) => named.get(name)?.forEach((f) => f());

/**
 * Put `end` as ref on an empty element behind the last entry. `growth` is anything that changes when entries do.
 * `away`: the reader has scrolled up; offer `jump`. A `JumpToEnd` inside the scrolling box says "New messages" when
 * something came in meanwhile (the box carries `data-unseen`). `name` lets `jumpToEnd(name)` reach this conversation.
 */
export function useStickToEnd(growth: unknown, startAtEnd = true, name?: string) {
  const [node, end] = useState<HTMLElement | null>(null);
  const stick = useRef(startAtEnd);
  const first = useRef(true);
  const watch = useRef<(el: Element) => void>(() => undefined);
  const look = useRef<() => void>(() => undefined);
  const [away, setAway] = useState(false);
  useEffect(() => {
    const box = scrollParent(node);
    if (!box || !node) return;
    let frame = 0, settle = 0, top = box.scrollTop, y = 0; // y: the highest point of the finger in this touch
    const opened = performance.now();
    const check = () => {
      const g = gap(box);
      setAway(!stick.current && g > AWAY);
      if (stick.current || g <= AWAY) delete box.dataset.unseen;
    };
    const pin = () => { if (stick.current) box.scrollTop = box.scrollHeight; check(); };
    const later = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; pin(); }); };
    const leave = () => { stick.current = false; };
    const onScroll = () => {
      const t = box.scrollTop;
      if (gap(box) <= AT_END && t >= top - 1) stick.current = true; // back at the end, not on the way up from it
      top = t;
      check();
    };
    const onWheel = (e: WheelEvent) => { if (e.deltaY < 0 && !innerScrolls(e.target, box)) leave(); };
    const onTouch = (e: TouchEvent) => { y = e.touches[0]?.clientY ?? y; };
    const onDrag = (e: TouchEvent) => {
      const now = e.touches[0]?.clientY ?? y;
      // the finger pulls the conversation down, further than a tap wobbles: back in time
      if (now > y + 10 && !innerScrolls(e.target, box)) leave();
      y = Math.min(y, now);
    };
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (UP_KEYS.has(e.key) && !t.closest?.('input, textarea, select, [contenteditable]') && (t === document.body || box.contains(t))) leave();
    };
    // a press on the scrollbar, beside the content
    const onPress = (e: PointerEvent) => { if (e.target === box && e.offsetX >= box.clientWidth) leave(); };
    const ro = new ResizeObserver(pin); // before the frame is painted
    const seen = new WeakSet<Element>();
    watch.current = (el) => { if (!seen.has(el)) { seen.add(el); ro.observe(el); } };
    look.current = check;
    // the box, what it holds (the column, or each entry where the list scrolls itself), and the entries' own list
    for (const el of [box, ...box.children, node.parentElement]) if (el) watch.current(el);
    const vv = window.visualViewport;
    const keep = () => {
      if (!stick.current || performance.now() - opened > SETTLE) return;
      box.scrollTop = box.scrollHeight;
      settle = requestAnimationFrame(keep);
    };
    settle = requestAnimationFrame(keep);
    box.addEventListener('scroll', onScroll, { passive: true });
    box.addEventListener('wheel', onWheel, { passive: true });
    box.addEventListener('touchstart', onTouch, { passive: true });
    box.addEventListener('touchmove', onDrag, { passive: true });
    box.addEventListener('pointerdown', onPress);
    box.addEventListener('load', later, true); // images, in capture: load does not bubble
    addEventListener('keydown', onKey);
    vv?.addEventListener('resize', later);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(frame);
      cancelAnimationFrame(settle);
      watch.current = () => undefined;
      look.current = () => undefined;
      box.removeEventListener('scroll', onScroll);
      box.removeEventListener('wheel', onWheel);
      box.removeEventListener('touchstart', onTouch);
      box.removeEventListener('touchmove', onDrag);
      box.removeEventListener('pointerdown', onPress);
      box.removeEventListener('load', later, true);
      removeEventListener('keydown', onKey);
      vv?.removeEventListener('resize', later);
    };
  }, [node]);
  useLayoutEffect(() => {
    const box = scrollParent(node);
    if (!box) return;
    if (stick.current) box.scrollTop = box.scrollHeight;
    else if (!first.current) box.dataset.unseen = '';
    first.current = false;
    for (const el of box.children) watch.current(el); // new entries, where the list scrolls itself
    look.current();
  }, [node, growth]);
  const jump = useCallback(() => {
    stick.current = true;
    const box = scrollParent(node);
    if (box) { box.scrollTop = box.scrollHeight; delete box.dataset.unseen; }
    setAway(false);
  }, [node]);
  // the keyboard takes half of the conversation: its end comes up with it, also when the reader had left it before
  useEffect(() => {
    let writing = false;
    return onKeyboard((up) => {
      const was = writing;
      writing = up && writesInto(document.activeElement, scrollParent(node), name);
      if (writing && !was) jump();
    });
  }, [node, name, jump]);
  /** Back to a place the reader had left; it stays there until they are at the end again. */
  const to = useCallback((top: number) => {
    stick.current = false;
    const box = scrollParent(node);
    if (box) box.scrollTop = top;
    look.current();
  }, [node]);
  /** Where the reader is; undefined while they follow the end. */
  const place = useCallback(() => (stick.current ? undefined : scrollParent(node)?.scrollTop), [node]);
  useEffect(() => {
    if (!name) return;
    const set = named.get(name) ?? new Set();
    named.set(name, set.add(jump));
    return () => { set.delete(jump); };
  }, [name, jump]);
  return { end, away, jump, to, place };
}
