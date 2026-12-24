// The contract between the parts of the map. The world (world.ts) turns things into nested boxes, the engine
// (engine.ts) owns the canvas, the camera and the frame, and layers (agents.ts, links.ts) draw living things on top.
// Everything is plain data and canvas: no React, no DOM besides the canvas itself.
import type { AtlasEvent, Relation, Thing } from '@atlas/protocol';
import type { Layer } from '../atlas/api.ts';
import type { Quad, View } from './view.ts';
import type { Lines } from './links-rules.ts';

/** a box on the ground, in world units; y grows towards the viewer (down the screen) */
export interface Rect { x: number; y: number; w: number; h: number }
export interface Pt { x: number; y: number }

export type NodeKind =
  | 'world' | 'machine'
  /** a pinned folder, large on its machine; its kids are the projects or folders in it */
  | 'pin'
  | 'drive' | 'place' | 'project' | 'area' | 'folder' | 'file'
  /** the strip of apps, models and knowledge of a machine, and one entry of it */
  | 'dock' | 'app'
  /** stands for entries that are not drawn */
  | 'more';

/**
 * One box. A thing can be drawn twice (a pinned folder and the same folder in its drive), so boxes have a key of their
 * own. Nodes are made anew with every change of the data; what has to live on (animation) is kept by key in the engine.
 */
export interface Node {
  key: string;
  /** thing id; null for boxes that stand for no thing */
  id: string | null;
  thing: Thing | null;
  kind: NodeKind;
  name: string;
  /** normalised (paths.ts); null when the thing has none */
  path: string | null;
  parent: Node | null;
  depth: number;
  /** where the box belongs */
  rect: Rect;
  /** where it is drawn now: the engine lets it glide to `rect`. Draw and aim with this one. */
  live: Rect;
  /** height of the header band at the top of the box, world units; kids lie below it */
  head: number;
  kids: Node[];
  /** no: its contents were never asked for. The engine asks once the box is large enough on the screen. */
  listed: boolean;
  /** kind more: how many entries it stands for */
  more: number;
  /** time of the last thing that happened in it, ms */
  last: number;

  // ── written by the engine in every frame ──
  /** number of the frame it was drawn in last */
  frame: number;
  /** size on the screen, CSS px */
  pw: number;
  ph: number;
  /** 0..1: how far it is open, i.e. its kids are shown instead of its own face */
  open: number;
  /** 0..1: opacity it was drawn with */
  shown: number;
  /** 0..1: how far it has risen out of its surroundings, because it is gone into (relief.ts) */
  lift: number;
  /** height of its surface above the one the camera keeps to, world units: pass it to view.at and view.quad (view.ts heightOf) */
  up: number;
  /** By how much its surface begins further to the front than the box, world units: seen from the front a slab stands up
   *  over its back edge, and it must not cover what is written there. surfaceOf in view.ts. */
  back: number;
  /** 1: in front; less, where it lies in the dark below something that has risen */
  lit: number;
}

export interface World {
  root: Node;
  machines: Node[];
  /** every box by key */
  byKey: Map<string, Node>;
  /** the box that stands for a thing first: the pinned one, if there are two */
  byId: Map<string, Node>;
  things: Map<string, Thing>;
  /** all boxes with a path that contain it, deepest first */
  around(path: string): Node[];
  /** the box of a thing, or of its nearest ancestor that has one */
  nodeOf(id: string): Node | null;
}

/** A label or chip asks for its screen box; the first one gets it. */
export interface Box { x: number; y: number; w: number; h: number }

/** a box that has risen: it hides what lies below it and is not in it */
export interface Cover { n: Node; q: Quad }

/** What the engine offers its layers in every frame. Positions on the screen are CSS px. */
export interface Stage {
  /** the boxes that have risen in this frame, the lowest first, and where they lie on the screen */
  covers?: Cover[];
  ctx: CanvasRenderingContext2D;
  view: View;
  world: World;
  /** seconds since the start, and since the last frame (0 for a still) */
  t: number;
  dt: number;
  /** number of the frame */
  frame: number;
  phone: boolean;
  /** the owner asked the system for less motion: no loops, no flights, states only */
  reduced: boolean;
  /** what the panels leave free */
  area: { l: number; t: number; r: number; b: number };
  /** thing ids */
  selected: string | null;
  hover: string | null;
  layers: Record<Layer, boolean>;
  /** the kinds of relation lines the owner wants to see (links-rules.ts); none given: all */
  lines?: Lines;
  /** the deepest box drawn in this frame that contains the path; where two copies are drawn, the larger one */
  at(path: string): Node | null;
  /** the box drawn for a thing, or for its nearest ancestor that is drawn */
  box(id: string): Node | null;
  /** where a thing is on the screen now: agents where they fly, boxes at their middle; null: not on the screen's plane */
  anchor(id: string): { x: number; y: number; r: number } | null;
  /** true: the screen box is free and now taken */
  claim(b: Box): boolean;
  /** something moves: draw the next frame at once */
  busy(): void;
  /** something breathes (a pulse, a slow flow): a calmer frame rate is enough */
  ambient(): void;
  /** something will be different in so many ms: draw a frame then, if the map is at rest */
  later(ms: number): void;
}

/** shown: the line is drawn now; text: the reason in words, to follow "because" */
export interface LineNote { shown: boolean; why: string; text: string }

export interface Hit { id: string; /** what to say about it at the pointer */ tip?: string }

/** A part that draws over the boxes. The engine calls data → event* → (step → draw)* and asks hit from the top layer down. */
export interface MapLayer {
  data(things: Map<string, Thing>, relations: Relation[], world: World): void;
  event(e: AtlasEvent): void;
  /** move on; runs after the boxes were drawn, so node.frame, pw, open and shown are those of this frame */
  step(s: Stage): void;
  draw(s: Stage): void;
  /** words that must not be covered: called once more when all layers are drawn */
  over?(s: Stage): void;
  hit(x: number, y: number, touch: boolean): Hit | null;
  /** the lines only: is the line of a relation drawn, and why or why not */
  explain?(relation: string): LineNote | null;
}
