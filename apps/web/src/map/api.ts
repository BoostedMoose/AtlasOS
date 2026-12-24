// Contract between the map (map/index.ts) and the shell. Data is pushed in; the map never reads React state.
import type { AtlasEvent, Relation, Thing, Voice } from '@atlas/protocol';
import type { Crumb, Layer } from '../atlas/api.ts';

export type { Crumb, Layer } from '../atlas/api.ts';
import type { Lines } from './links-rules.ts';
import type { LineNote } from './types.ts';
export type { Lines, LineType } from './links-rules.ts';
export type { LineNote } from './types.ts';

export interface MapEvents {
  /** the owner tapped or clicked a thing (empty ground: null). The map flies there itself. */
  select: (thing: string | null) => void;
  /** the owner zoomed or moved into another box: the thing that fills the view now; null: the overview */
  enter: (thing: string | null) => void;
  /**
   * A box is open that was never listed. what 'folder': list the folder at path and hand its entries in as folder and
   * file things (parent = thing). 'file': an opened file without a page; add attrs.head or attrs.image. 'thumb': the
   * same for a file tile in view, asked again until it is there.
   */
  need: (thing: string, path: string, what: 'folder' | 'file' | 'thumb') => void;
  /** the way to what fills the view, outermost first */
  trail: (crumbs: Crumb[]) => void;
  /** the owner opened a "+N" tile of a folder; path: the first entry that is not drawn, if known */
  more: (thing: string, path: string | null) => void;
  /** one more step in on an opened file: the owner wants the file itself */
  open: (thing: string) => void;
  /** right click or long press on a thing; at: point of the page, CSS px */
  menu: (thing: string, at: { x: number; y: number }) => void;
  /** the camera began or stopped to follow an agent */
  follow: (agent: string | null) => void;
  /** the owner folded the card of the chosen agent, or opened it again */
  card: (open: boolean) => void;
}

export interface MapView {
  /** Replace the whole picture. Called on every change of things or relations; cheap when little changed. */
  setData(things: Thing[], relations: Relation[]): void;
  /** Something happened: a tool call, a file, a hand-over. */
  pulse(event: AtlasEvent): void;
  /** An agent thinks or writes: its words as they come. Nothing of it is kept. */
  say(voice: Voice): void;
  /** Fly to a thing and mark it selected; null flies to the overview. */
  focus(thing: string | null): void;
  /** Mark a thing as selected without moving the camera. */
  mark(thing: string | null): void;
  /** Light a thing up without selecting it, e.g. while it is hovered elsewhere; null clears. */
  highlight(thing: string | null): void;
  /** The camera goes along with an agent until the owner moves the map; null: stop. */
  follow(agent: string | null): void;
  /** How the camera goes along. subagents: it keeps those at work in view together with their agent (default false). */
  setFollow(opts: { subagents: boolean }): void;
  /** The card with what the chosen agent does: open (default), or folded to a small button. */
  setCard(open: boolean): void;
  home(): void;
  /** Zoom at the middle of the free area; steps > 0: in. */
  zoomBy(steps: number): void;
  setLayers(layers: Partial<Record<Layer, boolean>>): void;
  /** Which kinds of relation lines are drawn (links-rules.ts LINE_TYPES); what is left out stays as it is. */
  setLines(lines: Partial<Lines>): void;
  /** Is the line of a relation drawn right now, and why or why not; null: the map knows no such relation. */
  lineNote(relation: string): LineNote | null;
  /** Free space the map keeps clear, in CSS px (panels float over the canvas). */
  setInsets(insets: { top: number; right: number; bottom: number; left: number }): void;
  /** Something hides the whole map: it draws nothing until it is seen again. */
  setCovered(covered: boolean): void;
  on<K extends keyof MapEvents>(event: K, fn: MapEvents[K]): void;
  destroy(): void;
}

/** canvas fills its parent. remember: keep the order on the map in this browser (default true). */
export type CreateMap = (canvas: HTMLCanvasElement, opts?: { remember?: boolean }) => MapView;
