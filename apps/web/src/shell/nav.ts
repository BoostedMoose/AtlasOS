// Ways through the map for the shell: fly somewhere, one level out, close what lies over the map, pin a folder.
import type { Thing } from '@atlas/protocol';
import { closeArtifact, useTile } from '../artifact/store.ts';
import { inside, norm } from '../map/paths.ts';
import { useAtlas } from '../state.ts';
import { fire, go, openPanel } from '../ui/actions.ts';
import { currentView, follow, mapHome, useMapView } from './mapview.ts';
import { byId } from './registry.ts';
import { thingOf } from './overlay.ts';

/** The camera goes to a thing, or to the overview; what is selected stays selected. */
export function flyTo(id: string | null) {
  const v = currentView();
  if (!v) return go(id);
  if (!id) return v.home();
  v.focus(id);
  v.mark(useAtlas.getState().selected);
}

/** Whether something stands in the side area, and thus beside the map. "context" is the overview of everything. */
export const sideOpen = (panel: string | null, selected: string | null) => panel === 'context' || byId(panel)?.slot === 'dock' || !!selected;

/** The side area gives the map its room back; the camera stays where it is. */
export function closeSide() {
  openPanel(null);
  if (useAtlas.getState().selected) useAtlas.setState({ selected: null });
}

export function goHome() {
  closeSide();
  mapHome();
}

/** One level out on the map; what lies over it closes first. */
export function goOut() {
  if (useTile.getState().asking) return useTile.setState({ asking: false });
  if (useTile.getState().current) return closeArtifact();
  const { panel, selected } = useAtlas.getState();
  if (panel) return closeSide();
  const { trail } = useMapView.getState();
  if (trail) {
    if (selected) useAtlas.setState({ selected: null });
    return flyTo(trail.at(-2)?.id ?? null);
  }
  go(thingOf(selected)?.parent ?? null);
}

/** Esc: first the thing on top, then the side area, then following, then one level out. */
export function escape() {
  const { panel, selected } = useAtlas.getState();
  if (useTile.getState().current) return goOut();
  if (panel || selected) return closeSide();
  if (useMapView.getState().following) return follow(null);
  goOut();
}

/** Files, the editor and the file manager open what lies in the folders the owner registered; the map shows more. */
export const readable = (path: string | undefined, things: Record<string, Thing>) =>
  !!path && Object.values(things).some((p) => p.kind === 'place' && inside(norm(String(p.attrs.path ?? '?')), norm(path)));

// ── pins ──

const FOLDERS = new Set(['drive', 'place', 'project', 'area', 'folder', 'pin']);

/** the folder a thing stands for, on this machine or a share of it; null: none */
export function folderOf(t: Thing | undefined): string | null {
  if (!t || !FOLDERS.has(t.kind)) return null;
  const path = t.attrs.path ?? t.attrs.mount;
  return typeof path === 'string' && path ? path : null;
}

export const pinAt = (things: Record<string, Thing>, path: string) => {
  const at = norm(path);
  return Object.values(things).find((t) => t.kind === 'pin' && typeof t.attrs.path === 'string' && norm(t.attrs.path) === at);
};

export const togglePin = (path: string) => (pinAt(useAtlas.getState().things, path)
  ? fire('map.unpin', { path }, 'No longer pinned to the overview')
  : fire('map.pin', { path }, 'Pinned: it stays large in the overview'));

/** An action the server knows. An older server, or one that has not said yet, does not list it. */
export const useCan = (name: string) => useAtlas((s) => s.actions.some((a) => a.name === name));
