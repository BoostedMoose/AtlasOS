// The Atlas: a plain canvas map of things and relations, with HTML labels on top. See api.ts for the contract.
import type { AtlasView, CreateAtlas } from './api.ts';
import { AtlasRenderer, type ZoomLevel } from './render.ts';

export type { AtlasView, Layer } from './api.ts';

export const createAtlas: CreateAtlas = (canvas, labels) => {
  const selectFns: ((thing: string | null) => void)[] = [];
  const zoomFns: ((level: ZoomLevel, thing: string | null) => void)[] = [];
  const r = new AtlasRenderer(canvas, labels, {
    select: (id) => { for (const fn of selectFns) fn(id); },
    zoom: (level, id) => { for (const fn of zoomFns) fn(level, id); },
  });
  const view: AtlasView = {
    setData: (things, relations) => r.setData(things, relations),
    pulse: (event) => r.pulse(event),
    focus: (thing) => r.focus(thing),
    highlight: (thing) => r.highlight(thing),
    setLayers: (layers) => r.setLayers(layers),
    on: ((event: 'select' | 'zoom', fn: (...args: never[]) => void) => {
      if (event === 'select') selectFns.push(fn as (thing: string | null) => void);
      else zoomFns.push(fn as (level: ZoomLevel, thing: string | null) => void);
    }) as AtlasView['on'],
    setInsets: (insets) => r.setInsets(insets),
    destroy: () => r.destroy(),
  };
  return view;
};
