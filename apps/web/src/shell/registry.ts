// Where the shell puts the panels it finds in the registry (panels.ts).
import { contextPanelsFor, panels, panelsIn } from '../panels.ts';
import type { PanelDef } from '../panels.ts';

/** Panels that stand in the left column on the desktop, in this order (the approved layout). */
export const RAIL = ['attention', 'apps', 'status'];

export const byId = (id: string | null | undefined) => (id ? panels.find((p) => p.id === id) : undefined);
export const railPanels = () => RAIL.map(byId).filter((p): p is PanelDef => !!p);
export const dockPanels = () => panelsIn('dock');
/** overlays that position themselves; the ones in the rail are placed by the shell */
export const overlayPanels = () => panelsIn('overlay').filter((p) => !RAIL.includes(p.id));

/** Context panels for a kind; the generic one when no module describes the kind. */
export function contextFor(kind: string | undefined): PanelDef[] {
  const found = kind ? contextPanelsFor(kind) : [];
  if (found.length) return found;
  const generic = byId('context');
  return generic ? [generic] : [];
}
