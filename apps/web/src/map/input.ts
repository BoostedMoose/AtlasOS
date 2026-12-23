// Hands on the map: pointers, wheel and keys, told as what is meant by them (drag, pinch, tap, long press, zoom). What a
// gesture does to the camera is decided in engine.ts; here only which gesture it is.
import { carried, paced } from '../atlas/pinch.ts';

export interface Hands {
  /** a finger or button went down: whatever moves by itself stops */
  down(): void;
  dragStart(x: number, y: number): void;
  drag(x: number, y: number): void;
  /** speed in px/s when let go */
  dragEnd(vx: number, vy: number): void;
  pinchStart(x: number, y: number): void;
  /** the middle of the two fingers, and how far they are apart compared with the start */
  pinch(x: number, y: number, scale: number): void;
  /** carry: how much further the gesture was heading, as a factor */
  pinchEnd(carry: number): void;
  /** the hand is gone without having meant anything: the system took the touch, or a finger left over from a pinch went up */
  cancel(): void;
  tap(x: number, y: number, touch: boolean): void;
  double(x: number, y: number, touch: boolean): void;
  /** right click or long press; px, py: point of the page */
  menu(x: number, y: number, px: number, py: number, touch: boolean): void;
  /** by: log of the factor; quick: the device sends fine steps, follow it closely */
  wheel(x: number, y: number, by: number, quick: boolean): void;
  scroll(dx: number, dy: number): void;
  /** the pointer rests or moves over the map without a button; null: it left */
  hover(at: { x: number; y: number } | null): void;
  /** true: it was used */
  key(name: string): boolean;
}

/** a finger is less exact than a pointer: how far it may stray and still be a tap, px */
const STRAY = { touch: 9, mouse: 4 };
const DOUBLE_MS = 300, PRESS_MS = 460;
// not Escape: what it leaves first is up to the shell
const KEYS = new Set(['+', '=', '-', '0', 'Home', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', 'Backspace']);

interface Ptr { x: number; y: number }

export interface Listener {
  /** ends a gesture that is under way, as if the hand had gone */
  letGo(): void;
  off(): void;
}

export function listen(cv: HTMLCanvasElement, on: Hands): Listener {
  const ptrs = new Map<number, Ptr>();
  let drag: { sx: number; sy: number; moved: boolean; touch: boolean; /** it was a pinch or a press: letting go is no tap */ mute: boolean } | null = null;
  let two: { d: number; last: number; scale: number; speed: number; log: number; t: number } | null = null;
  /** one finger after a tap, moved up or down: zoom without a second hand */
  let slide: { x: number; y: number } | null = null;
  let trail: { x: number; y: number; t: number }[] = [];
  let last: { x: number; y: number; t: number } | null = null;
  let press = 0;
  /** a finger is left over from a pinch */
  let pinched = false;
  const now = () => performance.now();
  // speeds are measured by the clock of the events: a busy page hears of them late, but they were made in time
  const local = (e: { clientX: number; clientY: number }): Ptr => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const noPress = () => { clearTimeout(press); press = 0; };
  const span = () => { const [a, b] = [...ptrs.values()]; return { d: Math.max(24, Math.hypot(a.x - b.x, a.y - b.y)), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };

  const down = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const p = local(e), touch = e.pointerType !== 'mouse';
    try { cv.setPointerCapture(e.pointerId); } catch { /* a made-up event has nothing to capture */ }
    ptrs.set(e.pointerId, p);
    noPress();
    on.down();
    if (touch) on.hover(null);
    if (ptrs.size === 2) {
      if (drag?.moved && !slide) on.dragEnd(0, 0);
      slide = null;
      const s = span();
      two = { d: s.d, last: s.d, scale: 1, speed: 0, log: 0, t: e.timeStamp };
      drag = { sx: s.x, sy: s.y, moved: false, touch, mute: true };
      on.pinchStart(s.x, s.y);
      return;
    }
    if (ptrs.size > 2) return;
    drag = { sx: p.x, sy: p.y, moved: false, touch, mute: false };
    trail = [{ ...p, t: e.timeStamp }];
    const again = touch && last && now() - last.t < DOUBLE_MS && Math.hypot(p.x - last.x, p.y - last.y) < 44;
    if (again) slide = { ...p };
    else if (touch) {
      const { clientX, clientY } = e;
      press = window.setTimeout(() => {
        press = 0;
        if (!drag || drag.moved || ptrs.size !== 1) return;
        drag.mute = true;
        try { navigator.vibrate?.(12); } catch { /* not allowed here */ }
        on.menu(p.x, p.y, clientX, clientY, true);
      }, PRESS_MS);
    }
  };

  const move = (e: PointerEvent) => {
    const p = local(e);
    if (!ptrs.has(e.pointerId)) { if (e.pointerType === 'mouse' && !drag) on.hover(p); return; }
    ptrs.set(e.pointerId, p);
    if (two) {
      if (ptrs.size < 2) return;
      const s = span(), t = e.timeStamp;
      // each finger reports on its own, one right after the other: only both together make a speed
      two.log += Math.log(s.d / two.last);
      two.last = s.d;
      if (t - two.t > 12) { two.speed = paced(two.speed, two.log, (t - two.t) / 1000); two.log = 0; two.t = t; }
      two.scale = s.d / two.d;
      on.pinch(s.x, s.y, two.scale);
      return;
    }
    if (!drag || drag.mute) return;
    if (!drag.moved) {
      if (Math.hypot(p.x - drag.sx, p.y - drag.sy) <= (drag.touch ? STRAY.touch : STRAY.mouse)) return;
      drag.moved = true;
      noPress();
      cv.style.cursor = 'grabbing';
      if (slide) on.pinchStart(slide.x, slide.y);
      // from here on, not from where the finger came down: the map does not jump
      else on.dragStart(p.x, p.y);
      drag.sy = p.y;
      return;
    }
    if (slide) { on.pinch(slide.x, slide.y, Math.exp((p.y - drag.sy) * 0.009)); return; }
    trail.push({ ...p, t: e.timeStamp });
    if (trail.length > 8) trail.shift();
    on.drag(p.x, p.y);
  };

  const lift = (e: PointerEvent, cancelled: boolean) => {
    if (!ptrs.delete(e.pointerId)) return;
    noPress();
    if (two) {
      if (ptrs.size >= 2) { const s = span(); two = { d: s.d, last: s.d, scale: 1, speed: 0, log: 0, t: e.timeStamp }; on.pinchStart(s.x, s.y); return; }
      const carry = !cancelled && e.timeStamp - two.t < 80 ? carried(1, two.speed) : 1;
      two = null;
      on.pinchEnd(carry);
      const [r] = ptrs.values();
      // the finger that stays on drags on from where it is, once it really moves; it is no tap any more
      if (r && drag) { drag = { sx: r.x, sy: r.y, moved: false, touch: true, mute: false }; trail = []; last = null; pinched = true; }
      return;
    }
    if (ptrs.size || !drag) return;
    const d = drag, p = local(e), t = now(), at = e.timeStamp, wasSlide = slide, afterPinch = pinched;
    drag = null; slide = null; pinched = false;
    cv.style.cursor = '';
    if (d.moved) {
      last = null;
      if (wasSlide) { on.pinchEnd(1); return; }
      const a = trail.find((q) => at - q.t < 90), b = trail.at(-1);
      const dt = a && b ? (b.t - a.t) / 1000 : 0;
      const live = !cancelled && a && b && dt > 0.008 && at - b.t < 60;
      on.dragEnd(live ? (b.x - a.x) / dt : 0, live ? (b.y - a.y) / dt : 0);
      return;
    }
    if (d.mute || cancelled || afterPinch) { last = null; on.cancel(); return; }
    if (last && t - last.t < DOUBLE_MS + 60 && Math.hypot(p.x - last.x, p.y - last.y) < (d.touch ? 44 : 8)) { last = null; on.double(p.x, p.y, d.touch); return; }
    last = { ...p, t };
    on.tap(p.x, p.y, d.touch);
  };
  // a capture that is lost while the finger is down brings no pointerup any more; after a normal one there is nothing left to lift
  const up = (e: PointerEvent) => lift(e, false), cancel = (e: PointerEvent) => lift(e, true);
  const letGo = () => {
    if (!ptrs.size && !drag) return;
    noPress();
    const moved = drag?.moved, zoomed = !!two || (!!slide && moved);
    ptrs.clear();
    drag = two = slide = last = null;
    pinched = false;
    trail = [];
    cv.style.cursor = '';
    if (zoomed) on.pinchEnd(1); else if (moved) on.dragEnd(0, 0); else on.cancel();
  };
  const leave = (e: PointerEvent) => { if (e.pointerType === 'mouse' && !drag) on.hover(null); };

  // a wheel turns in notches, a trackpad sends many small steps, often sideways too: decided at the start of a movement
  let pad = false, wheelAt = -1e9;
  const wheel = (e: WheelEvent) => {
    e.preventDefault();
    const t = now(), p = local(e), k = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
    const dx = e.deltaX * k, dy = e.deltaY * k;
    if (e.ctrlKey || e.metaKey) { on.wheel(p.x, p.y, -Math.max(-120, Math.min(120, dy)) * (Math.abs(dy) >= 60 ? 0.003 : 0.011), true); wheelAt = t; pad = false; return; }
    if (t - wheelAt > 260) {
      const notch = (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY ?? 0;
      pad = e.deltaMode === 0 && !e.shiftKey && (dx !== 0 || (Math.abs(dy) < 12 && (notch === 0 || Math.abs(notch) % 120 !== 0)));
    }
    wheelAt = t;
    if (pad) on.scroll(dx, dy);
    else if (e.shiftKey) on.scroll(dx || dy, 0);
    else on.wheel(p.x, p.y, -Math.max(-300, Math.min(300, dy)) * 0.0022, Math.abs(dy) < 30);
  };
  const menu = (e: MouseEvent) => {
    e.preventDefault();
    // on touch the browser's own long press comes on top of ours
    if ((e as PointerEvent).pointerType === 'touch' || ptrs.size) return;
    const p = local(e);
    on.menu(p.x, p.y, e.clientX, e.clientY, false);
  };
  const key = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || !KEYS.has(e.key)) return;
    if (on.key(e.key)) { e.preventDefault(); e.stopPropagation(); }
  };

  const was = cv.style.cssText;
  cv.style.touchAction = 'none';
  cv.style.userSelect = 'none';
  cv.style.setProperty('-webkit-user-select', 'none');
  cv.style.setProperty('-webkit-touch-callout', 'none');
  cv.style.setProperty('-webkit-tap-highlight-color', 'transparent');
  cv.style.outline = 'none';
  if (!cv.hasAttribute('tabindex')) cv.tabIndex = 0;
  cv.addEventListener('pointerdown', down);
  cv.addEventListener('pointermove', move);
  cv.addEventListener('pointerup', up);
  cv.addEventListener('pointercancel', cancel);
  cv.addEventListener('lostpointercapture', cancel);
  addEventListener('blur', letGo);
  cv.addEventListener('pointerleave', leave);
  cv.addEventListener('wheel', wheel, { passive: false });
  cv.addEventListener('contextmenu', menu);
  cv.addEventListener('keydown', key);
  const off = () => {
    noPress();
    cv.style.cssText = was;
    cv.removeEventListener('pointerdown', down);
    cv.removeEventListener('pointermove', move);
    cv.removeEventListener('pointerup', up);
    cv.removeEventListener('pointercancel', cancel);
    cv.removeEventListener('lostpointercapture', cancel);
    removeEventListener('blur', letGo);
    cv.removeEventListener('pointerleave', leave);
    cv.removeEventListener('wheel', wheel);
    cv.removeEventListener('contextmenu', menu);
    cv.removeEventListener('keydown', key);
  };
  return { letGo, off };
}
