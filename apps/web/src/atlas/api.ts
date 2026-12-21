// Contract between the Atlas renderer (src/atlas/index.ts) and the shell. The renderer is plain canvas code:
// it gets data pushed in and never reads React state, so live updates do not re-render the app.
import type { AtlasEvent, Relation, Thing } from '@atlas/protocol';

export type Layer = 'projects' | 'agents' | 'apps' | 'memory' | 'links' | 'files';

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
  /** Free space the map should keep clear, in CSS px (panels float over the canvas). */
  setInsets(insets: { top: number; right: number; bottom: number; left: number }): void;
  destroy(): void;
}

/** canvas: the drawing surface (fills its parent). labels: an empty element over it for HTML labels. */
export type CreateAtlas = (canvas: HTMLCanvasElement, labels: HTMLElement) => AtlasView;
