// The one live map view, shared between the map component and the shell. Panels do not need it: selecting a thing in the
// store flies the map there. What the map tells the shell back is kept in a small store for the views that show it.
import { create } from 'zustand';
import type { Crumb, Layer, MapView } from '../map/api.ts';
import { usePrefs } from '../prefs.ts';

let view: MapView | null = null;
let insets = { top: 0, right: 0, bottom: 0, left: 0 };
let layers: Partial<Record<Layer, boolean>> | null = null;
const covers = new Set<string>();
let covered = false;

interface MapState {
  /** the way to what fills the view, null while there is no map */
  trail: Crumb[] | null;
  /** the agent the camera goes along with */
  following: string | null;
  /** a menu asked for on the map: for which thing, and where on the page */
  menu: { thing: string; x: number; y: number } | null;
}
export const useMapView = create<MapState>(() => ({ trail: null, following: null, menu: null }));

export function attach(v: MapView | null) {
  view = v;
  if (v) {
    v.setInsets(insets);
    if (layers) v.setLayers(layers);
    v.setCovered(covered);
    v.setFollow({ subagents: usePrefs.getState().followSubagents });
    v.setCard(usePrefs.getState().agentCard);
    v.setLines(usePrefs.getState().lines);
  } else useMapView.setState({ trail: null, following: null, menu: null });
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

/** a sheet, a workspace, the file tile or an app hides the whole map: it rests until it is seen again */
export function setCovered(on: boolean, by: 'shell' | 'app' = 'shell') {
  if (on) covers.add(by); else covers.delete(by);
  const next = covers.size > 0;
  if (next === covered) return;
  covered = next;
  view?.setCovered(next);
}

/** the camera goes along with an agent (thing id); null: stop */
export const follow = (agent: string | null) => view?.follow(agent);
usePrefs.subscribe((s) => { view?.setFollow({ subagents: s.followSubagents }); view?.setCard(s.agentCard); view?.setLines(s.lines); });
/** is the line of a relation drawn on the map right now, and why or why not; null: no map, or it does not know */
export const lineNote = (relation: string) => view?.lineNote(relation) ?? null;
export const mapHome = () => view?.home();
export const mapZoom = (steps: number) => view?.zoomBy(steps);
export const highlight = (thing: string | null) => view?.highlight(thing);
export const currentView = () => view;
