// The one live map view, shared between the map component and the shell (insets, layers). Panels do not need it:
// selecting a thing in the store flies the map there. What the map tells the shell back (the trail to the
// selection) and the free part of the screen are kept in a small store for the views that show them.
import { create } from 'zustand';
import type { AtlasView, Crumb, Layer } from '../atlas/api.ts';

let view: AtlasView | null = null;
let insets = { top: 0, right: 0, bottom: 0, left: 0 };
let layers: Partial<Record<Layer, boolean>> | null = null;

/** trail: the way to the selection as the map shows it, null while there is no map; insets: as last set */
export const useMapView = create<{ trail: Crumb[] | null; insets: typeof insets }>(() => ({ trail: null, insets }));

export function attach(v: AtlasView | null) {
  view = v;
  if (v) {
    v.setInsets(insets);
    if (layers) v.setLayers(layers);
  } else useMapView.setState({ trail: null });
}

export function setInsets(next: typeof insets) {
  if (next.top === insets.top && next.right === insets.right && next.bottom === insets.bottom && next.left === insets.left) return;
  insets = next;
  view?.setInsets(next);
  useMapView.setState({ insets: next });
}

export function setLayers(next: Partial<Record<Layer, boolean>>) {
  layers = next;
  view?.setLayers(next);
}

export const currentView = () => view;
