// The phone's sheet: one card that comes up from the bottom and follows the finger. It is moved by a transform alone; the
// layout inside changes only when it comes to rest, so that what is to be seen can be scrolled to its end at every stop.
// Its head is dragged with pointer events. In the content the browser scrolls by itself, and the sheet takes over where
// there is nothing left to scroll; that needs touch events, the browser cancels the pointer once it scrolls.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Spring } from '../map/theme.ts';
import { CloseIcon, cx } from '../ui/index.tsx';
import { land, rubber, scrollAt, Speed } from './sheetmath.ts';
import type { Snap, Stops } from './sheetmath.ts';

export type { Snap } from './sheetmath.ts';

export interface SheetView {
  /** another id: another content, which begins at its top */
  id: string;
  label: string;
  /** a card of its own as the head; without it the title and a button to close stand there */
  head?: ReactNode;
  title?: string;
  body: ReactNode;
  /** peek: only the head; half: about half the screen; fit: as high as its content; full */
  stops: ('peek' | 'half' | 'fit' | 'full')[];
  /** the content scrolls inside itself */
  fill?: boolean;
  className?: string;
}

const Actions = createContext<HTMLElement | null>(null);
/** Buttons a panel has for its whole content: they stand in the head of the sheet. Outside of a sheet: where they are. */
export function SheetActions({ children, else: other }: { children: ReactNode; else?: (c: ReactNode) => ReactNode }) {
  const at = useContext(Actions);
  return at ? createPortal(children, at) : <>{other ? other(children) : children}</>;
}

/** a finger strays this far before it means something, px */
const SLOP = 4;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The element that scrolls the content: the sheet's own box, or a large one inside a panel that scrolls itself. */
function mainScroller(box: HTMLElement): HTMLElement | null {
  const queue: Element[] = [box];
  for (let i = 0; i < queue.length && i < 80; i++) {
    const el = queue[i] as HTMLElement;
    if (el.clientHeight < box.clientHeight * 0.4) continue;
    if (/auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
    queue.push(...el.children);
  }
  return null;
}

/** How high the content is; scrollHeight is never less than the box, which would shift a short one out of sight. */
function lengthOf(s: HTMLElement, content: HTMLElement | null): number {
  if (!content || s.scrollHeight > s.clientHeight) return s.scrollHeight;
  const c = getComputedStyle(s);
  return content.offsetHeight + parseFloat(c.paddingTop) + parseFloat(c.paddingBottom);
}

/** Can anything between the finger and the sheet still scroll that way? `by` < 0: towards the top. */
function scrolls(from: EventTarget | null, box: HTMLElement, by: number, but?: HTMLElement | null): boolean {
  for (let el = from instanceof Element ? from as HTMLElement : null; el && box.contains(el); el = el.parentElement) {
    if (el === but || el.scrollHeight <= el.clientHeight + 1 || !/auto|scroll/.test(getComputedStyle(el).overflowY)) continue;
    if (by < 0 ? el.scrollTop > 0 : el.scrollHeight - el.clientHeight - el.scrollTop > 1) return true;
  }
  return false;
}

/**
 * `view` null: closed (the last content stays until it is out of sight). `onMove` gets the visible height in every frame
 * and the one it is heading for.
 */
export function Sheet({ view, snap, onSnap, onMove, onDeep }: {
  view: SheetView | null; snap: Snap; onSnap: (s: Snap) => void; onMove?: (visible: number, target: number) => void;
  /** more than the head shows, or is about to */
  onDeep?: (deep: boolean) => void;
}) {
  const [last, setLast] = useState<SheetView | null>(view);
  if (view && view !== last) setLast(view);
  const shown = view ?? last;
  const want: Snap = view ? snap : 'closed';

  const root = useRef<HTMLElement>(null);
  const headBox = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const [deep, setDeepState] = useState(false);
  /** everything that changes while it moves; React hears of it when it rests */
  const m = useRef({
    v: 0, target: 0, full: 0, head: 0, raf: 0, t: 0, held: false, moving: false, deep: false, spring: new Spring(0),
    scroller: null as HTMLElement | null, content: null as HTMLElement | null, top: 0, glued: false, fresh: true,
  }).current;
  /** where the finger took hold */
  const pull = useRef({ y: 0, v: 0, speed: new Speed(), dragged: false }).current;
  const now = useRef({ want, shown, onSnap, onMove, onDeep });
  now.current = { want, shown, onSnap, onMove, onDeep };

  const setDeep = useCallback((on: boolean) => {
    if (m.deep === on) return;
    m.deep = on;
    setDeepState(on);
    now.current.onDeep?.(on);
  }, [m]);

  const stops = useCallback((): Stops => {
    const s = now.current.shown?.stops ?? [], out: Stops = [['closed', 0]];
    if (s.includes('peek')) out.push(['peek', Math.min(m.head, m.full)]);
    if (s.includes('fit')) {
      const inner = body.current?.firstElementChild?.firstElementChild as HTMLElement | null | undefined;
      out.push(['half', Math.min(m.full, m.head + (inner?.offsetHeight ?? 0))]);
    }
    // where little is left of the screen, half of it is no use
    if (s.includes('half') && m.full > 330 && m.full * 0.52 > m.head + 90) out.push(['half', Math.round(m.full * 0.52)]);
    if (s.includes('full')) out.push(['full', m.full]);
    return out;
  }, [m]);
  const heightOf = useCallback((s: Snap) => {
    const all = stops();
    return (all.find(([n]) => n === s) ?? (s === 'closed' ? all[0] : all.at(-1)!))[1];
  }, [stops]);
  /** the content is laid out for no less than the lowest stop that shows it */
  const cutAt = useCallback((v: number) => {
    const low = stops().find(([n]) => n === 'half' || n === 'full')?.[1] ?? m.full;
    return Math.max(0, m.full - Math.max(v, low));
  }, [m, stops]);

  /** what scrolls in the content, and whether its end is to stay in view: a conversation opens there */
  const hold = useCallback(() => {
    const s = m.scroller = m.deep && body.current ? mainScroller(body.current) : null;
    m.content = s && s.childElementCount === 1 ? s.firstElementChild as HTMLElement : null;
    if (!s) return;
    const gap = s.scrollHeight - s.clientHeight - s.scrollTop;
    m.top = s.scrollTop;
    m.glued = s.querySelector('.msgs, .steps') ? m.fresh || gap <= 48 : gap <= 1 && s.scrollTop > 0;
  }, [m]);

  const place = useCallback((v: number) => {
    const el = root.current;
    if (!el) return;
    m.v = v;
    if (m.moving && m.deep && !m.scroller) hold(); // mounted on the way up
    el.style.transform = Math.abs(v - m.full) < 0.3 ? 'none' : `translate3d(0,${(m.full - v).toFixed(2)}px,0)`;
    el.style.visibility = v < 0.5 ? 'hidden' : 'visible';
    if (m.moving && m.scroller && m.content) {
      const s = m.scroller;
      const p = scrollAt({ top: m.top, content: lengthOf(s, m.content), client: s.clientHeight, cut: cutAt(v), glued: m.glued });
      m.content.style.transform = Math.abs(s.scrollTop - p) < 0.5 ? '' : `translate3d(0,${(s.scrollTop - p).toFixed(2)}px,0)`;
    }
    now.current.onMove?.(v, m.target);
  }, [cutAt, hold, m]);

  /** From rest into motion: the content gets its full height, and stays where it is. */
  const lift = useCallback(() => {
    if (m.moving) return;
    m.moving = true;
    const el = root.current, box = body.current;
    if (el) el.style.willChange = 'transform';
    if (!box) return;
    hold();
    box.style.paddingBottom = '0px';
    if (m.scroller) m.scroller.scrollTop = m.glued ? m.scroller.scrollHeight : m.top;
  }, [hold, m]);

  const rest = useCallback(() => {
    const box = body.current, s = m.scroller;
    const cut = cutAt(m.v);
    const p = s && scrollAt({ top: m.top, content: lengthOf(s, m.content), client: s.clientHeight, cut, glued: m.glued });
    m.moving = false;
    if (box) box.style.paddingBottom = `${cut}px`;
    if (m.content) m.content.style.transform = '';
    if (s && p !== null) s.scrollTop = p;
    m.scroller = m.content = null;
    m.fresh = false;
    if (root.current) root.current.style.willChange = '';
    place(m.v);
    if (now.current.want === 'peek' || now.current.want === 'closed') setDeep(false);
    if (now.current.want === 'closed') setLast(null);
  }, [cutAt, m, place, setDeep]);

  const glide = useCallback((to: Snap, vel = 0) => {
    const target = heightOf(to);
    if (m.raf && m.target === target && !vel) return; // on its way there
    m.target = target;
    if (to === 'half' || to === 'full') setDeep(true);
    if (Math.abs(m.target - m.v) < 0.5 && !vel) { if (m.moving || m.v !== m.target) { m.v = m.target; rest(); } else now.current.onMove?.(m.v, m.target); return; }
    lift();
    if (reduced()) { m.v = m.target; rest(); return; }
    m.spring.v = m.v;
    m.spring.vel = vel;
    m.t = performance.now();
    cancelAnimationFrame(m.raf);
    const step = (t: number) => {
      m.raf = 0;
      if (m.held) return;
      m.spring.to(m.target, Math.max(0.001, Math.min(0.05, (t - m.t) / 1000)), 0.36);
      m.t = t;
      if (m.spring.settled(m.target, 0.5)) { m.v = m.target; rest(); return; }
      place(Math.max(0, m.spring.v));
      m.raf = requestAnimationFrame(step);
    };
    m.raf = requestAnimationFrame(step);
  }, [heightOf, lift, m, place, rest, setDeep]);

  // a stop asked for from outside; new content
  const id = shown?.id;
  const first = useRef(true);
  useLayoutEffect(() => { m.fresh = true; }, [id, m]);
  useLayoutEffect(() => {
    if (first.current) { first.current = false; if (want === 'closed') { place(0); return; } }
    if (body.current && !m.moving) body.current.style.paddingBottom = `${cutAt(heightOf(want))}px`;
    if (!m.held) glide(want);
  }, [want, id]); // eslint-disable-line react-hooks/exhaustive-deps

  // the room changes (keyboard, an approval above the field, a longer head): the upper edge stays, then it settles
  useLayoutEffect(() => {
    const el = root.current, head = headBox.current;
    if (!el || !head) return;
    const measure = () => {
      const full = el.offsetHeight, h = head.offsetHeight, by = full - m.full;
      if (!by && h === m.head) return;
      const was = m.full;
      m.full = full;
      m.head = h;
      if (now.current.want === 'closed' && m.v === 0) return place(0);
      if (was) { m.v = Math.max(0, Math.min(full, m.v + by)); pull.v += by; }
      if (!m.held) { m.moving ? place(m.v) : rest(); glide(now.current.want); }
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    ro.observe(head);
    measure();
    return () => { ro.disconnect(); cancelAnimationFrame(m.raf); };
  }, [glide, m, place, pull, rest]);
  // a sheet as high as its content follows it
  const fit = !!shown?.stops.includes('fit');
  useEffect(() => {
    const inner = body.current?.firstElementChild?.firstElementChild;
    if (!fit || !inner) return;
    const ro = new ResizeObserver(() => { if (!m.held && now.current.want !== 'closed' && Math.abs(heightOf(now.current.want) - m.target) > 0.5) glide(now.current.want); });
    ro.observe(inner);
    return () => ro.disconnect();
  }, [fit, id, glide, heightOf, m]);

  // ── the finger ──
  const take = useCallback((y: number) => {
    m.held = true;
    cancelAnimationFrame(m.raf);
    m.raf = 0;
    const all = stops();
    if (all.length > 1 && now.current.shown?.stops.some((s) => s !== 'peek')) setDeep(true);
    lift();
    pull.y = y;
    pull.v = m.v;
    pull.dragged = true;
    pull.speed.clear();
    pull.speed.add(y, performance.now());
  }, [lift, m, pull, setDeep, stops]);
  const drag = useCallback((y: number) => {
    pull.speed.add(y, performance.now());
    place(rubber(pull.v + pull.y - y, stops().at(-1)![1]));
  }, [place, pull, stops]);
  const drop = useCallback((thrown = true) => {
    if (!m.held) return;
    m.held = false;
    const vel = thrown ? pull.speed.get(performance.now()) : 0;
    const to = land(m.v, vel, stops());
    glide(to, Math.max(-4000, Math.min(4000, vel)));
    if (to !== now.current.want) now.current.onSnap(to);
    setTimeout(() => { pull.dragged = false; }, 60); // the click that follows a drag means nothing
  }, [glide, m, pull, stops]);

  const start = useRef<{ id: number; x: number; y: number } | null>(null);
  const onHead = {
    onPointerDown: (e: React.PointerEvent) => {
      if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
      if ((e.target as HTMLElement).closest('input, textarea, select')) return;
      start.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      const s = start.current;
      if (!s || s.id !== e.pointerId) return;
      if (m.held) return drag(e.clientY);
      const dx = e.clientX - s.x, dy = e.clientY - s.y;
      if (Math.abs(dy) < SLOP || Math.abs(dy) < Math.abs(dx)) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      take(e.clientY);
    },
    onPointerUp: () => { start.current = null; drop(); },
    onPointerCancel: () => { start.current = null; drop(false); },
    onClickCapture: (e: React.MouseEvent) => { if (pull.dragged) { e.stopPropagation(); e.preventDefault(); } },
  };

  useEffect(() => {
    const box = body.current;
    if (!box) return;
    let at: { id: number; x: number; y: number; last: number; way: 'open' | 'sheet' | 'content' | 'none'; target: EventTarget | null } | null = null;
    const find = (e: TouchEvent) => [...e.changedTouches].find((t) => t.identifier === at?.id);
    const down = (e: TouchEvent) => {
      if (e.touches.length > 1) { if (at?.way === 'sheet') drop(false); at = null; return; }
      const t = e.touches[0], el = e.target as HTMLElement;
      const field = el.closest('textarea, input, select, [contenteditable=true]');
      at = { id: t.identifier, x: t.clientX, y: t.clientY, last: t.clientY, target: e.target, way: field && (field === document.activeElement || field.matches('[type=range]')) ? 'none' : 'open' };
    };
    const move = (e: TouchEvent) => {
      const t = at && find(e);
      if (!at || !t || at.way === 'none') return;
      const y = t.clientY, by = y - at.last;
      at.last = y;
      if (at.way === 'sheet') { if (e.cancelable) e.preventDefault(); drag(y); return; }
      if (at.way === 'open') {
        const dx = t.clientX - at.x, dy = y - at.y;
        if (Math.hypot(dx, dy) < SLOP) return;
        const marked = getSelection();
        if (Math.abs(dx) > Math.abs(dy) || (marked && !marked.isCollapsed && box.contains(marked.anchorNode))) { at.way = 'none'; return; }
        const s = mainScroller(box);
        const mid = !!s && s.scrollTop > 1 && s.scrollHeight - s.clientHeight - s.scrollTop > 1;
        // upwards the sheet grows first, unless the reader is in the middle of something
        const own = dy > 0 ? !scrolls(at.target, box, -1) : m.v < stops().at(-1)![1] - 1 && !mid && !scrolls(at.target, box, 1, s);
        at.way = own ? 'sheet' : 'content';
        if (own) { if (e.cancelable) e.preventDefault(); take(y); }
        return;
      }
      // scrolled to the top, and the finger goes on: now it pulls the sheet
      if (by > 0 && !scrolls(at.target, box, -1)) { at.way = 'sheet'; if (e.cancelable) e.preventDefault(); take(y); }
    };
    const up = (e: TouchEvent) => { if (at && find(e)) { if (at.way === 'sheet') drop(e.type === 'touchend'); at = null; } };
    box.addEventListener('touchstart', down, { passive: true });
    box.addEventListener('touchmove', move, { passive: false });
    box.addEventListener('touchend', up);
    box.addEventListener('touchcancel', up);
    return () => {
      box.removeEventListener('touchstart', down);
      box.removeEventListener('touchmove', move);
      box.removeEventListener('touchend', up);
      box.removeEventListener('touchcancel', up);
    };
  }, [drag, drop, m, stops, take]);

  // ── the same without a finger ──
  const step = (by: 1 | -1) => {
    const all = stops(), i = all.findIndex(([n]) => n === want);
    onSnap(all[Math.max(0, Math.min(all.length - 1, (i < 0 ? all.length - 1 : i) + by))][0]);
  };
  const top = want !== 'closed' && !!shown && want === (shown.stops.includes('full') ? 'full' : 'half');
  // closed with the focus inside: it goes back to where it came from
  const from = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const el = root.current, here = document.activeElement as HTMLElement | null;
    if (want !== 'closed') { if (here && !el?.contains(here)) from.current = here; return; }
    if (el?.contains(here)) (from.current?.isConnected ? from.current : document.querySelector<HTMLElement>('.ptabs [aria-current]'))?.focus({ preventScroll: true });
  }, [want]);

  return (
    <section ref={root} className={cx('psheet', shown?.fill && 'fill', shown?.className)} data-snap={want} aria-label={shown?.label} aria-hidden={want === 'closed' || undefined} inert={want === 'closed'}>
      <div ref={headBox} className="ps-head" {...onHead}>
        <button
          type="button" className="ps-grab" aria-expanded={want === 'half' || want === 'full'} aria-label={top ? 'Make smaller' : 'Make larger'}
          onClick={() => (top ? step(-1) : step(1))}
          onKeyDown={(e) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); step(e.key === 'ArrowUp' ? 1 : -1); } }}
        ><i /></button>
        {shown?.head ?? null}
        <div className="ps-row" hidden={!!shown?.head || !shown?.title}>
          <h2>{shown?.title}</h2>
          <div className="ps-acts" ref={setActions} />
          <button type="button" className="ib" onClick={() => onSnap('closed')} aria-label="Close"><CloseIcon /></button>
        </div>
      </div>
      <div ref={body} className="ps-body" inert={want === 'peek'}>
        <div className="ps-scroll sheetbody" key={id}>
          <Actions.Provider value={actions}>{shown && (deep || !shown.stops.includes('peek')) ? <div className="ps-in">{shown.body}</div> : null}</Actions.Provider>
        </div>
      </div>
    </section>
  );
}
