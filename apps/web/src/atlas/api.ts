// Contract between the map renderer (src/atlas/index.ts) and the shell. The renderer is plain canvas code:
// it gets data pushed in and never reads React state, so live updates do not re-render the app.
import type { AtlasEvent, Relation, Thing } from '@atlas/protocol';

export type Layer = 'projects' | 'agents' | 'apps' | 'memory' | 'links' | 'files';
/** one step of the breadcrumb trail */
export interface Crumb { id: string; name: string; kind: string }

export interface AtlasView {
  /** Replace the whole picture. Called on every change of things or relations; must be cheap when little changed. */
  setData(things: Thing[], relations: Relation[]): void;
  /** Draw something happening: a travelling signal from event.thing to event.to, a pulse on event.thing. */
  pulse(event: AtlasEvent): void;
  /** Fly to a thing and mark it selected; null returns to the estate view. */
  focus(thing: string | null): void;
  /**
   * Light a thing up without selecting it or moving the camera, e.g. while a sheet element that stands for it is
   * hovered elsewhere in the UI. A thing that is not drawn itself lights up its nearest drawn ancestor. null clears.
   */
  highlight(thing: string | null): void;
  setLayers(layers: Partial<Record<Layer, boolean>>): void;
  /** select: the owner clicked a thing (or empty space: null). zoom: the semantic zoom level changed. */
  on(event: 'select', fn: (thing: string | null) => void): void;
  on(event: 'zoom', fn: (level: 'estate' | 'project' | 'detail', thing: string | null) => void): void;
  /**
   * need: the map shows a level it has no data for. what 'folder': an area, folder or folder place without
   * contents; list the folder at path and hand its entries in as folder and file things (parent = thing).
   * what 'file': an opened file without a preview; add attrs.head (its first lines) or attrs.image (a URL).
   * what 'thumb': the same for a file tile in view, nobody opened it; asked again in every frame until it is there.
   */
  on(event: 'need', fn: (thing: string, path: string, what: 'folder' | 'file' | 'thumb') => void): void;
  /** trail: the way to the selection changed, outermost first (machine › place › project › area › folders › file) */
  on(event: 'trail', fn: (crumbs: Crumb[]) => void): void;
  /** more: the owner opened a "+N" tile of a project or folder; path: the first entry that is not drawn, if known */
  on(event: 'more', fn: (thing: string, path: string | null) => void): void;
  /** open: one more step in on an opened file, or a click on its page: the owner wants the file itself */
  on(event: 'open', fn: (thing: string) => void): void;
  /** Free space the map should keep clear, in CSS px (panels float over the canvas). */
  setInsets(insets: { top: number; right: number; bottom: number; left: number }): void;
  destroy(): void;
}

/**
 * canvas: the drawing surface (fills its parent). labels: an empty element over it for HTML labels.
 * remember: keep the positions on the map in this browser, so a new page looks like the last one (default true).
 */
export type CreateAtlas = (canvas: HTMLCanvasElement, labels: HTMLElement, opts?: { remember?: boolean }) => AtlasView;
