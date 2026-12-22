// Panels are modules of the UI. A panel lives in src/panels/<id>/index.tsx and default-exports definePanel({...}).
// It is found by its folder; the shell does not have to be edited to add one.
import type { ComponentType } from 'react';

export interface PanelDef {
  id: string;
  title: string;
  /**
   * dock: an entry in the main navigation that opens the panel in the side area (desktop) or full screen (phone).
   * context: shown in the side area when a thing of one of `kinds` is selected.
   * overlay: always mounted, positions itself (toasts, command input, gauges).
   * settings: a page inside Settings.
   */
  slot: 'dock' | 'context' | 'overlay' | 'settings';
  /** for slot=context: thing kinds this panel describes */
  kinds?: string[];
  /** position among its slot; lower first */
  order?: number;
  /** small inline SVG path data (24x24 viewBox) for the dock */
  icon?: string;
  /** number shown as a badge on the dock entry */
  badge?: () => number;
  component: ComponentType<{ thing?: string }>;
  /** slot=dock: a workspace. It may take the room of the map (desktop) or the whole screen (phone), and scrolls inside itself. */
  wide?: boolean;
  /** a main place: its name is always shown in the dock, and it is among the first tabs on the phone */
  main?: boolean;
}

// A function declaration (hoisted), not a const: the panels import it while this module is still importing them.
export function definePanel(def: PanelDef): PanelDef {
  return def;
}

/** A folder may register further panels next to its default one with `export const more = [definePanel(...)]`. */
const found = import.meta.glob<{ default: PanelDef; more?: PanelDef[] }>('./panels/*/index.tsx', { eager: true });

export const panels: PanelDef[] = Object.values(found)
  .flatMap((m) => [m.default, ...(m.more ?? [])])
  .filter((p): p is PanelDef => !!p?.id)
  .sort((a, b) => (a.order ?? 100) - (b.order ?? 100));

export const panelsIn = (slot: PanelDef['slot']) => panels.filter((p) => p.slot === slot);
export const contextPanelsFor = (kind: string) => panels.filter((p) => p.slot === 'context' && p.kinds?.includes(kind));
