// The one live map view, shared between the map component and the shell (insets, layers). Panels do not need it:
// selecting a thing in the store flies the map there.
import type { AtlasView, Layer } from '../atlas/api.ts';

let view: AtlasView | null = null;
let insets = { top: 0, right: 0, bottom: 0, left: 0 };
let layers: Partial<Record<Layer, boolean>> | null = null;

export function attach(v: AtlasView | null) {
  view = v;
  if (v) {
    v.setInsets(insets);
    if (layers) v.setLayers(layers);
  }
}

export function setInsets(next: typeof insets) {
  if (next.top === insets.top && next.right === insets.right && next.bottom === insets.bottom && next.left === insets.left) return;
  insets = next;
  view?.setInsets(next);
}

export function setLayers(next: Partial<Record<Layer, boolean>>) {
  layers = next;
  view?.setLayers(next);
}

export const currentView = () => view;
