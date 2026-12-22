// A picture to look at closely: the wheel and two fingers zoom towards the pointer, dragging moves it, a double click
// goes between the whole picture and its real size. Drawn at its size on the screen, so vector pictures stay sharp.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cx } from '../ui/index.tsx';

interface View { s: number; x: number; y: number }
const MAX = 40;
/** the wheel or the fingers rest: time to draw it sharply again */
const CALM_MS = 180;

export function PanZoom({ src, alt, paper, onError }: { src: string; alt: string; /** on white, like a printed page */ paper?: boolean; onError?: () => void }) {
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
    const pad = 24, w = el.clientWidth, h = el.clientHeight;
    // a small picture is not blown up; a drawing (paper) fills the tile
    const s = Math.min((w - pad) / size.w, (h - pad) / size.h, paper ? Infinity : 1);
    return { s, x: (w - size.w * s) / 2, y: (h - size.h * s) / 2 };
  }, [size, paper]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !size) return;
    whole.current = true;
    setView(fit());
    const ro = new ResizeObserver(() => { if (whole.current) setView(fit()); });
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit, size]);

  useEffect(() => {
    if (!size || drawn === view.s) return;
    if (!drawn) { setDrawn(view.s); return; }
    const t = setTimeout(() => setDrawn(view.s), CALM_MS);
    return () => clearTimeout(t);
  }, [size, drawn, view.s]);

  const zoom = useCallback((f: number, cx0?: number, cy0?: number) => {
    const el = box.current;
    if (!el) return;
    const r = el.getBoundingClientRect(), v = now.current, f0 = fit();
    const px = cx0 === undefined ? r.width / 2 : cx0 - r.left, py = cy0 === undefined ? r.height / 2 : cy0 - r.top;
    const s = Math.min(Math.max(v.s * f, f0.s), Math.max(MAX, f0.s));
    whole.current = s <= f0.s * 1.001;
    const next = whole.current ? f0 : { s, x: px - (px - v.x) * (s / v.s), y: py - (py - v.y) * (s / v.s) };
    now.current = next;
    setView(next);
  }, [fit]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      const dy = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
      if (e.ctrlKey && dy > 0 && whole.current) return; // the whole picture is there: one more step out leaves the tile
      e.preventDefault();
      zoom(Math.exp(-Math.min(240, Math.max(-240, dy)) * (e.ctrlKey ? 0.01 : 0.0016)), e.clientX, e.clientY);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [zoom]);

  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const move = (e: React.PointerEvent) => {
    const f = fingers.current, was = f.get(e.pointerId);
    if (!was) return;
    const before = [...f.values()];
    f.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const after = [...f.values()];
    if (after.length === 2) {
      const d = (p: { x: number; y: number }[]) => Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) || 1;
      zoom(d(after) / d(before), (after[0].x + after[1].x) / 2, (after[0].y + after[1].y) / 2);
    }
    if (whole.current) return;
    const k = after.length;
    now.current = { ...now.current, x: now.current.x + (e.clientX - was.x) / k, y: now.current.y + (e.clientY - was.y) / k };
    setView(now.current);
  };

  return (
    <div className={cx('pz', paper && 'paper')}>
      <div ref={box} className={cx('pz-box', !whole.current && 'pz-close')}
        onPointerDown={(e) => { fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY }); e.currentTarget.setPointerCapture(e.pointerId); }}
        onPointerMove={move}
        onPointerUp={(e) => { fingers.current.delete(e.pointerId); }}
        onPointerCancel={(e) => { fingers.current.delete(e.pointerId); }}
        onDoubleClick={(e) => (whole.current ? zoom(Math.max(1 / now.current.s, 2), e.clientX, e.clientY) : zoom(0))}>
        <img src={src} alt={alt} draggable={false} decoding="sync" onError={onError}
          onLoad={(e) => {
            // the same size again (a schematic that was saved) keeps the place the owner looks at
            const i = e.currentTarget, w = i.naturalWidth || 800, h = i.naturalHeight || 600;
            setSize((s) => (s && s.w === w && s.h === h ? s : { w, h }));
          }}
          style={size && drawn ? { width: size.w * drawn, height: size.h * drawn, transform: `translate(${view.x}px, ${view.y}px) scale(${view.s / drawn})`, willChange: 'transform' } : { visibility: 'hidden' }} />
      </div>
      <div className="pz-bar" role="group" aria-label="Zoom">
        <button type="button" onClick={() => zoom(0.8)} aria-label="Zoom out">−</button>
        <button type="button" onClick={() => zoom(0)} title="Show all of it">{Math.round(view.s * 100)}%</button>
        <button type="button" onClick={() => zoom(1.25)} aria-label="Zoom in">+</button>
      </div>
    </div>
  );
}
