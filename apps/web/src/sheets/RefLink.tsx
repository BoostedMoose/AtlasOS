// Clicking a sheet element with a ref selects its thing on the map; pointing at it publishes the
// hovered ref (useSheetViewer.hover) for the map to light.
import { createContext, useContext, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { useAtlas } from '../state.ts';
import { refLabel, resolveRef } from './refs.ts';
import { setHoverRef } from './store.ts';

export interface SheetCtx {
  /** the sheet's thing; paths resolve inside its project */
  thing?: string;
  /** called after a ref was followed (the phone viewer closes so the map is visible) */
  onNavigate?: () => void;
}

export const SheetContext = createContext<SheetCtx>({});

export function followRef(ref: string, ctx: SheetCtx) {
  const s = useAtlas.getState();
  const id = resolveRef(ref, ctx.thing, s.things);
  if (!id) { s.toast(`${refLabel(ref)} is not on the map`, 'warn'); return; }
  s.select(id);
  ctx.onNavigate?.();
}

/** Props that make any element a ref: click/Enter follows it, hover lights it. */
export function useRefProps() {
  const ctx = useContext(SheetContext);
  return (ref: string | undefined, className = '') => {
    if (!ref) return { className };
    return {
      className: `${className} sh-has-ref`.trim(),
      role: 'button',
      tabIndex: 0,
      'data-ref': ref,
      onClick: (e: MouseEvent) => { e.stopPropagation(); followRef(ref, ctx); },
      onKeyDown: (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); followRef(ref, ctx); } },
      onPointerEnter: () => setHoverRef(ref, ctx.thing),
      onPointerLeave: () => setHoverRef(null),
    };
  };
}

/** Click and hover handling for HTML that contains `[data-ref]` elements (rendered Markdown). */
export function useDelegatedRefs() {
  const ctx = useContext(SheetContext);
  const target = (e: { target: EventTarget }) => (e.target as Element).closest?.('[data-ref]')?.getAttribute('data-ref') ?? null;
  return {
    onClick: (e: MouseEvent) => { const r = target(e); if (r) { e.preventDefault(); followRef(r, ctx); } },
    onPointerOver: (e: MouseEvent) => setHoverRef(target(e), ctx.thing),
    onPointerLeave: () => setHoverRef(null),
  };
}

export function RefChip({ refId, children }: { refId: string; children?: ReactNode }) {
  const things = useAtlas((s) => s.things);
  const p = useRefProps()(refId, 'sh-chip');
  return <button type="button" {...p}>{children ?? refLabel(refId, things)}</button>;
}
