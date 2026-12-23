// Turns the things of the store into nested boxes.
//
// All paths of the estate form one tree of folders (Spot): what the server publishes with a path (drives, places,
// projects, areas, folders) and what was listed on demand (shell/overlay.ts), with the folders between them. A region is
// a view into that tree: a pinned folder stands large on its machine and appears once more where it lies on its drive,
// with the same contents. Below the regions stand the drives, below those a strip with everything that has no folder.
//
// A box counts as listed when its thing says so (attrs.listed) or when files or listed folders hang on it.
import type { Thing } from '@atlas/protocol';
import { num, shortName, str } from '../atlas/util.ts';
import { norm } from './paths.ts';
import type { Node, NodeKind, Rect, World } from './types.ts';
import { cellRects, cellsFor, shelves, shelvesHeight, type Cells, type Shelf } from './world-grid.ts';

export interface WorldOpts {
  /** the free area is taller than wide: machines and regions stand in one column */
  tall: boolean;
  /** remembers the place of every box between two builds, so that nothing jumps when something is added. Plain data. */
  memory: Map<string, unknown>;
  now?: number;
}

/** entries of a folder that are drawn; the rest stands behind "+N" */
const MOST = 60;
const MORE = '\u0001more';
const DAY = 86400e3;
/** a project in which something happened lately is drawn larger */
const LIVELY = 4 * DAY;

/** a folder or file of the estate */
interface Spot {
  path: string;
  name: string;
  /** what it is remembered by among its siblings */
  tok: string;
  /** the path as it is written on its machine, with forward slashes */
  raw: string;
  up: Spot | null;
  kids: Spot[];
  /** the thing that says best what this is */
  own: Thing | null;
  /** every thing at this path */
  ids: string[];
  listed: boolean;
  /** the boxes that stand for it, the pinned one first */
  boxes: Node[];
  /** 1: has projects in it, 0: has not; unknown: -1 */
  leads: number;
}

const RANK: Record<string, number> = { file: 1, folder: 2, drive: 3, area: 4, place: 5, project: 6 };
const paths = new WeakMap<Thing, { p: string; raw: string }>();
/** where the last name of a path begins, minus one; -1: a root */
const cutOf = (p: string) => {
  const i = p.lastIndexOf('/');
  return p.startsWith('//') && p.indexOf('/', p.indexOf('/', 2) + 1) < 0 ? -1 : i;
};
const byName = new Intl.Collator('en', { numeric: true, sensitivity: 'base' }).compare;
/** good enough to choose which entries of a crowded folder are drawn, and far cheaper */
const quick = (a: Spot, b: Spot) => (a.tok < b.tok ? -1 : 1);
const spotName = (a: Spot, b: Spot) => byName(a.name, b.name);

/** the last world built with a memory, and the things it was made of */
const built = new WeakMap<Map<string, unknown>, { of: Thing[]; tall: boolean; day: number; core: boolean; world: World }>();
/** what moves over the boxes and changes none of them */
const ABOVE = new Set(['agent', 'subagent', 'core', 'memory']);

/** the box of a thing, or of its nearest ancestor that has one */
const finder = (byId: Map<string, Node>, things: Map<string, Thing>) => (id: string): Node | null => {
  for (let cur: string | undefined = id, i = 0; cur && i < 64; i++) {
    const n = byId.get(cur);
    if (n) return n;
    cur = things.get(cur)?.parent;
  }
  return null;
};

/** the last time something happened to a thing, 0 when it does not say */
const happened = (t: Thing | null) => (t ? Math.max(num(t.attrs.lastActivity) ?? 0, num(t.attrs.modified) ?? 0, num(t.attrs.lastCommit) ?? 0) : 0);

const driveName = (t: Thing) => {
  const mount = str(t.attrs.mount) ?? '';
  return /^[a-z]:/i.test(mount) && !t.name.toLowerCase().includes(mount.slice(0, 2).toLowerCase()) ? `${t.name} (${mount.slice(0, 2)})` : t.name;
};

const headOf = (r: Rect) => Math.min(r.h * 0.17, Math.sqrt(r.w * r.h) * 0.072);

export function buildWorld(list: Thing[], opts: WorldOpts): World {
  const { tall, memory } = opts, now = opts.now ?? Date.now();
  const things = new Map<string, Thing>();
  const of: Thing[] = [];
  let core = false;
  for (const t of list) { things.set(t.id, t); if (!ABOVE.has(t.kind)) of.push(t); else if (t.kind === 'core') core = true; }
  // most changes are agents at work: the boxes stay what they are
  const day = Math.floor(now / DAY), was = built.get(memory);
  if (was && was.tall === tall && was.day === day && was.core === core && was.of.length === of.length && was.of.every((t, i) => t === of[i])) return { ...was.world, things, nodeOf: finder(was.world.byId, things) };

  // ── machines ──
  const machines = list.filter((t) => t.kind === 'machine').sort((a, b) => Number(b.attrs.local === true) - Number(a.attrs.local === true) || (a.id < b.id ? -1 : 1));
  const home = machines[0]?.id ?? '';
  const machineOf = (t: Thing | undefined): string => {
    for (let i = 0; t && i < 24; i++) { if (t.kind === 'machine') return t.id; t = t.parent ? things.get(t.parent) : undefined; }
    return home;
  };

  // ── the tree of folders ──
  const spots = new Map<string, Spot>();
  const spotAt = (p: string, raw: string): Spot => {
    let s = spots.get(p);
    if (s) return s;
    const cut = cutOf(p);
    s = { path: p, name: raw.slice(cut + 1, p.length) || '/', tok: p.slice(cut + 1), raw: raw.slice(0, p.length), up: null, kids: [], own: null, ids: [], listed: false, boxes: [], leads: -1 };
    spots.set(p, s);
    if (cut >= 0) (s.up = spotAt(p.slice(0, cut), raw)).kids.push(s);
    return s;
  };
  const drives = list.filter((t) => t.kind === 'drive');
  // a share that is a drive as well is one folder, whatever it is called by
  const shares = drives.flatMap((t) => { const r = str(t.attrs.remote), m = str(t.attrs.mount); return r && m && /^[\\/]{2}/.test(r) ? [{ from: norm(r), to: norm(m), raw: m.replace(/\\/g, '/').replace(/\/$/, '') }] : []; });
  const canon = (p: string, raw: string): { p: string; raw: string } => {
    if (p.startsWith('//')) for (const s of shares) if (p === s.from || p.startsWith(s.from + '/')) return { p: s.to + p.slice(s.from.length), raw: s.raw + raw.slice(s.from.length) };
    return { p, raw };
  };
  const place = (t: Thing, deep = 0): { p: string; raw: string } | null => {
    let at = paths.get(t);
    if (!at) {
      const said = str(t.attrs.path) ?? (t.kind === 'drive' ? str(t.attrs.mount) : undefined);
      if (said) paths.set(t, (at = { p: norm(said), raw: said.replace(/\\/g, '/') }));
      else {
        const up = t.parent ? things.get(t.parent) : undefined, base = up && deep < 24 ? place(up, deep + 1) : null;
        return base && { p: `${base.p}/${/^[a-z]:|^\/\//.test(base.p) ? t.name.toLowerCase() : t.name}`, raw: `${base.raw.slice(0, base.p.length)}/${t.name}` };
      }
    }
    return at.p.startsWith('//') ? canon(at.p, at.raw) : at;
  };
  const adrift: Thing[] = [];
  let under = '';
  for (const t of list) {
    const rank = RANK[t.kind];
    if (!rank) {
      const at = t.kind === 'pin' && t.attrs.listed !== undefined ? place(t) : null;
      if (at) spotAt(at.p, at.raw).listed = true;
      continue;
    }
    const at = place(t);
    if (!at) { adrift.push(t); continue; }
    const s = spotAt(at.p, at.raw);
    s.ids.push(t.id);
    if (!s.own || rank > RANK[s.own.kind]) s.own = t;
    if (t.attrs.listed !== undefined) s.listed = true;
    if (t.parent && t.parent !== under && (t.kind === 'file' || (t.kind === 'folder' && t.source === 'overlay' && !t.attrs.way))) {
      under = t.parent;
      const up = things.get(t.parent), upAt = up && RANK[up.kind] ? place(up) : null;
      if (upAt) spotAt(upAt.p, upAt.raw).listed = true;
    }
  }
  const leads = (s: Spot): boolean => {
    if (s.leads < 0) { s.leads = 0; if (s.own?.kind === 'project' || s.kids.some(leads)) s.leads = 1; }
    return s.leads === 1;
  };
  /** id of a folder between two known ones: what it gets once its parent is listed */
  const idOf = (s: Spot): string | null => {
    if (s.own) return s.own.id;
    const up = s.up && idOf(s.up);
    return up ? `folder:${/^folder:/.test(up) ? up.slice(7) : up}/${s.name}` : null;
  };

  // ── boxes ──
  const byKey = new Map<string, Node>(), byId = new Map<string, Node>();
  const make = (key: string, id: string | null, thing: Thing | null, kind: NodeKind, name: string, parent: Node | null, rect: Rect): Node => {
    const n: Node = {
      key, id, thing, kind, name, path: null, parent, depth: parent ? parent.depth + 1 : 0, rect, live: { x: rect.x, y: rect.y, w: rect.w, h: rect.h },
      head: 0, kids: [], listed: true, more: 0, last: happened(thing), frame: 0, pw: 0, ph: 0, open: 0, shown: 0, lift: 0, up: 0, back: 0, lit: 1,
    };
    byKey.set(key, n);
    if (id && !byId.has(id)) byId.set(id, n);
    parent?.kids.push(n);
    return n;
  };
  /** a box stands for a path, and for every thing there */
  const settle = (n: Node, s: Spot) => {
    s.boxes.push(n);
    for (const id of s.ids) if (id !== n.id && !byId.has(id)) byId.set(id, n);
  };
  const boxOf = (key: string, s: Spot, kind: NodeKind, name: string, parent: Node, rect: Rect): Node => {
    const n = make(key, idOf(s), s.own, kind, name, parent, rect);
    n.path = s.path;
    n.listed = s.listed || kind === 'file';
    n.head = headOf(rect);
    settle(n, s);
    return n;
  };
  const room = (n: Node): { x: number; y: number; w: number; h: number; gap: number } => {
    const r = n.rect, pad = Math.min(r.w, r.h) * 0.026;
    return { x: r.x + pad, y: r.y + n.head, w: r.w - 2 * pad, h: r.h - n.head - pad, gap: pad * 0.85 };
  };

  const used = new Set<string>();
  const recall = <T>(key: string): T | undefined => { used.add(key); return memory.get(key) as T | undefined; };
  const keyed = tall ? 't:' : 'w:';

  /** the projects of a region in two sizes, and what else lies there */
  interface Tiers { lively: Spot[]; quiet: Spot[]; rest: Spot[]; hidden: Spot[] }
  const tiersOf = (key: string, kids: Spot[]): Tiers => {
    const projects = kids.filter(leads), others = kids.filter((s) => !leads(s));
    type Saved = { day: number; big: string[]; order: string[] };
    const id = 'tiers:' + key, was = recall<Saved>(id);
    const names = new Map(projects.map((s) => [s.tok, s]));
    const lastOf = (s: Spot): number => Math.max(happened(s.own), s.own?.kind === 'project' ? 0 : Math.max(0, ...s.kids.map(lastOf)));
    let order: string[], big: Set<string>;
    const fresh = was ? projects.filter((s) => !was.order.includes(s.tok)).length : projects.length;
    if (was && was.day === day && fresh <= Math.max(2, was.order.length * 0.25)) {
      const known = new Set(was.order);
      order = [...was.order.filter((n) => names.has(n)), ...projects.filter((s) => !known.has(s.tok)).sort(spotName).map((s) => s.tok)];
      big = new Set(was.big);
    } else {
      order = projects.slice().sort(spotName).map((s) => s.tok);
      const recent = projects.filter((s) => now - lastOf(s) < LIVELY).sort((a, b) => lastOf(b) - lastOf(a)).slice(0, Math.max(3, Math.ceil(projects.length / 2)));
      // two sizes only where both have something to say
      big = new Set(recent.length > 1 && projects.length - recent.length > 2 ? recent.map((s) => s.tok) : []);
    }
    if (!was || was.day !== day || was.order.length !== order.length || fresh) memory.set(id, { day, big: [...big], order } satisfies Saved);
    const sorted = order.map((n) => names.get(n)!);
    const files = others.filter((s) => s.own?.kind === 'file').sort(spotName), folders = others.filter((s) => s.own?.kind !== 'file').sort(spotName);
    const rest = [...folders, ...files], fits = Math.max(6, Math.min(tall ? 8 : 16, MOST - sorted.length));
    const hidden = rest.length > fits ? rest.splice(fits - 1) : [];
    const lively = sorted.filter((s) => big.has(s.tok));
    return { lively, quiet: sorted.filter((s) => !big.has(s.tok)), rest, hidden };
  };
  const shelvesOf = (t: Tiers): Shelf[] => {
    const other = t.rest.length + (t.hidden.length ? 1 : 0), n = t.lively.length + t.quiet.length;
    return [
      { n: t.lively.length, aspect: tall ? 1.6 : 1.5, area: 2, cols: 2 },
      { n: t.quiet.length, aspect: tall ? 1.5 : 1.45, area: 1, cols: t.lively.length ? 3 : n > 1 ? 2 : 1 },
      { n: other, aspect: tall ? 1.9 : 2.2, area: 0.12, stiff: true, cols: 4 },
    ];
  };

  const kindOf = (s: Spot): NodeKind => {
    const k = s.own?.kind as NodeKind | undefined;
    return k === 'project' || k === 'place' || k === 'area' || k === 'file' ? k : 'folder';
  };
  const child = (n: Node, s: Spot, rect: Rect) => {
    const c = boxOf(`${n.key}/${s.tok}`, s, kindOf(s), s.own && s.own.kind !== 'area' && s.own.kind !== 'drive' ? s.own.name : s.name, n, rect);
    fill(c, s.kids);
  };
  /** more: the entries that are not drawn; thing and path are those of the first one */
  const plus = (n: Node, hidden: Spot[], rect: Rect) => {
    const count = Math.max(hidden.length, (num(n.thing?.attrs.entries) ?? 0) - n.kids.length);
    const m = make(n.key + '/' + MORE, null, hidden[0].own, 'more', `+${count}`, n, rect);
    m.path = hidden[0].path;
    m.more = count;
    for (const s of hidden) settle(m, s);
  };

  /** the contents of a box */
  const fill = (n: Node, kids: Spot[]) => {
    if (!kids.length) return;
    const { x, y, w, h, gap } = room(n);
    if (kids.some((s) => s.own?.kind === 'project') && n.kind !== 'project' && n.kind !== 'area') {
      const t = tiersOf(n.key, kids), rects = shelves(shelvesOf(t), x, y, w, h, gap);
      t.lively.forEach((s, i) => child(n, s, rects[0][i]));
      t.quiet.forEach((s, i) => child(n, s, rects[1][i]));
      t.rest.forEach((s, i) => child(n, s, rects[2][i]));
      if (t.hidden.length) plus(n, t.hidden, rects[2][t.rest.length]);
    } else {
      const key = keyed + n.key, was = recall<Cells>(key);
      let folders = kids.filter((s) => s.own?.kind !== 'file'), files = kids.length === folders.length ? [] : kids.filter((s) => s.own?.kind === 'file');
      let hidden: Spot[] = [];
      if (kids.length > MOST) {
        // those that are drawn already stay
        const drawn = new Set(was?.s.flat());
        const first = (all: Spot[]) => {
          const there: Spot[] = [], not: Spot[] = [];
          for (const s of all) (drawn.has(s.tok) ? there : not).push(s);
          return [...there.sort(quick), ...not.sort(quick)];
        };
        const f = Math.min(folders.length, MOST - 1 - Math.min(files.length, 16)), l = MOST - 1 - f;
        folders = first(folders);
        files = first(files);
        hidden = [...folders.slice(f), ...files.slice(l)];
        folders = folders.slice(0, f);
        files = files.slice(0, l);
      }
      const names = { folders: folders.map((s) => s.tok), files: files.map((s) => s.tok) };
      if (hidden.length) names.files.push(MORE);
      const g = cellsFor(was, names, w / h, tall, () => ({
        folders: folders.slice().sort(spotName).map((s) => s.tok),
        files: [...files.slice().sort(spotName).map((s) => s.tok), ...(hidden.length ? [MORE] : [])],
      }));
      if (g !== was) memory.set(key, g);
      const of = new Map<string, Spot>();
      for (const s of files) of.set(s.tok, s);
      const dirs = new Map<string, Spot>();
      for (const s of folders) dirs.set(s.tok, s);
      cellRects(g, x, y, w, h, gap, (name, r, file) => {
        if (name === MORE) plus(n, hidden, r);
        else { const s = (file ? of : dirs).get(name); if (s) child(n, s, r); }
      });
    }
    for (const k of n.kids) if (k.last > n.last) n.last = k.last;
  };

  // ── what stands on which machine ──
  interface Region { spot: Spot | null; kids: Spot[]; key: string; kind: 'pin' | 'place'; name: string; pin: Thing | null }
  interface Island { thing: Thing | null; id: string; regions: Region[]; drives: { t: Thing; s: Spot }[]; dock: Thing[] }
  const islands = new Map<string, Island>(machines.map((t) => [t.id, { thing: t, id: t.id, regions: [], drives: [], dock: [] }]));
  const island = (id: string): Island => {
    let m = islands.get(id);
    if (!m) islands.set(id, (m = { thing: null, id, regions: [], drives: [], dock: [] }));
    return m;
  };
  const housed = new Set<Spot>();
  const covered = (s: Spot | null) => { for (; s; s = s.up) if (housed.has(s)) return true; return false; };

  const pins = list.filter((t) => t.kind === 'pin' && str(t.attrs.path)).sort((a, b) => (num(a.attrs.order) ?? 99) - (num(b.attrs.order) ?? 99) || (a.id < b.id ? -1 : 1));
  // a server that knows nothing of pins: its places with projects stand for them
  const old = !pins.length && !core;
  const wanted: Thing[] = pins.length || !old ? pins : list.filter((t) => t.kind === 'place' && t.attrs.kind === 'projects');
  for (const t of wanted) {
    const at = place(t);
    if (!at) continue;
    const s = spotAt(at.p, at.raw);
    if (housed.has(s)) continue;
    housed.add(s);
    const owner = things.get(str(t.attrs.target) ?? '') ?? s.own ?? undefined;
    island(machineOf(owner && owner.kind !== 'folder' ? owner : t)).regions.push({ spot: s, kids: s.kids, key: 'pin:' + s.path, kind: 'pin', name: t.name, pin: t });
  }
  const mounts = new Set<string>();
  for (const t of drives) {
    const at = place(t);
    if (!at) { island(machineOf(t)).dock.push(t); continue; }
    const s = spotAt(at.p, at.raw), m = machineOf(t);
    // the same mount on two machines: each has its card, the first one the contents
    const twice = mounts.has(s.path);
    mounts.add(s.path);
    housed.add(s);
    island(m).drives.push({ t, s: twice ? { ...s, kids: [], ids: [t.id], own: t } : s });
  }
  // places no drive leads to stand for themselves, everything else without a home stands together
  const loose = new Map<string, Spot[]>();
  for (const s of [...spots.values()].filter((s) => s.own).sort((a, b) => a.path.length - b.path.length)) {
    if (covered(s)) continue;
    housed.add(s);
    const m = machineOf(s.own!);
    if (s.own!.kind === 'place') island(m).regions.push({ spot: s, kids: s.kids, key: 'place:' + s.path, kind: 'place', name: s.own!.name, pin: null });
    else { s.tok = s.path; loose.set(m, [...(loose.get(m) ?? []), s]); }
  }
  for (const t of adrift) {
    const s: Spot = { path: '\u0001' + t.id, name: t.name, tok: t.id, raw: '', up: null, kids: [], own: t, ids: [t.id], listed: true, boxes: [], leads: t.kind === 'project' ? 1 : 0 };
    const m = machineOf(t);
    loose.set(m, [...(loose.get(m) ?? []), s]);
  }
  for (const [m, kids] of loose) island(m).regions.push({ spot: null, kids, key: 'loose:' + m, kind: 'place', name: kids.some(leads) ? 'Other projects' : 'Other folders', pin: null });

  // agents and what they do live on top of the boxes; notes belong to their project
  for (const t of of) {
    if (RANK[t.kind] || t.kind === 'machine' || t.kind === 'pin') continue;
    const up = t.parent ? things.get(t.parent) : undefined;
    if (up && up.kind !== 'machine' && !['app', 'model', 'knowledge', 'service'].includes(t.kind)) continue;
    island(machineOf(t)).dock.push(t);
  }
  const DOCK = ['app', 'service', 'model', 'knowledge'];
  const rank = (t: Thing) => (DOCK.indexOf(t.kind) + 9) % 9;
  for (const m of islands.values()) {
    m.dock.sort((a, b) => rank(a) - rank(b) || byName(a.name, b.name) || (a.id < b.id ? -1 : 1));
    m.drives.sort((a, b) => Number(a.t.attrs.network === true) - Number(b.t.attrs.network === true) || byName(str(a.t.attrs.mount) ?? '', str(b.t.attrs.mount) ?? ''));
  }

  // ── the ground ──
  const all = [...islands.values()];
  const G = 26;
  /** how much room a region asks for; in steps, so that one more project changes nothing */
  const bulk = (r: Region) => 1 + Math.min(4, Math.ceil(Math.sqrt(r.kids.filter(leads).length))) * 0.5;
  const parts = (m: Island): Shelf[] => [
    { n: m.regions.length, aspect: tall ? 1 : 1.6, area: 9, weights: m.regions.map(bulk), cols: 1 },
    { n: m.drives.length, aspect: Math.max(tall ? 1.25 : 1.45, (tall ? 4 : 5) / m.drives.length), area: 1, stiff: m.regions.length > 0, cols: Math.min(4, m.drives.length) },
  ];
  const chips = (n: number, W: number) => {
    const rows = Math.ceil(n / Math.max(1, Math.round(W / (tall ? 300 : 190)))), high = tall ? 74 : 44;
    return { h: rows * (high + 8) - 8, shelf: { n, aspect: W / Math.ceil(n / rows) / high, area: 1, cols: Math.ceil(n / rows) } satisfies Shelf };
  };
  const rootRect: Rect = { x: 0, y: 0, w: tall ? 1000 : 1600, h: 1060 };
  const HEAD = tall ? 62 : 46;
  /** region heights in a column: as much as their projects ask for */
  const regionShelves = (r: Region): Shelf[] | null => (r.kids.some((s) => s.own?.kind === 'project') ? shelvesOf(tiersOf(r.key, r.kids)) : null);
  const columnHeight = (r: Region, W: number): number => {
    const s = regionShelves(r);
    if (!s) return W * (r.kids.length > 12 ? 1.1 : 0.75);
    const h = shelvesHeight(s, W * 0.95, W * 0.022);
    return h * 1.03 + W * 0.09;
  };

  const frames: { m: Island; rect: Rect }[] = [];
  if (tall) {
    let y = 0;
    for (const m of all) {
      const W = 1000 - 2 * G;
      let h = HEAD + G;
      for (const r of m.regions) h += columnHeight(r, W) + G * 0.7;
      if (m.drives.length) h += shelvesHeight([{ ...parts(m)[1] }], W, G * 0.6) + G * 0.7;
      if (m.dock.length) h += chips(m.dock.length, W).h + G * 0.7;
      frames.push({ m, rect: { x: 0, y, w: 1000, h } });
      y += h + 34;
    }
    rootRect.h = Math.max(1, y - 34);
  } else {
    // side by side; more than three stand in rows
    const weigh = (m: Island) => 1 + Math.min(3, m.regions.reduce((s, r) => s + bulk(r), 0) * 0.55) + Math.min(5, m.drives.length) * 0.08;
    const shelf: Shelf = { n: all.length, aspect: all.length > 3 ? 1.4 : 1.6 / 1.06 / Math.max(1, all.length), area: 1, weights: all.map(weigh) };
    const rects = shelves([shelf], 0, 0, rootRect.w, rootRect.h, 34)[0];
    all.forEach((m, i) => frames.push({ m, rect: rects[i] }));
  }
  const root = make('world', null, null, 'world', '', null, rootRect);
  root.open = 1;
  root.shown = 1;

  const later: (() => void)[] = [];
  const nodes = frames.map(({ m, rect }) => {
    const n = make(m.id || 'machine:', m.id || null, m.thing, 'machine', m.thing?.name ?? 'This machine', root, rect);
    n.head = HEAD;
    const x = rect.x + G, W = rect.w - 2 * G, gap = G * 0.6;
    let y = rect.y + HEAD, bottom = rect.y + rect.h - G;
    // the strip is the last of all, along the front edge
    if (m.dock.length) {
      const c = chips(m.dock.length, W);
      const d = make(n.key + '/dock', null, null, 'dock', 'Apps and models', n, { x, y: bottom - c.h, w: W, h: c.h });
      bottom -= c.h + G * 0.7;
      const chip = shelves([c.shelf], x, d.rect.y, W, c.h, 8)[0];
      m.dock.forEach((t, i) => {
        const a = make('dock:' + t.id, t.id, t, 'app', shortName(t.name, t.kind).name, d, chip[i]);
        a.last = 0;
      });
    }
    let regionRects: Rect[], driveRects: Rect[];
    const [regions, cards] = parts(m);
    if (tall) {
      regionRects = m.regions.map((r) => { const h = columnHeight(r, W), rr = { x, y, w: W, h }; y += h + G * 0.7; return rr; });
      driveRects = shelves([cards], x, y, W, null, gap)[0];
    } else [regionRects, driveRects] = shelves([regions, cards], x, y, W, bottom - y, gap);
    const pinned = m.regions.map((r, i): (() => void) => {
      let b: Node;
      if (r.spot) {
        b = boxOf(r.key, r.spot, r.kind, r.name, n, regionRects[i]);
        // the pin is only the way it is shown; the box stands for the folder, if anything else does
        if (r.pin) { if (!b.thing || b.thing.kind === 'pin') { b.thing = r.pin; b.id = r.pin.id; } byId.set(r.pin.id, b); }
      } else {
        b = make(r.key, null, null, 'place', r.name, n, regionRects[i]);
        b.head = headOf(b.rect);
      }
      return () => fill(b, r.kids);
    });
    // every region is known before anything is filled, so that a thing's first box is the pinned one
    for (const go of pinned) go();
    later.push(() => {
      m.drives.forEach(({ t, s }, i) => {
        const d = make('drive:' + t.id, t.id, t, 'drive', driveName(t), n, driveRects[i]);
        d.path = s.path;
        d.listed = s.listed;
        // small as the card is, its name is to be read in the overview
        d.head = Math.max(headOf(d.rect), Math.min(d.rect.h * 0.24, tall ? 46 : 28));
        settle(d, s);
        fill(d, s.kids);
      });
      for (const k of n.kids) if (k.last > n.last) n.last = k.last;
    });
    return n;
  });
  for (const go of later) go();

  if (memory.size > 4000) for (const k of memory.keys()) if (!used.has(k)) memory.delete(k);

  const around = (path: string): Node[] => {
    const raw = path.replace(/\\/g, '/');
    let p = canon(norm(path), raw).p;
    const out: Node[] = [];
    for (;;) {
      const there = spots.get(p);
      if (there) for (const n of there.boxes) out.push(n);
      const cut = cutOf(p);
      if (cut < 0) return out;
      p = p.slice(0, cut);
    }
  };
  const world: World = { root, machines: nodes, byKey, byId, things, around, nodeOf: finder(byId, things) };
  built.set(memory, { of, tall, day, core, world });
  return world;
}
