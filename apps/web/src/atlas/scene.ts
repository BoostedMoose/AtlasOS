// From things and relations to a laid-out site. Pure: no DOM, no canvas.
//
// The site, as in the approved mock: every machine is a region. Its drives are outlined areas; places sit
// inside them, folder places in a back row and project places in a front row. A project place is a grid of
// plots (one per project) with a lane for their labels, a plot is divided into tiles (its areas); apps, models
// and knowledge sources stand in slots on a strip along the machine's front edge, below the label lane.
// Things whose parent is not known yet stay on a machine: agents without a project rest on a "No project" pad
// on the strip, a project that is referenced but not scanned yet gets a plain placeholder plot.
//
// Positions are stable. A project place orders its plots once, when its grid is first laid out: what needs the
// owner first, then running agents, then recent activity. The grid is remembered in a LayoutMemory; later a new
// project takes the first free slot and a state change moves nothing. The order is derived again only when the
// grid itself has to change (its column count moves by two or more). The memory outlives the page (index.ts keeps
// it in the browser), so a reload or a restart of the server finds everything where it was.
// The column counts are chosen so that the estate is about as wide as the free part of a desktop screen allows.
import type { Relation, Thing } from '@atlas/protocol';
import type { Crumb } from './api.ts';
import { bytesOf, clamp, hashStr, lastOf, num, str } from './util.ts';

export const PS = 120; // plot size, world units
export const PITCH = 164; // plot grid pitch
export const ALT = { ref: 1, mem: -26, handoff: 36 } as const;
export type LinkType = keyof typeof ALT;

/** room below the last row of plots for their labels (inside the place) */
export const LABEL_LANE = 30;
/** depth of a project place before the centre of its first plot row: the place's name sits in the first 50 */
export const PLOT_Z0 = 110;
/** landmark slots on the strip: width of a slot (glyph and label), depth between strip rows */
export const LM_SLOT = 168;
export const LM_ROW = 64;
/** how far a landmark's glyph reaches back (up the screen) from its foot, in ground units */
export const LM_REACH = 40;
/** the glyph stands this far into its slot; its label starts right of it */
export const LM_INSET = 22;
/** the No project pad on the strip */
const PAD_W = 150;
/**
 * the free part of a desktop screen, as ground width over depth (a 1200 × 880 px area seen at the estate's
 * pitch): project places trade columns for rows while that lets the estate be drawn larger in such an area
 */
const TARGET_ASPECT = 1.22;

const GAP = 12; // between places, between drives
const DM = 6; // drive margin around its places
const MT = 10; // machine margin around its drives
const BACK_TOP = -296; // drive top in the back row (band from here)
const BACK_PLACE_Z0 = -264;
const BACK_PLACE_Z1 = -18;
const BACK_BOTTOM = -12;
const FRONT_PLACE_Z0 = 32;
const BAND = 22;
const MACHINE_GAP = 108;
const DAY = 86400e3;

export interface P3 { x: number; y: number; z: number }
export interface Rect { x0: number; z0: number; x1: number; z1: number }

export interface MachineN extends Rect {
  id: string;
  thing: Thing | null;
  name: string;
  sub: string;
  neutral: boolean;
  drives: DriveN[];
  places: PlaceN[];
  landmarks: LandmarkN[];
  memories: Thing[];
  satellites: Thing[];
  /** agents that belong to no project; they rest on the pad */
  loose: AgentN[];
  pad: Rect | null;
  /** z of the dotted strip line and of the first row of landmarks standing on it */
  stripZ: number;
  appZ: number;
}
export interface DriveN {
  id: string;
  thing: Thing;
  machine: MachineN;
  /** outline (an L when the drive holds places in both rows) */
  poly: [number, number][];
  band: Rect;
  places: PlaceN[];
}
export interface PlaceN extends Rect {
  id: string;
  thing: Thing | null;
  name: string;
  machine: MachineN;
  drive: DriveN | null;
  kind: 'projects' | 'files';
  plots: PlotN[];
  tiles: TileN[];
  cols: number;
  rows: number;
}
export interface PlotN {
  id: string;
  /** null: a placeholder for a project that is referenced but not scanned yet */
  thing: Thing | null;
  name: string;
  place: PlaceN;
  machine: MachineN;
  x: number;
  z: number;
  row: number;
  col: number;
  tiles: TileN[];
  agents: AgentN[];
  memories: Thing[];
  landmarks: LandmarkN[];
  satellites: Thing[];
  /** recency 0..1 */
  act: number;
  last: number;
}
/** An area tile in a plot, or a folder tile in a folder place. */
export interface TileN extends Rect {
  id: string;
  thing: Thing | null;
  name: string;
  plot: PlotN | null;
  place: PlaceN | null;
  cx: number;
  cz: number;
  act: number;
  last: number;
  /** extruded height in the plot */
  h: number;
  /** height drawn in the last frame (the renderer flattens tiles at some levels) */
  top?: number;
  /** >0: this tile stands for that many more areas that do not fit */
  more: number;
}
export interface AgentN {
  id: string;
  thing: Thing;
  plot: PlotN | null;
  machine: MachineN;
  area: TileN | null;
  /** resting offset over the plot when no area is known */
  ox: number;
  oz: number;
}
export interface LandmarkN {
  id: string;
  thing: Thing;
  kind: 'app' | 'model' | 'knowledge';
  machine: MachineN;
  plot: PlotN | null;
  x: number;
  z: number;
  /** ground width right of the glyph that is free for the label */
  room: number;
}
export interface LinkN {
  id: string;
  rel: Relation;
  /** drawable endpoints (the relation's own ends, or their nearest drawn ancestors) */
  a: string;
  b: string;
  type: LinkType;
  /** world path; null when an end moves (an agent) and the path is made per frame */
  pts: P3[] | null;
  len: number[];
  k: number;
  label: string;
  /** an agent and the project it sits on: the map shows that already, the line is not drawn */
  own: boolean;
}

export type Where =
  | { k: 'machine'; m: MachineN }
  | { k: 'drive'; d: DriveN }
  | { k: 'place'; q: PlaceN }
  | { k: 'plot'; p: PlotN }
  | { k: 'tile'; t: TileN }
  | { k: 'agent'; a: AgentN }
  | { k: 'landmark'; l: LandmarkN }
  | { k: 'memory'; p: PlotN | null; m: MachineN }
  | { k: 'satellite'; p: PlotN | null; m: MachineN }
  /** a folder or file below an area or folder tile; chain runs from the tile's child down to the thing */
  | { k: 'kid'; t: TileN; chain: string[] };

export interface Scene {
  machines: MachineN[];
  drives: DriveN[];
  places: PlaceN[];
  plots: PlotN[];
  tiles: TileN[];
  agents: AgentN[];
  landmarks: LandmarkN[];
  links: LinkN[];
  things: Map<string, Thing>;
  children: Map<string, Thing[]>;
  where: Map<string, Where>;
  bounds: Rect;
}

/** ids kept in saved orders although they are gone (they find their place again); beyond that only what exists is saved */
const KEEP_IDS = 5000;
const SAVE_VERSION = 1;

/** Remembers orders and slots between calls, so that the layout only ever grows. */
export class LayoutMemory {
  private orders = new Map<string, { at: Map<string, number>; next: number }>();
  private grids = new Map<string, { cols: number; at: Map<string, number> }>();
  /** not saved: it follows from the rest, and gaps left by what shrank would never close */
  private xs = new Map<string, number>();

  /** The memory as text, for the next page. `live`: whether an id is on the map now. */
  save(live: (id: string) => boolean): string {
    let total = 0;
    for (const o of this.orders.values()) total += o.at.size;
    const orders: Record<string, string[]> = {};
    for (const [key, o] of this.orders) {
      const ids = [...o.at.keys()].filter((id) => total <= KEEP_IDS || live(id)).sort((a, b) => o.at.get(a)! - o.at.get(b)!);
      if (ids.length) orders[key] = ids;
    }
    const grids: Record<string, { cols: number; at: Record<string, number> }> = {};
    for (const [key, g] of this.grids) if (g.at.size) grids[key] = { cols: g.cols, at: Object.fromEntries(g.at) };
    return JSON.stringify({ v: SAVE_VERSION, orders, grids });
  }

  /** From what save() wrote. Anything unreadable, or written by another version, gives an empty memory. */
  static load(text: string | null | undefined): LayoutMemory {
    const mem = new LayoutMemory();
    try {
      const v = JSON.parse(text ?? 'null') as { v: number; orders: Record<string, string[]>; grids: Record<string, { cols: number; at: Record<string, number> }> } | null;
      if (v?.v !== SAVE_VERSION) return mem;
      const orders: typeof mem.orders = new Map(), grids: typeof mem.grids = new Map();
      for (const [key, ids] of Object.entries(v.orders)) {
        if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) return mem;
        orders.set(key, { at: new Map(ids.map((id, i) => [id, i])), next: ids.length });
      }
      for (const [key, g] of Object.entries(v.grids)) {
        const slots = Object.values(g.at);
        if (!Number.isInteger(g.cols) || g.cols < 1 || new Set(slots).size !== slots.length || !slots.every((s) => Number.isInteger(s) && s >= 0)) return mem;
        grids.set(key, { cols: g.cols, at: new Map(Object.entries(g.at)) });
      }
      mem.orders = orders;
      mem.grids = grids;
    } catch { /* an empty memory: the map is laid out as on the first visit */ }
    return mem;
  }

  /** ids in a stable order: first seen sorted by `cmp`, later arrivals appended. */
  order(key: string, ids: string[], cmp: (a: string, b: string) => number = cmpStr): string[] {
    let o = this.orders.get(key);
    if (!o) this.orders.set(key, (o = { at: new Map(), next: 0 }));
    const fresh = ids.filter((id) => !o.at.has(id)).sort(cmp);
    for (const id of fresh) o.at.set(id, o.next++);
    return ids.slice().sort((a, b) => o.at.get(a)! - o.at.get(b)!);
  }

  /**
   * grid slots: kept while the column count stays close to the ideal one; new ids take the lowest free slot.
   * A new grid is filled in the order of `rank` (most important first), so the order reflects the moment the
   * grid was laid out and is not touched by later changes of state.
   */
  slots(key: string, ids: string[], idealCols: number, rank: (a: string, b: string) => number = cmpStr): { cols: number; at: Map<string, number> } {
    let g = this.grids.get(key);
    if (!g || Math.abs(g.cols - idealCols) >= 2) {
      g = { cols: idealCols, at: new Map() };
      ids.slice().sort((a, b) => rank(a, b) || cmpStr(a, b)).forEach((id, i) => g!.at.set(id, i));
      this.grids.set(key, g);
      return g;
    }
    const live = new Set(ids);
    for (const id of [...g.at.keys()]) if (!live.has(id)) g.at.delete(id);
    const used = new Set(g.at.values());
    let free = 0;
    for (const id of ids.filter((x) => !g!.at.has(x)).sort((a, b) => rank(a, b) || cmpStr(a, b))) {
      while (used.has(free)) free++;
      g.at.set(id, free);
      used.add(free);
    }
    return g;
  }

  /** the column count a grid has now, if it has been laid out */
  cols(key: string): number | undefined {
    return this.grids.get(key)?.cols;
  }

  /** a machine keeps its x as long as nothing on its left has grown into it */
  x(key: string, min: number): number {
    const x = Math.max(this.xs.get(key) ?? min, min);
    this.xs.set(key, x);
    return x;
  }
}

const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const slug = (id: string) => id.slice(id.indexOf(':') + 1);
const recency = (now: number, t: number, tau = 1.5 * DAY) => (t > 0 ? clamp(Math.exp(-(now - t) / tau), 0.05, 1) : 0.08);

export function buildScene(thingList: Thing[], relations: Relation[], mem: LayoutMemory, now: number): Scene {
  const things = new Map<string, Thing>();
  for (const t of thingList) things.set(t.id, t);
  const children = new Map<string, Thing[]>();
  for (const t of thingList) {
    if (!t.parent) continue;
    let l = children.get(t.parent);
    if (!l) children.set(t.parent, (l = []));
    l.push(t);
  }
  const where = new Map<string, Where>();
  const kindOf = (id: string | undefined) => (id ? things.get(id)?.kind : undefined);

  // ── machines ──
  const machineMap = new Map<string, MachineN>();
  const mkMachine = (id: string, thing: Thing | null, neutral: boolean): MachineN => {
    const m: MachineN = {
      id, thing, neutral,
      name: neutral ? 'THIS MACHINE' : (thing?.name ?? slug(id)).toUpperCase(),
      sub: neutral ? '' : thing?.summary ?? str(thing?.attrs.host) ?? '',
      drives: [], places: [], landmarks: [], memories: [], satellites: [], loose: [], pad: null,
      x0: 0, x1: 0, z0: 0, z1: 0, stripZ: 0, appZ: 0,
    };
    machineMap.set(id, m);
    return m;
  };
  for (const t of thingList) if (t.kind === 'machine') mkMachine(t.id, t, false);
  const NEUTRAL = '~unplaced';
  /**
   * where things go whose machine is not known (yet): the local machine (agents run where the server runs),
   * else the first machine; only an estate without machines gets a plain region of its own
   */
  const homeMachine = (() => {
    const ms = [...machineMap.values()];
    const local = ms.filter((m) => m.thing?.attrs.local === true).sort((a, b) => cmpStr(a.id, b.id))[0];
    return local ?? ms.sort((a, b) => cmpStr(a.id, b.id))[0] ?? null;
  })();
  const neutral = () => homeMachine ?? machineMap.get(NEUTRAL) ?? mkMachine(NEUTRAL, null, true);

  /** the machine a thing lives on, following parents */
  const machineOf = (t: Thing): MachineN => {
    let cur: Thing | undefined = t;
    for (let i = 0; cur && i < 12; i++) {
      if (cur.kind === 'machine') return machineMap.get(cur.id)!;
      cur = cur.parent ? things.get(cur.parent) : undefined;
    }
    return neutral();
  };
  /** a project id that is not known yet often names its machine ("project:homeserver.puzzle-game") */
  const machineHint = (id: string): MachineN => {
    const s = slug(id).toLowerCase();
    for (const m of machineMap.values()) if (!m.neutral && s.startsWith(slug(m.id).toLowerCase() + '.')) return m;
    return neutral();
  };

  // ── drives ──
  const driveMap = new Map<string, DriveN>();
  for (const t of thingList) {
    if (t.kind !== 'drive') continue;
    const m = machineOf(t);
    const d: DriveN = { id: t.id, thing: t, machine: m, poly: [], band: { x0: 0, z0: 0, x1: 0, z1: 0 }, places: [] };
    driveMap.set(t.id, d);
    m.drives.push(d);
  }

  // ── places ──
  const placeMap = new Map<string, PlaceN>();
  const mkPlace = (id: string, thing: Thing | null, m: MachineN, drive: DriveN | null, kind: PlaceN['kind'], name: string): PlaceN => {
    const q: PlaceN = { id, thing, name, machine: m, drive, kind, plots: [], tiles: [], cols: 2, rows: 1, x0: 0, x1: 0, z0: 0, z1: 0 };
    placeMap.set(id, q);
    m.places.push(q);
    drive?.places.push(q);
    return q;
  };
  for (const t of thingList) {
    if (t.kind !== 'place') continue;
    const drive = t.parent ? driveMap.get(t.parent) ?? null : null;
    const m = drive ? drive.machine : machineOf(t);
    const hasProjects = (children.get(t.id) ?? []).some((c) => c.kind === 'project');
    const kind = t.attrs.kind === 'projects' || hasProjects ? 'projects' : 'files';
    mkPlace(t.id, t, m, drive, kind, t.name);
  }
  /** projects that sit on no known place gather in one plain place per machine */
  const loosePlace = (m: MachineN) =>
    placeMap.get('~loose:' + m.id) ?? mkPlace('~loose:' + m.id, null, m, null, 'projects', 'other projects');
  /** projects that are referenced (by an agent, an area) before their place has been scanned */
  const unscannedPlace = (m: MachineN) =>
    placeMap.get('~unscanned:' + m.id) ?? mkPlace('~unscanned:' + m.id, null, m, null, 'projects', 'not scanned yet');

  // ── plots ──
  const plotMap = new Map<string, PlotN>();
  const mkPlot = (id: string, thing: Thing | null, q: PlaceN): PlotN => {
    const last = thing ? lastOf(thing) : 0;
    const hinted = slug(id), mslug = slug(q.machine.id) + '.';
    const p: PlotN = {
      id, thing, name: thing?.name ?? (hinted.toLowerCase().startsWith(mslug.toLowerCase()) ? hinted.slice(mslug.length) : hinted), place: q, machine: q.machine,
      x: 0, z: 0, row: 0, col: 0, tiles: [], agents: [], memories: [], landmarks: [], satellites: [],
      act: recency(now, last), last,
    };
    plotMap.set(id, p);
    q.plots.push(p);
    return p;
  };
  for (const t of thingList) {
    if (t.kind !== 'project') continue;
    const q = t.parent ? placeMap.get(t.parent) : undefined;
    mkPlot(t.id, t, q && q.kind === 'projects' ? q : loosePlace(q ? q.machine : machineOf(t)));
  }
  /** the plot a thing belongs to; a project that is referenced but unknown gets a placeholder plot */
  const plotFor = (parent: string | undefined): PlotN | null => {
    if (!parent) return null;
    const p = plotMap.get(parent);
    if (p) return p;
    if (parent.startsWith('project:') && !things.has(parent)) return mkPlot(parent, null, unscannedPlace(machineHint(parent)));
    return null;
  };

  // ── areas and folders: tiles ──
  const areaKids = new Map<PlotN, Thing[]>();
  const folderKids = new Map<PlaceN, Thing[]>();
  for (const t of thingList) {
    if (t.kind === 'area') {
      const p = plotFor(t.parent) ?? plotFor('project:?');
      const l = areaKids.get(p!) ?? [];
      l.push(t);
      areaKids.set(p!, l);
    } else if (t.kind === 'folder' && t.parent && placeMap.get(t.parent)?.kind === 'files') {
      const q = placeMap.get(t.parent)!;
      const l = folderKids.get(q) ?? [];
      l.push(t);
      folderKids.set(q, l);
    }
  }

  // ── agents, landmarks, memory, everything else ──
  const agents: AgentN[] = [];
  const landmarks: LandmarkN[] = [];
  for (const t of thingList) {
    switch (t.kind) {
      case 'agent': {
        const plot = plotFor(t.parent);
        const m = plot ? plot.machine : t.parent && machineMap.has(t.parent) ? machineMap.get(t.parent)! : t.parent ? machineOf(t) : neutral();
        const h = hashStr(t.id);
        const a: AgentN = { id: t.id, thing: t, plot, machine: m, area: null, ox: ((h & 255) / 255 - 0.5) * 50, oz: (((h >> 8) & 255) / 255 - 0.5) * 50 };
        if (!plot) { a.ox *= (PAD_W - 40) / 50; a.oz *= 0.6; }
        agents.push(a);
        if (plot) plot.agents.push(a);
        else m.loose.push(a);
        break;
      }
      case 'app': case 'model': case 'knowledge': {
        const plot = kindOf(t.parent) === 'project' || t.parent?.startsWith('project:') ? plotFor(t.parent) : null;
        const m = plot ? plot.machine : machineOf(t);
        const l: LandmarkN = { id: t.id, thing: t, kind: t.kind as LandmarkN['kind'], machine: m, plot, x: 0, z: 0, room: 0 };
        landmarks.push(l);
        m.landmarks.push(l);
        plot?.landmarks.push(l);
        break;
      }
      case 'memory': {
        const plot = plotFor(t.parent);
        const m = plot ? plot.machine : machineOf(t);
        (plot ? plot.memories : m.memories).push(t);
        where.set(t.id, { k: 'memory', p: plot, m });
        break;
      }
      case 'machine': case 'drive': case 'place': case 'project': case 'area':
        break;
      case 'folder': case 'file':
        // folders and files below an area or a folder are drawn when that tile opens; elsewhere they are satellites
        if (t.parent && (kindOf(t.parent) === 'area' || kindOf(t.parent) === 'folder' || placeMap.get(t.parent)?.kind === 'files')) break;
      // falls through
      default: {
        let cur: Thing | undefined = t;
        let plot: PlotN | null = null;
        for (let i = 0; cur && i < 12 && !plot; i++) {
          plot = plotMap.get(cur.id) ?? null;
          cur = cur.parent ? things.get(cur.parent) : undefined;
        }
        const m = plot ? plot.machine : machineOf(t);
        (plot ? plot.satellites : m.satellites).push(t);
        where.set(t.id, { k: 'satellite', p: plot, m });
      }
    }
  }

  // ── layout, machine by machine, left to right ──
  const tiles: TileN[] = [];
  const machineIds = mem.order('machines', [...machineMap.keys()].filter((id) => id !== NEUTRAL), (a, b) => {
    const A = machineMap.get(a)!.thing!, B = machineMap.get(b)!.thing!;
    return (B.attrs.local === true ? 1 : 0) - (A.attrs.local === true ? 1 : 0) || cmpStr(A.name, B.name);
  });
  if (machineMap.has(NEUTRAL)) machineIds.push(NEUTRAL);
  const colsOf = chooseCols(machineIds.map((id) => machineMap.get(id)!), mem, folderKids);
  let cursor = 0;
  for (const id of machineIds) {
    const m = machineMap.get(id)!;
    layoutMachine(m, mem.x('m:' + id, cursor), mem, now, areaKids, folderKids, tiles, colsOf);
    cursor = m.x1 + MACHINE_GAP;
  }

  // ── register everything for lookups ──
  const machines = machineIds.map((id) => machineMap.get(id)!);
  for (const m of machines) {
    where.set(m.id, { k: 'machine', m });
    for (const d of m.drives) where.set(d.id, { k: 'drive', d });
    for (const q of m.places) {
      where.set(q.id, { k: 'place', q });
      for (const p of q.plots) where.set(p.id, { k: 'plot', p });
    }
  }
  for (const t of tiles) if (t.thing && !t.more) where.set(t.id, { k: 'tile', t });
  for (const l of landmarks) where.set(l.id, { k: 'landmark', l });
  for (const a of agents) {
    const area = str(a.thing.attrs.area);
    if (area && a.plot) a.area = a.plot.tiles.find((t) => t.id === area || t.thing?.attrs.path === area || t.name === area) ?? null;
    where.set(a.id, { k: 'agent', a });
  }
  // folders and files below tiles: found through their parent chain
  for (const t of thingList) {
    if (where.has(t.id) || (t.kind !== 'folder' && t.kind !== 'file')) continue;
    const chain: string[] = [];
    let cur: Thing | undefined = t;
    for (let i = 0; cur && i < 24; i++) {
      const w = where.get(cur.id);
      if (w && w.k === 'tile') {
        where.set(t.id, { k: 'kid', t: w.t, chain: chain.reverse() });
        break;
      }
      chain.push(cur.id);
      cur = cur.parent ? things.get(cur.parent) : undefined;
    }
  }

  const places = machines.flatMap((m) => m.places);
  const plots = places.flatMap((q) => q.plots);
  const drives = machines.flatMap((m) => m.drives).filter((d) => d.places.length);
  const scene: Scene = {
    machines, drives, places, plots, tiles, agents, landmarks, links: [], things, children, where,
    bounds: {
      x0: Math.min(...machines.map((m) => m.x0), 0), x1: Math.max(...machines.map((m) => m.x1), 0),
      z0: Math.min(...machines.map((m) => m.z0), 0), z1: Math.max(...machines.map((m) => m.z1), 0),
    },
  };
  scene.links = buildLinks(scene, relations);
  return scene;
}

/** what matters to the owner, first: someone waiting, then agents at work, then recent activity */
export function plotRank(p: PlotN): [number, number, number] {
  let waiting = 0, running = 0;
  for (const a of p.agents) {
    const st = a.thing.state;
    if (st === 'waiting') waiting++;
    else if (st === 'running' || st === 'starting') running++;
  }
  return [waiting ? 1 : 0, running, p.last];
}
const cmpRank = (A: [number, number, number], B: [number, number, number]) => B[0] - A[0] || B[1] - A[1] || B[2] - A[2];

const filesWidth = (q: PlaceN, folderKids: Map<PlaceN, Thing[]>) => {
  const gb = num(q.thing?.attrs.sizeGb) ?? (folderKids.get(q) ?? []).reduce((s, f) => s + bytesOf(f) / 1e9, 0);
  return 160 + 20 * Math.round(clamp(Math.log10(gb + 1), 0, 4) * 1.3);
};
const placeWidth = (cols: number) => 208 + (cols - 1) * PITCH;
/** room at the left end of the strip: the No project pad if any, and the word "apps" */
const padRoom = (m: MachineN) => (m.loose.length ? PAD_W + 12 : 0) + (m.landmarks.length ? 40 : 0);
/** the strip holds its landmarks in two rows at most: a machine is at least that wide */
const stripWidth = (m: MachineN) => padRoom(m) + Math.max(1, Math.ceil(m.landmarks.length / 2)) * LM_SLOT;

/**
 * Column counts for the project places. Each starts a little wider than square; while the estate would be drawn
 * larger in a desktop's free area, the place whose narrowing helps most gives up a column (never becoming
 * taller than wide). Grids that exist keep their column count unless the ideal one moves by two (LayoutMemory).
 */
function chooseCols(machines: MachineN[], mem: LayoutMemory, folderKids: Map<PlaceN, Thing[]>): Map<string, number> {
  const cols = new Map<string, number>();
  const places = new Map<string, PlaceN>();
  for (const m of machines) for (const q of m.places) {
    if (q.kind !== 'projects') continue;
    const n = q.plots.length;
    places.set(q.id, q);
    cols.set(q.id, n <= 1 ? 1 : clamp(Math.ceil(Math.sqrt(n * 1.8)), 2, 8));
  }
  const live = (q: PlaceN) => {
    const ideal = cols.get(q.id)!, had = mem.cols('plots:' + q.id);
    return had !== undefined && Math.abs(had - ideal) < 2 ? had : ideal;
  };
  const size = (m: MachineN) => {
    let back = 0, front = 0, rows = 1, hasBack = false;
    for (const q of m.places) {
      if (q.kind === 'files') { back += filesWidth(q, folderKids) + GAP + 2 * DM; hasBack = true; continue; }
      const c = live(q);
      front += placeWidth(c) + GAP + 2 * DM;
      rows = Math.max(rows, Math.ceil(q.plots.length / c));
    }
    const w = Math.max(back, front, stripWidth(m), 360) + 2 * MT;
    const per = Math.max(1, Math.floor((w - 2 * MT - padRoom(m)) / LM_SLOT));
    const lmRows = Math.max(1, Math.ceil(m.landmarks.length / per));
    const d = (hasBack ? -BACK_TOP : 0) + 2 * MT + FRONT_PLACE_Z0 + rows * PITCH + LABEL_LANE + 22 + LM_REACH + (lmRows - 1) * LM_ROW + 36;
    return { w, d };
  };
  const total = () => {
    let W = -MACHINE_GAP, D = 0;
    for (const m of machines) { const s = size(m); W += s.w + MACHINE_GAP; D = Math.max(D, s.d); }
    return { W, D };
  };
  // the estate is fitted into a free area of TARGET_ASPECT: what has to fit is the larger of W and D·aspect
  const span = () => { const t = total(); return Math.max(t.W, t.D * TARGET_ASPECT); };
  for (let guard = 0; guard < 64; guard++) {
    const now = span();
    let best: { id: string; s: number } | null = null;
    for (const [id, c] of cols) {
      const n = places.get(id)!.plots.length, c2 = c - 1;
      if (c2 < 1 || Math.ceil(n / c2) > c2 + 1) continue;
      cols.set(id, c2);
      const s = span();
      cols.set(id, c);
      if (s < now - 1 && (!best || s < best.s)) best = { id, s };
    }
    if (!best) break;
    cols.set(best.id, cols.get(best.id)! - 1);
  }
  return cols;
}

function layoutMachine(
  m: MachineN, x0: number, mem: LayoutMemory, now: number,
  areaKids: Map<PlotN, Thing[]>, folderKids: Map<PlaceN, Thing[]>, tiles: TileN[], colsOf: Map<string, number>,
) {
  // sizes first
  for (const q of m.places) {
    if (q.kind === 'projects') {
      const ids = q.plots.map((p) => p.id);
      const byId = new Map(q.plots.map((p) => [p.id, plotRank(p)]));
      const g = mem.slots('plots:' + q.id, ids, colsOf.get(q.id) ?? 2, (a, b) => cmpRank(byId.get(a)!, byId.get(b)!));
      q.cols = g.cols;
      let maxSlot = 0;
      for (const p of q.plots) {
        const s = g.at.get(p.id)!;
        p.col = s % g.cols;
        p.row = Math.floor(s / g.cols);
        maxSlot = Math.max(maxSlot, s);
      }
      q.rows = q.plots.length ? Math.floor(maxSlot / g.cols) + 1 : 1;
      q.x1 = placeWidth(q.cols);
      q.z1 = PLOT_Z0 + PS / 2 + (q.rows - 1) * PITCH + 14 + LABEL_LANE;
    } else {
      q.x1 = filesWidth(q, folderKids);
      q.z1 = BACK_PLACE_Z1 - BACK_PLACE_Z0;
    }
  }
  const byName = (list: PlaceN[]) => {
    const order = mem.order('places:' + m.id, list.map((q) => q.id), (a, b) => cmpStr(list.find((q) => q.id === a)!.name.toLowerCase(), list.find((q) => q.id === b)!.name.toLowerCase()));
    return order.map((id) => list.find((q) => q.id === id)!);
  };
  const driveOrder = mem.order('drives:' + m.id, m.drives.map((d) => d.id));
  m.drives.sort((a, b) => driveOrder.indexOf(a.id) - driveOrder.indexOf(b.id));

  // the rows: folder places at the back, project places at the front; a drive with both becomes an L
  interface Seg { d: DriveN | null; back: PlaceN[]; front: PlaceN[]; start: number; bEnd: number; fEnd: number }
  const segs: Seg[] = [];
  for (const d of m.drives) {
    if (!d.places.length) continue;
    segs.push({ d, back: byName(d.places.filter((q) => q.kind === 'files')), front: byName(d.places.filter((q) => q.kind === 'projects')), start: 0, bEnd: 0, fEnd: 0 });
  }
  const loose = byName(m.places.filter((q) => !q.drive));
  for (const q of loose) segs.push({ d: null, back: q.kind === 'files' ? [q] : [], front: q.kind === 'projects' ? [q] : [], start: 0, bEnd: 0, fEnd: 0 });

  // sizes are known (x1, z1 hold width and depth until the places are positioned)
  const frontZ0 = (s: Seg) => (s.back.length ? FRONT_PLACE_Z0 - 20 : FRONT_PLACE_Z0);
  let frontBottom = FRONT_PLACE_Z0 + PITCH;
  for (const s of segs) for (const q of s.front) frontBottom = Math.max(frontBottom, frontZ0(s) + q.z1);
  const driveBottom = frontBottom + 8;
  const width = (list: PlaceN[]) => list.reduce((w, q) => w + q.x1, 0) + GAP * Math.max(0, list.length - 1) + DM * 2;

  let bx = x0 + MT, fx = x0 + MT;
  for (const s of segs) {
    if (s.back.length && s.front.length) bx = fx = Math.max(bx, fx);
    s.start = s.back.length ? bx : fx;
    if (s.back.length) { s.bEnd = bx + width(s.back); bx = s.bEnd + GAP; }
    if (s.front.length) { s.fEnd = fx + width(s.front); fx = s.fEnd + GAP; }
  }
  // the back row takes the full width of the front row: the first L-shaped drive gets the room, as in the mock
  const firstL = segs.findIndex((s) => s.back.length && s.front.length && s.d);
  if (firstL >= 0 && fx > bx && segs.slice(firstL + 1).every((s) => !s.front.length)) {
    const extra = fx - bx;
    segs[firstL].bEnd += extra;
    for (const s of segs.slice(firstL + 1)) if (s.back.length) { s.start += extra; s.bEnd += extra; }
    bx += extra;
  }
  let hasBack = false;
  for (const s of segs) {
    const z0f = frontZ0(s);
    if (s.back.length) {
      hasBack = true;
      let c = s.start + DM;
      for (const q of s.back) { const w = q.x1, d = q.z1; q.x0 = c; q.x1 = c + w; q.z0 = BACK_PLACE_Z0; q.z1 = BACK_PLACE_Z0 + d; c += w + GAP; }
    }
    if (s.front.length) {
      let c = (s.back.length ? s.start : s.start) + DM;
      for (const q of s.front) { const w = q.x1, d = q.z1; q.x0 = c; q.x1 = c + w; q.z0 = z0f; q.z1 = z0f + d; c += w + GAP; }
    }
    const d = s.d;
    if (!d) continue;
    const { start, bEnd, fEnd } = s;
    if (s.back.length && s.front.length) {
      d.poly = [[start, BACK_TOP], [bEnd, BACK_TOP], [bEnd, 0], [fEnd, 0], [fEnd, driveBottom], [start, driveBottom]];
      if (bEnd === fEnd) d.poly = [[start, BACK_TOP], [bEnd, BACK_TOP], [bEnd, driveBottom], [start, driveBottom]];
      d.band = { x0: start, x1: bEnd, z0: BACK_TOP, z1: BACK_TOP + BAND };
    } else if (s.back.length) {
      d.poly = [[start, BACK_TOP], [bEnd, BACK_TOP], [bEnd, BACK_BOTTOM], [start, BACK_BOTTOM]];
      d.band = { x0: start, x1: bEnd, z0: BACK_TOP, z1: BACK_TOP + BAND };
    } else {
      d.poly = [[start, 0], [fEnd, 0], [fEnd, driveBottom], [start, driveBottom]];
      d.band = { x0: start, x1: fEnd, z0: 0, z1: BAND };
    }
  }
  m.x0 = x0;
  m.x1 = Math.max(bx - GAP, fx - GAP, x0 + MT + stripWidth(m), x0 + 360 - MT) + MT;
  m.z0 = hasBack ? BACK_TOP - MT : -MT;
  // below the label lane: the strip line, then the landmarks, whose glyphs reach back to the line at most
  m.stripZ = driveBottom + 14;
  m.appZ = m.stripZ + LM_REACH;

  // plots and their tiles
  for (const q of m.places) {
    for (const p of q.plots) {
      p.x = q.x0 + 104 + p.col * PITCH;
      p.z = q.z0 + PLOT_Z0 + p.row * PITCH;
      buildAreaTiles(p, areaKids.get(p) ?? [], mem, now, tiles);
    }
    if (q.kind === 'files') buildFolderTiles(q, folderKids.get(q) ?? [], mem, now, tiles);
  }

  // the No project pad sits at the left end of the strip
  const sx0 = m.x0 + MT, sx1 = m.x1 - MT;
  m.pad = m.loose.length ? { x0: sx0 + 4, x1: sx0 + PAD_W, z0: m.stripZ + 8, z1: m.appZ + 26 } : null;

  // landmarks stand in slots on the strip, filled from the right; an app takes the free slot nearest to the
  // front of its project. Each slot holds the glyph and its label, so labels on the strip never meet.
  const order = mem.order('landmarks:' + m.id, m.landmarks.map((l) => l.id), (a, b) => {
    const rank = (id: string) => ['app', 'model', 'knowledge'].indexOf(m.landmarks.find((l) => l.id === id)!.kind);
    return rank(a) - rank(b) || cmpStr(a, b);
  });
  const lms = order.map((id) => m.landmarks.find((l) => l.id === id)!);
  const per = Math.max(1, Math.floor((sx1 - sx0 - padRoom(m)) / LM_SLOT));
  const rows = Math.max(1, Math.ceil(lms.length / per));
  const taken = new Set<number>();
  const slotX = (i: number) => sx1 - (i % per + 1) * LM_SLOT + LM_INSET;
  const put = (l: LandmarkN, i: number) => {
    taken.add(i);
    l.x = slotX(i);
    l.z = m.appZ + Math.floor(i / per) * LM_ROW;
    l.room = LM_SLOT - LM_INSET * 2;
  };
  for (const l of lms) {
    if (!l.plot || l.plot.machine !== m) continue;
    let best = -1, bd = Infinity;
    for (let i = 0; i < per; i++) if (!taken.has(i) && Math.abs(slotX(i) - l.plot.x - 40) < bd) { bd = Math.abs(slotX(i) - l.plot.x - 40); best = i; }
    if (best >= 0) put(l, best);
  }
  let next = 0;
  for (const l of lms) {
    if (l.room) continue;
    while (taken.has(next)) next++;
    put(l, next);
  }
  m.z1 = m.appZ + (rows - 1) * LM_ROW + 36;
}

/** where an agent rests when it is not over an area: over its plot, or on its machine's No project pad */
export function restOf(a: AgentN): { x: number; z: number } {
  if (a.plot) return { x: a.plot.x + a.ox, z: a.plot.z + a.oz };
  const p = a.machine.pad;
  if (p) return { x: (p.x0 + p.x1) / 2 + a.ox, z: (p.z0 + p.z1) / 2 + a.oz };
  return { x: (a.machine.x0 + a.machine.x1) / 2 + a.ox, z: (a.machine.z0 + a.machine.z1) / 2 + a.oz };
}

function buildAreaTiles(p: PlotN, areas: Thing[], mem: LayoutMemory, now: number, out: TileN[]) {
  const ids = mem.order('areas:' + p.id, areas.map((a) => a.id), (a, b) => cmpStr(slug(a).toLowerCase(), slug(b).toLowerCase()));
  const MAX = 16;
  const shown = ids.length > MAX ? ids.slice(0, MAX - 1) : ids;
  const n = shown.length + (ids.length > MAX ? 1 : 0);
  if (!n) return;
  const cols = n <= 2 ? n : n <= 4 ? 2 : n <= 9 ? 3 : 4;
  const rows = Math.ceil(n / cols);
  const inset = 12, gap = 7, inner = PS - inset * 2;
  const tw = (inner - (cols - 1) * gap) / cols, td = (inner - (rows - 1) * gap) / rows;
  const byId = new Map(areas.map((a) => [a.id, a]));
  for (let i = 0; i < n; i++) {
    const c = i % cols, r = Math.floor(i / cols);
    const x0 = p.x - PS / 2 + inset + c * (tw + gap), z0 = p.z - PS / 2 + inset + r * (td + gap);
    const more = i === shown.length ? ids.length - shown.length : 0;
    const thing = more ? null : byId.get(shown[i])!;
    const last = thing ? lastOf(thing) : 0;
    const act = more ? 0.1 : recency(now, last);
    const t: TileN = {
      id: thing ? thing.id : p.id + '#more', thing, name: thing ? thing.name : '+' + more, plot: p, place: null,
      x0, z0, x1: x0 + tw, z1: z0 + td, cx: x0 + tw / 2, cz: z0 + td / 2, act, last, h: 3 + act * 20, more,
    };
    p.tiles.push(t);
    out.push(t);
  }
}

function buildFolderTiles(q: PlaceN, folders: Thing[], mem: LayoutMemory, now: number, out: TileN[]) {
  const ids = mem.order('folders:' + q.id, folders.map((f) => f.id), (a, b) => bytesOf(folders.find((f) => f.id === b)!) - bytesOf(folders.find((f) => f.id === a)!) || cmpStr(a, b));
  const MAX = 12;
  const shown = ids.slice(0, MAX);
  const n = shown.length;
  if (!n) return;
  const byId = new Map(folders.map((f) => [f.id, f]));
  const rowsN = n <= 2 ? 1 : n <= 6 ? 2 : 3;
  const per = Math.ceil(n / rowsN);
  const rows: string[][] = [];
  for (let i = 0; i < n; i += per) rows.push(shown.slice(i, i + per));
  const ix0 = q.x0 + 12, ix1 = q.x1 - 12, iz0 = q.z0 + 40, iz1 = q.z1 - 12, gap = 8;
  const rh = rows.length === 2 ? [0.56, 0.44] : rows.map(() => 1 / rows.length);
  let z = iz0;
  rows.forEach((r, ri) => {
    const d = (iz1 - iz0 - gap * (rows.length - 1)) * rh[ri];
    const sizes = r.map((id) => bytesOf(byId.get(id)!));
    const total = sizes.reduce((s, x) => s + x, 0) || 1;
    const wts = sizes.map((s) => Math.sqrt(Math.max(s, total * 0.03)));
    const wsum = wts.reduce((s, x) => s + x, 0);
    const W = ix1 - ix0 - gap * (r.length - 1);
    let x = ix0;
    r.forEach((id, i) => {
      const thing = byId.get(id)!;
      const w = (W * wts[i]) / wsum;
      const last = lastOf(thing);
      const t: TileN = {
        id, thing, name: thing.name, plot: null, place: q, x0: x, z0: z, x1: x + w, z1: z + d, cx: x + w / 2, cz: z + d / 2,
        act: recency(now, last, 3 * DAY), last, h: 2, more: 0,
      };
      q.tiles.push(t);
      out.push(t);
      x += w + gap;
    });
    z += d + gap;
  });
}

// ── links ──

function linkType(kind: string): LinkType {
  return kind === 'memory' ? 'mem' : kind === 'handoff' ? 'handoff' : 'ref';
}

/** the nearest thing that is drawn: the thing itself or an ancestor */
export function drawnAncestor(scene: Scene, id: string): string | null {
  let cur: string | undefined = id;
  for (let i = 0; cur && i < 24; i++) {
    const w = scene.where.get(cur);
    if (w) {
      if (w.k === 'kid') return w.t.id;
      if (w.k === 'satellite') return w.p ? w.p.id : w.m.id;
      if (w.k === 'drive') return cur;
      return cur;
    }
    cur = scene.things.get(cur)?.parent;
  }
  return null;
}

/** the level the map shows a thing at: estate → place / project → area → folder → file */
export type Mode = 'estate' | 'machine' | 'drive' | 'place' | 'project' | 'folder' | 'file' | 'agent' | 'app';
export interface Located {
  mode: Mode;
  m: MachineN | null;
  d: DriveN | null;
  q: PlaceN | null;
  p: PlotN | null;
  t: TileN | null;
  /** folders (and the file) below the tile, outermost first */
  chain: string[];
  a: AgentN | null;
  l: LandmarkN | null;
}
const NOWHERE: Located = { mode: 'estate', m: null, d: null, q: null, p: null, t: null, chain: [], a: null, l: null };

/** where on the map a thing is shown and at which level; a thing that is not drawn takes its drawn ancestor's */
export function locate(sc: Scene, id: string): Located | null {
  const w = sc.where.get(id);
  if (!w) {
    const up = drawnAncestor(sc, id);
    return !up || up === id ? null : locate(sc, up);
  }
  const base: Located = { ...NOWHERE, chain: [] };
  switch (w.k) {
    case 'machine': return { ...base, mode: 'machine', m: w.m };
    case 'drive': return { ...base, mode: 'drive', d: w.d, m: w.d.machine };
    case 'place': return { ...base, mode: 'place', q: w.q, m: w.q.machine };
    case 'plot': return { ...base, mode: 'project', p: w.p, q: w.p.place, m: w.p.machine };
    case 'tile': return { ...base, mode: 'folder', t: w.t, p: w.t.plot, q: w.t.place ?? w.t.plot!.place, m: (w.t.plot ?? { machine: w.t.place!.machine }).machine };
    case 'kid': {
      const th = sc.things.get(id)!;
      const isFile = th.kind !== 'folder' && !(sc.children.get(id)?.length);
      return { ...base, mode: isFile ? 'file' : 'folder', t: w.t, chain: w.chain, p: w.t.plot, q: w.t.place ?? w.t.plot!.place, m: (w.t.plot ?? { machine: w.t.place!.machine }).machine };
    }
    case 'agent': return { ...base, mode: 'agent', a: w.a, p: w.a.plot, q: w.a.plot?.place ?? null, m: w.a.machine };
    case 'landmark': return { ...base, mode: 'app', l: w.l, m: w.l.machine };
    case 'memory': case 'satellite':
      return w.p ? { ...base, mode: 'project', p: w.p, q: w.p.place, m: w.p.machine } : { ...base, mode: 'machine', m: w.m };
  }
}

/**
 * the way to a selection, outermost first: machine › place › project › area › folders › file (and the agent or
 * app, or the selected thing itself when the map shows it at its ancestor). Drives are left out: they are the
 * outlines places sit in, not a level of their own; a selected drive still ends the trail.
 */
export function trailOf(sc: Scene, at: Located | null, id: string | null): Crumb[] {
  const out: Crumb[] = [];
  const add = (t: Thing | null | undefined) => { if (t && !out.some((c) => c.id === t.id)) out.push({ id: t.id, name: t.name, kind: t.kind }); };
  if (at) {
    add(at.m?.thing);
    add(at.q?.thing);
    add(at.p?.thing);
    add(at.t?.thing);
    for (const k of at.chain) add(sc.things.get(k));
    add(at.a?.thing);
    add(at.l?.thing);
  }
  if (id) add(sc.things.get(id));
  return out;
}

/** where a drawn thing sits in the world (agents: their resting place; the renderer animates them) */
export function anchorOf(scene: Scene, id: string): P3 | null {
  const w = scene.where.get(id);
  if (!w) return null;
  switch (w.k) {
    case 'plot': return { x: w.p.x, y: 6, z: w.p.z };
    case 'tile': return { x: w.t.cx, y: w.t.plot ? w.t.h : 2, z: w.t.cz };
    case 'landmark': return { x: w.l.x, y: 46, z: w.l.z };
    case 'place': return { x: (w.q.x0 + w.q.x1) / 2, y: 2, z: (w.q.z0 + w.q.z1) / 2 };
    case 'drive': return { x: (w.d.band.x0 + w.d.band.x1) / 2, y: 0, z: (w.d.band.z0 + w.d.band.z1) / 2 };
    case 'machine': return { x: (w.m.x0 + w.m.x1) / 2, y: 0, z: (w.m.z0 + w.m.z1) / 2 };
    case 'memory': return w.p ? { x: w.p.x, y: ALT.mem, z: w.p.z } : { x: w.m.x0 + 60, y: ALT.mem, z: w.m.stripZ };
    case 'satellite': return w.p ? { x: w.p.x, y: 6, z: w.p.z } : { x: (w.m.x0 + w.m.x1) / 2, y: 0, z: w.m.stripZ };
    case 'agent': {
      const a = w.a, t = a.area;
      if (t) return { x: t.cx, y: t.h + 18, z: t.cz };
      const r = restOf(a);
      return { x: r.x, y: 26, z: r.z };
    }
    case 'kid': return { x: w.t.cx, y: w.t.h, z: w.t.cz };
  }
}

export function arcPts(a: P3, b: P3, peak: number, n = 28): P3[] {
  const pts: P3[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    pts.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t + Math.sin(t * Math.PI) * peak, z: a.z + (b.z - a.z) * t });
  }
  return pts;
}

export function lengths(pts: P3[]): number[] {
  const len = [0];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    len.push(len[i - 1] + Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z));
  }
  return len;
}

function laneZ(p: PlotN, dir: number): number {
  const q = p.place, top = q.z0 + PLOT_Z0 + p.row * PITCH - PS / 2;
  if (dir > 0) return p.row === q.rows - 1 ? top + PS + 7 : top + PS + (PITCH - PS) / 2;
  return p.row === 0 ? top - 10 : top - (PITCH - PS) / 2;
}
function streetX(q: PlaceN, x: number): number {
  const c = clamp(Math.round((x - (q.x0 + 104)) / PITCH - 0.5), -1, q.cols - 1);
  return q.x0 + 104 + (c + 0.5) * PITCH;
}

/** orthogonal route between two plots: out of the plot, along the lanes between rows, into the other plot */
function routePlots(A: PlotN, B: PlotN, y: number, k: number): P3[] {
  const off = ((k % 7) - 3) * 6;
  const ax = A.x + off, bx = B.x + off;
  const dirA = B.z > A.z + 1 ? 1 : B.z < A.z - 1 ? -1 : 1;
  const dirB = B.z > A.z + 1 ? -1 : B.z < A.z - 1 ? 1 : 1;
  const zA = laneZ(A, dirA) + off * 0.55, zB = laneZ(B, dirB) + off * 0.55;
  const eA = A.z + (dirA * PS) / 2, eB = B.z + (dirB * PS) / 2;
  const pts: P3[] = [{ x: ax, y: 3, z: eA }, { x: ax, y, z: eA }, { x: ax, y, z: zA }];
  if (Math.abs(zA - zB) > 1) {
    let xJ: number;
    if (A.place === B.place) xJ = streetX(B.place, ax < bx ? bx - PITCH / 2 : bx + PITCH / 2);
    else xJ = A.place.x1 < B.place.x0 ? A.place.x1 + 14 + off * 0.3 : A.place.x0 - 14 + off * 0.3;
    pts.push({ x: xJ, y, z: zA }, { x: xJ, y, z: zB });
  }
  pts.push({ x: bx, y, z: zB }, { x: bx, y, z: eB }, { x: bx, y: 3, z: eB });
  return pts;
}

function buildLinks(scene: Scene, relations: Relation[]): LinkN[] {
  const out: LinkN[] = [];
  const pairCount = new Map<string, number>();
  for (const rel of relations) {
    if (rel.status === 'dismissed') continue;
    const a = drawnAncestor(scene, rel.from), b = drawnAncestor(scene, rel.to);
    if (!a || !b || a === b) continue;
    const type = linkType(rel.kind);
    const pair = a < b ? a + '|' + b : b + '|' + a;
    const n = pairCount.get(pair) ?? 0;
    pairCount.set(pair, n + 1);
    const k = (hashStr(rel.id) + n * 3) % 7;
    const label = str(rel.attrs?.label) ?? (rel.evidence ? rel.evidence.split(/[·(]/)[0].trim() : rel.kind);
    const wa = scene.where.get(a)!, wb = scene.where.get(b)!;
    const own = (wa.k === 'agent' && wa.a.plot?.id === b) || (wb.k === 'agent' && wb.a.plot?.id === a);
    let pts: P3[] | null = null;
    if (wa.k === 'agent' || wb.k === 'agent') pts = null;
    else if (wa.k === 'plot' && wb.k === 'plot') pts = routePlots(wa.p, wb.p, ALT[type], k);
    else {
      const A = anchorOf(scene, a)!, B = anchorOf(scene, b)!;
      const d = Math.hypot(B.x - A.x, B.z - A.z);
      pts = arcPts(A, B, type === 'mem' ? -(14 + d * 0.08) : 30 + d * 0.2);
    }
    out.push({ id: rel.id, rel, a, b, type, pts, len: pts ? lengths(pts) : [], k, label, own });
  }
  return out;
}
