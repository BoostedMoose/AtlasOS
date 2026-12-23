// A picture to look at closely: the wheel and two fingers zoom towards the pointer, dragging moves it, a double click
// goes between the whole picture and its real size. It never leaves its frame (panzoom-geo.ts). Drawn at its size on
// the screen, so vector pictures stay sharp.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cx } from '../ui/index.tsx';
import { fitted, kept, moved, type Point, type View } from './panzoom-geo.ts';
import './panzoom.css';

/** a finger that moved less is a tap, px; two of them within this time are a double tap */
const TAP = 10, TWICE_MS = 320;
/** the wheel or the fingers rest: time to draw it sharply again */
const CALM_MS = 180;

export function PanZoom({ src, alt, paper, onError, onBeside }: { src: string; alt: string; /** on white, like a printed page */ paper?: boolean; onError?: () => void; /** a click beside the picture */ onBeside?: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [view, setView] = useState<View>({ s: 1, x: 0, y: 0 });
  // the size it is drawn at. While zooming the drawn picture is only scaled: drawing a large schematic anew takes a while.
  const [drawn, setDrawn] = useState(0);
  const whole = useRef(true);
  const now = useRef(view);
  now.current = view;

  const fit = useCallback((): View => {
    const el = box.current;
    if (!el || !size) return { s: 1, x: 0, y: 0 };
    // a small picture is not blown up; a drawing (paper) fills the tile. On a phone every pixel counts
    return fitted(size, { w: el.clientWidth, h: el.clientHeight }, !paper && el.clientWidth < 600 ? 0 : 24, !!paper);
  }, [size, paper]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !size) return;
    whole.current = true;
    setView(fit());
    const ro = new ResizeObserver(() => setView(whole.current ? fit() : kept(now.current, size, { w: el.clientWidth, h: el.clientHeight })));
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit, size]);

  useEffect(() => {
    if (!size || drawn === view.s) return;
    if (!drawn) { setDrawn(view.s); return; }
    const t = setTimeout(() => setDrawn(view.s), CALM_MS);
    return () => clearTimeout(t);
  }, [size, drawn, view.s]);

  /** f times as large; what lay under the one point of the screen comes to lie under the other */
  const move = useCallback((f: number, a?: Point, b = a) => {
    const el = box.current;
    if (!el || !size) return;
    const r = el.getBoundingClientRect(), f0 = fit();
    const at = (p?: Point) => (p ? { x: p.x - r.left, y: p.y - r.top } : { x: r.width / 2, y: r.height / 2 });
    const next = moved(now.current, f, at(a), at(b), f0, size, { w: el.clientWidth, h: el.clientHeight });
    whole.current = next.s <= f0.s * 1.001;
    now.current = whole.current ? f0 : next;
    setView(now.current);
  }, [fit, size]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      const dy = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
      if (e.ctrlKey && dy > 0 && whole.current) return; // the whole picture is there: one more step out leaves the tile
      e.preventDefault();
      move(Math.exp(-Math.min(240, Math.max(-240, dy)) * (e.ctrlKey ? 0.01 : 0.0016)), { x: e.clientX, y: e.clientY });
    };
    // two fingers are for the picture: the browser would enlarge the page, and the picture leaves the screen with it
    const pinch = (e: TouchEvent) => { if (e.touches.length > 1 && e.cancelable) e.preventDefault(); };
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('touchmove', pinch, { passive: false });
    return () => { el.removeEventListener('wheel', wheel); el.removeEventListener('touchmove', pinch); };
  }, [move]);

  const fingers = useRef(new Map<number, Point>());
  /** where a press began that may still become a tap, and the last tap */
  const press = useRef<Point | null>(null), tap = useRef({ x: 0, y: 0, t: 0 });
  const down = (e: React.PointerEvent) => {
    const p = { x: e.clientX, y: e.clientY };
    fingers.current.set(e.pointerId, p);
    press.current = fingers.current.size === 1 ? p : null;
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const drag = (e: React.PointerEvent) => {
    const f = fingers.current;
    if (!f.has(e.pointerId)) return;
    const [a, b] = f.values();
    f.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const [a1, b1] = f.values();
    if (press.current && Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > TAP) press.current = null;
    // the first two count, a third one rests
    if (!b) move(1, a, a1);
    else move((Math.hypot(a1.x - b1.x, a1.y - b1.y) || 1) / (Math.hypot(a.x - b.x, a.y - b.y) || 1), { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, { x: (a1.x + b1.x) / 2, y: (a1.y + b1.y) / 2 });
  };
  /** the whole picture, or its real size; a photo on a phone only so far that one still knows where one is */
  const turn = (p: Point, touch: boolean) => (whole.current ? move(Math.min(Math.max(1 / now.current.s, 2), touch ? 3 : Infinity), p) : move(0));
  const up = (e: React.PointerEvent) => {
    fingers.current.delete(e.pointerId);
    if (!press.current) return;
    press.current = null;
    const p = { x: e.clientX, y: e.clientY }, r = e.currentTarget.getBoundingClientRect(), v = now.current;
    const x = p.x - r.left - v.x, y = p.y - r.top - v.y;
    beside.current = !!size && (x < 0 || y < 0 || x > size.w * v.s || y > size.h * v.s);
    if (beside.current) return;
    if (e.pointerType !== 'touch') return;
    // not every phone tells of a double tap
    const twice = e.timeStamp - tap.current.t < TWICE_MS && Math.hypot(p.x - tap.current.x, p.y - tap.current.y) < 40;
    tap.current = { ...p, t: twice ? 0 : e.timeStamp };
    if (twice) turn(p, true);
  };
  /** answered with the click that follows: closing before it would send that click to what lies below */
  const beside = useRef(false), mouse = useRef(false);

  return (
    <div className={cx('pz', paper && 'paper')}>
      <div ref={box} className={cx('pz-box', !whole.current && 'pz-close')}
        onPointerDown={(e) => { mouse.current = e.pointerType !== 'touch'; beside.current = false; down(e); }}
        onPointerMove={drag} onPointerUp={up} onClick={() => { if (beside.current) onBeside?.(); }}
        onPointerCancel={(e) => { fingers.current.delete(e.pointerId); press.current = null; }}
        onDoubleClick={(e) => { if (mouse.current) turn({ x: e.clientX, y: e.clientY }, false); }}>
        <img src={src} alt={alt} draggable={false} decoding="sync" onError={onError}
          onLoad={(e) => {
            // the same size again (a schematic that was saved) keeps the place the owner looks at
            const i = e.currentTarget, w = i.naturalWidth || 800, h = i.naturalHeight || 600;
            setSize((s) => (s && s.w === w && s.h === h ? s : { w, h }));
          }}
          style={size && drawn ? { width: size.w * drawn, height: size.h * drawn, transform: `translate(${view.x}px, ${view.y}px) scale(${view.s / drawn})`, willChange: 'transform' } : { visibility: 'hidden' }} />
      </div>
      <div className="pz-bar" role="group" aria-label="Zoom">
        <button type="button" onClick={() => move(0.8)} aria-label="Zoom out">−</button>
        <button type="button" onClick={() => move(0)} title="Show all of it">{Math.round(view.s * 100)}%</button>
        <button type="button" onClick={() => move(1.25)} aria-label="Zoom in">+</button>
      </div>
    </div>
  );
}
