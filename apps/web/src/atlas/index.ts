// The map: a plain canvas map of things and relations, with HTML labels on top. See api.ts for the contract.
import type { AtlasView, CreateAtlas, Crumb } from './api.ts';
import { AtlasRenderer, type ZoomLevel } from './render.ts';

export type { AtlasView, Crumb, Layer } from './api.ts';

/** where this browser keeps the positions on the map */
const LAYOUT_KEY = 'atlas.layout';
const layout = {
  load: () => { try { return localStorage.getItem(LAYOUT_KEY); } catch { return null; } },
  save: (text: string) => { try { localStorage.setItem(LAYOUT_KEY, text); } catch { /* private mode: for this page only */ } },
};

type Fns = {
  select: ((thing: string | null) => void)[];
  zoom: ((level: ZoomLevel, thing: string | null) => void)[];
  need: ((thing: string, path: string, what: 'folder' | 'file' | 'thumb') => void)[];
  trail: ((crumbs: Crumb[]) => void)[];
  more: ((thing: string, path: string | null) => void)[];
  open: ((thing: string) => void)[];
};

export const createAtlas: CreateAtlas = (canvas, labels, opts) => {
  const fns: Fns = { select: [], zoom: [], need: [], trail: [], more: [], open: [] };
  const r = new AtlasRenderer(canvas, labels, {
    select: (id) => { for (const fn of fns.select) fn(id); },
    zoom: (level, id) => { for (const fn of fns.zoom) fn(level, id); },
    need: (id, path, what) => { for (const fn of fns.need) fn(id, path, what); },
    trail: (crumbs) => { for (const fn of fns.trail) fn(crumbs); },
    more: (id, path) => { for (const fn of fns.more) fn(id, path); },
    open: (id) => { for (const fn of fns.open) fn(id); },
    ...(opts?.remember === false ? {} : { layout }),
  });
  const view: AtlasView = {
    setData: (things, relations) => r.setData(things, relations),
    pulse: (event) => r.pulse(event),
    focus: (thing) => r.focus(thing),
    highlight: (thing) => r.highlight(thing),
    setLayers: (layers) => r.setLayers(layers),
    on: ((event: keyof Fns, fn: (...args: never[]) => void) => {
      (fns[event] as unknown[] | undefined)?.push(fn);
      // a listener that comes late starts with what is shown now
      if (event === 'trail') (fn as (crumbs: Crumb[]) => void)(r.trail);
      if (event === 'need') r.ask();
    }) as AtlasView['on'],
    setInsets: (insets) => r.setInsets(insets),
    destroy: () => r.destroy(),
  };
  return view;
};
