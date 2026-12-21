// From things and relations to a laid-out site. Pure: no DOM, no canvas.
//
// The site, as in the approved mock: every machine is a region. Its drives are outlined areas; places sit
// inside them, folder places in a back row and project places in a front row. A project place is a grid of
// plots (one per project), a plot is divided into tiles (its areas), apps, models and knowledge sources stand
// on a strip along the machine's front edge. Things whose parent is unknown go to a neutral region.
//
// Positions are stable: orders and grid slots come from ids (sorted on first sight) and are remembered in a
// LayoutMemory, so adding a thing or changing its state never moves anything that was already there.
import type { Relation, Thing } from '@atlas/protocol';
import { bytesOf, clamp, hashStr, lastOf, num, str } from './util.ts';

export const PS = 120; // plot size, world units
export const PITCH = 164; // plot grid pitch
export const ALT = { ref: 1, mem: -26, handoff: 36 } as const;
export type LinkType = keyof typeof ALT;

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
  /** z of the dotted strip line and of the landmarks standing on it */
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
  /** null: a placeholder for a project that is referenced but not (yet) known */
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

/** Remembers orders and slots between calls, so that the layout only ever grows. */
export class LayoutMemory {
  private orders = new Map<string, { at: Map<string, number>; next: number }>();
  private grids = new Map<string, { cols: number; at: Map<string, number> }>();
  private xs = new Map<string, number>();

  /** ids in a stable order: first seen sorted by `cmp`, later arrivals appended. */
  order(key: string, ids: string[], cmp: (a: string, b: string) => number = cmpStr): string[] {
    let o = this.orders.get(key);
    if (!o) this.orders.set(key, (o = { at: new Map(), next: 0 }));
    const fresh = ids.filter((id) => !o.at.has(id)).sort(cmp);
    for (const id of fresh) o.at.set(id, o.next++);
    return ids.slice().sort((a, b) => o.at.get(a)! - o.at.get(b)!);
  }

  /** grid slots: kept while the column count stays close to the ideal one; new ids take the lowest free slot. */
  slots(key: string, ids: string[], idealCols: number): { cols: number; at: Map<string, number> } {
    let g = this.grids.get(key);
    if (!g || Math.abs(g.cols - idealCols) >= 2) {
      g = { cols: idealCols, at: new Map() };
      ids.slice().sort(cmpStr).forEach((id, i) => g!.at.set(id, i));
      this.grids.set(key, g);
      return g;
    }
    const live = new Set(ids);
    for (const id of [...g.at.keys()]) if (!live.has(id)) g.at.delete(id);
    const used = new Set(g.at.values());
    let free = 0;
    for (const id of ids.filter((x) => !g!.at.has(x)).sort(cmpStr)) {
      while (used.has(free)) free++;
      g.at.set(id, free);
      used.add(free);
    }
    return g;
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
      name: neutral ? 'UNPLACED' : (thing?.name ?? slug(id)).toUpperCase(),
      sub: neutral ? 'parent not found' : thing?.summary ?? str(thing?.attrs.host) ?? '',
      drives: [], places: [], landmarks: [], memories: [], satellites: [],
      x0: 0, x1: 0, z0: 0, z1: 0, stripZ: 0, appZ: 0,
    };
    machineMap.set(id, m);
    return m;
  };
  for (const t of thingList) if (t.kind === 'machine') mkMachine(t.id, t, false);
  const NEUTRAL = '~unplaced';
  const neutral = () => machineMap.get(NEUTRAL) ?? mkMachine(NEUTRAL, null, true);

  /** the machine a thing lives on, following parents */
  const machineOf = (t: Thing): MachineN => {
    let cur: Thing | undefined = t;
    for (let i = 0; cur && i < 12; i++) {
      if (cur.kind === 'machine') return machineMap.get(cur.id)!;
      cur = cur.parent ? things.get(cur.parent) : undefined;
    }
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
    placeMap.get('~loose:' + m.id) ?? mkPlace('~loose:' + m.id, null, m, null, 'projects', m.neutral ? 'not found' : 'other projects');

  // ── plots ──
  const plotMap = new Map<string, PlotN>();
  const mkPlot = (id: string, thing: Thing | null, q: PlaceN): PlotN => {
    const last = thing ? lastOf(thing) : 0;
    const p: PlotN = {
      id, thing, name: thing?.name ?? slug(id), place: q, machine: q.machine,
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
    if (parent.startsWith('project:') && !things.has(parent)) return mkPlot(parent, null, loosePlace(neutral()));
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
        agents.push(a);
        plot?.agents.push(a);
        break;
      }
      case 'app': case 'model': case 'knowledge': {
        const plot = kindOf(t.parent) === 'project' || t.parent?.startsWith('project:') ? plotFor(t.parent) : null;
        const m = plot ? plot.machine : machineOf(t);
        const l: LandmarkN = { id: t.id, thing: t, kind: t.kind as LandmarkN['kind'], machine: m, plot, x: 0, z: 0 };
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
  let cursor = 0;
  for (const id of machineIds) {
    const m = machineMap.get(id)!;
    layoutMachine(m, mem.x('m:' + id, cursor), mem, now, areaKids, folderKids, tiles);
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

function layoutMachine(
  m: MachineN, x0: number, mem: LayoutMemory, now: number,
  areaKids: Map<PlotN, Thing[]>, folderKids: Map<PlaceN, Thing[]>, tiles: TileN[],
) {
  // sizes first
  for (const q of m.places) {
    if (q.kind === 'projects') {
      const ids = q.plots.map((p) => p.id);
      const ideal = clamp(Math.ceil(Math.sqrt(ids.length * 1.8)), 2, 8);
      const g = mem.slots('plots:' + q.id, ids, ideal);
      q.cols = g.cols;
      let maxSlot = 0;
      for (const p of q.plots) {
        const s = g.at.get(p.id)!;
        p.col = s % g.cols;
        p.row = Math.floor(s / g.cols);
        maxSlot = Math.max(maxSlot, s);
      }
      q.rows = q.plots.length ? Math.floor(maxSlot / g.cols) + 1 : 1;
      q.x1 = 208 + (q.cols - 1) * PITCH;
      q.z1 = PITCH * q.rows;
    } else {
      const gb = num(q.thing?.attrs.sizeGb) ?? (folderKids.get(q) ?? []).reduce((s, f) => s + bytesOf(f) / 1e9, 0);
      q.x1 = 160 + 20 * Math.round(clamp(Math.log10(gb + 1), 0, 4) * 1.3);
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
  m.x1 = Math.max(bx, fx, x0 + 360) - GAP + MT;
  m.z0 = hasBack ? BACK_TOP - MT : -MT;
  m.stripZ = driveBottom + 14;
  m.appZ = driveBottom + 44;
  m.z1 = driveBottom + 78;

  // plots and their tiles
  for (const q of m.places) {
    for (const p of q.plots) {
      p.x = q.x0 + 104 + p.col * PITCH;
      p.z = q.z0 + 90 + p.row * PITCH;
      buildAreaTiles(p, areaKids.get(p) ?? [], mem, now, tiles);
    }
    if (q.kind === 'files') buildFolderTiles(q, folderKids.get(q) ?? [], mem, now, tiles);
  }

  // landmarks on the strip: an app stands in front of its project, the rest fill in from the right
  const order = mem.order('landmarks:' + m.id, m.landmarks.map((l) => l.id), (a, b) => {
    const rank = (id: string) => ['app', 'model', 'knowledge'].indexOf(m.landmarks.find((l) => l.id === id)!.kind);
    return rank(a) - rank(b) || cmpStr(a, b);
  });
  const lms = order.map((id) => m.landmarks.find((l) => l.id === id)!);
  const SPACE = 128;
  let right = m.x1 - 70;
  for (const l of lms) {
    l.z = m.appZ;
    if (l.plot && l.plot.machine === m) l.x = l.plot.x + 40;
    else { l.x = right; right -= SPACE; }
  }
  const sorted = lms.slice().sort((a, b) => a.x - b.x || order.indexOf(a.id) - order.indexOf(b.id));
  for (let i = 1; i < sorted.length; i++) if (sorted[i].x - sorted[i - 1].x < SPACE) sorted[i].x = sorted[i - 1].x + SPACE;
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
      if (a.plot) return { x: a.plot.x + a.ox, y: 26, z: a.plot.z + a.oz };
      return { x: (a.machine.x0 + a.machine.x1) / 2 + a.ox, y: 40, z: (a.machine.z0 + a.machine.z1) / 2 + a.oz };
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
  const q = p.place, top = q.z0 + 90 + p.row * PITCH - PS / 2;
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
    let pts: P3[] | null = null;
    if (wa.k === 'agent' || wb.k === 'agent') pts = null;
    else if (wa.k === 'plot' && wb.k === 'plot') pts = routePlots(wa.p, wb.p, ALT[type], k);
    else {
      const A = anchorOf(scene, a)!, B = anchorOf(scene, b)!;
      const d = Math.hypot(B.x - A.x, B.z - A.z);
      pts = arcPts(A, B, type === 'mem' ? -(14 + d * 0.08) : 30 + d * 0.2);
    }
    out.push({ id: rel.id, rel, a, b, type, pts, len: pts ? lengths(pts) : [], k, label });
  }
  return out;
}
