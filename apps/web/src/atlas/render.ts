// The map renderer: the approved mock's hand-rolled perspective on a 2D canvas, painter-sorted, drawing the
// laid-out scene (scene.ts) instead of a hard-coded one. Labels go to the HTML layer (labels.ts).
//
// Navigation by levels, as in the mock: estate → place / project → area → folder → file. The pointer frames
// one element of the current level; one wheel notch (or a click) goes into it, one notch back goes up a level.
// Going in, the selected element stays where it is while its mother layer drops away below it and is veiled.
// The camera never jumps: every move is a new target for one critically damped spring.
// Two fingers move the camera directly, level by level (pinch.ts); where they let go, the spring takes over.
import type { AtlasEvent, Relation, Thing } from '@atlas/protocol';
import type { Crumb, Layer } from './api.ts';
import { Labels, pri, PRI, splitName, type Box, type Label } from './labels.ts';
import { carried, enterAt, leaveAt, paced, PINCH_NEAR } from './pinch.ts';
import { smallScreen } from '../prefs.ts';
import { flatten, isVector, Thumbs } from './thumbs.ts';
import {
  ALT, anchorOf, arcPts, buildScene, drawnAncestor, LayoutMemory, lengths, LM_INSET, locate, PITCH, PLOT_Z0, PS, restOf, trailOf,
  type AgentN, type DriveN, type LandmarkN, type LinkN, type Located, type MachineN, type Mode, type P3, type PlaceN, type PlotN, type Rect, type Scene, type TileN,
} from './scene.ts';
import {
  agoShort, bytesOf, C, clamp, ease, F_MONO, F_SANS, fmtAgo, fmtDisk, fmtDur, fmtSize, hashStr, lastOf, lerp, num, RGB, shortName as shortLabel, smooth, sprite, str,
} from './util.ts';

export type { Mode } from './scene.ts';
export type ZoomLevel = 'estate' | 'project' | 'detail';
interface Cam { tx: number; ty: number; tz: number; dist: number; pitch: number; yaw: number }
interface Q2 { v: boolean; x: number; y: number; z: number; s: number }
const CAM_KEYS = ['tx', 'ty', 'tz', 'dist', 'pitch', 'yaw'] as const;

const STEP_PLACE = 260, STEP_PROJ = 190, STEP_AREA = 0.9, STEP_CELL = 0.9, VEIL = 0.42, LEAN = 16, CAM_ST = 0.3;
const ORIGIN: Record<string, { dash: number[]; w: number; t: string }> = {
  found: { dash: [], w: 1, t: 'found' },
  observed: { dash: [1.5, 3.5], w: 1.1, t: 'observed' },
  suggested: { dash: [7, 5], w: 1, t: 'suggested' },
  declared: { dash: [], w: 1.7, t: 'declared' },
};
const LINK_RGB = { mem: RGB.violet, ref: RGB.teal, handoff: RGB.text } as const;

/** the selection: where it is shown (scene.ts locate) and what was asked for */
interface Sel extends Located { mode: Mode; id: string | null }
const NOSEL: Sel = { mode: 'estate', id: null, m: null, d: null, q: null, p: null, t: null, chain: [], a: null, l: null };
/** images on opened pages: at most this many are kept */
const IMG_KEEP = 24;
/** a file's tile shows a preview from this width on, in px */
const THUMB_PX = 50;

interface PlotA { sk: number; hover: number; appear: number }
interface TileA { heat: number; hl: number; oe: number; grow: number }
interface AgentA { x: number; y: number; z: number; beam: number; ring: number; spawn: number; next: number; cur: string; area: string | null; v: boolean; sx: number; sy: number }
interface LmA { flash: number; sx: number; sy: number; bx: number; by: number; v: boolean }
interface LinkA { glow: number; hover: number; spts: Q2[] | null; vis: number; mx: number; my: number }
interface Ghost { x: number; y: number; z: number; fade: number; waiting: boolean }
interface Signal { pts: P3[]; len: number[]; t: number; dur: number; rev: boolean; col: string; link: LinkN | null; onEnd?: () => void }
interface Fx { x: number; y: number; z: number; r0: number; r1: number; t: number; dur: number; c: string; ring?: boolean }
interface Touch { plot: string; tile: string; file: string; agent: string; add: number; del: number; t: number }
interface Cell { id: string; thing: Thing; x0: number; z0: number; x1: number; z1: number; cx: number; cz: number; unit: number; more: number; pw: number; o: number; os: number }
type Pick =
  | { t: 'agent'; a: AgentN }
  | { t: 'landmark'; l: LandmarkN }
  | { t: 'cell'; id: string }
  | { t: 'tile'; tile: TileN }
  | { t: 'plot'; p: PlotN }
  | { t: 'drive'; d: DriveN }
  | { t: 'place'; q: PlaceN }
  | { t: 'machine'; m: MachineN }
  /** a "+N" tile or cell: of is the project or folder it stands in */
  | { t: 'more'; of: string; path: string | null };
interface Hov { k: string; q: Q2[]; lvl: number; id: string }
/** two fingers: their distance and middle, the camera's nearest and farthest since the level began, and the speed */
interface Pinch { d: number; x: number; y: number; near: number; far: number; speed: number; log: number; t: number; from: string | null; stepped: boolean; done: boolean }
/** what the owner does with the clock on the wall; T, the time of the drawing, stands still while nothing moves */
const wall = () => performance.now() / 1000;

export interface RendererHooks {
  select(id: string | null): void;
  zoom(level: ZoomLevel, id: string | null): void;
  /** a level without data is shown: list the folder (what 'folder') or fetch a preview of the file (see api.ts) */
  need?(id: string, path: string, what: 'folder' | 'file' | 'thumb'): void;
  /** the way to the selection, outermost first */
  trail?(crumbs: Crumb[]): void;
  /** a "+N" tile or cell was opened */
  more?(id: string, path: string | null): void;
  /** one more step in on an opened file */
  open?(id: string): void;
  /** keeps the positions on the map for the next page; without it every page lays the map out anew */
  layout?: { load(): string | null; save(text: string): void };
}

export class AtlasRenderer {
  private cv: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private labels: Labels;
  private hooks: RendererHooks;
  /** when the opened file was reached */
  private fileAt = 0;
  private ro: ResizeObserver | null = null;
  private mql: MediaQueryList | null = null;

  private scene: Scene;
  private mem: LayoutMemory;
  private memText = '';
  private thingsSig = '';
  private relsSig = '';
  private loaded = false;
  /** a frame with data has been shown; before that a focus lands at once, so deep links open in place */
  private shown = false;
  private snap = false;
  private failed = false;
  private rels: Relation[] = [];
  /** layer of the labels being queued: 1 while drawing a raised place or plot */
  private LV = 0;
  private kidsCache = new Map<string, Thing[]>();

  private VW = 0; private VH = 0; private DPR = 1; private PHONE = false;
  private RM = false;
  private cam: Cam = { tx: 0, ty: 0, tz: 0, yaw: 0, pitch: 1.15, dist: 2000 };
  private camTo: Cam | null = null;
  private camVel: Cam = { tx: 0, ty: 0, tz: 0, yaw: 0, pitch: 0, dist: 0 };
  private flight = false;
  private LVL: Cam | null = null;
  /** the view; near: what is closer to the eye is not drawn (scales with the distance, for deep folders) */
  private V = { cx: 0, cy: 0, f: 1, ex: 0, ey: 0, ez: 0, rx: 0, rz: 0, ux: 0, uy: 0, uz: 0, fx: 0, fy: 0, fz: 0, near: 2 };
  private VCX: number | null = null; private VCY = 0;
  private YS = 1; private YOFF = 0; private YLIFT = 0; private DESC = 0;
  private T = 0; private DT = 0;
  private insets = { top: 0, right: 0, bottom: 0, left: 0 };
  private layers: Record<Layer, boolean> = { projects: true, agents: true, apps: true, memory: true, links: true, files: true };

  private S: Sel = { ...NOSEL };
  /** highlighted from elsewhere in the UI: the thing asked for, and what is drawn for it */
  private hlId: string | null = null;
  private hl: string | null = null;
  private hlA = 0;
  private hlQ: { x: number; y: number }[] | null = null;
  /** links that are drawn at all: the more there are, the fainter the ones nobody is looking at */
  private linkN = 0;
  private pendingFocus: string | null | undefined = undefined;
  private lastZoom = '';
  private lastTrail = '';
  private crumbs: Crumb[] = [];
  /** images shown on opened pages, by URL; null: it could not be loaded */
  private imgs = new Map<string, HTMLImageElement | HTMLCanvasElement | null>();
  private thumbs = new Thumbs(() => this.kick());
  /** "+N" tiles and cells drawn in this frame, for picking */
  private MORE: { of: string; path: string | null; quad: Q2[] }[] = [];

  private plotA = new Map<string, PlotA>();
  private tileA = new Map<string, TileA>();
  private agentA = new Map<string, AgentA>();
  private lmA = new Map<string, LmA>();
  private linkA = new Map<string, LinkA>();
  private OA = new Map<string, number>();
  private ghosts: Ghost[] = [];
  private SIG: Signal[] = [];
  private FX: Fx[] = [];
  private touches: Touch[] = [];

  private SPR: Record<'teal' | 'white' | 'warn' | 'violet' | 'bad', HTMLCanvasElement>;

  // pointer
  private MX = 0; private MY = 0; private FPM = 0; private FPX = -9999; private FPY = -9999;
  /** pinched: two fingers were down, so this is no tap any more; mute: the pinch changed the level, the rest of it does nothing */
  private drag: { x: number; y: number; sx: number; sy: number; moved: boolean; orbit: boolean; pinched?: boolean; mute?: boolean } | null = null;
  private ptrs = new Map<number, { x: number; y: number }>();
  private pinch: Pinch | null = null;
  /** the owner moved the camera by hand: data updates leave it where it is until the next navigation */
  private free = false;
  private HOVC: Hov | null = null; private NEARC: { id: string; d: number } | null = null;
  private HOVK = ''; private HOVQ: { x: number; y: number }[] | null = null; private HOVFROM: { x: number; y: number }[] | null = null; private HOVT = 0; private HOVA = 0;
  private hoverPlot: string | null = null; private hoverLink: string | null = null;
  private ZACC = 0; private ZT = -9; private ZSTEP = -9; private ZPEND = 0;
  private szLock = 0;
  private CELLS: { id: string; quad: Q2[]; cell: Cell; y: number }[] = [];

  // loop
  private raf = 0; private timer = 0; private last = 0; private busy = true; private ambient = false; private alive = true;
  private fitCache = { k: '', d: 2000 };

  constructor(canvas: HTMLCanvasElement, labelsEl: HTMLElement, hooks: RendererHooks) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.labels = new Labels(labelsEl, this.ctx);
    this.hooks = hooks;
    this.memText = hooks.layout?.load() ?? '';
    this.mem = LayoutMemory.load(this.memText);
    // only for the time before the first data: it must not touch the remembered layout
    this.scene = buildScene([], [], new LayoutMemory(), Date.now());
    this.SPR = { teal: sprite(RGB.teal, 64), white: sprite(RGB.text, 64, 0.08), warn: sprite(RGB.warn, 64), violet: sprite(RGB.violet, 64), bad: sprite(RGB.bad, 64) };
    canvas.style.touchAction = 'none';
    canvas.style.display = 'block';
    canvas.style.cursor = 'grab';
    if (typeof matchMedia === 'function') {
      this.mql = matchMedia('(prefers-reduced-motion: reduce)');
      this.RM = this.mql.matches;
      this.mql.addEventListener?.('change', this.onMotion);
    }
    this.bind();
    this.resize();
    if (typeof ResizeObserver === 'function') {
      this.ro = new ResizeObserver(() => { this.resize(); this.kick(); });
      this.ro.observe(canvas.parentElement ?? canvas);
    }
    document.addEventListener('visibilitychange', this.onVisibility);
    Object.assign(this.cam, this.view0());
    this.kick();
  }

  // ───────────────────────── public ─────────────────────────

  setData(things: Thing[], relations: Relation[]) {
    // before the server's first answer there is nothing: showing that would make the real map grow in afterwards
    if (!this.loaded && !things.length) return;
    let ts = '';
    for (const t of things) ts += t.id + '\u0001' + t.updatedAt + '\u0001' + (t.state ?? '') + '\u0001' + (t.parent ?? '') + '\u0002';
    let rs = '';
    for (const r of relations) rs += r.id + '\u0001' + r.status + r.origin + r.from + r.to + '\u0002';
    if (ts === this.thingsSig && rs === this.relsSig && this.loaded) return;
    this.thingsSig = ts;
    this.relsSig = rs;
    const old = this.scene;
    const now = Date.now();
    this.scene = buildScene(things, relations, this.mem, now);
    if (this.hooks.layout) {
      const text = this.mem.save((id) => this.scene.things.has(id));
      if (text !== this.memText) this.hooks.layout.save((this.memText = text));
    }
    this.rels = relations;
    this.kidsCache.clear();
    this.hl = this.hlId ? drawnAncestor(this.scene, this.hlId) : null;
    this.linkN = this.scene.links.filter((L) => !L.own).length;
    const first = !this.loaded;
    this.loaded = true;
    // things that arrive later grow in; things that leave fade out
    for (const p of this.scene.plots) if (!this.plotA.has(p.id)) this.plotA.set(p.id, { sk: 0, hover: 0, appear: first ? 1 : 0 });
    for (const t of this.scene.tiles) {
      const a = this.tileA.get(t.id);
      if (!a) this.tileA.set(t.id, { heat: t.act, hl: 0, oe: 0, grow: first || !old.where.has(t.plot?.id ?? '') ? 1 : 0 });
    }
    for (const a of this.scene.agents) {
      if (this.agentA.has(a.id)) continue;
      const home = anchorOf(this.scene, a.id)!;
      this.agentA.set(a.id, { ...home, beam: 0, ring: first ? 0 : 1, spawn: first ? 1 : 0, next: this.T + 1 + Math.random() * 4, cur: '', area: null, v: false, sx: 0, sy: 0 });
    }
    for (const a of old.agents) {
      if (this.scene.where.has(a.id)) continue;
      const A = this.agentA.get(a.id);
      if (A && !this.RM) this.ghosts.push({ x: A.x, y: A.y, z: A.z, fade: 0, waiting: a.thing.state === 'waiting' });
      this.agentA.delete(a.id);
    }
    // the selection follows its thing into the new scene
    if (this.pendingFocus !== undefined) {
      const f = this.pendingFocus;
      this.pendingFocus = undefined;
      this.focus(f, true);
    } else if (this.S.id) {
      const sel = this.resolve(this.S.id);
      this.S = sel ?? { ...NOSEL };
      this.LVL = this.goal();
      if (this.camTo) this.camTo = { ...this.LVL, yaw: this.camTo.yaw };
    } else if (first) {
      Object.assign(this.cam, this.view0());
      this.LVL = this.view0();
      this.camTo = { ...this.LVL };
    } else {
      this.LVL = this.goal();
      if (!this.drag && !this.free) this.camGo(this.LVL);
    }
    this.fitCache.k = '';
    this.emitZoom();
    this.emitTrail();
    this.kick();
  }

  pulse(e: AtlasEvent) {
    const sc = this.scene;
    const a = e.thing ? drawnAncestor(sc, e.thing) : null;
    const b = e.to ? drawnAncestor(sc, e.to) : null;
    const type = e.type;
    if (type === 'agent.tool' && a) this.agentTool(e, a, b);
    if (type === 'agent.started' && a) {
      const A = this.agentA.get(a);
      if (A) { A.ring = 1; A.spawn = Math.min(A.spawn, 0.3); }
    }
    if ((type === 'app.started' || type === 'app.stopped' || type === 'app.crashed') && a) {
      const L = this.lm(a);
      L.flash = 1;
    }
    if (type === 'file.changed' && e.thing) this.fileChanged(e);
    if (a && b && a !== b) {
      const link = sc.links.find((L) => (L.a === a && L.b === b) || (L.a === b && L.b === a));
      if (link && link.pts) {
        const rev = link.a !== a;
        if (this.RM) this.link(link.id).glow = 1;
        else this.SIG.push({ pts: link.pts, len: link.len, t: 0, dur: 2.4, rev, col: link.type, link });
      } else if (type !== 'agent.tool' || sc.where.get(b)?.k !== 'tile') {
        const A0 = this.anchor(a), B0 = this.anchor(b);
        if (A0 && B0) {
          const d = Math.hypot(B0.x - A0.x, B0.z - A0.z);
          const from = { x: A0.x, y: Math.max(A0.y, 20), z: A0.z }, to = { x: B0.x, y: Math.max(B0.y, 4), z: B0.z };
          const pts = arcPts(from, to, 40 + d * 0.18, 24);
          const end = () => this.ringAt(b, type === 'memory.suggested' ? RGB.violet : RGB.teal);
          if (this.RM) end();
          else this.SIG.push({ pts, len: lengths(pts), t: 0, dur: 1.6, rev: false, col: type === 'memory.suggested' ? 'mem' : 'handoff', link: null, onEnd: end });
        }
      }
    } else if (a) {
      const col = type === 'attention.added' ? RGB.warn : type === 'memory.suggested' ? RGB.violet : type === 'agent.finished' ? RGB.text : RGB.teal;
      if (type !== 'agent.tool' && type !== 'file.changed') this.ringAt(a, col);
    }
    this.kick();
  }

  focus(id: string | null, instant = false) {
    if (!this.loaded && id !== null) { this.pendingFocus = id; return; }
    const sel = id ? this.resolve(id) : null;
    if (sel?.mode === 'file' && id !== this.S.id) this.fileAt = wall();
    this.S = sel ?? { ...NOSEL };
    const now = instant || this.RM || !this.shown;
    if (now) this.snap = true;
    this.fly(now);
  }

  /** light a thing up without selecting it (a sheet element hovered elsewhere); null clears */
  highlight(id: string | null) {
    this.hlId = id;
    this.hl = id ? drawnAncestor(this.scene, id) : null;
    this.kick();
  }

  setLayers(l: Partial<Record<Layer, boolean>>) {
    Object.assign(this.layers, l);
    this.kick();
  }

  setInsets(i: { top: number; right: number; bottom: number; left: number }) {
    this.insets = { ...i };
    this.fitCache.k = '';
    if (this.S.mode === 'estate' || this.S.mode === 'folder' || this.S.mode === 'file' || (this.PHONE && this.S.mode === 'project')) {
      this.LVL = this.goal();
      if (this.camTo) this.camTo = { ...this.LVL, yaw: this.cam.yaw };
    }
    this.kick();
  }

  /** for tests and screenshots: the current level and what is selected */
  get state() {
    return { mode: this.S.mode, id: this.S.id, dist: this.cam.dist, tx: this.cam.tx, tz: this.cam.tz, yaw: this.cam.yaw, pitch: this.cam.pitch, flight: this.flight, phone: this.PHONE };
  }

  /** the way to the selection, outermost first (the breadcrumb trail) */
  get trail(): Crumb[] { return this.crumbs; }

  /** for tests and screenshots: zoom at a screen point as the wheel does (f < 1: in) */
  zoomBy(sx: number, sy: number, f: number) { this.zoomAt(sx, sy, f); }

  destroy() {
    this.alive = false;
    cancelAnimationFrame(this.raf);
    clearTimeout(this.timer);
    this.ro?.disconnect();
    this.mql?.removeEventListener?.('change', this.onMotion);
    document.removeEventListener('visibilitychange', this.onVisibility);
    window.removeEventListener('pointerup', this.onWinUp);
    this.unbind();
    this.labels.clear();
  }

  // ───────────────────────── selection ─────────────────────────

  private resolve(id: string): Sel | null {
    const at = locate(this.scene, id);
    return at ? { ...at, id } : null;
  }

  private navMode() {
    const m = this.S.mode;
    return m === 'estate' || m === 'machine' || m === 'drive' || m === 'place' || m === 'project' || m === 'folder' || m === 'file';
  }

  /** user selection: fly there and tell the shell */
  private choose(id: string | null) {
    this.focus(id);
    this.hooks.select(id);
  }

  private fly(instant: boolean) {
    this.free = false;
    this.setView();
    this.LVL = this.goal();
    if (this.navMode()) this.LVL.yaw = this.cam.yaw;
    this.camGo(this.LVL, instant);
    this.emitZoom();
    this.emitTrail();
    this.ask();
    this.kick();
  }

  private emitTrail() {
    const crumbs = trailOf(this.scene, this.S.id ? this.S : null, this.S.id);
    const key = crumbs.map((c) => c.id + '\u0001' + c.name).join('\u0002');
    if (key === this.lastTrail) return;
    this.lastTrail = key;
    this.crumbs = crumbs;
    this.hooks.trail?.(crumbs);
  }

  /**
   * Ask the shell for what a level needs and the server does not publish: the contents of an area, a folder or a
   * folder place that has none yet, the first lines (or the picture) of an opened file. The shell decides whether
   * it has them already; once they arrive as things, the level opens like any other. Public for a listener that
   * comes late.
   */
  ask() {
    const S = this.S, id = S.id, need = this.hooks.need;
    if (!id || !need) return;
    const th = this.scene.things.get(id), path = th ? str(th.attrs.path) : undefined;
    if (!th || !path) return;
    if (S.mode === 'place' && S.q?.thing === th && S.q.kind === 'files' && !S.q.tiles.length) need(id, path, 'folder');
    else if (S.mode === 'folder' && (th.kind === 'area' || th.kind === 'folder') && !this.kids(id).length) need(id, path, 'folder');
    else if (S.mode === 'file' && th.kind === 'file' && th.attrs.head === undefined && th.attrs.image === undefined) need(id, path, 'file');
  }

  private emitZoom() {
    const m = this.S.mode;
    const level: ZoomLevel = m === 'project' ? 'project' : m === 'estate' || m === 'machine' || m === 'drive' || m === 'place' ? 'estate' : 'detail';
    const key = level + '|' + this.S.id;
    if (key === this.lastZoom) return;
    this.lastZoom = key;
    this.hooks.zoom(level, this.S.id);
  }

  private back() {
    const S = this.S;
    if (S.mode === 'file' || (S.mode === 'folder' && S.chain.length)) {
      const chain = S.chain.slice(0, -1);
      return this.choose(chain.length ? chain[chain.length - 1] : S.t!.id);
    }
    if (S.mode === 'folder') return this.choose(S.t!.plot ? S.t!.plot.id : S.t!.place!.id);
    if (S.mode === 'agent' && S.p) return this.choose(S.p.id);
    this.choose(null);
  }

  // ───────────────────────── camera ─────────────────────────

  private sceneBox() {
    const i = this.insets;
    return { l: i.left, r: this.VW - i.right, t: i.top, b: this.VH - i.bottom };
  }

  private fit(rects: Rect[], pitch: number, margin: number): number {
    const B = this.sceneBox();
    const key = [this.VW, this.VH, B.l, B.r, B.t, B.b, pitch, ...rects.flatMap((r) => [r.x0, r.x1, r.z0, r.z1])].join(',');
    if (this.fitCache.k === key) return this.fitCache.d;
    const bw = B.r - B.l, bh = B.b - B.t;
    const x0 = Math.min(...rects.map((r) => r.x0)), x1 = Math.max(...rects.map((r) => r.x1));
    const z0 = Math.min(...rects.map((r) => r.z0)), z1 = Math.max(...rects.map((r) => r.z1));
    const v = { tx: (x0 + x1) / 2, ty: 0, tz: (z0 + z1) / 2, pitch, yaw: 0, dist: 2000 };
    const sc = { ...this.cam }, sv = { ...this.V }, ys = this.YS, yo = this.YOFF, yl = this.YLIFT;
    this.YS = 0.55; this.YOFF = 0; this.YLIFT = 0;
    const cx = (B.l + B.r) / 2, cy = (B.t + B.b) / 2;
    const fits = (d: number) => {
      Object.assign(this.cam, v, { dist: d });
      this.setView(cx, cy);
      for (const r of rects) for (const [x, z] of [[r.x0, r.z0], [r.x1, r.z0], [r.x1, r.z1], [r.x0, r.z1]]) {
        const q = this.pr(x, 0, z);
        if (!q.v || Math.abs(q.x - cx) > bw / 2 - margin || q.y - cy > bh / 2 - margin * 1.5 || cy - q.y > bh / 2 - margin) return false;
      }
      return true;
    };
    let lo = 200, hi = 9000;
    for (let i = 0; i < 20; i++) { const m = (lo + hi) / 2; if (fits(m)) hi = m; else lo = m; }
    Object.assign(this.cam, sc); Object.assign(this.V, sv); this.YS = ys; this.YOFF = yo; this.YLIFT = yl;
    this.fitCache = { k: key, d: hi };
    return hi;
  }

  private view0(): Cam {
    const ms = this.scene.machines;
    if (!ms.length) return { tx: 0, ty: 0, tz: 0, dist: 2000, pitch: this.PHONE ? 1.32 : 1.15, yaw: 0 };
    const rects = this.PHONE ? [ms[0]] : ms;
    const pitch = this.PHONE ? 1.32 : 1.15;
    const x0 = Math.min(...rects.map((r) => r.x0)), x1 = Math.max(...rects.map((r) => r.x1));
    const z0 = Math.min(...rects.map((r) => r.z0)), z1 = Math.max(...rects.map((r) => r.z1));
    return { tx: (x0 + x1) / 2, ty: 0, tz: (z0 + z1) / 2, pitch, yaw: 0, dist: this.fit(rects, pitch, this.PHONE ? 10 : 30) };
  }

  private navPitch(d: number) {
    const v = this.view0();
    const d1 = this.PHONE ? 640 : 590;
    const k = clamp(Math.log(v.dist / Math.max(8, d)) / Math.log(v.dist / d1), 0, 1);
    const base = lerp(v.pitch, this.PHONE ? 1.0 : 0.92, k);
    const c = clamp(Math.log(420 / Math.max(8, d)) / Math.log(420 / 120), 0, 1);
    return lerp(base, 1.4, smooth(c));
  }

  private rectGoal(x0: number, x1: number, z0: number, z1: number, k: number, add: number, pitch: number): Cam {
    const w = x1 - x0, d = z1 - z0;
    return { tx: (x0 + x1) / 2, ty: 0, tz: (z0 + z1) / 2 + d * 0.04, dist: k * Math.max(w, d * 1.35) + add, pitch, yaw: 0 };
  }

  private goal(): Cam {
    const S = this.S, PH = this.PHONE;
    switch (S.mode) {
      case 'estate': return this.view0();
      case 'machine': { const m = S.m!; return this.rectGoal(m.x0, m.x1, m.z0, m.z1, PH ? 2.3 : 1.8, PH ? 160 : 140, 1.08); }
      case 'drive': {
        const xs = S.d!.poly.map((p) => p[0]), zs = S.d!.poly.map((p) => p[1]);
        const w = Math.max(...xs) - Math.min(...xs), dp = Math.max(...zs) - Math.min(...zs);
        return { tx: (Math.max(...xs) + Math.min(...xs)) / 2, ty: 0, tz: (Math.max(...zs) + Math.min(...zs)) / 2, dist: (PH ? 2.25 : 1.75) * Math.max(w, dp * 1.3) + (PH ? 120 : 220), pitch: 1.08, yaw: 0 };
      }
      case 'place': { const q = S.q!; return this.rectGoal(q.x0, q.x1, q.z0, q.z1, PH ? 2.3 : 2.6, PH ? 160 : 120, 1.0); }
      case 'project': {
        const p = S.p!;
        // a phone shows as much of the plot as fits between its bars, a desktop the plot and its neighbours
        const B = this.sceneBox();
        const d = PH ? clamp(Math.max((PS * 1.2 * this.V.f) / Math.max(1, B.r - B.l), (PS * 1.3 * this.V.f) / Math.max(1, B.b - B.t)), 280, 900) : 640;
        return { tx: p.x, ty: 6, tz: p.z + 6, dist: d, pitch: this.navPitch(PH ? 640 : 590), yaw: 0 };
      }
      case 'folder': case 'file': {
        const F = this.nodeRect();
        if (!F) return this.view0();
        const B = this.sceneBox();
        const side = Math.max(F.x1 - F.x0, F.z1 - F.z0);
        const kf = S.mode === 'file' ? 0.86 : 1, pw = (B.r - B.l) * 0.74 * kf, ph = (B.b - B.t) * 0.74 * kf;
        const cy = Math.abs(Math.cos(this.cam.yaw)), sy = Math.abs(Math.sin(this.cam.yaw)), fw = F.x1 - F.x0, fd = F.z1 - F.z0;
        // no lower bound worth the name: folders nest as deep as they go, and each level is a few times smaller
        const d = clamp(Math.max(((fw * cy + fd * sy) * this.V.f) / pw, ((fw * sy + fd * cy) * this.V.f) / ph), 0.01, 3000);
        return { tx: (F.x0 + F.x1) / 2, ty: F.y, tz: (F.z0 + F.z1) / 2 + side * 0.04, dist: d, pitch: this.navPitch(d), yaw: 0 };
      }
      case 'app': { const l = S.l!; return { tx: l.x, ty: 10, tz: l.z - 70, dist: PH ? 560 : 520, pitch: 0.86, yaw: 0 }; }
      case 'agent': {
        const ps = [...this.agentPlots(S.a!)];
        if (!ps.length) { const h = this.anchor(S.a!.id)!; return { tx: h.x, ty: 10, tz: h.z + 10, dist: 600, pitch: 0.92, yaw: 0 }; }
        const xs = ps.map((p) => p.x), zs = ps.map((p) => p.z);
        const span = Math.max(...xs) - Math.min(...xs);
        return { tx: (Math.min(...xs) + Math.max(...xs)) / 2, ty: 10, tz: (Math.min(...zs) + Math.max(...zs)) / 2 + 10, dist: PH ? 700 + span * 1.4 : 600 + span * 1.7, pitch: 0.92, yaw: 0 };
      }
    }
  }

  private agentPlots(a: AgentN): Set<PlotN> {
    const out = new Set<PlotN>();
    if (a.plot) out.add(a.plot);
    for (const L of this.scene.links) {
      if (L.a !== a.id && L.b !== a.id) continue;
      const o = this.scene.where.get(L.a === a.id ? L.b : L.a);
      if (o?.k === 'plot') out.add(o.p);
      if (o?.k === 'agent' && o.a.plot) out.add(o.a.plot);
    }
    return out;
  }

  /** world rectangle of the selected area, folder or file */
  private nodeRect(): (Rect & { y: number }) | null {
    const S = this.S, t = S.t;
    if (!t) return null;
    let R: Rect = { x0: t.x0, x1: t.x1, z0: t.z0, z1: t.z1 };
    let y = t.plot ? 3.7 : 2;
    let cur = t.id;
    for (const id of S.chain) {
      const it = this.cellLayout(R, this.kids(cur)).find((c) => c.id === id && !c.more);
      if (!it) break;
      y += it.unit * 0.04;
      R = it;
      cur = id;
    }
    return { x0: R.x0, x1: R.x1, z0: R.z0, z1: R.z1, y };
  }

  private camGo(to: Cam, instant = false) {
    if (instant) { this.camStop(); Object.assign(this.cam, to); this.camTo = { ...to }; return; }
    this.camTo = { ...to };
    this.flight = true;
  }
  private camStop() {
    this.camTo = null;
    this.flight = false;
    for (const k of CAM_KEYS) this.camVel[k] = 0;
  }

  private stepCamera(dt: number) {
    if (!this.camTo || this.pinch) return; // the fingers hold it
    const om = 2 / CAM_ST, x = om * dt, ex = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    let err = 0;
    for (const k of CAM_KEYS) {
      const lg = k === 'dist';
      const cur = lg ? Math.log(this.cam[k]) : this.cam[k], to = lg ? Math.log(this.camTo[k]) : this.camTo[k];
      const ch = cur - to, tmp = (this.camVel[k] + om * ch) * dt;
      this.camVel[k] = (this.camVel[k] - om * tmp) * ex;
      const out = to + (ch + tmp) * ex;
      this.cam[k] = lg ? Math.exp(out) : out;
      err = Math.max(err, Math.abs(out - to) / (k === 'tx' || k === 'ty' || k === 'tz' ? this.cam.dist : 1));
    }
    if (err < 0.012) this.flight = false;
    if (err < 2e-5) { Object.assign(this.cam, this.camTo); for (const k of CAM_KEYS) this.camVel[k] = 0; }
    else this.busy = true;
  }

  /** the level leans towards the pointer by a few pixels: it only follows where the pointer is */
  private stepLean() {
    if (!this.camTo || !this.LVL || this.PHONE || this.RM || this.drag || !this.navMode()) return;
    let ox = 0, oz = 0;
    if (this.FPM) {
      const k = (this.LVL.dist / this.V.f) * LEAN;
      ox = Math.tanh((this.MX - this.V.cx) / 420) * k;
      oz = Math.tanh((this.MY - this.V.cy) / 420) * 1.3 * k;
    }
    const c = Math.cos(this.camTo.yaw), sn = Math.sin(this.camTo.yaw);
    this.camTo.tx = this.LVL.tx + c * ox + sn * oz;
    this.camTo.tz = this.LVL.tz - sn * ox + c * oz;
  }

  private ez(cur: number, to: number, rate: number) {
    if (this.RM || !this.DT || this.snap) return to;
    const v = cur + (to - cur) * (1 - Math.exp(-rate * this.DT));
    if (Math.abs(v - to) > 1e-3) { this.busy = true; return v; }
    return to;
  }

  private stepViewCentre() {
    const B = this.sceneBox(), cx = (B.l + B.r) / 2, cy = (B.t + B.b) / 2;
    if (this.VCX === null) { this.VCX = cx; this.VCY = cy; }
    else { this.VCX = this.ez(this.VCX, cx, 5); this.VCY = this.ez(this.VCY, cy, 5); }
  }

  private setView(cx?: number, cy?: number) {
    const cam = this.cam, V = this.V;
    const yaw = cam.yaw, p = cam.pitch, cp = Math.cos(p), sp = Math.sin(p);
    V.ex = cam.tx + cam.dist * cp * Math.sin(yaw);
    V.ey = cam.ty + cam.dist * sp;
    V.ez = cam.tz + cam.dist * cp * Math.cos(yaw);
    let fx = cam.tx - V.ex, fy = cam.ty - V.ey, fz = cam.tz - V.ez;
    const fl = Math.hypot(fx, fy, fz);
    fx /= fl; fy /= fl; fz /= fl;
    let rx = -fz, rz = fx;
    const rl = Math.hypot(rx, rz) || 1;
    rx /= rl; rz /= rl;
    V.fx = fx; V.fy = fy; V.fz = fz; V.rx = rx; V.rz = rz;
    V.near = Math.min(2, cam.dist * 0.02);
    V.ux = -rz * fy; V.uy = rz * fx - rx * fz; V.uz = rx * fy;
    if (this.VCX === null) this.stepViewCentre();
    V.cx = cx ?? this.VCX!;
    V.cy = cy ?? this.VCY;
    V.f = this.PHONE ? (this.VH * 0.5) / Math.tan(0.5) : (this.VH * 0.5) / Math.tan(0.3);
  }

  private pr(x: number, y: number, z: number): Q2 {
    const V = this.V;
    y = (y + this.YOFF + this.YLIFT) * this.YS;
    const dx = x - V.ex, dy = y - V.ey, dz = z - V.ez;
    const zc = dx * V.fx + dy * V.fy + dz * V.fz;
    if (zc < V.near) return { v: false, x: 0, y: 0, z: zc, s: 0 };
    const s = V.f / zc;
    return { v: true, x: V.cx + (dx * V.rx + dz * V.rz) * s, y: V.cy - (dx * V.ux + dy * V.uy + dz * V.uz) * s, z: zc, s };
  }
  private depth(x: number, y: number, z: number) {
    const V = this.V;
    y = (y + this.YOFF + this.YLIFT) * this.YS;
    return (x - V.ex) * V.fx + (y - V.ey) * V.fy + (z - V.ez) * V.fz;
  }

  private resize() {
    const r = this.cv.getBoundingClientRect();
    const w = Math.round(r.width) || this.cv.parentElement?.clientWidth || innerWidth;
    const h = Math.round(r.height) || this.cv.parentElement?.clientHeight || innerHeight;
    this.DPR = Math.min(2, window.devicePixelRatio || 1);
    if (w === this.VW && h === this.VH && this.cv.width === Math.round(w * this.DPR)) return;
    const grown = this.VH ? h / this.VH : 1;
    this.VW = w; this.VH = h;
    this.cv.width = Math.round(w * this.DPR);
    this.cv.height = Math.round(h * this.DPR);
    const was = this.PHONE;
    this.PHONE = w < 760 || smallScreen();
    this.VCX = null;
    this.fitCache.k = '';
    if (this.loaded) {
      this.LVL = this.goal();
      // the keyboard of a phone makes the page shorter: a place the owner moved to by hand stays, at the same size
      if (this.free && was === this.PHONE) this.cam.dist *= grown;
      else if (was !== this.PHONE || this.S.mode === 'estate') this.camGo(this.LVL, true);
      else if (this.camTo) this.camTo = { ...this.LVL, yaw: this.cam.yaw };
    }
  }

  // ───────────────────────── per-thing animation state ─────────────────────────

  private plot(id: string) { let a = this.plotA.get(id); if (!a) this.plotA.set(id, (a = { sk: 0, hover: 0, appear: 1 })); return a; }
  private tile(t: TileN) { let a = this.tileA.get(t.id); if (!a) this.tileA.set(t.id, (a = { heat: t.act, hl: 0, oe: 0, grow: 1 })); return a; }
  private lm(id: string) { let a = this.lmA.get(id); if (!a) this.lmA.set(id, (a = { flash: 0, sx: 0, sy: 0, bx: 0, by: 0, v: false })); return a; }
  private link(id: string) { let a = this.linkA.get(id); if (!a) this.linkA.set(id, (a = { glow: 0, hover: 0, spts: null, vis: 0, mx: -1, my: -1 })); return a; }

  private anchor(id: string): P3 | null {
    const A = this.agentA.get(id);
    if (A && this.scene.where.get(id)?.k === 'agent') return { x: A.x, y: A.y, z: A.z };
    return anchorOf(this.scene, id);
  }

  private ringAt(id: string, c: string) {
    const w = this.scene.where.get(id);
    if (!w) return;
    if (w.k === 'plot') this.FX.push({ x: w.p.x, y: 4, z: w.p.z, r0: PS * 0.5, r1: PS * 0.75, t: 0, dur: 1, c });
    else if (w.k === 'tile') { this.tile(w.t).hl = 1; this.FX.push({ x: w.t.cx, y: w.t.plot ? w.t.h : 2, z: w.t.cz, r0: (w.t.x1 - w.t.x0) * 0.5, r1: (w.t.x1 - w.t.x0) * 0.8, t: 0, dur: 1, c }); }
    else if (w.k === 'agent') { const A = this.agentA.get(id); if (A) A.ring = 1; }
    else if (w.k === 'landmark') this.lm(id).flash = 1;
    else {
      const p = this.anchor(id);
      if (p) this.FX.push({ ...p, r0: 30, r1: 60, t: 0, dur: 1.2, c, ring: w.k === 'memory' });
    }
  }

  /** the tile a path belongs to: the area whose path is the longest prefix */
  private tileForPath(p: PlotN, path: string): TileN | null {
    const norm = (s: string) => s.replace(/\\/g, '/').toLowerCase();
    const f = norm(path);
    let best: TileN | null = null, bl = -1;
    for (const t of p.tiles) {
      if (!t.thing) continue;
      const cands = [str(t.thing.attrs.path), t.name].filter(Boolean).map((s) => norm(s!));
      for (const c of cands) if ((f === c || f.startsWith(c + '/') || f.includes('/' + c + '/')) && c.length > bl) { best = t; bl = c.length; }
    }
    return best;
  }

  private agentTool(e: AtlasEvent, a: string, b: string | null) {
    const w = this.scene.where.get(a);
    if (w?.k !== 'agent') return;
    const ag = w.a, A = this.agentA.get(a);
    if (!A) return;
    let tile: TileN | null = null;
    const wb = b ? this.scene.where.get(b) : null;
    if (wb?.k === 'tile') tile = wb.t;
    const files = Array.isArray(e.data?.files) ? (e.data!.files as unknown[]).filter((x): x is string => typeof x === 'string') : [];
    if (!tile && ag.plot) for (const f of files) { tile = this.tileForPath(ag.plot, f); if (tile) break; }
    if (tile && tile.plot === ag.plot) { A.area = tile.id; this.tile(tile).heat = 1; }
    A.beam = 1.4;
    const tool = str(e.data?.tool);
    A.cur = (e.text ?? (tool ? tool + (files[0] ? ' ' + files[0].split(/[\\/]/).pop() : '') : '')).split(' ').slice(0, 2).join(' ');
    const add = num(e.data?.add) ?? 0, del = num(e.data?.del) ?? 0;
    if (ag.plot && tile && (add || del || files.length)) {
      this.touches.unshift({ plot: ag.plot.id, tile: tile.id, file: (files[0] ?? '').split(/[\\/]/).pop() ?? '', agent: a, add, del, t: e.ts || Date.now() });
      if (this.touches.length > 400) this.touches.pop();
    }
  }

  private fileChanged(e: AtlasEvent) {
    const sc = this.scene, id = e.thing!;
    const w = sc.where.get(id);
    let tile: TileN | null = null;
    if (w?.k === 'kid' || w?.k === 'tile') tile = w.t;
    else {
      const up = drawnAncestor(sc, id);
      const wu = up ? sc.where.get(up) : null;
      if (wu?.k === 'tile') tile = wu.t;
      else if (wu?.k === 'plot') { const path = str(e.data?.path); if (path) tile = this.tileForPath(wu.p, path); }
    }
    if (tile) {
      const T = this.tile(tile);
      T.heat = 1; T.hl = Math.max(T.hl, 0.6);
      this.FX.push({ x: tile.cx, y: tile.plot ? tile.h : 2, z: tile.cz, r0: (tile.x1 - tile.x0) * 0.3, r1: (tile.x1 - tile.x0) * 0.6, t: 0, dur: 0.9, c: RGB.teal });
    }
    if (id) this.OA.set('flash:' + id, 1);
  }

  // ───────────────────────── layers & emphasis ─────────────────────────

  private lw(kind: 'proj' | 'agent' | 'app' | 'mem' | 'link' | 'sess' | 'files'): number {
    const L = this.layers;
    const on = (Object.keys(L) as Layer[]).filter((k) => L[k]);
    if (on.length === 6) return { proj: 1, agent: 1, app: 1, mem: 0.5, link: 1, sess: 0.6, files: 1 }[kind];
    const map: Record<string, Layer> = { proj: 'projects', agent: 'agents', app: 'apps', mem: 'memory', link: 'links', files: 'files', sess: 'agents' };
    if (L[map[kind]]) return on.length <= 2 ? 1 : ({ mem: 0.5, sess: 0.6 } as Record<string, number>)[kind] ?? 1;
    return kind === 'proj' ? 0.32 : 0.1;
  }
  private isolated(l: Layer) {
    const on = (Object.keys(this.layers) as Layer[]).filter((k) => this.layers[k]);
    return on.length < 6 && this.layers[l];
  }

  private focusW(p: PlotN): number {
    const S = this.S;
    switch (S.mode) {
      case 'estate': return 1;
      case 'place': return p.place === S.q ? 1 : 0.3;
      case 'machine': return p.machine === S.m ? 1 : 0.3;
      case 'drive': return p.place.drive === S.d ? 1 : 0.3;
      case 'app': {
        const l = S.l!;
        if (l.plot === p) return 1;
        return this.scene.links.some((L) => (L.a === l.id && L.b === p.id) || (L.b === l.id && L.a === p.id)) ? 1 : 0.3;
      }
      case 'agent': return this.agentPlots(S.a!).has(p) ? 1 : 0.12;
      default: return S.p === p ? 1 : 0.16;
    }
  }

  private machDim(m: MachineN) {
    const S = this.S;
    if (S.mode === 'estate') return m.thing?.state === 'offline' ? 0.55 : 1;
    const k = S.m;
    return k && k !== m ? 0.5 : 1;
  }

  // ───────────────────────── drawing primitives ─────────────────────────

  private poly(pts: { x: number; y: number }[]) {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
  }
  private rectPts(x0: number, z0: number, x1: number, z1: number, y: number) {
    return [this.pr(x0, y, z0), this.pr(x1, y, z0), this.pr(x1, y, z1), this.pr(x0, y, z1)];
  }
  private strokeRect(x0: number, z0: number, x1: number, z1: number, y: number, style: string, dash?: number[], w?: number) {
    const q = this.rectPts(x0, z0, x1, z1, y);
    if (q.some((p) => !p.v)) return q;
    const ctx = this.ctx;
    ctx.strokeStyle = style; ctx.lineWidth = w || 1; ctx.setLineDash(dash || []);
    this.poly(q); ctx.stroke(); ctx.setLineDash([]); ctx.lineWidth = 1;
    return q;
  }
  private box(x0: number, z0: number, x1: number, z1: number, y0: number, y1: number, top: string, side: string, line: string | null, alpha: number) {
    const T = this.rectPts(x0, z0, x1, z1, y1), B = this.rectPts(x0, z0, x1, z1, y0);
    if (T.some((p) => !p.v) || B.some((p) => !p.v)) return T;
    const ctx = this.ctx, V = this.V;
    let l = Infinity, r = -Infinity, t = Infinity, b = -Infinity, ext = 0;
    for (let i = 0; i < 4; i++) {
      l = Math.min(l, T[i].x, B[i].x); r = Math.max(r, T[i].x, B[i].x);
      t = Math.min(t, T[i].y, B[i].y); b = Math.max(b, T[i].y, B[i].y);
      ext = Math.max(ext, Math.abs(T[i].y - B[i].y));
    }
    if (r < -2 || l > this.VW + 2 || b < -2 || t > this.VH + 2 || alpha <= 0.004) return T;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = 1;
    if (ext > 0.6) {
      // the visible sides, in one path
      ctx.beginPath();
      const face = (i: number, j: number) => { ctx.moveTo(T[i].x, T[i].y); ctx.lineTo(T[j].x, T[j].y); ctx.lineTo(B[j].x, B[j].y); ctx.lineTo(B[i].x, B[i].y); ctx.closePath(); };
      if (V.ez < z0) face(0, 1);
      if (V.ex > x1) face(1, 2);
      if (V.ez > z1) face(2, 3);
      if (V.ex < x0) face(3, 0);
      ctx.fillStyle = side; ctx.fill();
      if (line) { ctx.strokeStyle = line; ctx.stroke(); }
    }
    this.poly(T); ctx.fillStyle = top; ctx.fill();
    if (line) { ctx.strokeStyle = line; ctx.stroke(); }
    ctx.globalAlpha = 1;
    return T;
  }
  private polyline3(pts: P3[], style: string, dash?: number[], w?: number) {
    const ctx = this.ctx;
    const dashed = !!dash && dash.length > 0;
    ctx.strokeStyle = style; ctx.lineWidth = w || 1;
    if (dashed) ctx.setLineDash(dash);
    ctx.beginPath();
    let f = true;
    for (const q of pts) {
      const p = this.pr(q.x, q.y, q.z);
      if (!p.v) { f = true; continue; }
      if (f) { ctx.moveTo(p.x, p.y); f = false; } else ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
    if (dashed) ctx.setLineDash([]);
    ctx.lineWidth = 1;
  }
  private line3(a: P3, b: P3, style: string, dash?: number[]) { this.polyline3([a, b], style, dash); }
  private veil(a: number) {
    if (a <= 0.01) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(this.DPR, 0, 0, this.DPR, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = `rgba(${RGB.ground},${(a * VEIL).toFixed(3)})`;
    ctx.fillRect(0, 0, this.VW, this.VH);
    ctx.restore();
  }
  private down(d: number) { if (d > this.DESC) this.DESC = d; }
  private glow(spr: HTMLCanvasElement, x: number, y: number, g: number, a: number) {
    const ctx = this.ctx;
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = a;
    ctx.drawImage(spr, x - g / 2, y - g / 2, g, g);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }
  private fitText(s: string, maxW: number) { return this.labels.fitText(s, maxW); }
  private push(L: Label) { if (this.LV && L.lv === undefined) L.lv = this.LV; this.labels.push(L); }
  /** the screen box of a raised layer: labels of the layers below keep out of it */
  private cover(pts: { x: number; y: number }[], lv: number) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
    if (x1 > x0) this.labels.covers.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0, lv });
  }
  private pin(b: Box) { this.labels.pins.push(b); }

  // ───────────────────────── frame ─────────────────────────

  private kick = () => {
    if (!this.alive || this.raf || (typeof document !== 'undefined' && document.hidden)) return;
    clearTimeout(this.timer);
    this.timer = 0;
    this.raf = requestAnimationFrame(this.loop);
  };

  private loop = (ts: number) => {
    this.raf = 0;
    const dt = this.last ? clamp((ts - this.last) / 1000, 0.001, 0.05) : 0.016;
    this.last = ts;
    try { this.frame(dt); } catch (e) {
      // a bad frame must not stop the map; report it once
      if (!this.failed) console.error('atlas: frame failed', e);
      this.failed = true;
    }
    if (this.busy) this.kick();
    else if (this.ambient && !this.RM) {
      // only living things move: a calmer frame rate is enough
      this.last = 0;
      this.timer = window.setTimeout(() => { this.timer = 0; this.last = performance.now() - 33; this.kick(); }, 33);
    } else this.last = 0;
  };

  private onVisibility = () => {
    if (document.hidden) { cancelAnimationFrame(this.raf); this.raf = 0; clearTimeout(this.timer); this.timer = 0; this.last = 0; }
    else this.kick();
  };
  private onMotion = (e: MediaQueryListEvent) => { this.RM = e.matches; this.kick(); };

  /** draw one frame (exposed for tests and still screenshots) */
  frame(dt: number) {
    this.busy = false;
    this.ambient = false;
    this.DT = dt;
    this.T += dt;
    this.resize();
    this.simulate(dt);
    this.stepLean();
    this.stepCamera(dt);
    this.CELLS = [];
    this.MORE = [];
    this.HOVC = null;
    this.NEARC = null;
    this.stepSink();
    this.stepViewCentre();
    this.setView();
    if (this.FPM) { this.FPX = this.MX; this.FPY = this.MY; }
    else if (this.PHONE) { this.FPX = this.V.cx; this.FPY = this.V.cy; }
    else { this.FPX = -9999; this.FPY = -9999; }
    const ctx = this.ctx;
    ctx.setTransform(this.DPR, 0, 0, this.DPR, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = C.ground;
    ctx.fillRect(0, 0, this.VW, this.VH);
    if (!this.loaded) return;
    this.drawBedrock();
    this.YOFF = 0;
    this.drawLinks('mem');
    this.drawGround();
    this.drawLinks('ref');
    this.drawObjects();
    this.drawLinks('handoff');
    this.drawCellLinks();
    this.drawSignals();
    this.drawFX();
    this.drawHover();
    this.drawHighlight();
    if (this.S.mode === 'app' && this.S.l) this.drawLandmarkSurroundings(this.S.l);
    this.YOFF = 0;
    this.labels.place(this.sceneBox());
    this.runStep();
    this.pinchLevel();
    if (this.snap) { this.snap = false; this.busy = true; }
    this.shown = true;
  }

  private simulate(dt: number) {
    const sc = this.scene, now = Date.now();
    for (const a of sc.agents) {
      const A = this.agentA.get(a.id);
      if (!A) continue;
      if (A.spawn < 1) { A.spawn = Math.min(1, A.spawn + dt * 0.8); this.busy = true; }
      let tile = a.area;
      if (A.area && a.plot) tile = a.plot.tiles.find((t) => t.id === A.area) ?? tile;
      const rest = restOf(a);
      const tx = tile ? tile.cx : rest.x;
      const tz = tile ? tile.cz : rest.z;
      const ty = (tile ? tile.h : 3) + 18 + (tile ? 0 : 5);
      const k = this.RM ? 1 : 1 - Math.exp(-dt * 2);
      const moving = Math.abs(tx - A.x) + Math.abs(ty - A.y) + Math.abs(tz - A.z) > 0.05;
      if (moving) { A.x += (tx - A.x) * k; A.y += (ty - A.y) * k; A.z += (tz - A.z) * k; this.busy = true; }
      if (A.beam > 0) { A.beam = Math.max(0, A.beam - dt * 0.8); this.ambient = true; }
      if (A.ring > 0) this.busy = true;
      const st = a.thing.state;
      if (st === 'waiting') this.ambient = true;
      if (st === 'running' || st === 'starting') {
        this.ambient = true;
        // a running agent keeps touching the area it works in
        if (this.T > A.next && !this.RM) {
          A.next = this.T + 3.5 + Math.random() * 4;
          A.beam = Math.max(A.beam, 0.7);
          if (tile) { const T = this.tile(tile); T.heat = Math.max(T.heat, Math.min(1, tile.act + 0.25)); }
        }
      }
    }
    for (let i = this.ghosts.length - 1; i >= 0; i--) {
      this.ghosts[i].fade += dt;
      this.busy = true;
      if (this.ghosts[i].fade > 1.6) this.ghosts.splice(i, 1);
    }
    for (const t of sc.tiles) {
      const T = this.tileA.get(t.id);
      if (!T) continue;
      if (T.heat > t.act) { T.heat = Math.max(t.act, T.heat - dt * 0.06); this.ambient = true; }
      else T.heat = t.act;
      if (T.hl > 0) { T.hl = Math.max(0, T.hl - dt * 0.5); this.busy = true; }
      if (T.grow < 1) { T.grow = Math.min(1, T.grow + dt * 0.7); this.busy = true; }
    }
    for (const L of this.linkA.values()) if (L.glow > 0) { L.glow = Math.max(0, L.glow - dt * 0.5); this.busy = true; }
    for (const L of this.lmA.values()) if (L.flash > 0) { L.flash = Math.max(0, L.flash - dt * 0.7); this.busy = true; }
    for (const l of sc.landmarks) if (l.thing.state === 'starting' || l.thing.state === 'stopping') this.ambient = true;
    for (const [k, v] of this.OA) if (k.startsWith('flash:') && v > 0) { this.OA.set(k, Math.max(0, v - dt * 0.6)); this.busy = true; }
    if (this.SIG.length || this.FX.length) this.busy = true;
    void now;
  }

  private stepSink() {
    this.YLIFT = -this.DESC;
    this.DESC = 0;
    const S = this.S;
    const fs = S.mode === 'folder' || S.mode === 'file', deep = S.mode === 'project' || fs;
    for (const p of this.scene.plots) { const A = this.plot(p.id); A.sk = this.ez(A.sk, deep && S.p === p ? 1 : 0, 4); }
    for (const q of this.scene.places) {
      const k = 'sk:' + q.id;
      const tg = S.q === q && (S.mode === 'place' || (fs && !!S.t?.place && S.t.place === q)) ? 1 : 0;
      this.OA.set(k, this.ez(this.OA.get(k) ?? 0, tg, 4));
    }
  }

  // ───────────────────────── scene: memory below ─────────────────────────

  private drawBedrock() {
    const ctx = this.ctx, wm = this.lw('mem');
    for (const p of this.scene.plots) {
      const P = this.plot(p.id);
      if (P.appear < 1) continue;
      this.YOFF = P.sk * STEP_PROJ;
      const fw = this.focusW(p);
      const a = wm * fw * (this.S.mode !== 'estate' && fw === 1 ? 1.6 : 1);
      if (a < 0.04) continue;
      const h = PS / 2 - 6;
      this.strokeRect(p.x - h, p.z - h, p.x + h, p.z + h, ALT.mem, `rgba(${RGB.violet},${clamp(0.45 * a, 0, 0.8)})`, [3, 4]);
      if (a > 0.6) for (const [x, z] of [[p.x - h, p.z - h], [p.x + h, p.z - h], [p.x + h, p.z + h], [p.x - h, p.z + h]]) this.line3({ x, y: 0, z }, { x, y: ALT.mem, z }, `rgba(${RGB.violet},${0.18 * a})`, [2, 3]);
      // memory markers: one per entry, in a tidy row; suggested ones hollow, ones to check in amber
      const ms = p.memories, n = Math.min(8, ms.length);
      for (let i = 0; i < n; i++) {
        const q = this.pr(p.x - PS / 2 + 16 + (i * (PS - 32)) / Math.max(1, n - 1), ALT.mem, p.z + PS / 2 - 14);
        if (!q.v) continue;
        const st = str(ms[i].attrs.status);
        const s = clamp(q.s * 5, 2, 5);
        ctx.globalAlpha = clamp(0.85 * a, 0, 1);
        if (st === 'suggested') { ctx.strokeStyle = C.violet; ctx.strokeRect(q.x - s / 2, q.y - s / 2, s, s); }
        else { ctx.fillStyle = st === 'check' ? C.warn : C.violet; ctx.fillRect(q.x - s / 2, q.y - s / 2, s, s); }
      }
      ctx.globalAlpha = 1;
      if (this.isolated('memory') && ms.length) {
        const q = this.pr(p.x + PS / 2 - 6, ALT.mem, p.z + PS / 2 - 6);
        if (q.v) this.push({ primary: false, pri: 20, x: q.x + 4, y: q.y - 6, a: 1, t1: ms.length + (ms.length === 1 ? ' memory' : ' memories'), f1: '11px ' + F_MONO, h1: 13, c1: C.violet });
      }
    }
    this.YOFF = 0;
    // machine-wide memory (the owner, the machine) lies under the strip
    for (const m of this.scene.machines) {
      const n = Math.min(12, m.memories.length);
      if (!n) continue;
      const a = wm * this.machDim(m);
      for (let i = 0; i < n; i++) {
        const q = this.pr(m.x0 + 26 + i * 12, ALT.mem, m.stripZ);
        if (!q.v) continue;
        const s = clamp(q.s * 5, 2, 5);
        ctx.globalAlpha = clamp(0.85 * a, 0, 1);
        ctx.fillStyle = str(m.memories[i].attrs.status) === 'check' ? C.warn : C.violet;
        ctx.fillRect(q.x - s / 2, q.y - s / 2, s, s);
      }
      ctx.globalAlpha = 1;
    }
  }

  // ───────────────────────── ground: machines, drives, places ─────────────────────────

  private drawGround() {
    const ctx = this.ctx, PH = this.PHONE;
    for (const M of this.scene.machines) {
      const dim = this.machDim(M);
      const q = this.rectPts(M.x0, M.z0, M.x1, M.z1, 0);
      if (q.some((p) => !p.v)) continue;
      this.poly(q);
      ctx.fillStyle = 'rgba(255,255,255,.012)';
      ctx.fill();
      ctx.strokeStyle = `rgba(${RGB.line2},${0.95 * dim})`;
      if (M.neutral) ctx.setLineDash([4, 5]);
      ctx.stroke();
      ctx.setLineDash([]);
      const off = M.thing?.state === 'offline' || M.thing?.state === 'bad';
      ctx.strokeStyle = off ? `rgba(${RGB.muted},${0.55 * dim})` : `rgba(${RGB.teal},${0.55 * dim})`;
      ctx.lineWidth = 1.3;
      if (!M.neutral) for (const [x, z, sx, sz] of [[M.x0, M.z0, 1, 1], [M.x1, M.z0, -1, 1], [M.x1, M.z1, -1, -1], [M.x0, M.z1, 1, -1]]) {
        const a = this.pr(x + sx * 22, 0, z), b = this.pr(x, 0, z), d = this.pr(x, 0, z + sz * 22);
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.lineTo(d.x, d.y); ctx.stroke();
      }
      ctx.lineWidth = 1;
      if (M.landmarks.length || M.pad) {
        ctx.setLineDash([2, 6]);
        ctx.strokeStyle = `rgba(${RGB.muted},${0.25 * dim})`;
        const s0 = this.pr(M.x0 + 8, 0, M.stripZ), s1 = this.pr(M.x1 - 8, 0, M.stripZ);
        ctx.beginPath(); ctx.moveTo(s0.x, s0.y); ctx.lineTo(s1.x, s1.y); ctx.stroke();
        ctx.setLineDash([]);
        if (!PH && M.landmarks.length) {
          const sp = this.pr((M.pad ? M.pad.x1 : M.x0) + 16, 0, M.appZ + 2);
          if (sp.v) {
            ctx.font = '10px ' + F_MONO; ctx.fillStyle = `rgba(${RGB.muted},${0.85 * dim})`; ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; ctx.fillText('apps', sp.x, sp.y);
            this.pin({ x: sp.x - 2, y: sp.y - 7, w: 30, h: 14 });
          }
        }
      }
      if (M.pad) this.drawPad(M, dim);
      const lp = this.pr(M.x0, 0, M.z1);
      const sub = off ? (M.thing?.state === 'offline' ? 'offline' : 'not reachable') + (M.sub ? ' · ' + M.sub : '') : M.sub;
      // on the phone the machine switcher (HTML, over the map) already names the machines; only a problem is written
      const switcher = PH && this.scene.machines.length > 1;
      if (lp.v && !(switcher && !off)) this.push({ primary: true, pri: PRI.frame + 40, x: lp.x + 2, y: lp.y + 8, a: dim, t1: switcher ? sub ?? '' : M.name, f1: '600 11px ' + F_SANS, h1: 15, c1: switcher ? C.warn : C.text2, t2: PH ? '' : sub, f2: '11px ' + F_MONO, h2: 14, c2: off ? C.warn : C.muted, tries: [[0, 0], [0, 10], [16, 0]] });
    }
    for (const d of this.scene.drives) this.drawDrive(d);
    const places = this.scene.places.slice().sort((a, b) => (this.OA.get('sk:' + a.id) ?? 0) - (this.OA.get('sk:' + b.id) ?? 0));
    for (const q of places) this.drawPlaceGround(q);
  }

  /** agents that belong to no project rest on a plain pad at the front of their machine */
  private drawPad(M: MachineN, dim: number) {
    const P = M.pad!, ctx = this.ctx, S = this.S;
    const q = this.rectPts(P.x0, P.z0, P.x1, P.z1, 0);
    if (q.some((p) => !p.v)) return;
    const a = dim * this.lw('agent') * (S.mode === 'estate' || S.m === M ? 1 : 0.5);
    this.poly(q);
    ctx.fillStyle = `rgba(${RGB.text2},${0.025 * a})`;
    ctx.fill();
    ctx.setLineDash([2, 4]);
    ctx.strokeStyle = `rgba(${RGB.muted},${0.45 * a})`;
    ctx.stroke();
    ctx.setLineDash([]);
    const n = M.loose.length, run = M.loose.filter((x) => x.thing.state === 'running' || x.thing.state === 'starting').length;
    const w = M.loose.filter((x) => x.thing.state === 'waiting').length;
    const lp = this.pr(P.x0 + 4, 0, P.z1);
    if (lp.v) this.push({
      primary: true, pri: pri({ waiting: w > 0, running: run > 0 }, 45), x: lp.x + 2, y: lp.y + 4, a: Math.max(a, 0.5),
      t1: 'No project', f1: '600 12px ' + F_SANS, h1: 15, c1: C.text2,
      t2: this.PHONE ? '' : w ? w + ' waiting' : run ? run + ' running · ' + n + ' sessions' : n + (n === 1 ? ' session' : ' sessions'), f2: '11px ' + F_MONO, h2: 14, c2: w ? C.warn : C.muted,
      maxW: Math.max(70, this.pr(P.x1 + 10, 0, P.z1).x - lp.x), tries: [[0, 0], [0, 8], [0, 16]],
    });
  }

  private drawDrive(d: DriveN) {
    const ctx = this.ctx, S = this.S, PH = this.PHONE;
    const sel = S.mode === 'drive' && S.d === d;
    const sub = S.q?.drive === d;
    const dim = S.mode === 'estate' || sel || sub ? 1 : S.mode === 'drive' ? 0.45 : 0.6;
    const md = this.machDim(d.machine) * dim;
    const pts = d.poly.map(([x, z]) => this.pr(x, 0, z));
    if (pts.some((p) => !p.v)) return;
    const net = str(d.thing.attrs.type) === 'network' || ['cifs', 'smb', 'nfs', 'smbfs'].includes((str(d.thing.attrs.fsType) ?? '').toLowerCase());
    ctx.setLineDash(net ? [6, 4] : [2, 4]);
    ctx.strokeStyle = sel ? `rgba(${RGB.teal},.85)` : `rgba(${RGB.muted},${0.42 * md})`;
    ctx.lineWidth = sel ? 1.3 : 1;
    this.poly(pts); ctx.stroke(); ctx.setLineDash([]); ctx.lineWidth = 1;
    const { x0: bx0, x1: bx1, z0: bz0, z1: bz1 } = d.band;
    const B = this.rectPts(bx0, bz0, bx1, bz1, 0);
    if (B.some((p) => !p.v)) return;
    this.poly(B);
    ctx.fillStyle = sel ? `rgba(${RGB.tealFill},.14)` : `rgba(${RGB.text2},${0.035 * md + 0.01})`;
    ctx.fill();
    const used = num(d.thing.attrs.usedGb) ?? 0, total = num(d.thing.attrs.totalGb) ?? 0;
    const u = total > 0 ? clamp(used / total, 0, 1) : 0;
    const bw = Math.min(70, (bx1 - bx0) * 0.22);
    const g0 = bx1 - 8 - bw, gz = (bz0 + bz1) / 2;
    const a = this.pr(g0, 0, gz), b = this.pr(bx1 - 8, 0, gz), m = this.pr(g0 + bw * u, 0, gz);
    if (a.v && b.v && !PH && total > 0) {
      ctx.lineCap = 'round'; ctx.lineWidth = 3;
      ctx.strokeStyle = `rgba(${RGB.line2},${md})`;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      ctx.strokeStyle = u > 0.9 ? `rgba(${RGB.warn},${0.8 * md})` : `rgba(${RGB.teal},${0.8 * md})`;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(m.x, m.y); ctx.stroke();
      ctx.lineCap = 'butt'; ctx.lineWidth = 1;
      this.pin({ x: a.x - 3, y: a.y - 5, w: b.x - a.x + 6, h: 10 });
    }
    const lp = this.pr(bx0 + 6, 0, bz0 + 3), rp = this.pr(g0 - 6, 0, bz0 + 3);
    if (lp.v && rp.v) {
      const mount = str(d.thing.attrs.mount) ?? '', label = str(d.thing.attrs.label) ?? d.thing.name;
      const n = d.places.length;
      const kind = str(d.thing.attrs.type) ?? str(d.thing.attrs.fsType) ?? '';
      const free = total > 0 ? fmtDisk(Math.max(0, total - used)) + ' free · ' : '';
      this.push({
        primary: true, strict: 90, pri: PRI.frame + 55, x: lp.x + 2, y: lp.y + 1, a: md,
        t1: PH ? mount + ' ' + label : label + (mount ? ' · ' + mount : ''), f1: '600 11px ' + F_SANS, h1: 14, c1: sel ? C.teal : C.text2,
        t1b: PH ? '' : (kind ? kind + ' · ' : '') + free + n + ' place' + (n === 1 ? '' : 's'), f1b: '11px ' + F_MONO, c1b: C.muted,
        maxW: Math.max(50, (total > 0 && !PH ? rp.x : this.pr(bx1 - 6, 0, bz0 + 3).x) - lp.x), tries: [[0, 0], [0, 2]],
      });
    }
  }

  private placeAgg(q: PlaceN): string {
    const gb = num(q.thing?.attrs.sizeGb);
    const size = gb !== undefined ? ' · ' + fmtSize(gb * 1e9) : '';
    if (q.kind === 'files') return q.tiles.length + ' folder' + (q.tiles.length === 1 ? '' : 's') + size;
    const np = q.plots.filter((p) => p.thing).length;
    return np + ' project' + (np === 1 ? '' : 's') + size;
  }

  private drawPlaceGround(q: PlaceN) {
    const ctx = this.ctx, S = this.S, PH = this.PHONE;
    const sk = this.OA.get('sk:' + q.id) ?? 0;
    const sel = S.q === q && S.mode === 'place';
    const inFs = !!S.t && S.t.place === q;
    const dim = S.mode === 'estate' || sel || inFs || (S.p && S.p.place === q) || (S.mode === 'drive' && q.drive === S.d) || (S.mode === 'machine' && q.machine === S.m) ? 1 : 0.55;
    const fw = q.kind === 'files' ? this.lw('files') : 1;
    const y = sk * STEP_PLACE;
    this.down(y);
    const pts = this.rectPts(q.x0, q.z0, q.x1, q.z1, y);
    if (pts.some((p) => !p.v)) return;
    this.veil(sk);
    this.LV = sk > 0.01 ? 1 : 0;
    if (sk > 0.3) this.cover(pts, 1);
    this.poly(pts);
    if (sk > 0.01) { ctx.fillStyle = `rgba(${RGB.ground},${(0.9 * sk).toFixed(3)})`; ctx.fill(); }
    ctx.fillStyle = q.kind === 'files' ? `rgba(${RGB.text2},.022)` : 'rgba(255,255,255,.014)';
    ctx.fill();
    ctx.strokeStyle = sel ? `rgba(${RGB.teal},.8)` : q.kind === 'files' ? `rgba(${RGB.muted},${0.55 * dim * fw})` : `rgba(${RGB.muted},${0.42 * dim})`;
    ctx.lineWidth = sel ? 1.4 : 1;
    if (!q.thing) ctx.setLineDash([3, 4]);
    ctx.stroke(); ctx.lineWidth = 1; ctx.setLineDash([]);
    const inPlaceLevel = S.mode === 'estate' || ((S.mode === 'machine' || S.mode === 'drive') && dim === 1);
    if (q.kind === 'files' && inPlaceLevel) this.hovC('q:' + q.id, pts, -3, q.id, this.inPoly(this.FPX, this.FPY, pts));
    // a lane between plot rows
    if (q.kind === 'projects' && q.rows > 1) {
      ctx.setLineDash([2, 6]);
      ctx.strokeStyle = `rgba(${RGB.muted},${0.22 * dim})`;
      for (let r = 1; r < q.rows; r++) {
        const z = q.z0 + PLOT_Z0 + r * PITCH - PITCH / 2;
        const l0 = this.pr(q.x0 + 8, y, z), l1 = this.pr(q.x1 - 8, y, z);
        ctx.beginPath(); ctx.moveTo(l0.x, l0.y); ctx.lineTo(l1.x, l1.y); ctx.stroke();
      }
      ctx.setLineDash([]);
    }
    if (q.tiles.length) {
      const showNames = (sel || inFs) && !PH;
      for (const t of q.tiles.slice().sort((a, b) => this.tile(a).oe - this.tile(b).oe)) {
        const T = this.tile(t);
        const lit = t.act;
        const isSel = inFs && S.t === t;
        const top = `rgba(${RGB.text2},${(0.05 + lit * 0.12) * dim * fw + (isSel ? 0.06 : 0) + T.hl * 0.15})`;
        const line = isSel ? `rgba(${RGB.text},.85)` : `rgba(${RGB.text2},${(0.3 + lit * 0.4) * dim * fw})`;
        const yoP = this.YOFF;
        const hasKids = this.kids(t.id).length > 0;
        const tg = isSel && hasKids && S.mode !== 'agent' && S.mode !== 'app' ? 1 : 0;
        let o = this.ez(T.oe, tg, 6);
        if (o < 0.005) o = 0;
        T.oe = o;
        if (o) { this.YOFF += o * STEP_AREA * Math.min(t.x1 - t.x0, t.z1 - t.z0); this.down(this.YOFF + y); this.veil(o); }
        const TT = this.box(t.x0, t.z0, t.x1, t.z1, y, y + 2, top, C.ground, line, 1);
        if (o > 0) this.drawKids(t.id, t, y + 2, o, dim * clamp(o * 1.5, 0, 1), 1, false);
        if (S.mode === 'place' && S.q === q && TT.every((z) => z.v)) this.hovC(t.id, TT, -1, t.id, this.inPoly(this.FPX, this.FPY, TT));
        // folder tab on the back-left corner: these are folders, not project areas
        const tw = Math.min(22, (t.x1 - t.x0) * 0.32);
        this.box(t.x0, t.z0 - 5, t.x0 + tw, t.z0, y, y + 2, top, C.ground, line, 1);
        this.YOFF = yoP;
        if (T.hl > 0) { const c = this.pr(t.cx, y + 2, t.cz); if (c.v) this.glow(this.SPR.teal, c.x, c.y, clamp(c.s * 120, 30, 110), T.hl * 0.7); }
        if (!showNames && !inFs && S.mode !== 'folder' && S.mode !== 'file') {
          const a0 = this.pr(t.x0 + 5, y + 2, t.z0 + 6), a1 = this.pr(t.x1 - 5, y + 2, t.z0 + 6);
          const room = a1.x - a0.x;
          if (a0.v && a1.v && room > 34) {
            ctx.font = '11px ' + F_MONO;
            const txt = this.fitText(t.name, room);
            ctx.globalAlpha = dim * fw;
            ctx.fillStyle = C.text2; ctx.textBaseline = 'top'; ctx.textAlign = 'left';
            ctx.fillText(txt, a0.x, a0.y);
            const b0 = this.pr(t.x0 + 5, y + 2, t.z1 - 4);
            let hh = 13;
            if (b0.v && b0.y - a0.y > 30 && room > 46) {
              ctx.font = '10px ' + F_MONO; ctx.fillStyle = C.muted;
              const s1 = fmtSize(t.thing ? bytesOf(t.thing) : 0), s2 = s1 + ' · ' + agoShort(Date.now() - t.last);
              ctx.fillText(this.labels.measure(s2, ctx.font) < room ? s2 : s1, a0.x, a0.y + 14);
              hh = 27;
            }
            ctx.globalAlpha = 1;
            this.pin({ x: a0.x - 2, y: a0.y - 1, w: room, h: hh });
          }
        }
        if (showNames && !isSel && !o) {
          const c = this.pr(t.cx, y + 2, t.cz);
          const files = num(t.thing?.attrs.files);
          if (c.v) this.push({ primary: !inFs, pri: 70, x: c.x, y: c.y - 14, align: 'center', a: 1, t1: t.name, f1: '600 12px ' + F_SANS, h1: 15, c1: C.text, t2: fmtSize(t.thing ? bytesOf(t.thing) : 0) + (files !== undefined ? ' · ' + files.toLocaleString('en') + ' files' : ''), f2: '11px ' + F_MONO, h2: 14, c2: C.text2, tries: [[0, 0], [0, 10], [0, -10]] });
        }
      }
    }
    // place label, one line, inside the top-left corner: name, then aggregates only
    const lp = this.pr(q.x0 + 6, y, q.z0 + 6), rp = this.pr(q.x1 - 6, y, q.z0 + 6);
    if (lp.v && rp.v) {
      const path = str(q.thing?.attrs.path);
      this.push({
        primary: true, strict: 70, pri: PRI.frame + 60, x: lp.x + 4, y: lp.y + 3, a: dim * (q.kind === 'files' ? Math.max(fw, 0.4) : 1),
        t1: q.name, f1: '600 12px ' + F_SANS, h1: 15, c1: q.kind === 'files' ? C.text2 : C.text,
        t1b: PH ? '' : (sel && path ? path + ' · ' : '') + this.placeAgg(q), f1b: '11px ' + F_MONO, c1b: C.muted,
        maxW: Math.max(60, rp.x - lp.x - 14), tries: [[0, 0], [0, 6], [10, 0]],
      });
    }
    this.LV = 0;
  }

  // ───────────────────────── objects: plots, agents, landmarks ─────────────────────────

  private drawObjects() {
    const items: { d: number; fn: () => void }[] = [];
    for (const p of this.scene.plots) {
      const P = this.plot(p.id);
      items.push({ d: P.sk > 0.01 ? -1e8 : this.depth(p.x, 0, p.z), fn: () => {
        this.YOFF = P.sk * STEP_PROJ; this.down(this.YOFF); this.veil(P.sk);
        this.LV = P.sk > 0.01 ? 1 : 0;
        if (P.sk > 0.3) this.cover([...this.rectPts(p.x - PS / 2, p.z - PS / 2, p.x + PS / 2, p.z + PS / 2, 0), ...this.rectPts(p.x - PS / 2, p.z - PS / 2, p.x + PS / 2, p.z + PS / 2, 30)].filter((q) => q.v), 1);
        this.drawPlot(p);
        this.YOFF = 0; this.LV = 0;
      } });
    }
    for (const a of this.scene.agents) {
      const A = this.agentA.get(a.id);
      if (!A) continue;
      const sk = a.plot ? this.plot(a.plot.id).sk : 0;
      items.push({ d: (sk > 0.01 ? -2e8 : 0) + this.depth(A.x, A.y, A.z) - PS * 0.4, fn: () => { this.YOFF = sk * STEP_PROJ; this.LV = sk > 0.01 ? 1 : 0; this.drawAgent(a, A); this.YOFF = 0; this.LV = 0; } });
    }
    for (const l of this.scene.landmarks) items.push({ d: this.depth(l.x, 0, l.z), fn: () => this.drawLandmark(l) });
    items.sort((a, b) => b.d - a.d);
    for (const it of items) it.fn();
    for (const g of this.ghosts) {
      const q = this.pr(g.x, g.y, g.z);
      if (!q.v) continue;
      const life = Math.max(0, 1 - g.fade / 1.6);
      this.glow(g.waiting ? this.SPR.warn : this.SPR.teal, q.x, q.y, clamp(q.s * 50, 16, 48) * life, life * this.lw('agent'));
    }
  }

  private plotStatus(p: PlotN) {
    const ag = p.agents.filter((a) => a.thing.state !== 'stopped');
    const w = ag.filter((a) => a.thing.state === 'waiting').length;
    return { ag, w };
  }

  private shortName(name: string, maxW: number, font: string): string {
    const ctx = this.ctx;
    ctx.font = font;
    if (this.labels.measure(name, ctx.font) <= maxW) return name;
    const parts = name.split('-');
    if (parts.length >= 3) {
      const s = parts[0] + '-…-' + parts[parts.length - 1];
      if (this.labels.measure(s, ctx.font) <= maxW) return s;
    }
    return name;
  }

  private drawPlot(p: PlotN) {
    const ctx = this.ctx, S = this.S, PH = this.PHONE, now = Date.now();
    const P = this.plot(p.id);
    if (P.appear < 1) { P.appear = Math.min(1, P.appear + this.DT * (this.RM ? 6 : 1.6)); this.busy = true; }
    const ap0 = ease(P.appear);
    if (ap0 <= 0.01) return;
    const fw = this.focusW(p);
    const W = this.lw('proj') * fw * ap0;
    const sel = (S.p === p && S.mode === 'project') || this.hoverPlot === p.id || this.hl === p.id;
    const { ag, w } = this.plotStatus(p);
    const line = sel ? `rgba(${RGB.teal},.95)` : p.thing ? `rgba(${RGB.muted},.62)` : `rgba(${RGB.muted},.45)`;
    const T = this.box(p.x - PS / 2, p.z - PS / 2, p.x + PS / 2, p.z + PS / 2, 0, 3, `rgba(${RGB.card},.96)`, C.ground, line, clamp(W * 1.1, 0, 1));
    if (!p.thing) {
      ctx.globalAlpha = W;
      this.strokeRect(p.x - PS / 2 + 4, p.z - PS / 2 + 4, p.x + PS / 2 - 4, p.z + PS / 2 - 4, 3, `rgba(${RGB.muted},.5)`, [3, 4]);
      ctx.globalAlpha = 1;
    }
    const levelHere = S.mode === 'estate' || (S.mode === 'place' && S.q === p.place) || (S.mode === 'machine' && S.m === p.machine) || (S.mode === 'drive' && S.d === p.place.drive);
    if (levelHere && T.every((q) => q.v)) this.hovC('p:' + p.id, T, -2, p.id, this.inPoly(this.FPX, this.FPY, T));
    // the corner light: amber when an agent waits for the owner, otherwise the project's own state
    const st = p.thing?.state;
    const dot = w ? C.warn : st === 'bad' ? C.bad : st === 'warn' ? C.warn : null;
    if (dot) {
      const q = this.pr(p.x + PS / 2 - 8, 3, p.z - PS / 2 + 8);
      if (q.v) { ctx.fillStyle = dot; ctx.globalAlpha = W; ctx.beginPath(); ctx.arc(q.x, q.y, 3.2, 0, 6.283); ctx.fill(); ctx.globalAlpha = 1; }
    }
    // sessions halo above (sky)
    const ws = this.lw('sess') * fw * ap0 * (S.mode !== 'estate' && fw === 1 ? 1.4 : 1);
    if (ws > 0.15 && S.mode !== 'folder' && S.mode !== 'file') {
      const y = ALT.handoff + 18, h = PS / 2 - 10;
      this.strokeRect(p.x - h, p.z - h, p.x + h, p.z + h, y, `rgba(${RGB.text2},${0.16 * ws})`, [1.5, 3.5]);
      if (S.mode !== 'estate' && fw === 1) for (const [x, z] of [[p.x - h, p.z - h], [p.x + h, p.z - h], [p.x + h, p.z + h], [p.x - h, p.z + h]]) this.line3({ x, y: 3, z }, { x, y, z }, `rgba(${RGB.text2},${0.13 * ws})`, [2, 4]);
      const sess = num(p.thing?.attrs.sessions) ?? p.agents.length;
      const n = Math.min(16, sess);
      ctx.fillStyle = C.text2;
      for (let i = 0; i < n; i++) {
        const q = this.pr(p.x - PS / 2 + 14 + (i * (PS - 28)) / Math.max(1, n - 1), y, p.z - PS / 2 + 10);
        if (q.v) { ctx.globalAlpha = clamp(ws * (0.25 + (0.6 * i) / n), 0, 1); ctx.fillRect(q.x - 1, q.y - 2, 2, 4); }
      }
      ctx.globalAlpha = 1;
    }
    // satellites (documents, runs, anything a module adds): small marks on the plate's front edge
    const sats = p.satellites.length;
    if (sats && fw > 0.5) {
      ctx.globalAlpha = W * 0.8;
      ctx.strokeStyle = C.text2;
      for (let i = 0; i < Math.min(6, sats); i++) {
        const q = this.pr(p.x - PS / 2 + 10 + i * 8, 3, p.z + PS / 2 - 6);
        if (q.v) ctx.strokeRect(q.x - 2, q.y - 2, 4, 4);
      }
      ctx.globalAlpha = 1;
    }
    // tiles: areas (top-level folders, plus declared ones), extruded by activity
    const inFs = (S.mode === 'folder' || S.mode === 'file') && S.p === p;
    const canOpen = fw === 1 && S.mode !== 'agent' && S.mode !== 'app' && ap0 >= 0.99;
    for (const t of p.tiles) {
      const TA = this.tile(t);
      const tg = canOpen && inFs && S.t === t && this.kids(t.id).length ? 1 : 0;
      let o = this.ez(TA.oe, tg, 6);
      if (o < 0.005) o = 0;
      TA.oe = o;
    }
    const tiles = p.tiles.slice().sort((a, b) => ((this.tile(a).oe > 0 ? 1 : 0) - (this.tile(b).oe > 0 ? 1 : 0)) || this.depth(b.cx, 0, b.cz) - this.depth(a.cx, 0, a.cz));
    const agentSel = S.mode === 'agent' && S.a ? S.a : null;
    for (const t of tiles) {
      const TA = this.tile(t);
      const flat = S.mode !== 'estate' && fw < 1;
      let h = flat ? 4 : inFs && S.t !== t && !TA.oe ? 3 + (t.h - 3) * 0.3 : 3 + (t.h - 3) * ease(TA.grow);
      const oT = TA.oe;
      h = lerp(h, 3.7, oT);
      const yo0 = this.YOFF;
      if (oT) { this.YOFF += oT * STEP_AREA * Math.min(t.x1 - t.x0, t.z1 - t.z0); this.down(this.YOFF); this.veil(oT); }
      const hot = TA.heat;
      const hl = S.t === t || TA.hl > 0;
      const agentTouch = !!agentSel && (agentSel.area === t || this.agentA.get(agentSel.id)?.area === t.id);
      let tw = W;
      if (S.mode === 'agent') tw = agentTouch ? 1 : W * 0.35;
      if (inFs && S.t !== t) tw = W * 0.55;
      const top = t.more ? `rgba(${RGB.ground2},.6)` : `rgba(${Math.round(lerp(30, 97, hot))},${Math.round(lerp(38, 209, hot))},${Math.round(lerp(40, 194, hot))},${0.2 + hot * 0.5})`;
      const tline = hl || agentTouch ? `rgba(${RGB.text},.95)` : `rgba(${RGB.teal},${0.35 + hot * 0.5})`;
      const TT = this.box(t.x0, t.z0, t.x1, t.z1, 3, h, oT > 0 ? `rgba(${RGB.ground2},${0.55 + 0.4 * oT})` : top, `rgba(${RGB.tealFill},${0.12 + hot * 0.25})`, tline, clamp(tw, 0, 1));
      if (t.thing?.origin === 'suggested' && !flat) { ctx.globalAlpha = clamp(tw, 0, 1); this.strokeRect(t.x0, t.z0, t.x1, t.z1, h + 0.3, `rgba(${RGB.violet},.8)`, [3, 3]); ctx.globalAlpha = 1; }
      if (oT > 0) this.drawKids(t.id, t, h, oT, clamp(tw, 0, 1) * clamp(oT * 1.5, 0, 1), 1, true);
      if (S.mode === 'project' && S.p === p && TT.every((q) => q.v) && !t.more) {
        const tb = this.rectPts(t.x0, t.z0, t.x1, t.z1, 3);
        this.hovC(t.id, TT, -1, t.id, this.inPoly(this.FPX, this.FPY, TT) || (tb.every((q) => q.v) && this.inPoly(this.FPX, this.FPY, tb)));
      }
      // declared areas carry a small corner mark: the owner or an agent fixed them in atlas.json
      if (t.thing?.origin === 'declared' && !flat) {
        const q = this.pr(t.x0 + 3, h, t.z0 + 3);
        if (q.v) { ctx.globalAlpha = clamp(tw, 0, 1); ctx.fillStyle = C.text; ctx.beginPath(); ctx.moveTo(q.x, q.y - 3); ctx.lineTo(q.x + 3, q.y); ctx.lineTo(q.x, q.y + 3); ctx.lineTo(q.x - 3, q.y); ctx.fill(); ctx.globalAlpha = 1; }
      }
      // semantic zoom by size on screen: a tile gets its name once it is big enough to carry one
      {
        const c = this.pr(t.cx, h, t.cz), l = this.pr(t.x0, h, t.cz), r = this.pr(t.x1, h, t.cz);
        const pw = Math.hypot(r.x - l.x, r.y - l.y);
        const deep = (S.mode === 'project' || S.mode === 'agent' || (inFs && S.t !== t)) && fw === 1;
        const lodA = (deep ? 1 : !flat && fw === 1 ? clamp((pw - 50) / 26, 0, 1) : 0) * Math.max(0, 1 - oT * 3);
        if (oT > 0.25) {
          const q0 = this.pr(t.x0, h, t.z0);
          if (q0.v) this.inscribe(this.fitText(t.name + '/', Math.max(20, pw - 14)), q0.x + 6, q0.y + 4, oT, C.teal, '600 10.5px ' + F_MONO, 'left');
        }
        if (lodA > 0.02 && c.v && (S.mode !== 'agent' || agentTouch || t.more)) {
          ctx.font = '600 11px ' + F_MONO;
          const txt = this.fitText(t.name, pw - 8);
          const tw2 = this.labels.measure(txt, ctx.font);
          if (lodA > 0.5) this.pin({ x: c.x - tw2 / 2 - 3, y: c.y - 8, w: tw2 + 6, h: 16 });
          this.inscribe(txt, c.x, c.y, (inFs ? 0.7 : 1) * lodA, hl ? C.text : t.more ? C.text2 : C.text, '600 11px ' + F_MONO);
        }
        // what changed here: lines written and when, and where two agents are in each other's way
        if (S.mode === 'project' && S.p === p && lodA > 0.5 && c.v && !oT && !t.more) {
          const ai = this.areaInfo(t);
          if (ai && (ai.add || ai.del) && pw > 62) {
            ctx.font = '10px ' + F_MONO;
            let s = '+' + ai.add + ' −' + ai.del;
            const s2 = s + ' · ' + agoShort(now - ai.last);
            if (this.labels.measure(s2, ctx.font) < pw - 10) s = s2;
            this.inscribe(s, c.x, c.y + 14, 1, C.text2, '10px ' + F_MONO);
            this.pin({ x: c.x - pw / 2 + 4, y: c.y + 7, w: pw - 8, h: 14 });
          }
          if (ai?.ov) {
            this.strokeRect(t.x0, t.z0, t.x1, t.z1, h + 0.4, `rgba(${RGB.warn},.85)`, [4, 3], 1.3);
            const k = this.pr(t.x0, h, t.z1);
            if (k.v) this.push({ primary: true, pri: PRI.waiting + 90, x: k.x - 150, y: k.y + 10, a: 1, lead: `rgba(${RGB.warn},.55)`, ax: k.x, ay: k.y, t1: 'overlap · ' + ai.ov.file, f1: '600 12px ' + F_SANS, h1: 15, c1: C.text, t2: ai.ov.agents.map((id) => this.scene.things.get(id)?.name ?? id).join(' + ') + ' both edit it', f2: '11px ' + F_MONO, h2: 14, c2: C.text2, tries: [[0, 0], [0, 16], [-30, 0], [0, 32], [40, 24], [0, -40]] });
          }
        }
      }
      this.YOFF = yo0;
      if (hl && !inFs && !oT) { const c = this.pr(t.cx, h, t.cz); if (c.v) this.glow(this.SPR.teal, c.x, c.y, clamp(c.s * 90, 30, 120), 0.8 * Math.max(TA.hl, S.t === t ? 1 : 0)); }
      t.top = h;
    }
    // label under the plot: it only ever moves down or sideways, never up into its own tiles
    const ql = this.rectPts(p.x - PS / 2, p.z - PS / 2, p.x + PS / 2, p.z + PS / 2, 0);
    if (ql.every((q) => q.v) && !inFs) {
      const byY = ql.slice().sort((a, b) => b.y - a.y);
      const b0 = byY[0], b1 = byY[1];
      const lx = Math.min(b0.x, b1.x), ly = Math.max(b0.y, b1.y) + 6;
      const pw = Math.abs(b0.x - b1.x), wdt = pw + 28;
      const run = ag.filter((a) => a.thing.state === 'running' || a.thing.state === 'starting').length;
      const live = run + w;
      const st2 = live ? live + (live === 1 ? ' agent' : ' agents') + (w ? ' · ' + w + ' waiting' : '')
        : !p.thing ? (ag.length ? ag.length + (ag.length === 1 ? ' session' : ' sessions') : 'not scanned yet')
        : 'idle · ' + fmtAgo(now - p.last);
      // the server stopped counting this project early (depth 12, 20,000 files or its time limit): say so up close
      const cut = S.mode === 'project' && S.p === p && p.thing?.attrs.truncated === true ? ' · scan truncated' : '';
      const ph = PH && S.mode === 'estate';
      const est = S.mode === 'estate' || S.mode === 'machine' || S.mode === 'drive';
      const mark = sel || this.hl === p.id;
      // a crowded estate: small plots show their name only, tiny ones none (it comes with zooming in), unless
      // someone works or waits there or the plot is marked
      const quiet = est && !mark && !live;
      const small = quiet && pw < (ph ? 52 : 64), tiny = quiet && pw < (ph ? 34 : 44);
      if (!tiny) {
        const f1 = (ph || small ? '600 11px ' : '600 12px ') + F_SANS, h1 = ph || small ? 14 : 16;
        const nm = this.shortName(p.name, Math.max(ph ? 56 : 64, wdt), f1);
        const line2 = small ? '' : ph ? (w ? w + ' waiting' : '') : st2 + cut;
        // the second line only where it stays clear of the next row's plots; otherwise it follows the name
        const next = this.pr(p.x, 0, p.z + PITCH - PS / 2);
        const two = !next.v || next.y - ly >= h1 + 14;
        const y1 = two ? ly : ly - 6 + clamp((next.y - ly + 6 - h1) / 2, 1, 6);
        this.push({
          primary: !small, pri: pri({ sel: mark, waiting: w > 0, running: run > 0 }, 60 + p.act * 30), x: lx, y: y1, a: clamp(Math.max(W, 0.45), 0, 1) * ap0,
          t1: nm, f1, h1, c1: C.text, t2: two ? line2 : '', f2: '11px ' + F_MONO, h2: 14, c2: w ? C.warn : C.muted,
          t1b: two ? '' : line2, f1b: '11px ' + F_MONO, c1b: w ? C.warn : C.muted,
          // no wider than the grid's pitch, so that the neighbour's label keeps its place
          maxW: Math.max(56, (pw * PITCH) / PS - 8), tries: two ? [[0, 0], [0, 6], [12, 2], [-12, 2], [0, 12]] : [[0, 0], [12, 0], [-12, 0]],
        });
      }
    }
  }

  private inscribe(s: string, x: number, y: number, a: number, col: string, font: string, align?: 'left') {
    const ctx = this.ctx;
    ctx.font = font;
    ctx.globalAlpha = a;
    ctx.textAlign = align || 'center';
    ctx.textBaseline = align ? 'top' : 'middle';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = `rgba(${RGB.ground},.9)`;
    ctx.lineWidth = 3;
    ctx.strokeText(s, x, y);
    ctx.fillStyle = col;
    ctx.fillText(s, x, y);
    ctx.globalAlpha = 1;
    ctx.textAlign = 'left';
  }

  private areaInfo(t: TileN) {
    let add = 0, del = 0, last = 0;
    const by = new Map<string, Set<string>>();
    for (const x of this.touches) {
      if (x.tile !== t.id) continue;
      add += x.add; del += x.del;
      last = Math.max(last, x.t);
      if ((x.add || x.del) && x.file) { if (!by.has(x.file)) by.set(x.file, new Set()); by.get(x.file)!.add(x.agent); }
    }
    if (!last) return null;
    let ov: { file: string; agents: string[] } | null = null;
    for (const [file, s] of by) {
      const live = [...s].filter((id) => { const st = this.scene.things.get(id)?.state; return st === 'running' || st === 'waiting' || st === 'starting'; });
      if (live.length > 1) { ov = { file, agents: live }; break; }
    }
    return { add, del, last, ov };
  }

  /** folders and files below an area or folder, folders first */
  private kids(id: string): Thing[] {
    let l = this.kidsCache.get(id);
    if (l) return l;
    l = (this.scene.children.get(id) ?? []).filter((t) => t.kind === 'folder' || t.kind === 'file')
      .sort((a, b) => (a.kind === 'folder' ? 0 : 1) - (b.kind === 'folder' ? 0 : 1) || a.name.localeCompare(b.name, 'en'));
    this.kidsCache.set(id, l);
    return l;
  }

  private cellLayout(F: Rect, list: Thing[]): Cell[] {
    const MAX = 48, n = Math.min(list.length, MAX);
    const W = F.x1 - F.x0, Dp = F.z1 - F.z0, pad = Math.min(W, Dp) * 0.06;
    const cols = Math.max(1, Math.ceil(Math.sqrt((n * W) / Dp))), rows = Math.max(1, Math.ceil(n / cols));
    const cw = (W - pad * 2) / cols, cd = (Dp - pad * 2) / rows, g = Math.min(cw, cd) * 0.18;
    const out: Cell[] = [];
    for (let i = 0; i < n; i++) {
      const c = i % cols, r = Math.floor(i / cols);
      const x0 = F.x0 + pad + c * cw + g / 2, z0 = F.z0 + pad + r * cd + g / 2, x1 = x0 + cw - g, z1 = z0 + cd - g;
      out.push({ id: list[i].id, thing: list[i], x0, z0, x1, z1, cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, unit: Math.min(cw, cd), more: i === n - 1 && list.length > MAX ? list.length - MAX + 1 : 0, pw: 0, o: 0, os: 0 });
    }
    return out;
  }

  /** an image for a page, loaded once; null until it is there (a frame is asked for when it arrives) */
  private image(src: string): { im: CanvasImageSource; w: number; h: number } | null {
    const known = this.imgs.get(src);
    if (known instanceof HTMLCanvasElement) return { im: known, w: known.width, h: known.height };
    if (known !== undefined) return known && known.complete && known.naturalWidth && !isVector(src) ? { im: known, w: known.naturalWidth, h: known.naturalHeight } : null;
    if (typeof Image !== 'function') return null;
    if (this.imgs.size >= IMG_KEEP) this.imgs.delete(this.imgs.keys().next().value!);
    const im = new Image();
    im.decoding = 'async';
    im.onload = () => {
      if (isVector(src)) this.imgs.set(src, flatten(im, im.naturalWidth || 400, im.naturalHeight || 300, 2000, src));
      this.kick();
    };
    im.onerror = () => this.imgs.set(src, null);
    im.src = src;
    this.imgs.set(src, im);
    return null;
  }

  /** a picture lying on a tile. The tile is a flat quad seen almost from above, so an affine map through three of
   *  its corners is close enough. sh: how much of the picture's height is shown. */
  private lay(im: CanvasImageSource, w: number, sh: number, x0: number, z0: number, x1: number, z1: number, y: number) {
    const ctx = this.ctx, p0 = this.pr(x0, y, z0), p1 = this.pr(x1, y, z0), p3 = this.pr(x0, y, z1);
    if (!p0.v || !p1.v || !p3.v) return;
    ctx.save();
    ctx.transform((p1.x - p0.x) / w, (p1.y - p0.y) / w, (p3.x - p0.x) / sh, (p3.y - p0.y) / sh, p0.x, p0.y);
    ctx.drawImage(im, 0, 0, w, sh, 0, 0, w, sh);
    ctx.restore();
  }

  /**
   * the small preview on a file's tile, above its name: the picture or the first lines. Returns the height the name
   * is written at, or null when there is nothing to show (yet) or the tile is too small for it.
   */
  private drawThumb(it: Cell, y: number, a: number): number | null {
    const nd = it.thing, W = it.x1 - it.x0, D = it.z1 - it.z0;
    if (it.pw < THUMB_PX || a <= 0.02) return null;
    const top = this.pr(it.cx, y, it.z0), end = this.pr(it.cx, y, it.z1), tall = end.y - top.y;
    const strip = it.pw > 118 ? 36 : 20;
    if (!top.v || !end.v || tall - strip < 36) return null;
    const src = str(nd.attrs.image), head = str(nd.attrs.head);
    if (!src && !head) {
      const path = str(nd.attrs.path);
      if (path && !this.flight && nd.attrs.head === undefined) this.hooks.need?.(nd.id, path, 'thumb');
      return null;
    }
    const pic = src ? this.thumbs.picture(src) : this.thumbs.page(nd.id, head!, it.pw < 190);
    if (!pic) return null;
    const m = Math.min(W, D) * 0.06, w0 = W - 2 * m, d0 = D * (1 - strip / tall) - m;
    let w = w0, d = d0, sh = pic.height;
    if (src) { const ar = pic.width / pic.height; if (w / d > ar) w = d * ar; else d = w / ar; }
    else {
      // a page is cut off at the bottom; on a low, wide tile it keeps the shape of a page
      w = Math.min(w0, d0 * 1.5);
      sh = Math.min(pic.height, pic.width * (d / w));
      d = w * (sh / pic.width);
    }
    const x = it.x0 + m + (w0 - w) / 2, z = it.z0 + m + (d0 - d) / 2;
    this.ctx.globalAlpha = a;
    this.lay(pic, pic.width, sh, x, z, x + w, z + d, y);
    this.ctx.globalAlpha = 1;
    return end.y - strip / 2 - 1;
  }

  /**
   * an opened file reads as a page: name and size on top, then its first lines when the file thing carries them
   * (attrs.head), its picture (attrs.image, a URL), otherwise one faint bar per line so the length of the file
   * still shows. The type sizes follow the zoom, so that zooming in on a page makes it readable.
   */
  private drawPage(it: Cell, y: number, a: number) {
    if (a <= 0.02) return;
    const ctx = this.ctx, nd = it.thing;
    const W = it.x1 - it.x0, D = it.z1 - it.z0, pad = W * 0.05;
    const h0 = this.pr(it.x0 + pad, y, it.z0 + pad), h1 = this.pr(it.x1 - pad, y, it.z0 + pad);
    if (!h0.v || !h1.v) return;
    const fs = clamp((h1.x - h0.x) / 36, 5, 26);
    ctx.globalAlpha = a;
    ctx.textBaseline = 'top';
    ctx.font = '600 ' + fs + 'px ' + F_MONO; ctx.fillStyle = C.text; ctx.textAlign = 'left';
    ctx.fillText(this.fitText(nd.name, (h1.x - h0.x) * 0.7), h0.x, h0.y);
    ctx.font = fs * 0.9 + 'px ' + F_MONO; ctx.fillStyle = C.muted; ctx.textAlign = 'right';
    ctx.fillText(fmtSize(bytesOf(nd)), h1.x, h0.y);
    const src = str(nd.attrs.image);
    let img = src ? this.image(src) : null;
    if (src && !img) { const t = this.thumbs.picture(src); if (t) img = { im: t, w: t.width, h: t.height }; } // until the large one is there
    if (img) {
      // the picture, fitted into the page below the name
      const x0 = it.x0 + pad, x1 = it.x1 - pad, z0 = it.z0 + pad + D * 0.08, z1 = it.z1 - pad;
      const ar = img.w / img.h;
      let w = x1 - x0, d = z1 - z0;
      if (w / d > ar) w = d * ar; else d = w / ar;
      const ix = x0 + (x1 - x0 - w) / 2, iz = z0 + (z1 - z0 - d) / 2;
      this.lay(img.im, img.w, img.h, ix, iz, ix + w, iz + d, y);
      ctx.globalAlpha = 1;
      return;
    }
    const head = str(nd.attrs.head);
    const lines = head ? head.split('\n') : [];
    const total = num(nd.attrs.lines) ?? Math.max(1, Math.round((bytesOf(nd) || 600) / 34));
    const step = D * 0.024, z0 = it.z0 + pad + D * 0.06;
    const n = Math.min(Math.floor((D - pad * 2 - D * 0.06) / step), head ? lines.length : total);
    ctx.textAlign = 'left';
    for (let i = 0; i < n; i++) {
      const z = z0 + i * step;
      const l = this.pr(it.x0 + pad, y, z), r = this.pr(it.x1 - pad, y, z);
      if (!l.v || !r.v) continue;
      if (l.y > this.VH + 40 && r.y > this.VH + 40) continue;
      if (head) {
        const f = clamp(l.s * step * 0.8, 4, 40);
        if (f < 4.5) break;
        if (l.y < -f) continue;
        ctx.font = f + 'px ' + F_MONO; ctx.fillStyle = C.text2;
        ctx.fillText(this.fitText(lines[i].replace(/\t/g, '    '), r.x - l.x), l.x, l.y);
      } else {
        const indent = (hashStr(nd.id + ':' + i) % 4) * 0.06, len = 0.25 + ((hashStr(nd.id + '/' + i) % 100) / 100) * 0.6;
        const x0 = l.x + (r.x - l.x) * indent, x1 = x0 + (r.x - l.x) * Math.min(len, 1 - indent);
        ctx.strokeStyle = `rgba(${RGB.text2},.32)`; ctx.lineWidth = clamp(l.s * step * 0.32, 1, 3);
        ctx.beginPath(); ctx.moveTo(x0, l.y + 2); ctx.lineTo(x1, r.y + 2); ctx.stroke();
      }
    }
    ctx.lineWidth = 1;
    ctx.globalAlpha = 1;
  }

  /** the contents of an open folder; only folders on the way to the selection open, the same rule at every depth */
  private drawKids(parent: string, R: Rect, y: number, o: number, a: number, lvl: number, proj: boolean) {
    const list = this.kids(parent);
    if (!list.length || a <= 0.02) return;
    const S = this.S, now = Date.now();
    const fa = this.lw('files');
    a *= Math.max(fa, 0.35);
    const fsOn = S.mode === 'folder' || S.mode === 'file';
    const dir = S.mode === 'file' ? (S.chain.length > 1 ? S.chain[S.chain.length - 2] : S.t?.id) : S.chain.length ? S.chain[S.chain.length - 1] : S.t?.id;
    const pickable = fsOn && dir === parent;
    const fileSel = S.mode === 'file' ? S.chain[S.chain.length - 1] : null;
    const items = this.cellLayout(R, list);
    let anyO = 0;
    const maxLog = Math.max(3.2, ...items.map((it) => Math.log10(Math.max(10, bytesOf(it.thing) || 10))));
    for (const it of items) {
      const l = this.pr(it.x0, y, it.cz), r = this.pr(it.x1, y, it.cz);
      it.pw = l.v && r.v ? Math.hypot(r.x - l.x, r.y - l.y) : 0;
      if (it.more) continue;
      if (it.thing.kind === 'folder') {
        const onPath = fsOn && S.chain.includes(it.id) && it.id !== fileSel;
        const v = this.ez(this.OA.get(it.id) ?? 0, onPath && it.pw > 0 && this.kids(it.id).length ? 1 : 0, 6);
        this.OA.set(it.id, v);
        it.o = v < 0.005 ? 0 : v;
      } else {
        const v = this.OA.get(it.id) ?? 0, tg = fileSel === it.id ? 1 : 0;
        if (tg || v > 0.004) { it.os = this.ez(v, tg, 6); this.OA.set(it.id, it.os); }
      }
      anyO = Math.max(anyO, it.o);
    }
    const selK = (it: Cell) => ((it.o || it.os || 0) > 0 ? 1 : 0);
    items.sort((p1, p2) => selK(p1) - selK(p2) || this.depth(p2.cx, y, p2.cz) - this.depth(p1.cx, y, p1.cz));
    const yo0 = this.YOFF;
    for (const it of items) {
      if (!it.pw) continue;
      const nd = it.thing;
      const c0 = this.pr(it.cx, y, it.cz);
      if (!c0.v || c0.x < -it.pw || c0.x > this.VW + it.pw || c0.y < -it.pw * 1.2 || c0.y > this.VH + it.pw * 1.2) continue;
      if (it.more) {
        this.ctx.globalAlpha = a;
        const mq = this.strokeRect(it.x0, it.z0, it.x1, it.z1, y, `rgba(${RGB.muted},.5)`, [2, 3]);
        this.ctx.globalAlpha = 1;
        if (it.pw > 34) this.inscribe('+' + it.more.toLocaleString('en'), c0.x, c0.y - (it.pw > 70 ? 6 : 0), a, C.text2, '600 11px ' + F_MONO);
        if (it.pw > 70) this.inscribe('list', c0.x, c0.y + 8, a * 0.8, C.muted, '10px ' + F_MONO);
        // a click on it lists them all; the path of the first one not drawn shows where the list goes on
        if (pickable && mq.every((q) => q.v)) this.MORE.push({ of: parent, path: str(it.thing.attrs.path) ?? null, quad: mq });
        continue;
      }
      const isDir = nd.kind === 'folder';
      const selF = fileSel === nd.id, selD = S.mode === 'folder' && dir === nd.id;
      const lit = Math.exp(-(now - lastOf(nd)) / ((proj ? 2 : 5) * 86400e3));
      const flash = this.OA.get('flash:' + nd.id) ?? 0;
      const k = clamp((Math.log10(Math.max(10, bytesOf(nd) || 10)) - 2) / (maxLog - 2), 0.12, 1);
      const hFull = (proj ? (isDir ? 0.5 : 0.2) : isDir ? 0.24 : 0.12) * it.unit * k + (selF ? it.unit * 0.28 : 0);
      const hh = Math.max(it.unit * 0.03, lerp(hFull, it.unit * 0.04, it.o) * o);
      const sd = isDir ? it.o : it.os || 0;
      this.YOFF = yo0 + sd * it.unit * STEP_CELL;
      if (sd > 0) { this.down(this.YOFF); this.veil(sd); }
      const al = a * (it.o > 0 ? 1 : 1 - anyO * 0.5);
      const L = Math.min(1, lit + flash);
      const page = selF && (it.os ?? 0) > 0.3;
      // behind a preview the tile is quiet; its edge still tells how fresh the file is
      const shown = pickable && !isDir && it.pw >= THUMB_PX && (nd.attrs.image || nd.attrs.head);
      const top = page || shown ? `rgba(${RGB.card},.97)` : it.o > 0 ? `rgba(${RGB.ground2},${0.5 + 0.45 * it.o})` : proj ? `rgba(${Math.round(lerp(30, 97, L))},${Math.round(lerp(38, 209, L))},${Math.round(lerp(40, 194, L))},${0.28 + L * 0.5})` : `rgba(${RGB.text2},${0.13 + L * 0.3})`;
      const line = page ? `rgba(${RGB.teal},1)` : selF ? `rgba(${RGB.text},1)` : selD ? `rgba(${RGB.teal},1)` : proj ? `rgba(${RGB.teal},${0.35 + L * 0.5})` : `rgba(${RGB.text2},${0.3 + L * 0.45})`;
      const sideC = proj ? `rgba(${RGB.tealFill},${0.12 + L * 0.2})` : C.line2;
      const T = this.box(it.x0, it.z0, it.x1, it.z1, y, y + hh, top, sideC, line, al);
      if (isDir && it.o < 0.5) { const tw = (it.x1 - it.x0) * 0.35; this.box(it.x0, it.z0 - it.unit * 0.07, it.x0 + tw, it.z0, y, y + hh, top, sideC, line, al * (1 - it.o * 2)); }
      if (page) this.drawPage(it, y + hh, al * clamp((it.os - 0.3) / 0.4, 0, 1));
      else if (selF) { const c = this.pr(it.cx, y + hh, it.cz); if (c.v) this.glow(this.SPR.teal, c.x, c.y, clamp(it.pw * 1.5, 30, 220), 0.7); }
      const nameY = pickable && !isDir && !page ? this.drawThumb(it, y + hh, al) : null;
      const ok = T.every((q) => q.v);
      if (it.o < 0.6) this.CELLS.push({ id: nd.id, quad: T, cell: it, y: y + hh + this.YOFF });
      if (ok && pickable) this.hovC(nd.id, T, lvl, nd.id, this.inPoly(this.FPX, this.FPY, T));
      if (it.o > 0.25) { const q0 = this.pr(it.x0, y + hh, it.z0); if (q0.v) this.inscribe(this.fitText(nd.name + '/', Math.max(20, it.pw - 14)), q0.x + 6, q0.y + 4, al * it.o, C.teal, '600 10.5px ' + F_MONO, 'left'); }
      if (it.o < 0.7 && it.pw > 46 && !page) {
        const c = this.pr(it.cx, y + hh, nameY === null ? it.cz : it.z1);
        if (nameY !== null) c.y = nameY;
        if (c.v) {
          const f = al * (1 - it.o / 0.7);
          const two = it.pw > 118;
          this.inscribe(this.fitText(nd.name, it.pw - 8), c.x, c.y - (two ? 7 : 0), f, C.text, (selF ? '600 ' : '') + '11px ' + F_MONO);
          if (two) {
            const n = num(nd.attrs.files);
            this.inscribe(isDir ? (n !== undefined ? n.toLocaleString('en') + ' items' : 'folder') : fmtSize(bytesOf(nd)), c.x, c.y + 8, f * 0.9, C.muted, '10.5px ' + F_MONO);
          }
        }
      }
      if (it.o > 0) this.drawKids(nd.id, it, y + hh, it.o, al * clamp(it.o * 1.5, 0, 1), lvl + 1, proj);
      this.YOFF = yo0;
    }
    this.YOFF = yo0;
  }

  private drawAgent(a: AgentN, A: AgentA) {
    const ctx = this.ctx, S = this.S, PH = this.PHONE, now = Date.now();
    const p = a.plot;
    let W = this.lw('agent') * (p ? this.focusW(p) : 1);
    if (S.mode === 'agent') W = a === S.a || (p && this.agentPlots(S.a!).has(p) && this.scene.links.some((L) => (L.a === a.id || L.b === a.id) && (L.a === S.a!.id || L.b === S.a!.id))) ? 1 : 0.08;
    if (S.mode === 'folder' || S.mode === 'file' || S.mode === 'place') W *= S.mode === 'place' && p && this.focusW(p) === 1 ? 0.8 : 0.35;
    const life = A.spawn;
    if (life <= 0) return;
    const q = this.pr(A.x, A.y, A.z);
    A.v = q.v;
    if (!q.v) return;
    A.sx = q.x; A.sy = q.y;
    const st = a.thing.state;
    const waiting = st === 'waiting', bad = st === 'bad', running = st === 'running' || st === 'starting';
    const quiet = !waiting && !running && !bad;
    let tile = a.area;
    if (A.area && p) tile = p.tiles.find((t) => t.id === A.area) ?? tile;
    const gy = tile ? tile.top ?? tile.h : 3;
    const g0 = tile ? this.pr(A.x, gy, A.z) : this.pr(A.x, 3, A.z);
    ctx.setLineDash([2, 3]);
    ctx.strokeStyle = waiting ? `rgba(${RGB.warn},${0.6 * W * life})` : `rgba(${RGB.text2},${0.4 * W * life})`;
    ctx.beginPath(); ctx.moveTo(q.x, q.y); ctx.lineTo(g0.x, g0.y); ctx.stroke(); ctx.setLineDash([]);
    if (A.beam > 0 && tile) { const c = this.pr(tile.cx, gy, tile.cz); if (c.v) this.glow(this.SPR.teal, c.x, c.y, clamp(c.s * 60, 20, 70), Math.min(1, A.beam) * W); }
    const g = clamp(q.s * 50, 16, 48) * life * (S.a === a ? 1.25 : 1);
    this.glow(waiting ? this.SPR.warn : bad ? this.SPR.bad : this.SPR.teal, q.x, q.y, g, W * life * (quiet ? 0.5 : 1));
    this.glow(this.SPR.white, q.x, q.y, g / 2, W * life * (quiet ? 0.5 : 1));
    ctx.globalAlpha = W * life;
    ctx.fillStyle = waiting ? C.warn : bad ? C.bad : C.text;
    const c = clamp(q.s * 4, 2.6, 4.5) * Math.max(0.3, life);
    const prov = str(a.thing.attrs.provider) ?? '';
    ctx.beginPath();
    if (prov === 'local') ctx.rect(q.x - c, q.y - c, c * 2, c * 2);
    else if (prov === 'codex') { ctx.moveTo(q.x, q.y - c * 1.25); ctx.lineTo(q.x + c * 1.25, q.y); ctx.lineTo(q.x, q.y + c * 1.25); ctx.lineTo(q.x - c * 1.25, q.y); }
    else ctx.arc(q.x, q.y, c, 0, 6.283);
    ctx.fill();
    ctx.globalAlpha = 1;
    if (waiting) {
      const ph = this.RM ? 0.5 : (this.T * 0.8) % 1;
      ctx.strokeStyle = `rgba(${RGB.warn},${(1 - ph) * 0.9 * W})`;
      ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.arc(q.x, q.y, 8 + ph * 20, 0, 6.283); ctx.stroke();
      ctx.lineWidth = 1;
      const top = this.pr(A.x, A.y + 60, A.z);
      if (top.v) {
        const gr = ctx.createLinearGradient(q.x, q.y, top.x, top.y);
        gr.addColorStop(0, `rgba(${RGB.warn},${0.7 * W})`);
        gr.addColorStop(1, `rgba(${RGB.warn},0)`);
        ctx.strokeStyle = gr;
        ctx.beginPath(); ctx.moveTo(q.x, q.y); ctx.lineTo(top.x, top.y); ctx.stroke();
      }
    }
    if (A.ring > 0) {
      ctx.strokeStyle = `rgba(${RGB.teal},${A.ring * W})`;
      ctx.beginPath(); ctx.arc(q.x, q.y, 6 + (1 - A.ring) * 34, 0, 6.283); ctx.stroke();
      A.ring = Math.max(0, A.ring - this.DT * 0.6);
    }
    if (S.a === a) {
      const s = 26;
      ctx.strokeStyle = waiting ? `rgba(${RGB.warn},.9)` : `rgba(${RGB.teal},.9)`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { ctx.moveTo(q.x + sx * s, q.y + sy * (s - 9)); ctx.lineTo(q.x + sx * s, q.y + sy * s); ctx.lineTo(q.x + sx * (s - 9), q.y + sy * s); }
      ctx.stroke(); ctx.lineWidth = 1;
    }
    // labels: waiting agents always; others when agents matter here
    const mark = S.a === a || this.hl === a.id;
    const show = waiting || mark || this.isolated('agents') || (S.mode === 'project' && p === S.p) || (S.mode === 'agent' && W > 0.5);
    if (show && life > 0.3 && W > 0.05) {
      const started = num(a.thing.attrs.startedAt);
      const t2 = waiting
        ? PH && S.mode === 'estate' ? '' : a.thing.summary ?? 'waiting for you'
        : quiet ? a.thing.summary ?? (st === 'stopped' ? 'stopped' : 'standing by')
        : (A.cur || 'working') + (started ? ' · ' + fmtDur(now - started) : '');
      this.push({
        primary: waiting || mark || this.isolated('agents') || S.mode !== 'estate', pri: pri({ sel: mark, waiting, running }, 60),
        x: q.x + 16, y: q.y - (waiting && S.mode === 'estate' ? 58 : 36), a: Math.max(W, 0.5),
        lead: waiting ? `rgba(${RGB.warn},.6)` : `rgba(${RGB.text2},.45)`, ax: q.x, ay: q.y, box: waiting ? `rgba(${RGB.warn},.45)` : undefined,
        t1: waiting ? a.thing.name + (PH ? ' · waiting' : ' · waiting on you') : a.thing.name + (prov ? ' · ' + prov : ''), f1: '600 12px ' + F_SANS, h1: 15, c1: waiting ? C.warn : bad ? C.bad : C.text,
        t2, f2: '11px ' + F_MONO, h2: 14, c2: C.text2, maxW: 300,
      });
    }
  }

  private drawLandmark(l: LandmarkN) {
    const ctx = this.ctx, S = this.S, PH = this.PHONE;
    const L = this.lm(l.id);
    const W = this.lw('app') * (S.mode === 'estate' ? 1 : S.l === l ? 1 : S.p && S.p === l.plot ? 1 : S.m && S.m !== l.machine ? 0.3 : S.mode === 'machine' ? 1 : 0.3);
    const st = l.thing.state;
    const health = str(l.thing.attrs.health);
    const isApp = l.kind === 'app';
    const on = isApp ? st === 'running' : l.kind === 'model' ? l.thing.attrs.loaded === true || st === 'running' : st !== 'stopped' && st !== 'offline' && st !== 'bad';
    const starting = st === 'starting' || st === 'stopping';
    const down = on && (health === 'down' || st === 'bad');
    const col = down ? C.bad : on ? C.teal : starting ? C.warn : C.muted;
    const sel = S.l === l;
    const H = l.kind === 'app' ? 46 : l.kind === 'model' ? 34 : 24;
    const b = this.pr(l.x, 0, l.z), t = this.pr(l.x, H, l.z);
    if (!b.v || !t.v) { L.v = false; return; }
    L.v = true; L.sx = t.x; L.sy = t.y; L.bx = b.x; L.by = b.y;
    ctx.globalAlpha = W;
    ctx.beginPath();
    for (let i = 0; i <= 6; i++) { const ang = (i / 6) * 6.283 + Math.PI / 6; const q = this.pr(l.x + Math.cos(ang) * 18, 0, l.z + Math.sin(ang) * 18); if (i) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y); }
    ctx.fillStyle = `rgba(${RGB.card},.9)`; ctx.fill();
    ctx.strokeStyle = sel ? C.teal : C.line2; ctx.stroke();
    ctx.strokeStyle = on ? `rgba(${RGB.text2},.85)` : `rgba(${RGB.muted},.7)`;
    ctx.lineWidth = 1.4; ctx.beginPath(); ctx.moveTo(b.x, b.y); ctx.lineTo(t.x, t.y); ctx.stroke(); ctx.lineWidth = 1;
    const s = clamp(t.s * 9, 5, 10);
    if (isApp) {
      // lantern: a square beacon, filled when running
      this.pin({ x: t.x - s - 2, y: t.y - s * 1.6 - 2, w: s * 2 + 4, h: s * 1.6 + 4 });
      ctx.beginPath(); ctx.rect(t.x - s, t.y - s * 1.6, s * 2, s * 1.6);
      if (!on && !starting) { ctx.strokeStyle = col; ctx.stroke(); } else { ctx.fillStyle = col; ctx.fill(); }
    } else if (l.kind === 'model') {
      // a chip: a square with pins
      const r = s * 0.8;
      this.pin({ x: t.x - r - 4, y: t.y - r * 2 - 4, w: r * 2 + 8, h: r * 2 + 8 });
      ctx.beginPath(); ctx.rect(t.x - r, t.y - r * 2, r * 2, r * 2);
      if (on) { ctx.fillStyle = col; ctx.fill(); } else { ctx.strokeStyle = col; ctx.stroke(); }
      ctx.strokeStyle = col; ctx.beginPath();
      for (let i = -1; i <= 1; i++) { ctx.moveTo(t.x - r - 3, t.y - r + i * r * 0.55); ctx.lineTo(t.x - r, t.y - r + i * r * 0.55); ctx.moveTo(t.x + r, t.y - r + i * r * 0.55); ctx.lineTo(t.x + r + 3, t.y - r + i * r * 0.55); }
      ctx.stroke();
    } else {
      // knowledge: a stack of three slabs
      this.pin({ x: t.x - s - 2, y: t.y - s * 1.5 - 2, w: s * 2 + 4, h: s * 1.5 + 4 });
      ctx.strokeStyle = col;
      for (let i = 0; i < 3; i++) { ctx.beginPath(); ctx.rect(t.x - s + i * 1.5, t.y - (i + 1) * s * 0.48, s * 2 - i * 3, s * 0.36); if (on) { ctx.fillStyle = col; ctx.fill(); } else ctx.stroke(); }
    }
    if (on || starting) {
      const pulse = starting && !this.RM ? 0.6 + 0.4 * Math.sin(this.T * 6) : 1;
      this.glow(down ? this.SPR.bad : on ? this.SPR.teal : this.SPR.warn, t.x, t.y - s * 0.8, isApp ? 40 : 30, W * 0.7 * pulse * (isApp ? 1 : 0.7));
    }
    ctx.globalAlpha = 1;
    if (L.flash > 0) { ctx.strokeStyle = `rgba(${RGB.teal},${L.flash})`; ctx.beginPath(); ctx.arc(t.x, t.y - s * 0.8, 10 + (1 - L.flash) * 40, 0, 6.283); ctx.stroke(); }
    if (sel) { ctx.strokeStyle = `rgba(${RGB.teal},.9)`; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.arc(b.x, b.y, 30, 0, 6.283); ctx.stroke(); ctx.setLineDash([]); }
    // tether to its project when selected or in the Apps layer
    if (l.plot && (sel || this.isolated('apps'))) this.polyline3([{ x: l.x, y: 1, z: l.z - 18 }, { x: l.plot.x, y: 1, z: l.plot.z + PS / 2 }], `rgba(${RGB.teal},.6)`, [2, 3]);
    const url = str(l.thing.attrs.url);
    const port = url ? (/:(\d+)/.exec(url.replace(/^\w+:\/\//, '')) ?? [])[1] : undefined;
    // long names (model files, titles with a qualifier) are shortened; what is left out goes to the second line
    const nm = shortLabel(l.thing.name, l.kind);
    const size = num(l.thing.attrs.sizeGb);
    const sub = isApp ? (port ? ':' + port + ' · ' : '') + (down ? 'down' : st ?? 'unknown')
      : l.kind === 'model' ? (on ? 'loaded' : 'not loaded') + (num(l.thing.attrs.vramGb) ? ' · ' + num(l.thing.attrs.vramGb) + ' GB' : '') + (nm.qual && sel ? ' · ' + nm.qual : '')
      : [nm.qual, on ? (size ? fmtDisk(size) : 'knowledge') : 'off'].filter(Boolean).join(' · ');
    // the label keeps to its slot on the strip: as wide as the slot is on screen
    const room = this.pr(l.x + LM_INSET + l.room, 0, l.z);
    const mark = sel || this.hl === l.id;
    // a phone's estate shows names only; where two names on the strip are the same, the words that tell them apart
    let tell = '';
    if (PH && S.mode === 'estate') {
      const twin = l.machine.landmarks.find((o) => o !== l && shortLabel(o.thing.name, o.kind).name === nm.name);
      if (twin) {
        const a = nm.qual.split(/\s+/), o = shortLabel(twin.thing.name, twin.kind).qual.split(/\s+/);
        let i = 0;
        while (i < a.length - 1 && a[i] === o[i]) i++;
        tell = a.slice(i).join(' ');
      }
    }
    const lx = b.x + (PH ? 14 : 22);
    const f1 = (PH ? '600 11px ' : '600 12px ') + F_SANS;
    const maxW = sel ? 320 : Math.max(30, room.v ? room.x - lx - 8 : 120);
    // on the phone's estate a name wider than its slot goes on to a second line instead of being cut off
    let name = sel ? l.thing.name : nm.name, rest = '';
    if (PH && S.mode === 'estate' && !sel) [name, rest] = splitName((s, f) => this.labels.measure(s, f), name, maxW, f1);
    this.push({
      primary: S.mode === 'estate' || W >= 1 || mark, pri: pri({ sel: mark, running: on }, 50), x: lx, y: b.y - 6, a: Math.max(W, 0.5),
      t1: name, f1, h1: 15, c1: C.text, t2: PH && S.mode === 'estate' ? [rest, tell].filter(Boolean).join(' · ') : sub, f2: '11px ' + F_MONO, h2: 14,
      c2: down ? C.bad : on ? C.teal : starting ? C.warn : C.muted,
      maxW, tries: [[0, 0], [0, 6], [0, -6], [0, 12]],
    });
  }

  /** a focused landmark shows its state as rings and who uses it as labelled arcs */
  private drawLandmarkSurroundings(l: LandmarkN) {
    const b = this.pr(l.x, 0, l.z);
    if (!b.v) return;
    const st = l.thing.state;
    const on = st === 'running' || l.thing.attrs.loaded === true;
    const health = str(l.thing.attrs.health);
    const rings: [string, number, string, string][] = [];
    if (l.kind === 'app') rings.push(['STATE', on ? 1 : st === 'starting' ? 0.5 : 0, st ?? 'unknown', health === 'down' ? RGB.bad : on ? RGB.teal : RGB.warn]);
    const vram = num(l.thing.attrs.vramGb);
    if (vram !== undefined) rings.push(['VRAM', clamp(vram / 16, 0, 1), vram.toFixed(1) + ' GB', RGB.blue]);
    const tps = num(l.thing.attrs.tokensPerSec);
    if (tps !== undefined) rings.push(['TOK/S', clamp(tps / 100, 0, 1), String(Math.round(tps)), RGB.teal]);
    rings.forEach(([nm, v, txt, col], i) => {
      const R = 26 + i * 8;
      const ring: P3[] = [];
      for (let k = 0; k <= 48; k++) { const ang = (k / 48) * 6.283; ring.push({ x: l.x + Math.cos(ang) * R, y: 0, z: l.z + Math.sin(ang) * R }); }
      this.polyline3(ring, `rgba(${RGB.line2},.9)`, [], 2.4);
      if (v > 0) this.polyline3(ring.slice(0, Math.max(2, Math.round(48 * clamp(v, 0, 1)) + 1)), `rgba(${col},.95)`, [], 2.4);
      this.push({ primary: true, pri: PRI.selected + 88 - i, x: this.pr(l.x - 26 - (rings.length - 1) * 8 - 6, 0, l.z).x, y: b.y - 16 + i * 17, align: 'right', a: 1, t1: nm + ' ' + txt, f1: '600 11px ' + F_MONO, h1: 14, c1: `rgb(${col})`, tries: [[0, 0], [-10, 0], [-24, 0]] });
    });
    // who uses it: its relations, as arcs from the lantern
    let i = 0;
    for (const L of this.scene.links) {
      if (L.a !== l.id && L.b !== l.id) continue;
      const o = L.a === l.id ? L.b : L.a;
      const to = this.anchor(o);
      if (!to) continue;
      const from = { x: l.x, y: 46, z: l.z };
      const d = Math.hypot(to.x - from.x, to.z - from.z);
      const pts = arcPts(from, to, 60 + d * 0.22);
      this.polyline3(pts, `rgba(${RGB.teal},.6)`, ORIGIN[L.rel.origin]?.dash, 1.2);
      const s3 = pts[4], s = this.pr(s3.x, s3.y, s3.z), e = this.pr(to.x, to.y, to.z);
      if (e.v) { this.ctx.fillStyle = C.teal; this.ctx.beginPath(); this.ctx.arc(e.x, e.y, 3, 0, 6.283); this.ctx.fill(); }
      const name = this.scene.things.get(o)?.name ?? o;
      const verb = L.rel.kind === 'serves' ? 'serves ' : L.rel.kind === 'uses' ? (L.a === l.id ? 'uses ' : 'used by ') : L.rel.kind + ' ';
      if (s.v) this.push({ primary: true, pri: PRI.selected + 84 - i, x: s.x + (i % 2 ? 10 : -10), y: s.y - 8, align: i % 2 ? undefined : 'right', a: 1, lead: `rgba(${RGB.teal},.45)`, ax: s.x, ay: s.y, t1: verb + name, f1: '600 11px ' + F_SANS, h1: 14, c1: C.teal, t2: (ORIGIN[L.rel.origin]?.t ?? L.rel.origin) + ' · ' + L.label, f2: '11px ' + F_MONO, h2: 13, c2: C.muted, tries: [[0, 0], [0, -16], [0, 16], [i % 2 ? 30 : -30, 0]] });
      i++;
    }
  }

  // ───────────────────────── links and signals ─────────────────────────

  private linkActive(L: LinkN, LA: LinkA): number {
    const S = this.S;
    if (LA.hover) return 1;
    if (this.isolated('links')) return 1;
    if (this.isolated('memory')) return L.type === 'mem' ? 1 : 0.1;
    if (!this.layers.links) return 0.06;
    const on = (Object.keys(this.layers) as Layer[]).filter((k) => this.layers[k]).length;
    if (on < 6 && !this.layers.links) return 0.06;
    const pending = L.rel.status === 'pending' || L.rel.origin === 'suggested';
    // many links form bands: those not attached to what the owner looks at fade with their number
    // (with hundreds of links the unattached ones vanish: they come back on hover or selection)
    let a = (pending ? 0.34 : 0.16) * clamp(18 / Math.max(1, this.linkN), 0, 1);
    const touches = (id: string | undefined | null) => !!id && (L.a === id || L.b === id);
    if (this.hoverPlot && touches(this.hoverPlot)) a = 0.9;
    const lit = !!this.hl && touches(this.hl) ? 0.9 * this.hlA : 0;
    if (S.mode === 'project' && S.p && touches(S.p.id)) a = 0.95;
    if ((S.mode === 'folder' || S.mode === 'file') && S.p) a = touches(S.p.id) || (S.t && touches(S.t.id)) ? 0.35 : 0.05;
    if ((S.mode === 'folder' || S.mode === 'file') && S.t && touches(S.t.id)) a = 0.95;
    if (S.mode === 'place') a = this.inPlace(L.a, S.q!) || this.inPlace(L.b, S.q!) ? 0.6 : 0.08;
    if (S.mode === 'drive' || S.mode === 'machine') a = 0.1;
    if (S.mode === 'agent') a = touches(S.a!.id) || (L.type === 'handoff' && S.p && touches(S.p.id)) ? 1 : 0.05;
    if (S.mode === 'app') a = touches(S.l!.id) ? 0 : 0.06;
    return Math.max(a, LA.glow * 0.9, lit);
  }
  private inPlace(id: string, q: PlaceN) {
    const w = this.scene.where.get(id);
    return (w?.k === 'plot' && w.p.place === q) || (w?.k === 'tile' && (w.t.place === q || w.t.plot?.place === q));
  }
  private plotOf(id: string): PlotN | null {
    const w = this.scene.where.get(id);
    return w?.k === 'plot' ? w.p : w?.k === 'tile' ? w.t.plot : w?.k === 'agent' ? w.a.plot : w?.k === 'landmark' ? w.l.plot : null;
  }

  private linkPts(L: LinkN): { pts: P3[]; len: number[] } | null {
    if (L.pts) return { pts: L.pts, len: L.len };
    const A = this.anchor(L.a), B = this.anchor(L.b);
    if (!A || !B) return null;
    const d = Math.hypot(B.x - A.x, B.z - A.z);
    const pts = arcPts(A, B, 20 + d * 0.18, 18);
    return { pts, len: lengths(pts) };
  }

  private drawLinks(alt: 'mem' | 'ref' | 'handoff') {
    const ctx = this.ctx, S = this.S;
    const lift = (id: string) => { const p = this.plotOf(id); return p ? this.plot(p.id).sk * STEP_PROJ : 0; };
    for (const L of this.scene.links) {
      if (L.type !== alt || L.own) continue;
      const LA = this.link(L.id);
      const pa = this.plotOf(L.a), pb = this.plotOf(L.b);
      if ((pa && this.plot(pa.id).appear < 1) || (pb && this.plot(pb.id).appear < 1)) continue;
      const geo = this.linkPts(L);
      if (!geo) continue;
      const fwA = pa ? this.focusW(pa) : 1, fwB = pb ? this.focusW(pb) : 1;
      const a = this.linkActive(L, LA) * (S.mode === 'agent' || S.mode === 'app' || S.mode === 'place' || LA.hover ? 1 : Math.max(fwA, fwB));
      LA.vis = a;
      LA.mx = -1;
      if (a < 0.02) { LA.spts = null; continue; }
      // a link to the lifted plot rises with it
      const yo = Math.max(lift(L.a), lift(L.b));
      this.YOFF = yo;
      this.LV = yo > 1 ? 1 : 0;
      const col = LINK_RGB[L.type];
      const O = ORIGIN[L.rel.origin] ?? ORIGIN.found;
      const pending = L.rel.status === 'pending';
      const al = clamp(a * 0.85 * (pending ? 0.8 : 1), 0, 1);
      this.polyline3(geo.pts, `rgba(${col},${al})`, pending && !O.dash.length ? [7, 5] : O.dash, (a > 0.5 ? 1.3 : 1) * O.w);
      LA.spts = geo.pts.map((q) => this.pr(q.x, q.y, q.z));
      if (L.rel.origin === 'declared' && a > 0.25 && L.pts) for (const e of [LA.spts[1], LA.spts[LA.spts.length - 2]]) if (e?.v) { ctx.fillStyle = `rgba(${col},${al})`; ctx.fillRect(e.x - 2.5, e.y - 2.5, 5, 5); }
      if ((L.rel.origin === 'suggested' || pending) && a > 0.2) {
        const m3 = this.along(geo.pts, geo.len, 0.5), m = this.pr(m3.x, m3.y, m3.z);
        if (m.v) {
          ctx.globalAlpha = clamp(a + 0.2, 0, 1);
          ctx.fillStyle = `rgba(${RGB.ground},.92)`; ctx.strokeStyle = `rgba(${col},.9)`;
          ctx.setLineDash([2, 2]); ctx.beginPath(); ctx.arc(m.x, m.y, 7, 0, 6.283); ctx.fill(); ctx.stroke(); ctx.setLineDash([]);
          ctx.font = '600 10px ' + F_MONO; ctx.fillStyle = L.type === 'mem' ? C.violet : C.teal; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText('?', m.x, m.y + 0.5); ctx.textAlign = 'left'; ctx.globalAlpha = 1;
          this.pin({ x: m.x - 8, y: m.y - 8, w: 16, h: 16 });
          LA.mx = m.x; LA.my = m.y;
        }
      }
      const base = this.linkActive(L, { ...LA, glow: 0 }) > 0.5;
      if ((base && a > 0.5) || LA.hover) {
        const mid = this.along(geo.pts, geo.len, 0.5), q = this.pr(mid.x, mid.y, mid.z);
        if (q.v) this.push({
          primary: false, pri: LA.hover ? PRI.selected + 96 : 30, x: q.x, y: q.y + (pending || L.rel.origin === 'suggested' ? 11 : 4), align: 'center', a: clamp(a, 0, 1),
          t1: (pending ? 'suggested' : O.t) + ' · ' + L.label, f1: '11px ' + F_MONO, h1: 13, c1: L.type === 'mem' ? C.violet : L.type === 'ref' ? C.teal : C.text2,
          t2: LA.hover ? L.rel.evidence ?? '' : '', f2: '11px ' + F_MONO, h2: 13, c2: C.muted, box: LA.hover ? `rgba(${RGB.line2},.9)` : undefined,
        });
      }
      this.YOFF = 0;
      this.LV = 0;
    }
  }

  /** relations between files and folders of an open area: arcs between their cells, the opened file's in full */
  private drawCellLinks() {
    const S = this.S;
    if ((S.mode !== 'file' && S.mode !== 'folder') || !this.CELLS.length || !this.layers.links) return;
    const at = new Map(this.CELLS.map((c) => [c.id, c]));
    const sel = S.mode === 'file' ? S.chain[S.chain.length - 1] : null;
    const ctx = this.ctx;
    for (const r of this.rels) {
      if (r.status === 'dismissed') continue;
      const A = at.get(r.from), B = at.get(r.to);
      if (!A || !B || A === B) continue;
      const mine = !!sel && (r.from === sel || r.to === sel);
      if (sel && !mine) continue;
      if (!A.quad.every((q) => q.v) || !B.quad.every((q) => q.v)) continue;
      const ca = this.quadCentre(A.quad), cb = this.quadCentre(B.quad);
      const d = Math.hypot(cb.x - ca.x, cb.y - ca.y);
      const mx = (ca.x + cb.x) / 2, my = (ca.y + cb.y) / 2 - Math.min(160, 30 + d * 0.35);
      const O = ORIGIN[r.origin] ?? ORIGIN.found;
      const pending = r.status === 'pending';
      const al = (mine ? 0.85 : 0.45) * (pending ? 0.7 : 1);
      ctx.strokeStyle = `rgba(${r.kind === 'memory' ? RGB.violet : RGB.teal},${al})`;
      ctx.lineWidth = (mine ? 1.3 : 1) * O.w;
      const dash = pending && !O.dash.length ? [7, 5] : O.dash;
      if (dash.length) ctx.setLineDash(dash);
      ctx.beginPath(); ctx.moveTo(ca.x, ca.y); ctx.quadraticCurveTo(mx, my, cb.x, cb.y); ctx.stroke();
      if (dash.length) ctx.setLineDash([]);
      ctx.lineWidth = 1;
      ctx.fillStyle = `rgba(${RGB.teal},${al})`;
      for (const c of [ca, cb]) { ctx.beginPath(); ctx.arc(c.x, c.y, 2.5, 0, 6.283); ctx.fill(); }
      if (mine) {
        const other = this.scene.things.get(r.from === sel ? r.to : r.from)?.name ?? '';
        const lx = 0.25 * ca.x + 0.5 * mx + 0.25 * cb.x, ly = 0.25 * ca.y + 0.5 * my + 0.25 * cb.y;
        this.push({ primary: false, pri: 50, x: lx, y: ly - 16, align: 'center', a: 1, t1: (pending ? 'suggested' : O.t) + ' · ' + (str(r.attrs?.label) ?? r.kind) + ' ' + other, f1: '11px ' + F_MONO, h1: 13, c1: C.teal, tries: [[0, 0], [0, -14], [0, 14]] });
      }
    }
  }
  private quadCentre(q: Q2[]) {
    let x = 0, y = 0;
    for (const p of q) { x += p.x; y += p.y; }
    return { x: x / q.length, y: y / q.length };
  }

  private along(pts: P3[], len: number[], t: number): P3 {
    const L = len[len.length - 1] * t;
    let i = 1;
    while (i < len.length - 1 && len[i] < L) i++;
    const a = pts[i - 1], b = pts[i];
    const seg = len[i] - len[i - 1] || 1;
    const f = clamp((L - len[i - 1]) / seg, 0, 1);
    return { x: lerp(a.x, b.x, f), y: lerp(a.y, b.y, f), z: lerp(a.z, b.z, f) };
  }

  private drawSignals() {
    const ctx = this.ctx;
    ctx.globalCompositeOperation = 'lighter';
    for (let i = this.SIG.length - 1; i >= 0; i--) {
      const s = this.SIG[i];
      s.t += this.DT / s.dur;
      if (s.t >= 1) {
        if (s.link) this.link(s.link.id).glow = 1;
        s.onEnd?.();
        this.SIG.splice(i, 1);
        continue;
      }
      const al = s.link ? Math.max(0.4, this.linkActive(s.link, this.link(s.link.id))) : 1;
      for (let k = 0; k < 6; k++) {
        const tt = clamp(s.t - k * 0.02, 0, 1);
        const q3 = this.along(s.pts, s.len, s.rev ? 1 - tt : tt), q = this.pr(q3.x, q3.y, q3.z);
        if (!q.v) continue;
        if (k === 0) { ctx.globalAlpha = al; const g = clamp(q.s * 34, 12, 30); ctx.drawImage(s.col === 'mem' ? this.SPR.violet : this.SPR.white, q.x - g / 2, q.y - g / 2, g, g); }
        ctx.globalAlpha = al * (1 - k / 6);
        ctx.fillStyle = s.col === 'mem' ? C.violet : C.text;
        ctx.fillRect(q.x - 1, q.y - 1, 2, 2);
      }
      if (s.link) { const LA = this.link(s.link.id); LA.glow = Math.max(LA.glow, 0.8); }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  private drawFX() {
    const ctx = this.ctx;
    for (let i = this.FX.length - 1; i >= 0; i--) {
      const f = this.FX[i];
      f.t += this.DT / f.dur;
      if (f.t >= 1) { this.FX.splice(i, 1); continue; }
      const r = lerp(f.r0, f.r1, ease(f.t));
      if (f.ring) {
        const pts: P3[] = [];
        for (let k = 0; k <= 32; k++) { const ang = (k / 32) * 6.283; pts.push({ x: f.x + Math.cos(ang) * r, y: f.y, z: f.z + Math.sin(ang) * r }); }
        this.polyline3(pts, `rgba(${f.c},${(1 - f.t) * 0.7})`);
      } else this.strokeRect(f.x - r, f.z - r, f.x + r, f.z + r, f.y, `rgba(${f.c},${(1 - f.t) * 0.6})`);
    }
    ctx.globalAlpha = 1;
  }

  // ───────────────────────── hover framing, steps ─────────────────────────

  private hovC(k: string, q: Q2[], lvl: number, id: string, hit: boolean) {
    if (hit && (!this.HOVC || lvl >= this.HOVC.lvl)) this.HOVC = { k, q, lvl, id };
    const d = Math.hypot((q[0].x + q[2].x) / 2 - this.FPX, (q[0].y + q[2].y) / 2 - this.FPY);
    if (!this.NEARC || d < this.NEARC.d) this.NEARC = { id, d };
  }

  private drawHover() {
    const on = !!this.HOVC && !!this.FPM && !this.PHONE && !this.drag && !this.flight && this.navMode() && this.HOVC.q.every((z) => z.v);
    this.HOVA = this.ez(this.HOVA, on ? 1 : 0, 12);
    if (!on) {
      if (this.HOVA < 0.02) { this.HOVQ = null; this.HOVK = ''; }
      if (!this.HOVQ) return;
    }
    if (on) {
      const tq = this.HOVC!.q.map((z) => ({ x: z.x, y: z.y }));
      if (this.HOVC!.k !== this.HOVK) { this.HOVFROM = this.HOVQ ? this.HOVQ.map((z) => ({ x: z.x, y: z.y })) : null; this.HOVK = this.HOVC!.k; this.HOVT = 0; }
      this.HOVT = Math.min(1, this.HOVT + this.DT / 0.16);
      if (this.HOVT < 1) this.busy = true;
      const e = smooth(this.HOVT);
      this.HOVQ = this.HOVFROM && e < 1 ? tq.map((z, i) => ({ x: lerp(this.HOVFROM![i].x, z.x, e), y: lerp(this.HOVFROM![i].y, z.y, e) })) : tq;
    }
    this.brackets(this.HOVQ!, this.HOVA, C.teal);
  }

  /** a frame of four corner brackets around a screen quad */
  private brackets(q: { x: number; y: number }[], al: number, col: string) {
    const ctx = this.ctx;
    ctx.save();
    ctx.globalAlpha = al * 0.28;
    ctx.strokeStyle = col;
    ctx.lineWidth = 1;
    this.poly(q);
    ctx.stroke();
    ctx.globalAlpha = al;
    ctx.lineWidth = 2;
    ctx.lineCap = 'square';
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      const a = q[i];
      for (const b of [q[(i + 1) % 4], q[(i + 3) % 4]]) {
        const L = Math.hypot(b.x - a.x, b.y - a.y) || 1, k = clamp(L * 0.2, 5, 18) / L;
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k);
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  /** what highlight() lights up: a frame around the thing (or its drawn ancestor), a ring for points */
  private drawHighlight() {
    this.hlA = this.ez(this.hlA, this.hl ? 1 : 0, 10);
    const w = this.hl ? this.scene.where.get(this.hl) : null;
    if (this.hlA < 0.02) { this.hlQ = null; return; }
    if (w) {
      const quad = (x0: number, z0: number, x1: number, z1: number, y: number, lift = 0) => {
        const yo = this.YOFF;
        this.YOFF = lift;
        const q = this.rectPts(x0, z0, x1, z1, y);
        this.YOFF = yo;
        return q.every((p) => p.v) ? q.map((p) => ({ x: p.x, y: p.y })) : null;
      };
      const square = (x: number, y: number, r: number) => [{ x: x - r, y: y - r }, { x: x + r, y: y - r }, { x: x + r, y: y + r }, { x: x - r, y: y + r }];
      let q: { x: number; y: number }[] | null = null;
      switch (w.k) {
        case 'plot': { const p = w.p; q = quad(p.x - PS / 2 - 5, p.z - PS / 2 - 5, p.x + PS / 2 + 5, p.z + PS / 2 + 5, 3, this.plot(p.id).sk * STEP_PROJ); break; }
        case 'tile': { const t = w.t; q = quad(t.x0 - 3, t.z0 - 3, t.x1 + 3, t.z1 + 3, t.top ?? t.h, t.plot ? this.plot(t.plot.id).sk * STEP_PROJ : (this.OA.get('sk:' + w.t.place!.id) ?? 0) * STEP_PLACE); break; }
        case 'place': q = quad(w.q.x0 - 4, w.q.z0 - 4, w.q.x1 + 4, w.q.z1 + 4, 0, (this.OA.get('sk:' + w.q.id) ?? 0) * STEP_PLACE); break;
        case 'machine': q = quad(w.m.x0, w.m.z0, w.m.x1, w.m.z1, 0); break;
        case 'drive': {
          const xs = w.d.poly.map((p) => p[0]), zs = w.d.poly.map((p) => p[1]);
          q = quad(Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs), 0);
          break;
        }
        case 'landmark': { const P = this.lmA.get(w.l.id); if (P?.v) q = square(P.bx, (P.by + P.sy) / 2, 30); break; }
        case 'agent': { const P = this.agentA.get(w.a.id); if (P?.v) q = square(P.sx, P.sy, 20); break; }
        default: break;
      }
      if (q) this.hlQ = q;
    }
    if (this.hlQ) this.brackets(this.hlQ, this.hlA, C.text);
  }

  /** levels where the wheel zooms freely instead of stepping: an agent, an app */
  private freeZoom() { return !this.navMode(); }

  private zoomAt(sx: number, sy: number, f: number) {
    if (!this.navMode()) {
      // agent, app: free zoom; far enough out goes back to the level above
      this.camStop();
      this.setView();
      this.cam.dist = clamp(this.cam.dist * f, this.goal().dist * 0.8, 6000);
      if (wall() > this.szLock && this.cam.dist > this.goal().dist * 1.9) { this.szLock = wall() + 1.6; this.back(); }
      this.kick();
      return;
    }
    if (wall() - this.ZT > 0.5) this.ZACC = 0;
    this.ZT = wall();
    this.ZACC += Math.log(f);
    if (Math.abs(this.ZACC) >= 0.12) { this.queueStep(this.ZACC < 0 ? -1 : 1, sx, sy); this.ZACC = 0; }
  }
  /** a step is carried out after the next frame, when it is known what lies under the pointer */
  private queueStep(dir: number, sx: number, sy: number) {
    if (wall() - this.ZSTEP < 0.22) return;
    this.ZSTEP = wall();
    this.MX = sx; this.MY = sy; this.FPM = 1;
    this.ZPEND = dir;
    this.kick();
  }
  private runStep() {
    if (!this.ZPEND) return;
    const dir = this.ZPEND;
    this.ZPEND = 0;
    if (dir < 0) this.stepIn(); else this.stepOut();
    if (this.PHONE) this.FPM = 0;
  }
  private stepIn() {
    if (this.S.mode === 'file') {
      // one more step into an opened page is the file itself, large; not with the gesture that brought it here
      if (this.S.id && wall() - this.fileAt > 0.7) this.hooks.open?.(this.S.id);
      return;
    }
    const c = this.HOVC ? this.HOVC.id : this.NEARC && this.NEARC.d < 280 ? this.NEARC.id : null;
    if (c) this.choose(c);
  }
  private stepOut() {
    const m = this.S.mode;
    // out at the estate: back to the whole view, if the owner had moved away from it
    if (m === 'estate') {
      if (this.free) { this.free = false; this.LVL = this.view0(); this.camGo(this.LVL); this.kick(); }
      return;
    }
    if (m === 'project' || m === 'place' || m === 'machine' || m === 'drive') return this.choose(null);
    this.back();
  }

  // ───────────────────────── two fingers ─────────────────────────

  /** the point of the ground (at the height of the camera's target) that lies under a point of the screen */
  private under(sx: number, sy: number): { x: number; z: number } | null {
    const V = this.V, a = (sx - V.cx) / V.f, b = (V.cy - sy) / V.f;
    const dy = V.fy + V.uy * b;
    if (dy > -0.05) return null; // the horizon
    const t = (this.cam.ty - V.ey) / dy;
    return { x: V.ex + (V.fx + V.rx * a + V.ux * b) * t, z: V.ez + (V.fz + V.rz * a + V.uz * b) * t };
  }

  /** The first two fingers as they lie now; again whenever one comes or goes, so that nothing jumps. */
  private pinchStart() {
    const [a, b] = [...this.ptrs.values()], P = this.pinch;
    const d = Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)), x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
    if (P) { P.d = d; P.x = x; P.y = y; return; }
    this.camStop();
    this.pinch = { d, x, y, near: this.cam.dist, far: this.cam.dist, speed: 0, log: 0, t: wall(), from: this.S.id, stepped: false, done: false };
  }

  /** The point of the map between the fingers stays between them, however they move. */
  private pinchMove() {
    const P = this.pinch;
    if (!P || P.done) return;
    const [a, b] = [...this.ptrs.values()];
    const d = Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)), x = (a.x + b.x) / 2, y = (a.y + b.y) / 2, now = wall();
    const cam = this.cam, was = cam.dist;
    this.setView();
    const p0 = this.under(P.x, P.y);
    const here = this.LVL?.dist ?? was;
    const [lo, hi] = !this.navMode() ? [here * 0.3, 6000] : [here * 0.25, this.S.mode === 'estate' ? this.farthest().dist * 1.25 : 9000];
    cam.dist = clamp((was * P.d) / d, Math.min(lo, was), Math.max(hi, was));
    // the view tips up on the way in, as it does when it flies there
    if (this.navMode()) cam.pitch = clamp(cam.pitch + this.navPitch(cam.dist) - this.navPitch(was), 0.6, 1.45);
    this.setView();
    const p1 = this.under(x, y);
    if (p0 && p1) this.moveBy(p0.x - p1.x, p0.z - p1.z);
    this.free = true;
    // each finger reports on its own, one right after the other: only both together make a speed
    P.log += Math.log(P.d / d);
    if (now - P.t > 0.012) { P.speed = paced(P.speed, P.log, now - P.t); P.log = 0; P.t = now; }
    P.d = d; P.x = x; P.y = y;
    P.near = Math.min(P.near, cam.dist);
    P.far = Math.max(P.far, cam.dist);
    // the next frame finds out what lies between the fingers
    this.MX = x; this.MY = y; this.FPM = 1;
  }

  /** the element of the level the fingers mean */
  private pinchTarget() { return this.HOVC?.id ?? (this.NEARC && this.NEARC.d < PINCH_NEAR ? this.NEARC.id : null); }

  private distOf(id: string) {
    const to = this.resolve(id), S = this.S;
    if (!to) return null;
    this.S = to;
    const d = this.goal().dist;
    this.S = S;
    return d;
  }

  /** After a frame: has the camera come close enough to go in, or far enough to go out? at: where it is, or is heading. */
  private pinchLevel(at = this.cam.dist) {
    const P = this.pinch, here = this.LVL?.dist;
    if (!P || P.done || !here || !this.FPM) return;
    if (this.S.mode === 'file' && at < here * 0.7) {
      // one more step into an opened page is the file itself, large; not with the gesture that brought it here
      if (P.from === this.S.id && this.S.id) { P.done = true; this.hooks.open?.(this.S.id); }
      return;
    }
    if (this.S.mode !== 'estate' && at > leaveAt(here, P.near)) return this.pinchStep(() => this.stepOut());
    const id = this.navMode() && this.S.mode !== 'file' ? this.pinchTarget() : null;
    const child = id && id !== this.S.id ? this.distOf(id) : null;
    if (id && child && at < enterAt(here, child, P.far)) this.pinchStep(() => this.choose(id));
  }
  private pinchStep(step: () => void) {
    step();
    this.pinch!.stepped = true;
    this.pinch!.near = this.pinch!.far = this.cam.dist;
  }

  /** The fingers let go: on to the level they led to, back to where the level is seen whole, or stay where it was zoomed in. */
  private pinchEnd(cancelled = false) {
    const P = this.pinch;
    if (!P) return;
    if (!cancelled && !P.stepped && !P.done && wall() - P.t < 0.08) this.pinchLevel(carried(this.cam.dist, P.speed));
    this.pinch = null;
    this.FPM = 0;
    if (this.drag) this.drag.mute = P.stepped || P.done;
    const far = this.S.mode === 'estate' ? this.farthest() : null;
    if (P.stepped || P.done) this.home();
    else if (far && this.cam.dist > far.dist) { if (far.dist > this.view0().dist * 1.02) this.camGo(far, this.RM); else this.home(); }
    else if (!far && this.LVL && this.cam.dist > this.LVL.dist * 1.03) this.home();
  }

  /** to the view of the level */
  private home() {
    this.free = false;
    this.LVL = this.goal();
    if (this.navMode()) this.LVL.yaw = this.cam.yaw;
    this.camGo(this.LVL, this.RM);
  }

  /** the farthest view of the estate: every machine, also on a phone, which starts with the first one */
  private farthest(): Cam {
    const ms = this.scene.machines, v = this.view0();
    if (!this.PHONE || ms.length < 2) return v;
    const x0 = Math.min(...ms.map((r) => r.x0)), x1 = Math.max(...ms.map((r) => r.x1)), z0 = Math.min(...ms.map((r) => r.z0)), z1 = Math.max(...ms.map((r) => r.z1));
    return { ...v, tx: (x0 + x1) / 2, tz: (z0 + z1) / 2, dist: Math.max(v.dist, this.fit(ms, v.pitch, 10)) };
  }

  // ───────────────────────── picking ─────────────────────────

  private inPoly(x: number, y: number, q: { x: number; y: number }[]) {
    let c = false;
    for (let i = 0, j = q.length - 1; i < q.length; j = i++) {
      if (q[i].y > y !== q[j].y > y && x < ((q[j].x - q[i].x) * (y - q[i].y)) / (q[j].y - q[i].y) + q[i].x) c = !c;
    }
    return c;
  }
  private segD(px: number, py: number, a: Q2, b: Q2) {
    const dx = b.x - a.x, dy = b.y - a.y, l = dx * dx + dy * dy || 1;
    const t = clamp(((px - a.x) * dx + (py - a.y) * dy) / l, 0, 1);
    return Math.hypot(px - a.x - t * dx, py - a.y - t * dy);
  }
  private linkAt(x: number, y: number): LinkN | null {
    let best: LinkN | null = null, bd = 6;
    for (const L of this.scene.links) {
      const LA = this.linkA.get(L.id);
      if (!LA?.spts || LA.vis < 0.12) continue;
      if (LA.mx >= 0 && Math.hypot(LA.mx - x, LA.my - y) < 10) return L;
      for (let i = 1; i < LA.spts.length; i++) {
        const a = LA.spts[i - 1], b = LA.spts[i];
        if (!a.v || !b.v) continue;
        const d = this.segD(x, y, a, b);
        if (d < bd) { bd = d; best = L; }
      }
    }
    return best;
  }

  private pickAt(x: number, y: number): Pick | null {
    const sc = this.scene, S = this.S;
    // an agent right under the pointer wins; one a little off only if no plot or tile is hit (a tap on a plot
    // with an agent hovering over it opens the plot)
    // (from far away, resting agents are part of their plot: only agents at work or waiting are picked first)
    const far = S.mode === 'estate' || S.mode === 'machine' || S.mode === 'drive' || S.mode === 'place';
    let best: Pick | null = null, bd = this.PHONE ? 30 : 24, strict = false;
    for (const a of sc.agents) {
      const A = this.agentA.get(a.id);
      if (!A?.v) continue;
      const d = Math.hypot(A.sx - x, A.sy - y);
      if (d < bd) { bd = d; best = { t: 'agent', a }; strict = !far || ['running', 'starting', 'waiting', 'bad'].includes(a.thing.state ?? ''); }
    }
    if (best && strict && bd < (this.PHONE ? 14 : 10)) return best;
    const near = best;
    best = null;
    for (const l of sc.landmarks) {
      const L = this.lmA.get(l.id);
      if (!L?.v) continue;
      if (Math.hypot(L.sx - x, L.sy - y) < 24 || Math.hypot(L.bx - x, L.by - y) < 22 || (x > L.bx - 6 && x < L.bx + 6 && y > L.sy && y < L.by)) return { t: 'landmark', l };
    }
    for (const m of this.MORE) if (this.inPoly(x, y, m.quad)) return { t: 'more', of: m.of, path: m.path };
    for (let i = this.CELLS.length - 1; i >= 0; i--) { const c = this.CELLS[i]; if (c.quad.every((p) => p.v) && this.inPoly(x, y, c.quad)) return { t: 'cell', id: c.id }; }
    if (S.p && (S.mode === 'project' || S.mode === 'folder' || S.mode === 'file')) {
      const yo = this.YOFF;
      this.YOFF = this.plot(S.p.id).sk * STEP_PROJ;
      for (const t of S.p.tiles) {
        if (t.more && S.mode !== 'project') continue;
        const q = this.rectPts(t.x0, t.z0, t.x1, t.z1, t.top ?? t.h);
        if (!q.every((p) => p.v) || !this.inPoly(x, y, q)) continue;
        this.YOFF = yo;
        if (!t.more) return { t: 'tile', tile: t };
        // the "+N" tile: the areas that are not drawn; the first of them shows where the list goes on
        const shown = new Set(S.p.tiles.map((k) => k.id));
        const hidden = (sc.children.get(S.p.id) ?? []).filter((k) => k.kind === 'area' && !shown.has(k.id)).sort((a, b) => a.name.localeCompare(b.name, 'en'))[0];
        return { t: 'more', of: S.p.id, path: (hidden && str(hidden.attrs.path)) ?? str(S.p.thing?.attrs.path) ?? null };
      }
      this.YOFF = yo;
    }
    for (const p of sc.plots) {
      const P = this.plot(p.id);
      if (P.appear < 1) continue;
      const yo = this.YOFF;
      this.YOFF = P.sk * STEP_PROJ;
      const q = this.rectPts(p.x - PS / 2, p.z - PS / 2, p.x + PS / 2, p.z + PS / 2, 3);
      this.YOFF = yo;
      if (q.every((z) => z.v) && this.inPoly(x, y, q)) return { t: 'plot', p };
    }
    for (const q of sc.places) {
      const y0 = (this.OA.get('sk:' + q.id) ?? 0) * STEP_PLACE;
      for (const t of q.tiles) { const quad = this.rectPts(t.x0, t.z0, t.x1, t.z1, y0 + 2); if (quad.every((p) => p.v) && this.inPoly(x, y, quad)) return { t: 'tile', tile: t }; }
    }
    if (near) return near;
    for (const d of sc.drives) { const B = this.rectPts(d.band.x0, d.band.z0, d.band.x1, d.band.z1, 0); if (B.every((p) => p.v) && this.inPoly(x, y, B)) return { t: 'drive', d }; }
    for (const q of sc.places) {
      const y0 = (this.OA.get('sk:' + q.id) ?? 0) * STEP_PLACE;
      const quad = this.rectPts(q.x0, q.z0, q.x1, q.z1, y0);
      if (q.thing && quad.every((p) => p.v) && this.inPoly(x, y, quad)) return { t: 'place', q };
    }
    for (const m of sc.machines) { const quad = this.rectPts(m.x0, m.z0, m.x1, m.z1, 0); if (m.thing && quad.every((p) => p.v) && this.inPoly(x, y, quad)) return { t: 'machine', m }; }
    return null;
  }

  private pickId(h: Pick): string {
    switch (h.t) {
      case 'agent': return h.a.id;
      case 'landmark': return h.l.id;
      case 'cell': return h.id;
      case 'tile': return h.tile.id;
      case 'plot': return h.p.id;
      case 'drive': return h.d.id;
      case 'place': return h.q.id;
      case 'machine': return h.m.id;
      case 'more': return h.of;
    }
  }

  private hoverPick(x: number, y: number) {
    const h = this.pickAt(x, y);
    const hp = h?.t === 'plot' ? h.p.id : null;
    let L: LinkN | null = null;
    if (!h || h.t === 'place' || h.t === 'machine') L = this.linkAt(x, y);
    const hl = L ? L.id : null;
    if (hl !== this.hoverLink) {
      if (this.hoverLink) this.link(this.hoverLink).hover = 0;
      if (hl) this.link(hl).hover = 1;
      this.hoverLink = hl;
    }
    this.hoverPlot = hp;
    this.cv.style.cursor = this.drag ? 'grabbing' : h && h.t !== 'machine' ? 'pointer' : L ? 'pointer' : 'grab';
  }

  /** finger: nothing was framed before it came down, so what counts is what lies under it */
  private clickPick(x: number, y: number, finger: boolean) {
    const h = this.pickAt(x, y);
    if (h?.t === 'more') { this.hooks.more?.(h.of, h.path); return; }
    if (this.S.mode === 'file' && h?.t === 'cell' && h.id === this.S.id) { this.hooks.open?.(h.id); return; }
    if (!finger && this.navMode() && this.HOVC && h && (h.t === 'cell' || h.t === 'tile' || h.t === 'plot' || h.t === 'place')) return this.choose(this.HOVC.id);
    if (!h || h.t === 'place' || h.t === 'machine') {
      const L = this.linkAt(x, y);
      if (L) return this.choose(L.a);
    }
    if (!h) { this.hooks.select(null); return; }
    const id = this.pickId(h);
    if (id === this.S.id && h.t !== 'cell') return;
    this.choose(id);
  }

  // ───────────────────────── input ─────────────────────────

  private local(e: { clientX: number; clientY: number }) {
    const r = this.cv.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private onDown = (e: PointerEvent) => {
    const p = this.local(e);
    try { this.cv.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
    this.ptrs.set(e.pointerId, p);
    if (this.ptrs.size >= 2) this.pinchStart();
    this.drag = { x: p.x, y: p.y, sx: p.x, sy: p.y, moved: false, orbit: e.button === 2 || e.shiftKey || e.altKey, pinched: this.ptrs.size >= 2 || this.drag?.pinched };
  };

  private onMove = (e: PointerEvent) => {
    const p = this.local(e);
    if (this.ptrs.has(e.pointerId)) this.ptrs.set(e.pointerId, p);
    if (!this.drag) {
      if (!this.PHONE && e.pointerType !== 'touch') { this.MX = p.x; this.MY = p.y; this.FPM = 1; }
      this.hoverPick(p.x, p.y);
      this.kick();
      return;
    }
    if (this.pinch) { this.pinchMove(); this.kick(); return; }
    if (this.drag.mute) return;
    const dx = p.x - this.drag.x, dy = p.y - this.drag.y;
    this.drag.x = p.x; this.drag.y = p.y;
    if (!this.drag.moved && Math.hypot(p.x - this.drag.sx, p.y - this.drag.sy) > (e.pointerType === 'touch' ? 8 : 4)) {
      this.drag.moved = true;
      this.cv.style.cursor = 'grabbing';
      this.camStop();
    }
    if (!this.drag.moved) return;
    if (this.drag.orbit) { this.cam.yaw -= dx * 0.005; this.cam.pitch = clamp(this.cam.pitch + dy * 0.004, 0.25, 1.45); this.free = true; }
    else this.panBy(dx, dy);
    this.kick();
  };

  private panBy(dx: number, dy: number) {
    this.camStop();
    this.free = true;
    const s = this.cam.dist / this.V.f, yaw = this.cam.yaw;
    const k = 1 / Math.max(0.35, Math.sin(this.cam.pitch));
    this.moveBy(-(Math.cos(yaw) * dx + Math.sin(yaw) * dy * k) * s, -(-Math.sin(yaw) * dx + Math.cos(yaw) * dy * k) * s);
  }
  /** the middle of the view never leaves the machines: the map cannot get lost */
  private moveBy(dx: number, dz: number) {
    const ms = this.scene.machines, c = this.cam;
    c.tx += dx; c.tz += dz;
    if (!ms.length) return;
    c.tx = clamp(c.tx, Math.min(...ms.map((m) => m.x0)), Math.max(...ms.map((m) => m.x1)));
    c.tz = clamp(c.tz, Math.min(...ms.map((m) => m.z0)), Math.max(...ms.map((m) => m.z1)));
  }

  private onUp = (e: PointerEvent) => this.lift(e, false);
  /** the system took the touch (a gesture of its own, a notification): neither a tap nor a step */
  private onCancel = (e: PointerEvent) => this.lift(e, true);
  private lift(e: PointerEvent, cancelled: boolean) {
    this.ptrs.delete(e.pointerId);
    if (this.pinch) { if (this.ptrs.size >= 2) this.pinchStart(); else this.pinchEnd(cancelled); }
    if (!this.drag) return;
    if (this.ptrs.size === 0) {
      const { moved, pinched } = this.drag;
      this.drag = null;
      this.cv.style.cursor = 'grab';
      if (!moved && !pinched && !cancelled) { const p = this.local(e); this.clickPick(p.x, p.y, e.pointerType === 'touch'); }
    } else if (this.ptrs.size === 1) {
      // the finger that stays on after a pinch drags on from where it is, once it really moves
      const [r] = [...this.ptrs.values()];
      Object.assign(this.drag, { x: r.x, y: r.y, sx: r.x, sy: r.y, moved: false });
    }
    this.kick();
  }
  private onWinUp = (e: PointerEvent) => { if (this.drag && !this.ptrs.has(e.pointerId) && this.ptrs.size === 0) this.drag = null; };
  private onLeave = (e: PointerEvent) => { if (e.pointerType === 'touch' || this.drag) return; this.FPM = 0; this.hoverPlot = null; this.kick(); };
  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const p = this.local(e);
    const dy = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
    if (e.ctrlKey && this.freeZoom()) { this.zoomAt(p.x, p.y, Math.exp(clamp(dy, -240, 240) * 0.01)); return; }
    this.zoomAt(p.x, p.y, Math.exp(clamp(dy, -240, 240) * 0.0013));
  };
  private onMenu = (e: Event) => e.preventDefault();

  private bind() {
    const c = this.cv;
    c.addEventListener('pointerdown', this.onDown);
    c.addEventListener('pointermove', this.onMove);
    c.addEventListener('pointerup', this.onUp);
    c.addEventListener('pointercancel', this.onCancel);
    c.addEventListener('pointerleave', this.onLeave);
    c.addEventListener('wheel', this.onWheel, { passive: false });
    c.addEventListener('contextmenu', this.onMenu);
    window.addEventListener('pointerup', this.onWinUp);
  }
  private unbind() {
    const c = this.cv;
    c.removeEventListener('pointerdown', this.onDown);
    c.removeEventListener('pointermove', this.onMove);
    c.removeEventListener('pointerup', this.onUp);
    c.removeEventListener('pointercancel', this.onCancel);
    c.removeEventListener('pointerleave', this.onLeave);
    c.removeEventListener('wheel', this.onWheel);
    c.removeEventListener('contextmenu', this.onMenu);
  }
}
