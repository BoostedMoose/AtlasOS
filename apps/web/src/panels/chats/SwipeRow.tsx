// A row that a finger wipes away to the left, as in a mail program: beyond the threshold the bin lights up, and letting
// go there removes the row. A mouse has the button at the row instead. The list scrolls as always (touch-action: pan-y).
import { useRef } from 'react';
import type { PointerEvent, ReactNode } from 'react';
import { Icon } from '../../ui/index.tsx';
import { intent, offset, threshold } from './swipe.ts';

const BACK = 'transform .22s cubic-bezier(.2,.8,.2,1)', OUT_MS = 170;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function SwipeRow({ onAway, children }: { /** wiped away; the row is out of sight by then */ onAway: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const s = useRef({ id: -1, x: 0, y: 0, w: 0, dx: 0, on: false, armed: false, gone: false, dragged: false }).current;

  const place = (dx: number, how = '') => {
    if (!top.current) return;
    top.current.style.transition = how;
    top.current.style.transform = dx ? `translate3d(${dx}px,0,0)` : '';
  };
  const arm = (on: boolean) => {
    if (s.armed === on) return;
    s.armed = on;
    box.current?.classList.toggle('armed', on);
    if (on) navigator.vibrate?.(8);
  };
  const down = (e: PointerEvent) => {
    s.dragged = false;
    if (e.pointerType === 'mouse' || !e.isPrimary || s.gone) return;
    Object.assign(s, { id: e.pointerId, x: e.clientX, y: e.clientY, on: false });
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== s.id || s.gone) return;
    const dx = e.clientX - s.x;
    if (!s.on) {
      const what = intent(dx, e.clientY - s.y);
      if (what === 'other') s.id = -1;
      if (what !== 'swipe') return;
      s.on = s.dragged = true;
      s.x = e.clientX; // it starts from where it lies, without a jump
      s.w = e.currentTarget.offsetWidth;
      e.currentTarget.setPointerCapture(e.pointerId);
      box.current?.classList.add('swiping');
      return;
    }
    s.dx = offset(dx, s.w);
    place(s.dx);
    arm(-s.dx >= threshold(s.w));
  };
  const end = (e: PointerEvent, let_go: boolean) => {
    if (e.pointerId !== s.id) return;
    s.id = -1;
    if (!s.on) return;
    s.on = false;
    const away = let_go && s.armed;
    s.dx = 0;
    if (!away) {
      arm(false);
      place(0, BACK);
      setTimeout(() => { if (!s.on) box.current?.classList.remove('swiping'); }, 240);
      return;
    }
    s.gone = true;
    if (reduced()) return onAway();
    place(-s.w, `transform ${OUT_MS}ms ease-in`);
    const el = box.current!;
    setTimeout(() => {
      // the rows below move up
      const fold = el.animate([{ height: `${el.offsetHeight}px` }, { height: '0px' }], { duration: 160, easing: 'ease-out', fill: 'forwards' });
      fold.onfinish = onAway;
    }, OUT_MS);
  };

  return (
    <div ref={box} className="swrow" onPointerDown={down} onPointerMove={move} onPointerUp={(e) => end(e, true)} onPointerCancel={(e) => end(e, false)}
      /* the list was sorted anew under the finger; what lies inside loses it when the row takes over */ onLostPointerCapture={(e) => { if (e.target === e.currentTarget) end(e, false); }}
      onClickCapture={(e) => { if (s.dragged) { s.dragged = false; e.preventDefault(); e.stopPropagation(); } }}>
      <span className="swbin" aria-hidden="true"><Icon size={18} d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" /><b>Delete</b></span>
      <div ref={top} className="swtop">{children}</div>
    </div>
  );
}
