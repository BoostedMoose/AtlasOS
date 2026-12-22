// A scrollable, zoomable frame for diagrams. Text never shrinks below 75 %: wide diagrams scroll
// sideways instead; pinch (two fingers), ctrl/⌘ + wheel and the buttons zoom.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

const MIN = 0.4, MAX = 2.5;

export function Canvas({ width, height, children, label }: { width: number; height: number; children: ReactNode; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [fit, setFit] = useState(1);
  const touched = useRef(false);
  const scaleRef = useRef(scale);
  scaleRef.current = scale;

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const avail = el.clientWidth - 2;
      const f = Math.min(1, avail / width);
      setFit(f);
      if (!touched.current) {
        const s = Math.max(0.75, f);
        setScale(s);
        requestAnimationFrame(() => { if (!touched.current) el.scrollLeft = Math.max(0, (width * s - el.clientWidth) / 2); });
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [width]);

  const zoomTo = useCallback((s: number, cx?: number, cy?: number) => {
    const el = box.current;
    touched.current = true;
    setScale((old) => {
      const next = Math.min(MAX, Math.max(MIN, s));
      if (el && cx !== undefined && cy !== undefined) {
        const r = el.getBoundingClientRect();
        const px = cx - r.left + el.scrollLeft, py = cy - r.top + el.scrollTop;
        requestAnimationFrame(() => {
          el.scrollLeft = (px * next) / old - (cx - r.left);
          el.scrollTop = (py * next) / old - (cy - r.top);
        });
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let pinch: { d: number; s: number } | null = null;
    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const start = (e: TouchEvent) => { if (e.touches.length === 2) pinch = { d: dist(e.touches), s: scaleRef.current }; };
    const move = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      const cx = (e.touches[0].clientX + e.touches[1].clientX) / 2, cy = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      zoomTo(pinch.s * (dist(e.touches) / pinch.d), cx, cy);
    };
    const end = () => { pinch = null; };
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      if (e.deltaY > 0 && scaleRef.current <= MIN && el.closest('.tile')) return; // all the way out: out of the tile
      e.preventDefault();
      zoomTo(scaleRef.current * Math.exp(-e.deltaY / 300), e.clientX, e.clientY);
    };
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', end);
    el.addEventListener('wheel', wheel, { passive: false });
    return () => {
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('wheel', wheel);
    };
  }, [zoomTo]);

  return (
    <div className="sh-canvas-wrap">
      <div ref={box} className="sh-canvas" role="figure" aria-label={label}>
        <svg width={width * scale} height={height * scale} viewBox={`0 0 ${width} ${height}`} className="sh-svg" style={{ minWidth: width * scale }}>
          {children}
        </svg>
      </div>
      <div className="sh-zoom" aria-label="Zoom">
        <button type="button" onClick={() => zoomTo(scale / 1.25)} aria-label="Zoom out">−</button>
        <button type="button" onClick={() => { touched.current = true; setScale(fit < 1 ? fit : 1); }} className="pct" aria-label="Fit">{Math.round(scale * 100)}%</button>
        <button type="button" onClick={() => zoomTo(scale * 1.25)} aria-label="Zoom in">+</button>
      </div>
    </div>
  );
}

/** Width of an element, updated on resize. */
export function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}
