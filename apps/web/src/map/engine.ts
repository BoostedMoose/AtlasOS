// The map itself: owns the canvas, the camera and the frame. It turns gestures into camera movements, lets the boxes
// glide when the data changes, and calls the layers that draw living things on top (agents.ts, links.ts).
import type { AtlasEvent, Relation, Thing, Voice } from '@atlas/protocol';
import { FILL, runBlob, type BlobHandle } from '../atlas/blob.ts';
import { createAgents, type AgentsLayer } from './agents.ts';
import type { Crumb, Layer, MapEvents, MapView } from './api.ts';
import { Boxes, lifeOf, type Ghost, type Life, type Living, type Look } from './boxes.ts';
import { placeOf } from './agents-place.ts';
import { apart, fitCam, fitGroup, keeps, lasts, pace, path, rubber, shows, within, type Path } from './flight.ts';
import { listen, type Listener } from './input.ts';
import { createLinks } from './links.ts';
import { ALL_LINES } from './links-rules.ts';
import type { Lines } from './links-rules.ts';
import { keep, type Keep } from './memory.ts';
import { C, F_SANS, clamp, fit, lerp, smooth, str, textW } from './theme.ts';
import type { Box, Hit, MapLayer, Node, Pt, Stage, World } from './types.ts';
import { fills, reach, Relief } from './relief.ts';
import { heightOf, View, type Cam } from './view.ts';
import { buildWorld } from './world.ts';

const LAYERS: Layer[] = ['projects', 'agents', 'links', 'files'];
/** seconds a box takes to its new place */
const GLIDE = 0.55;
/** Tilt of the camera, radians: over everything, and once one has gone into a project. An opened file lies almost flat. */
const TILT = { home: 0.34, deep: 0.5, page: 0.14 }, TILT_PHONE = { home: 0.18, deep: 0.36, page: 0.1 };

/** a point of a box that a hand holds: the box may rise meanwhile, the point stays under the hand */
interface Grip { p: Pt; key: string | null }

/** where the camera wants to be: the overview, a box (with: together with others), or nowhere in particular (the owner moved it) */
type Aim = { home: true } | { key: string; with?: string[] } | null;

export class Engine implements MapView {
  readonly view = new View();
  /** ms the last frames took, for the test page */
  readonly cost: number[] = [];
  private cv: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private fns: { [K in keyof MapEvents]: MapEvents[K][] } = { select: [], enter: [], need: [], trail: [], more: [], open: [], menu: [], follow: [], card: [] };
  private boxes: Boxes;
  private agents: AgentsLayer = createAgents();
  private links: MapLayer = createLinks();
  private stage: Stage;

  // data
  private things: Thing[] = [];
  private relations: Relation[] = [];
  private dirty = false;
  private world: World | null = null;
  private kept: Keep;
  private life = new Map<string, Life>();
  private ghosts: Ghost[] = [];
  private gliding: Node[] = [];

  // the screen
  private w = 0;
  private h = 0;
  private dpr = 1;
  private phone = false;
  private tall = false;
  private insets = { top: 0, right: 0, bottom: 0, left: 0 };
  /** the point of the screen the camera looks at; it moves when panels open */
  private cx = -1;
  private cy = 0;

  // the camera
  private cam: Cam = { x: 0, y: 0, zoom: 1, tilt: 0 };
  private homeCam: Cam = { x: 0, y: 0, zoom: 1, tilt: 0 };
  /** everything in view at once; on the phone further away than home */
  private whole = 1;
  private aim: Aim = { home: true };
  private flight: { path: Path; t: number; T: number; moving: boolean; to: Cam } | null = null;
  /** a wheel turn on its way: towards log zoom, around a point of the ground */
  private wheel: { to: number; x: number; y: number; g: Grip; quick: boolean } | null = null;
  private grab: Grip | null = null;
  private pinching: { g: Grip; zoom: number; x: number; y: number } | null = null;
  private relief = new Relief();
  private inertia: { vx: number; vy: number } | null = null;
  private held = false;
  /** a tap on empty ground waits for a second one */
  private ground = 0;
  /** a file that fills the view when a zoom begins: going on in opens the file itself */
  private into: { key: string; zoom: number; done: boolean } | null = null;
  private wheelAt = 0;

  // what the owner means
  private selected: string | null = null;
  /** the selected thing has filled the view: zooming out of it leaves it */
  private framed = false;
  private wanted: { id: string; until: number } | null = null;
  private highlighted: string | null = null;
  private pointer: { x: number; y: number } | null = null;
  private hovered: Hit | null = null;
  private cardOpen = true;
  private tip: { text: string; a: number } = { text: '', a: 0 };
  private outward = 0;
  private fill: Node | null = null;
  private crumbs: Crumb[] = [];
  private follows: string | null = null;
  private steps: { key: string; at: number }[] = [];
  /** the camera keeps the subagents of the one it follows in view, and where they have been of late */
  private withSubs = false;
  private helped: { id: string; key: string; at: number }[] = [];
  private framedAt = 0;
  private framedKey = '';
  /** since when the one it follows is out of view, while the camera rests */
  private lostAt: number | null = null;

  // the frame
  private alive = true;
  private raf = 0;
  private timer = 0;
  private last = 0;
  private busy = false;
  private breathes = false;
  /** ms until a layer wants a frame, although the map is at rest */
  private due = Infinity;
  private failed = false;
  private claims: Box[] = [];
  /** claims of the layers in the last frame: names of boxes make room for them */
  private chips: Box[] = [];
  private weight = { projects: 1, files: 1 };
  private look: Look;
  private off: (() => void)[] = [];
  private motion: MediaQueryList;
  private hand: Listener;
  /** nobody sees the map: something covers it, or the page is in the background */
  private covered = false;
  private asleep = false;
  /** what agents did meanwhile */
  private missed: AtlasEvent[] = [];
  /** Atlas's body: on a canvas of its own, so that it can move all the time while the map is at rest */
  private atlas: { cv: HTMLCanvasElement; run: BlobHandle; working: boolean; side: number };
  /** says to a screen reader what is looked at */
  private voice: HTMLElement;
  private told: { selected: string | null; fill: string | null } | null = null;
  /** the owner moves with the keys: the box that Enter means is shown */
  private keyed = false;

  constructor(canvas: HTMLCanvasElement, opts: { remember?: boolean } = {}) {
    this.cv = canvas;
    let store: Storage | null = null;
    try { store = opts.remember === false ? null : localStorage; } catch { /* storage is blocked: for this page only */ }
    this.kept = keep(store);
    this.ctx = canvas.getContext('2d', { alpha: false })!;
    this.boxes = new Boxes(() => this.kick());
    if (!canvas.hasAttribute('aria-label')) canvas.setAttribute('aria-label', 'Map of all machines, drives, projects and agents. Drag to move, wheel or two fingers to zoom, click or tap to go there. Arrow keys move, plus and minus zoom, Enter goes to the box in the middle, Backspace one level out.');
    if (!canvas.hasAttribute('role')) canvas.setAttribute('role', 'application');
    canvas.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown ArrowLeft ArrowRight Enter Backspace + - 0');
    this.voice = document.createElement('div');
    this.voice.setAttribute('role', 'status');
    this.voice.setAttribute('aria-live', 'polite');
    this.voice.style.cssText = 'position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;pointer-events:none';
    canvas.parentElement?.append(this.voice);
    const cv = document.createElement('canvas');
    cv.setAttribute('aria-hidden', 'true');
    cv.style.cssText = 'position:absolute;inset:auto;left:0;top:0;width:0;height:0;display:none;pointer-events:none';
    canvas.after(cv);
    this.atlas = { cv, run: runBlob(cv), working: false, side: 0 };
    const motion = this.motion = matchMedia('(prefers-reduced-motion: reduce)');
    this.stage = {
      ctx: this.ctx, view: this.view, world: null as unknown as World, t: 0, dt: 0, frame: 1, phone: false, reduced: motion.matches,
      area: { l: 0, t: 0, r: 0, b: 0 }, selected: null, hover: null,
      layers: Object.fromEntries(LAYERS.map((l) => [l, true])) as Record<Layer, boolean>,
      at: (p) => this.at(p), box: (id) => this.boxFor(id), anchor: (id) => this.anchor(id), claim: (b) => this.claim(b),
      busy: () => { this.busy = true; }, ambient: () => { this.breathes = true; }, later: (ms) => { this.due = Math.min(this.due, ms); },
    };
    this.look = {
      calm: true, weight: this.weight, highlight: null, ghosts: this.ghosts, chips: this.chips, now: Date.now(), floor: 0,
      need: (n, what) => {
        const a = n.thing?.attrs, p = str(a?.path) ?? str(a?.mount) ?? n.path;
        if (n.id && p !== null && p !== undefined) this.emit('need', n.id, p || '/', what);
      },
    };
    const onMotion = () => { this.stage.reduced = motion.matches; this.kick(); };
    motion.addEventListener('change', onMotion);
    const onHidden = () => this.sleep();
    addEventListener('pagehide', this.kept.flush);
    document.addEventListener('visibilitychange', onHidden);
    const size = new ResizeObserver(() => this.kick());
    size.observe(canvas);
    this.off.push(() => { removeEventListener('pagehide', this.kept.flush); this.kept.flush(); }, () => motion.removeEventListener('change', onMotion), () => document.removeEventListener('visibilitychange', onHidden), () => size.disconnect(), () => this.hand.off(), () => this.voice.remove(), () => { this.atlas.run.stop(); cv.remove(); });
    this.hand = this.hands();
    this.sleep();
    this.kick();
  }

  // ───────────────────────── contract ─────────────────────────

  setData(things: Thing[], relations: Relation[]) { this.things = things; this.relations = relations; this.dirty = true; this.kick(); }
  pulse(event: AtlasEvent) {
    if (this.asleep) { this.missed.push(event); if (this.missed.length > 600) this.missed.splice(0, 200); return; }
    this.ensure(); this.agents.event(event); this.links.event(event); this.kick();
  }
  say(v: Voice) {
    if (this.asleep) return;
    this.ensure(); this.agents.voice(v); this.kick();
  }
  focus(thing: string | null) {
    // the camera goes along with it already: only its details open
    if (thing && thing === this.follows) { this.wanted = null; this.mark(thing); return; }
    this.unfollow();
    this.selected = thing;
    this.wanted = null;
    if (!thing) { this.home(); return; }
    this.ensure();
    if (!this.flyTo(thing)) this.wanted = { id: thing, until: this.stage.t + 20 };
    this.kick();
  }
  mark(thing: string | null) { this.selected = thing; this.framed = false; this.kick(); }
  highlight(thing: string | null) { this.highlighted = thing; this.kick(); }
  follow(agent: string | null) {
    if (agent === this.follows) return;
    this.follows = agent;
    this.steps = []; this.helped = [];
    this.framedAt = 0; this.framedKey = ''; this.lostAt = null;
    this.emit('follow', agent);
    this.kick();
  }
  setFollow(opts: { subagents: boolean }) {
    if (opts.subagents === this.withSubs) return;
    this.withSubs = opts.subagents;
    this.helped = [];
    // the owner asked for another frame: it does not wait for its turn
    this.framedKey = '';
    this.kick();
  }
  setCard(open: boolean) { if (open !== this.cardOpen) { this.cardOpen = open; this.agents.setCard(open); this.kick(); } }
  home() { this.unfollow(); this.fly({ home: true }); }
  zoomBy(steps: number) {
    const a = this.stage.area;
    this.unfollow();
    this.zoomSoft((a.l + a.r) / 2, (a.t + a.b) / 2, steps * 0.5, false);
  }
  setCovered(covered: boolean) { this.covered = covered; this.sleep(); }
  setLayers(layers: Partial<Record<Layer, boolean>>) { Object.assign(this.stage.layers, layers); this.kick(); }
  setLines(lines: Partial<Lines>) { this.stage.lines = { ...ALL_LINES, ...this.stage.lines, ...lines }; this.kick(); }
  /** nothing while the map is hidden: what it knew then is no longer true */
  lineNote(relation: string) { return this.covered ? null : this.links.explain?.(relation) ?? null; }
  setInsets(insets: { top: number; right: number; bottom: number; left: number }) { this.insets = { ...insets }; this.kick(); }
  on<K extends keyof MapEvents>(event: K, fn: MapEvents[K]) {
    this.fns[event].push(fn);
    // who comes late starts with what is shown now
    if (event === 'trail') (fn as MapEvents['trail'])(this.crumbs);
    if (event === 'need') { for (const a of this.life.values()) { a.asked = -1e9; a.tries = 0; } this.kick(); }
  }
  destroy() {
    this.alive = false;
    this.rest();
    clearTimeout(this.ground);
    for (const f of this.off) f();
  }
  private emit<K extends keyof MapEvents>(event: K, ...args: Parameters<MapEvents[K]>) {
    for (const fn of this.fns[event]) {
      try { (fn as (...a: Parameters<MapEvents[K]>) => void)(...args); } catch (e) { console.error('map: listener failed', e); }
    }
  }

  // ───────────────────────── world ─────────────────────────

  private build(): World {
    const o = { tall: this.tall, memory: this.kept.memory };
    try { return buildWorld(this.things, o); } catch (e) {
      // places remembered from another day must not cost the map: once more without them
      if (!o.memory.size) throw e;
      console.warn('map: remembered places left out', e);
      o.memory.clear();
      return buildWorld(this.things, o);
    }
  }
  /** the world as the last data say */
  private ensure() {
    if (!this.dirty) return;
    this.dirty = false;
    const old = this.world, first = !old || !old.root.kids.length;
    const next = this.build();
    if (old && next.root === old.root) {
      // only agents or relations changed: the boxes are the very same
      this.world = this.stage.world = next;
      this.inform(next);
      return;
    }
    if (!this.asleep) this.kept.touch();
    this.gliding.length = 0;
    for (const n of next.byKey.values()) {
      let a = this.life.get(n.key);
      const was = a && old ? old.byKey.get(n.key) : undefined;
      if (a && was) {
        n.live = was.live;
        n.open = was.open; n.shown = was.shown; n.pw = was.pw; n.ph = was.ph; n.frame = was.frame; n.lift = was.lift; n.up = was.up; n.back = was.back; n.lit = was.lit;
        const r = n.rect, p = was.rect;
        if (r.x !== p.x || r.y !== p.y || r.w !== p.w || r.h !== p.h) { a.from = { ...n.live }; a.glide = 0; }
        // listed now: when the listing is dropped later, it may be asked for again
        if (n.listed && !was.listed && !n.thing?.attrs.unread) { a.asked = -1e9; a.tries = 0; }
      } else {
        a = { from: n.rect, glide: -1, age: first ? 1 : 0, want: false, open: 0, hush: 0, hover: 0, asked: -1e9, tries: 0, kw: 0, kh: 0 };
        this.life.set(n.key, a);
        n.live = { ...n.rect };
        // a new box among ones that were there grows in; new contents of a box that was just listed only fade in
        if (!first && n.parent && old!.byKey.get(n.parent.key)?.kids.length) { const r = n.rect; a.from = { x: r.x + r.w * 0.15, y: r.y + r.h * 0.15, w: r.w * 0.7, h: r.h * 0.7 }; a.glide = 0; n.live = { ...a.from }; }
      }
      (n as Living).a = a;
      if (a.glide >= 0) this.gliding.push(n);
      let c = 0; a.kw = a.kh = 0;
      for (const k of n.kids) if (k.kind !== 'more') { a.kw += k.rect.w; a.kh += k.rect.h; c++; }
      if (c) { a.kw /= c; a.kh /= c; }
    }
    if (old) for (const [key, n] of old.byKey) {
      if (next.byKey.has(key)) continue;
      this.life.delete(key);
      if (n.frame >= this.stage.frame - 1 && n.shown > 0.2 && this.ghosts.length < 80 && n.parent && next.byKey.has(n.parent.key)) this.ghosts.push({ rect: { ...n.live }, up: n.up, lum: 0.5, age: 0 });
    }
    this.world = this.stage.world = next;
    this.inform(next);
    this.fill = this.fill ? next.byKey.get(this.fill.key) ?? null : null;
    this.aimHome();
    if (first) this.snapTo(this.homeCam);
    else if (this.aim && this.w) this.reaim();
  }
  private inform(w: World) {
    this.agents.data(w.things, this.relations, w);
    this.links.data(w.things, this.relations, w);
  }

  private glide(dt: number) {
    if (!this.gliding.length) return;
    const hold = this.fill, was = hold && lifeOf(hold)?.glide >= 0 ? { ...hold.live } : null;
    const still = this.stage.reduced;
    this.gliding = this.gliding.filter((n) => {
      const a = lifeOf(n), r = n.rect, l = n.live;
      a.glide += dt;
      if (a.glide >= GLIDE || still) { a.glide = -1; l.x = r.x; l.y = r.y; l.w = r.w; l.h = r.h; return false; }
      // a critically damped spring from rest, so that boxes that belong together keep together
      const u = (a.glide / GLIDE) * 7.5, k = 1 - (1 + u) * Math.exp(-u), f = a.from;
      l.x = lerp(f.x, r.x, k); l.y = lerp(f.y, r.y, k); l.w = lerp(f.w, r.w, k); l.h = lerp(f.h, r.h, k);
      return true;
    });
    this.busy = true;
    // what the owner looks at stays under their eyes while the world moves
    if (was && hold && !this.flight) {
      const n = hold.live, k = n.w / Math.max(1e-9, was.w);
      const c = this.cam;
      c.x = n.x + (c.x - was.x) * k; c.y = n.y + (c.y - was.y) * (n.h / Math.max(1e-9, was.h));
      c.zoom /= k;
    }
  }

  /** the way of boxes from the outermost down to n */
  private line(n: Node): Node[] { const out: Node[] = []; for (let c: Node | null = n; c; c = c.parent) out.push(c); return out.reverse(); }

  /** goes down towards n as far as boxes are open: what stands for n in this frame */
  private seen(n: Node): Node | null {
    let at: Node | null = null;
    for (const c of this.line(n)) {
      if (at && (at.open < 0.5 || at.frame !== this.stage.frame)) break;
      at = c;
    }
    return at && at.kind !== 'world' ? at : null;
  }
  private at(p: string): Node | null {
    const all = this.stage.world.around(p), f = this.stage.frame;
    let best: Node | null = null;
    const tried = new Set<Node>();
    for (const n of all) {
      if (tried.has(n)) continue;
      for (let c: Node | null = n; c; c = c.parent) tried.add(c);
      const s = this.seen(n);
      if (!s) continue;
      if (!best) { best = s; continue; }
      const a = s.frame === f ? 1 : 0, b = best.frame === f ? 1 : 0, la = s.path?.length ?? 0, lb = best.path?.length ?? 0;
      if (a > b || (a === b && (la > lb || (la === lb && s.pw * s.ph > best.pw * best.ph)))) best = s;
    }
    return best;
  }
  private boxFor(id: string): Node | null {
    const n = this.stage.world.byId.get(id) ?? this.stage.world.nodeOf(id);
    return n ? this.seen(n) : null;
  }
  private anchor(id: string): { x: number; y: number; r: number } | null {
    const a = this.agents.anchor(id);
    if (a || this.world?.things.get(id)?.kind === 'core') return a;
    const n = this.boxFor(id);
    if (!n) return null;
    const r = n.live, q = this.view.at(r.x + r.w / 2, r.y + r.h / 2, heightOf(n, this.stage.frame));
    return { x: q.x, y: q.y, r: Math.min(r.w, r.h) * q.s * 0.5 };
  }
  private claim(b: Box): boolean {
    for (const c of this.claims) if (c.x < b.x + b.w && c.x + c.w > b.x && c.y < b.y + b.h && c.y + c.h > b.y) return false;
    this.claims.push(b);
    return true;
  }

  // ───────────────────────── camera ─────────────────────────

  /** Seen from the front, more so further in, where the boxes stand out like buildings; page (0..1): a file is looked at,
   *  and it is read from above. */
  private tiltOf(zoom: number, page: number): number {
    const t = this.phone ? TILT_PHONE : TILT, k = smooth(clamp(Math.log(zoom / this.homeCam.zoom) / Math.log(6), 0, 1));
    return lerp(lerp(t.home, t.deep, k), t.page, page);
  }
  private aimHome() {
    const r = this.world!.root.rect, a = this.stage.area, most = (this.phone ? TILT_PHONE : TILT).home;
    if (a.r - a.l < 10) return;
    const o = { w: this.w, h: this.h, pad: this.phone ? 8 : 18, tiltOf: () => most };
    const all = fitCam(r, a, o);
    this.whole = all.zoom;
    this.homeCam = this.tall && all.zoom * r.w < (a.r - a.l) * 0.8 ? fitCam(r, a, { ...o, column: true }) : all;
  }

  /** the camera that shows a box well */
  private frameOf(n: Node): Cam {
    const a = this.stage.area, r = n.rect, aw = a.r - a.l, ah = a.b - a.t;
    const o = { w: this.w, h: this.h, pad: this.phone ? 10 : clamp(Math.min(aw, ah) * 0.05, 14, 44), tiltOf: (zoom: number) => this.tiltOf(zoom, n.kind === 'file' ? fills(r, zoom, a) : 0) };
    if (n.kind === 'more') {
      // nothing to look into: it is shown among its neighbours
      const k = this.phone ? 1.7 : 3;
      return fitCam({ x: r.x - r.w * (k - 1) / 2, y: r.y - r.h * (k - 1) / 2, w: r.w * k, h: r.h * k }, a, o);
    }
    const contained = Math.min(aw / r.w, ah / r.h);
    return fitCam(r, a, { ...o, column: this.phone && contained * r.w < aw * 0.62 });
  }

  /** the camera that shows a box together with others, as far as that leaves it readable */
  private groupOf(n: Node, others: Node[]) {
    const a = this.stage.area, pad = this.phone ? 18 : clamp(Math.min(a.r - a.l, a.b - a.t) * 0.08, 24, 64);
    return fitGroup(this.frameOf(n), n.rect, others.map((x) => x.rect), a, { w: this.w, h: this.h, pad, tiltOf: (zoom) => this.tiltOf(zoom, 0), least: this.phone ? 84 : 120 });
  }
  private nodesOf(keys: string[]): Node[] { return keys.map((k) => this.world!.byKey.get(k)).filter((n): n is Node => !!n); }

  private snapTo(c: Cam) { this.cam = { ...c }; this.flight = null; this.wheel = null; this.inertia = null; this.busy = true; }

  private arrive(to: Cam) { this.snapTo(to); if (this.aim && 'key' in this.aim) this.framed = true; }

  private fly(aim: Exclude<Aim, null>) {
    this.aim = aim;
    this.held = false;
    if (!this.world || !this.w) return;
    const n = 'key' in aim ? this.world.byKey.get(aim.key) : null;
    if ('key' in aim && !n) return;
    this.flyCam(n ? this.frameOf(n) : this.homeCam);
  }
  private flyCam(to: Cam, slow = 1) {
    const moving = !!this.flight && this.flight.t > 0.04 || !!this.wheel || !!this.inertia;
    this.wheel = null; this.inertia = null;
    if (this.stage.reduced || this.asleep) { this.arrive(to); this.kick(); return; }
    const a = this.stage.area, p = path(this.cam, to, Math.min(a.r - a.l, a.b - a.t));
    if (p.len < 0.004) { this.arrive(to); return; }
    this.flight = { path: p, t: 0, T: lasts(p.len) * slow, moving, to };
    this.kick();
  }
  /** the goal moved (data, panels, size of the window): go along */
  private reaim(calm = false) {
    const aim = this.aim;
    if (!aim) return;
    const n = 'key' in aim ? this.world!.byKey.get(aim.key) : null;
    if ('key' in aim && !n) { this.aim = null; return; }
    const to = n ? this.groupOf(n, 'key' in aim ? this.nodesOf(aim.with ?? []) : []).cam : this.homeCam, now = this.flight?.to ?? this.cam;
    // the details of the agent it follows open or close: what is in view all the same stays as it is
    if (calm && n && this.follows && !this.flight && shows(this.cam, n.rect, this.stage.area, { w: this.w, h: this.h })) return;
    if (apart(to, now) > 1.5) this.flyCam(to);
  }

  /** false: the thing has no box */
  private flyTo(id: string): boolean {
    const w = this.world;
    if (!w || !this.w) return false;
    const n = w.byId.get(id) ?? this.agents.home(id) ?? (w.things.get(id)?.kind === 'agent' ? w.nodeOf(id) : null);
    if (!n) return false;
    this.framed = false;
    this.go(n);
    return true;
  }
  private go(n: Node) {
    this.fly({ key: n.key });
  }

  /** takes the view the camera has now: which boxes rise there, and how much it is tilted */
  private setView() {
    const c = this.cam;
    if (this.world) { this.relief.set(this.world.root, c.x, c.y, c.zoom, this.stage.area, this.look.now); this.look.floor = -this.relief.plane; }
    c.tilt = this.tiltOf(c.zoom, this.relief.page);
    this.view.set(c, this.w, this.h, this.cx, this.cy);
  }

  /** what a hand takes hold of at a point of the screen */
  private grip(x: number, y: number): Grip {
    this.setView();
    const n = this.boxes.hit(this.stage, x, y, false)?.n ?? null;
    return { p: this.view.ground(x, y, this.relief.topOf(n)), key: n?.key ?? null };
  }
  /** Moves the camera so that what is held lies under (x, y) again. While it moves, boxes rise and sink, and with them
   *  what is held: a few rounds bring the two together. */
  private hold(g: Grip, x: number, y: number) {
    const n = g.key ? this.world?.byKey.get(g.key) ?? null : null, c = this.cam;
    for (let i = 0; i < 8; i++) {
      this.setView();
      const q = this.view.at(g.p.x, g.p.y, this.relief.topOf(n)), dx = q.x - x, dy = q.y - y;
      if (Math.abs(dx) + Math.abs(dy) < 0.05) return;
      c.x += dx / q.s; c.y += dy / q.s / Math.cos(c.tilt);
    }
    this.setView();
  }

  /** how close it makes sense to come at a point */
  private closest(x: number, y: number): number {
    const aw = this.stage.area.r - this.stage.area.l, hit = this.boxes.hit(this.stage, x, y, false)?.n ?? this.fill;
    if (!hit) return this.homeCam.zoom * 6;
    const a = lifeOf(hit), r = hit.rect;
    if (hit.kids.length) return Math.max((aw / Math.max(1e-9, a.kw)) * 1.2, (aw / r.w) * 2);
    return (aw / r.w) * (hit.kind === 'file' ? 5 : 2);
  }

  /** zoom so that what is held stays under a point of the screen */
  private zoomAbout(g: Grip, x: number, y: number, zoom: number) {
    this.cam.zoom = zoom;
    this.hold(g, x, y);
  }

  private zoomSoft(x: number, y: number, by: number, quick: boolean) {
    if (!this.world || !this.w) return;
    this.flight = null; this.inertia = null; this.aim = null;
    this.setView();
    const now = performance.now();
    if (now - this.wheelAt > 320) this.begin();
    this.wheelAt = now;
    const from = this.wheel?.to ?? Math.log(this.cam.zoom);
    const lo = Math.log(this.whole * 0.94), hi = Math.max(Math.log(this.closest(x, y)), Math.log(this.cam.zoom));
    if (by < 0 && from + by <= Math.log(this.whole * 1.03)) { this.leave(); if (this.phone && this.whole < this.homeCam.zoom * 0.95) this.flyWhole(); else this.home(); return; }
    // one turn of the wheel holds on to one point, however many notches it has
    const g = this.wheel && Math.hypot(this.wheel.x - x, this.wheel.y - y) < 3 ? this.wheel.g : this.grip(x, y);
    this.wheel = { to: clamp(from + by, lo, hi), x, y, g, quick };
    if (by < 0) this.outward = this.stage.t;
    this.kick();
  }
  private flyWhole() {
    const a = this.stage.area, most = this.homeCam.tilt;
    this.aim = null;
    this.flyCam(fitCam(this.world!.root.rect, a, { w: this.w, h: this.h, pad: 8, tiltOf: () => most }));
  }

  /** a zoom begins: remember whether a file fills the view, so that going on in opens it */
  private begin() {
    const f = this.fill;
    this.into = null;
    if (f?.kind === 'file' && this.world) {
      const z = this.frameOf(f).zoom;
      if (this.cam.zoom > z * 0.8) this.into = { key: f.key, zoom: z * 1.9, done: false };
    }
  }

  private limits() {
    const r = this.world!.root.live, a = this.stage.area, c = Math.cos(this.cam.tilt), z = this.cam.zoom;
    const hw = (a.r - a.l) / 2 / z, hh = (a.b - a.t) / 2 / z / c, soft = this.phone ? 0.06 : 0.3;
    const mx = r.x + r.w / 2, my = r.y + r.h / 2, up = this.phone ? 0.12 : soft;
    // what rises is what lies in the middle of the view: the middle must get to the boxes at the rim of the map too
    const m = reach(this.world!.root, z, a);
    return {
      x0: Math.min(r.x + hw - hw * soft, mx - hw * soft, m.x0), x1: Math.max(r.x + r.w - hw + hw * soft, mx + hw * soft, m.x1),
      y0: Math.min(r.y + hh - hh * up, my - hh * up, m.y0), y1: Math.max(r.y + r.h - hh + hh * up, my + hh * up, m.y1), hw, hh,
    };
  }

  private stepCamera(dt: number) {
    const cam = this.cam, a = this.stage.area;
    // panels open and close: the middle of the view slides along
    const tx = (a.l + a.r) / 2, ty = (a.t + a.b) / 2;
    if (this.cx < 0 || this.stage.reduced) { this.cx = tx; this.cy = ty; }
    if (Math.abs(tx - this.cx) + Math.abs(ty - this.cy) > 0.3) { const k = 1 - Math.exp(-dt * 11); this.cx += (tx - this.cx) * k; this.cy += (ty - this.cy) * k; this.busy = true; } else { this.cx = tx; this.cy = ty; }

    if (this.flight) {
      const f = this.flight;
      f.t = Math.min(1, f.t + dt / f.T);
      const c = f.path.at(pace(f.t, f.moving));
      cam.x = c.x; cam.y = c.y; cam.zoom = c.zoom;
      if (f.t >= 1) { this.flight = null; if (this.aim && 'key' in this.aim) this.framed = true; }
      this.busy = true;
    } else if (this.wheel) {
      const w = this.wheel, now = Math.log(cam.zoom), k = 1 - Math.exp(-dt * (w.quick ? 34 : 15));
      const next = Math.abs(w.to - now) < 0.0015 ? w.to : now + (w.to - now) * k;
      this.zoomAbout(w.g, w.x, w.y, Math.exp(next));
      if (next === w.to) this.wheel = null;
      this.busy = true;
    } else if (this.inertia) {
      const v = this.inertia, k = Math.exp(-dt / 0.32);
      this.setView();
      const p = this.view.ground(this.cx, this.cy);
      this.view.pin(p, this.cx + v.vx * dt, this.cy + v.vy * dt);
      v.vx *= k; v.vy *= k;
      if (Math.hypot(v.vx, v.vy) < 12) this.inertia = null;
      this.busy = true;
    }
    // back into the limits, unless a hand holds the map or a flight knows where it goes
    if (!this.held && !this.flight && this.world?.root.kids.length) {
      const l = this.limits(), gx = clamp(cam.x, l.x0, l.x1), gy = clamp(cam.y, l.y0, l.y1);
      if (Math.abs(gx - cam.x) * cam.zoom > 0.3 || Math.abs(gy - cam.y) * cam.zoom > 0.3) {
        const k = this.stage.reduced ? 1 : 1 - Math.exp(-dt * 9);
        cam.x += (gx - cam.x) * k; cam.y += (gy - cam.y) * k;
        if (this.inertia) { if (gx !== cam.x) this.inertia.vx *= 0.7; if (gy !== cam.y) this.inertia.vy *= 0.7; }
        this.busy = true;
      }
    }
    this.setView();
  }

  // ───────────────────────── hands ─────────────────────────

  private hands(): Listener {
    /** the box the first tap of a double tap meant, and the point of the ground */
    let first: { n: Node | null; p: Pt; id: string | null } | null = null;
    /** the last tap was on the card of an agent */
    let onCard = false;
    const fold = () => { this.setCard(!this.cardOpen); this.emit('card', this.cardOpen); };
    const S = this.stage;
    const drag = (x: number, y: number) => {
      if (!this.grab) return;
      this.hold(this.grab, x, y);
      const l = this.limits(), c = this.cam;
      const x2 = rubber(c.x, l.x0, l.x1, l.hw * 0.5), y2 = rubber(c.y, l.y0, l.y1, l.hh * 0.5);
      c.x = x2; c.y = y2;
      this.aim = null;
      this.kick();
    };
    return listen(this.cv, {
      down: () => {
        this.held = true;
        this.keyed = false;
        this.inertia = null; this.wheel = null;
        this.cv.focus({ preventScroll: true });
      },
      dragStart: (x, y) => {
        if (!this.world) return;
        clearTimeout(this.ground);
        this.flight = null; this.aim = null;
        this.unfollow();
        // beyond the limits the hand feels a resistance, measured from where it began
        this.grab = this.grip(x, y);
      },
      drag,
      dragEnd: (vx, vy) => {
        this.held = false; this.grab = null;
        if (!S.reduced && Math.hypot(vx, vy) > 60) this.inertia = { vx: clamp(vx, -5000, 5000), vy: clamp(vy, -5000, 5000) };
        this.kick();
      },
      pinchStart: (x, y) => {
        if (!this.world) return;
        clearTimeout(this.ground);
        this.held = true;
        this.flight = null; this.aim = null; this.wheel = null; this.inertia = null; this.grab = null;
        this.unfollow();
        this.setView();
        this.begin();
        this.pinching = { g: this.grip(x, y), zoom: this.cam.zoom, x, y };
      },
      pinch: (x, y, scale) => {
        const P = this.pinching;
        if (!P) return;
        const hi = Math.max(this.closest(x, y), P.zoom);
        const z = Math.exp(rubber(Math.log(P.zoom * scale), Math.log(this.whole), Math.log(hi), 0.4));
        if (z < this.cam.zoom) this.outward = S.t;
        this.zoomAbout(P.g, x, y, z);
        P.x = x; P.y = y;
        this.kick();
      },
      pinchEnd: (carry) => {
        const P = this.pinching;
        this.pinching = null; this.held = false;
        if (!P) return;
        const z = this.cam.zoom, hi = this.closest(P.x, P.y);
        if (z < this.whole * 1.02 && this.whole < this.homeCam.zoom * 0.95) this.flyWhole();
        else if (z < this.whole * 1.02) { this.leave(); this.home(); }
        else if (Math.abs(Math.log(carry)) > 0.02 && !S.reduced) { this.wheel = { to: clamp(Math.log(z * carry), Math.log(this.whole), Math.max(Math.log(hi), Math.log(z))), x: P.x, y: P.y, g: P.g, quick: false }; }
        this.kick();
      },
      cancel: () => { this.held = false; this.grab = null; this.pinching = null; this.kick(); },
      tap: (x, y, touch) => {
        this.held = false;
        clearTimeout(this.ground);
        this.setView();
        // the camera stays with the agent: only its card changes
        onCard = this.agents.cardAt(x, y, touch) !== null;
        if (onCard) { first = null; fold(); this.kick(); return; }
        const hit = this.hit(x, y, touch), p = this.grip(x, y).p;
        first = { n: hit?.n ?? null, p, id: hit?.id ?? null };
        this.kick();
        // empty ground: a second tap may follow and mean something else
        if (!hit) { this.ground = window.setTimeout(() => this.back(), 270); return; }
        this.pick(hit);
      },
      double: (x, y, touch) => {
        this.held = false;
        clearTimeout(this.ground);
        const f = first;
        first = null;
        // two quick taps on the card count as one, and are no zoom when it folded away under the finger
        if (onCard) { onCard = false; this.kick(); return; }
        if (f?.n?.kind === 'file' && f.n.id) { this.emit('open', f.n.id); return; }
        this.unfollow();
        const base = f?.n ? this.frameOf(f.n) : this.cam, p = f?.p ?? this.grip(x, y).p;
        this.aim = null;
        // around the point that was tapped, wherever the first tap has led meanwhile
        const z = Math.min(base.zoom * 2.1, Math.max(this.closest(x, y), base.zoom)), k = base.zoom / z;
        this.flyCam(f?.n ? { x: p.x + (base.x - p.x) * k, y: p.y + (base.y - p.y) * k, zoom: z, tilt: 0 } : { x: p.x + (this.cam.x - p.x) * k, y: p.y + (this.cam.y - p.y) * k, zoom: z, tilt: 0 });
        if (touch) this.pointer = null;
      },
      menu: (x, y, px, py, touch) => {
        this.held = false;
        this.setView();
        const hit = this.hit(x, y, touch, true);
        const id = hit?.id ?? this.fill?.id ?? null;
        if (id) this.emit('menu', id, { x: px, y: py });
      },
      wheel: (x, y, by, quick) => {
        this.unfollow();
        // quick turns of the wheel go further: from a drive to a file is a long way
        const hurry = !quick && performance.now() - this.wheelAt < 90 ? 1.45 : 1;
        this.zoomSoft(x, y, by * hurry, quick);
      },
      scroll: (dx, dy) => {
        if (!this.world) return;
        this.unfollow();
        this.flight = null; this.wheel = null; this.aim = null;
        this.setView();
        this.view.pin(this.view.ground(this.cx, this.cy), this.cx - dx, this.cy - dy);
        const l = this.limits();
        this.cam.x = rubber(this.cam.x, l.x0, l.x1, l.hw * 0.25); this.cam.y = rubber(this.cam.y, l.y0, l.y1, l.hh * 0.25);
        this.kick();
      },
      hover: (at) => { this.pointer = at; this.kick(); },
      key: (name) => {
        this.keyed = true;
        switch (name) {
          case 'Backspace': return this.back();
          case '+': case '=': this.zoomBy(1); return true;
          case '-': this.zoomBy(-1); return true;
          case '0': case 'Home': this.leave(); this.home(); return true;
          case 'Enter': { const n = this.middle(); if (!n) return false; this.pick({ id: n.id, n }); return true; }
          default: {
            const step = 90, dx = name === 'ArrowLeft' ? step : name === 'ArrowRight' ? -step : 0, dy = name === 'ArrowUp' ? step : name === 'ArrowDown' ? -step : 0;
            this.unfollow(); this.flight = null; this.aim = null;
            this.wheel = null;
            if (S.reduced) { this.setView(); this.view.pin(this.view.ground(this.cx, this.cy), this.cx + dx, this.cy + dy); this.kick(); return true; }
            this.inertia = { vx: (this.inertia?.vx ?? 0) + dx * 4, vy: (this.inertia?.vy ?? 0) + dy * 4 };
            this.kick();
            return true;
          }
        }
      },
    });
  }

  /** what lies under a point: agents, then links, then boxes. A box that fills the view is ground, except for its name. */
  private hit(x: number, y: number, touch: boolean, any = false): { id: string | null; n: Node | null; tip?: string } | null {
    if (!this.world) return null;
    const on = this.stage.layers;
    // the card lies over everything: what is under it is not meant
    const card = this.agents.cardAt(x, y, touch);
    if (card) return { id: any ? card : null, n: null };
    const h = (on.agents ? this.agents.hit(x, y, touch) : null) ?? (on.links ? this.links.hit(x, y, touch) : null);
    if (h) return { id: h.id, n: null, tip: h.tip };
    const b = this.boxes.hit(this.stage, x, y, touch);
    if (!b) return null;
    if (!any && b.n.open > 0.5 && b.n.kind !== 'file' && !b.head) for (let c = this.fill; c; c = c.parent) if (c === b.n) return null;
    if (!any && b.n.kind === 'machine' && !b.head && this.fill === null) return null;
    return { id: b.n.id, n: b.n };
  }

  /** the box the keys mean: the one in the middle of the view, or the nearest where the middle is empty */
  private middle(): Node | null {
    const w = this.world, a = this.stage.area, f = this.stage.frame, x = (a.l + a.r) / 2, y = (a.t + a.b) / 2;
    if (!w) return null;
    if (this.fill?.kind === 'file') return this.fill;
    const around = new Set<Node>();
    for (let c = this.fill; c; c = c.parent) around.add(c);
    const hit = this.boxes.hit(this.stage, x, y, false)?.n;
    if (hit && !around.has(hit) && (hit.id || hit.kind === 'more')) return hit;
    this.setView();
    const p = this.view.ground(x, y);
    let best: Node | null = null, near = Infinity;
    for (const n of (this.fill ?? w.root).kids) {
      if (n.frame !== f || !n.id) continue;
      const l = n.live, d = Math.hypot(Math.max(l.x - p.x, 0, p.x - l.x - l.w), Math.max(l.y - p.y, 0, p.y - l.y - l.h));
      if (d < near) { near = d; best = n; }
    }
    return best ?? this.fill;
  }

  private pick(hit: { id: string | null; n: Node | null }) {
    const n = hit.n;
    // the agent it follows: its details open, the camera stays with it
    if (hit.id && hit.id === this.follows) { this.mark(hit.id); this.emit('select', hit.id); return; }
    this.unfollow();
    if (n?.kind === 'more') {
      const up = n.parent;
      if (up?.id) this.emit('more', up.id, str(n.thing?.attrs.path) ?? null);
      return;
    }
    if (n && n === this.fill && n.kind === 'file' && n.id && this.selected === n.id && !this.flight) { this.emit('open', n.id); return; }
    const id = hit.id;
    if (id) {
      this.selected = id;
      this.framed = false;
      if (n) this.go(n); else this.flyTo(id);
      this.emit('select', id);
    } else if (n) this.go(n);
    this.kick();
  }

  /** nothing is selected any more */
  private leave() { if (this.selected !== null) { this.selected = null; this.framed = false; this.emit('select', null); } }

  /** one step out: to the next box around that shows clearly more; finally home. false: nothing left to leave */
  private back(): boolean {
    this.unfollow();
    const cur = this.flight?.to.zoom ?? this.cam.zoom;
    const from = this.aim && 'key' in this.aim ? this.world?.byKey.get(this.aim.key) ?? this.fill : this.fill;
    for (let n = from?.parent ?? null; n && n.kind !== 'world'; n = n.parent) {
      if (!n.id) continue;
      const z = this.frameOf(n).zoom;
      if (z > cur * 0.8 || z < this.homeCam.zoom * 1.25) continue;
      this.selected = n.id;
      this.framed = false;
      this.fly({ key: n.key });
      this.emit('select', n.id);
      return true;
    }
    const away = this.selected !== null || !this.isHome();
    this.leave();
    if (away) this.home();
    return away;
  }
  private isHome() {
    const h = this.homeCam, c = this.cam;
    return Math.abs(Math.log(c.zoom / h.zoom)) < 0.06 && Math.hypot(c.x - h.x, c.y - h.y) * h.zoom < 60;
  }

  // ───────────────────────── following ─────────────────────────

  private unfollow() { if (this.follows) { this.follows = null; this.emit('follow', null); } }

  /** the camera frames what the last files of the agent have in common, and stays there as long as that holds and shows the agent */
  private stepFollow() {
    const id = this.follows, w = this.world, t = this.stage.t;
    if (!id || !w || this.held) return;
    const n = this.agents.home(id) ?? w.nodeOf(id);
    if (!n) return;
    const top = this.steps.at(-1);
    if (top?.key === n.key) top.at = t;
    else this.steps.push({ key: n.key, at: t });
    this.steps = this.steps.filter((s) => t - s.at < 25 || s.key === n.key).slice(-6);
    const lines = this.nodesOf(this.steps.map((s) => s.key)).map((x) => this.line(x));
    let common: Node = n;
    for (let d = 0; ; d++) { const c = lines[0]?.[d]; if (!c || lines.some((l) => l[d] !== c)) break; common = c; }
    // a file alone says too little: its folder is the place of work. Beyond its project it is another place altogether.
    if (common.kind === 'file' && common.parent) common = common.parent;
    if (common.depth < 3 || common.kind === 'pin' || common.kind === 'drive' || common.kind === 'machine' || common.kind === 'world') {
      const own = this.line(n), p = own.find((x) => x.kind === 'project') ?? own.at(-2) ?? n;
      common = p; this.steps = [{ key: n.key, at: t }];
    }
    const others = this.withSubs ? this.helpers(id, common, t) : [];
    const first = !this.framedKey, key = [common.key, ...others].join('\n');
    const size = { w: this.w, h: this.h }, at = this.agents.anchor(id);
    if (this.flight || !at || within(at, this.stage.area)) this.lostAt = null;
    else { this.lostAt ??= t; if (t >= this.lostAt) this.busy = true; }
    // calm is for one that is in view; one that has left it is fetched back
    if (this.lostAt !== null && t - this.lostAt > 0.25) {
      const now = this.cam, spot = { x: n.live.x + n.live.w / 2, y: n.live.y + n.live.h / 2, w: 0, h: 0 };
      const place = n.kind === 'file' && n.parent ? n.parent : n;
      // what its last files have in common, else its own place: a tall box is not shown to its end
      const to = [{ x: common, others }, { x: place, others: [] }, { x: n, others: [] }].map((g) => ({ ...g, cam: this.groupOf(g.x, this.nodesOf(g.others)).cam })).find((g) => apart(g.cam, now) > 1.5 && shows(g.cam, spot, this.stage.area, size));
      this.lostAt = to ? null : t + 5; // no view shows it: look again later, and let the map rest
      if (to) {
        this.framedKey = key; this.framedAt = t;
        this.aim = { key: to.x.key, with: to.others };
        this.flyCam(to.cam);
        return;
      }
    }
    if (key === this.framedKey || (!first && t - this.framedAt < 3.2)) return;
    const goal = this.groupOf(common, this.nodesOf(others)), aim = this.aim;
    this.framedKey = key;
    if (!first && aim && 'key' in aim && aim.key === common.key && keeps(this.flight?.to ?? this.cam, goal, this.stage.area, size)) {
      // what is in view already belongs to the frame from now on
      aim.with = [...new Set([...aim.with ?? [], ...others])];
      return;
    }
    this.framedAt = t;
    this.aim = { key: common.key, with: others };
    this.flyCam(goal.cam, first ? 1 : 1.7);
  }
  /** Keys of the places its subagents work in. One that goes back and forth keeps its last places for a while, also when it
   *  circles its agent in between; one that has ended keeps none. Where it is on its way around does not count: it is at
   *  its agent, and the frame stays calm. */
  private helpers(id: string, main: Node, t: number): string[] {
    const now = this.agents.helpers(id);
    for (const h of now) {
      if (!h.at) continue;
      const key = placeOf(h.at, main).key, was = this.helped.find((x) => x.id === h.id && x.key === key);
      if (was) was.at = t; else this.helped.push({ id: h.id, key, at: t });
    }
    this.helped = this.helped.filter((x) => t - x.at < 12 && now.some((h) => h.id === x.id));
    return [...new Set(this.helped.map((x) => x.key))].filter((k) => k !== main.key).sort();
  }

  // ───────────────────────── where we are ─────────────────────────

  /** the innermost box that takes up most of the view */
  private whereabouts() {
    const w = this.world!, a = this.stage.area, aw = a.r - a.l, ah = a.b - a.t, cx = (a.l + a.r) / 2, cy = (a.t + a.b) / 2, f = this.stage.frame;
    let at: Node | null = null;
    if (this.cam.zoom > this.homeCam.zoom * 1.15) {
      const p = this.view.ground(cx, cy);
      for (let n: Node = w.root; ; ) {
        const c = n.kids.find((k) => k.frame === f && p.x >= k.live.x && p.x <= k.live.x + k.live.w && p.y >= k.live.y && p.y <= k.live.y + k.live.h);
        if (!c) break;
        if (c.id && ((c.pw > aw * 0.7 && c.ph > ah * 0.3) || (c.ph > ah * 0.7 && c.pw > aw * 0.3))) at = c;
        n = c;
      }
    }
    const was = this.fill;
    this.fill = at;
    if (this.flight || (was?.key === at?.key && this.crumbs.length === (at ? this.crumbsOf(at).length : 0))) return;
    this.crumbs = at ? this.crumbsOf(at) : [];
    this.emit('enter', at?.id ?? null);
    this.emit('trail', this.crumbs);
  }
  private crumbsOf(n: Node): Crumb[] { return this.line(n).filter((c) => c.id && c.kind !== 'world').map((c) => ({ id: c.id!, name: c.name, kind: c.kind })); }

  /** the owner zoomed out of what was selected, or further into an open file */
  private afterZoom() {
    const t = this.stage.t;
    if (this.into && !this.into.done && this.fill?.key === this.into.key && this.cam.zoom > this.into.zoom && this.fill.id) {
      this.into.done = true;
      this.pinching = null; this.wheel = null;
      const id = this.fill.id, key = this.fill.key;
      this.fly({ key });
      this.emit('open', id);
      return;
    }
    if (!this.selected || !this.framed || this.flight || this.held || this.wheel || t - this.outward > 1 || t - this.outward < 0.12) return;
    const n = this.world!.byId.get(this.selected), a = this.stage.area;
    if (!n || (n.frame === this.stage.frame && Math.max(n.pw / (a.r - a.l), n.ph / (a.b - a.t)) > 0.5)) return;
    this.framed = !!this.fill;
    this.selected = this.fill?.id ?? null;
    this.emit('select', this.selected);
  }

  /** tells a screen reader what fills the view or was selected, once the map has come to rest */
  private tell() {
    if (this.flight || this.wheel || this.inertia || this.held) return;
    const was = this.told, now = { selected: this.selected, fill: this.fill?.key ?? null };
    if (was && was.selected === now.selected && was.fill === now.fill) return;
    this.told = now;
    // how the page begins is no news
    if (!was) return;
    if (now.selected && now.selected !== was.selected) { this.voice.textContent = this.describe(now.selected, this.world!.byId.get(now.selected) ?? null); return; }
    if (this.fill) this.voice.textContent = this.describe(this.fill.id, this.fill);
    else if (!now.selected || now.fill !== was.fill) this.voice.textContent = 'Overview';
  }
  private describe(id: string | null, n: Node | null): string {
    const t = (id ? this.world!.things.get(id) : null) ?? n?.thing, kind = n?.kind ?? t?.kind ?? 'folder';
    const word = kind === 'pin' ? 'pinned folder' : kind === 'place' || kind === 'area' ? 'folder' : kind === 'drive' && t?.attrs.network ? 'network drive' : kind;
    return [n?.name ?? t?.name ?? '', word, t?.state === 'waiting' ? 'waits for you' : ''].filter(Boolean).join(', ');
  }

  // ───────────────────────── frame ─────────────────────────

  /** Rest while nobody looks. Seen again, the map stands at once where it would be by now, without playing what was missed. */
  private sleep() {
    const to = this.covered || document.hidden;
    if (to === this.asleep) return;
    this.asleep = to;
    this.atlas.run.rest(to);
    if (to) {
      this.rest();
      this.hand.letGo();
      clearTimeout(this.ground);
      this.pointer = this.hovered = null;
      this.tip.a = 0;
      if (this.flight) this.arrive(this.flight.to);
      if (this.wheel) { const w = this.wheel; this.zoomAbout(w.g, w.x, w.y, Math.exp(w.to)); }
      this.wheel = null; this.inertia = null;
      this.kept.flush();
      return;
    }
    // without motion everything takes its place; twice, since where an agent is comes out of the first frame
    const S = this.stage;
    S.reduced = true;
    try {
      this.cx = -1;
      this.frame(1 / 60);
      this.ghosts.length = 0;
      for (const e of this.missed) this.agents.event(e);
      if (this.follows) { this.steps = []; this.helped = []; this.framedKey = ''; }
      this.frame(1 / 60);
    } catch (e) { console.error('map: frame failed', e); } finally { S.reduced = this.motion.matches; }
    this.missed.length = 0;
    this.kept.touch();
    this.kick();
  }

  private rest() { cancelAnimationFrame(this.raf); clearTimeout(this.timer); this.raf = this.timer = 0; this.last = 0; }
  private kick = () => {
    if (!this.alive || this.raf || this.asleep) return;
    clearTimeout(this.timer);
    this.timer = 0;
    this.raf = requestAnimationFrame(this.loop);
  };
  private loop = (now: number) => {
    this.raf = 0;
    const dt = this.last ? clamp((now - this.last) / 1000, 0.001, 0.05) : 1 / 60;
    this.last = now;
    try { this.frame(dt); } catch (e) {
      // one bad frame must not stop the map
      if (!this.failed) console.error('map: frame failed', e);
      this.failed = true;
    }
    if (this.asleep) return;
    if (this.busy) this.kick();
    else if (this.breathes && !this.stage.reduced) { this.last = 0; this.timer = window.setTimeout(() => { this.timer = 0; this.last = performance.now() - 33; this.kick(); }, 26); }
    else {
      this.last = 0;
      // at rest, but a folder is still to come, or somebody is about to leave its place: look again later
      const wait = Math.min(this.boxes.wake * 1000, this.due);
      if (wait < Infinity) this.timer = window.setTimeout(this.kick, Math.max(200, wait + 20));
    }
  };

  private resize(): boolean {
    const w = this.cv.clientWidth || this.cv.parentElement?.clientWidth || innerWidth, h = this.cv.clientHeight || this.cv.parentElement?.clientHeight || innerHeight;
    const phone = w < 760 || (h < 500 && matchMedia('(pointer: coarse)').matches), dpr = Math.min(phone ? 2.5 : 2, devicePixelRatio || 1);
    const i = this.insets, a = this.stage.area;
    const l = clamp(i.left, 0, w * 0.6), t = clamp(i.top, 0, h * 0.6), r = Math.max(l + 80, w - i.right), b = Math.max(t + 80, h - i.bottom);
    const same = w === this.w && h === this.h && dpr === this.dpr;
    if (same && a.l === l && a.t === t && a.r === r && a.b === b) return false;
    if (!same) { this.cv.width = Math.round(w * dpr); this.cv.height = Math.round(h * dpr); }
    const first = !this.w;
    this.w = w; this.h = h; this.dpr = dpr;
    this.phone = this.stage.phone = phone;
    a.l = l; a.t = t; a.r = r; a.b = b;
    // on a phone the sheet comes and goes all the time: the layout goes by the screen and does not change with it
    const tall = phone ? w < h * 0.95 : r - l < (b - t) * 0.95;
    if (tall !== this.tall || first) { this.tall = tall; if (this.world || this.things.length) this.dirty = true; }
    if (first || !same) this.cx = -1;
    if (this.world && !this.dirty) { this.aimHome(); if (first) this.snapTo(this.homeCam); else this.reaim(same); }
    return true;
  }

  /** draw one frame; dt in seconds */
  frame(dt: number) {
    const t0 = performance.now(), S = this.stage, ctx = this.ctx;
    this.busy = false; this.breathes = false; this.due = Infinity;
    S.t += dt; S.dt = dt; S.frame++;
    this.resize();
    this.ensure();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = C.ground;
    ctx.fillRect(0, 0, this.w, this.h);
    if (!this.world) return;
    if (this.wanted && (S.t > this.wanted.until || this.flyTo(this.wanted.id))) this.wanted = null;
    this.look.now = Date.now();
    this.glide(dt);
    this.stepFollow();
    this.stepCamera(dt);
    for (const g of this.ghosts) g.age += dt;
    if (this.ghosts.length) { this.busy = true; for (let i = this.ghosts.length - 1; i >= 0; i--) if (this.ghosts[i].age > 0.34) this.ghosts.splice(i, 1); }
    for (const k of ['projects', 'files'] as const) {
      const to = S.layers[k] ? 1 : 0;
      if (this.weight[k] !== to) { this.weight[k] = S.reduced ? to : clamp(this.weight[k] + Math.sign(to - this.weight[k]) * dt * 5, 0, 1); this.busy = true; }
    }
    S.selected = this.selected;
    S.hover = this.hovered?.id ?? null;
    this.claims.length = 0;
    this.look.calm = !this.flight || this.flight.t > 0.75;
    this.look.highlight = this.highlighted;
    this.boxes.draw(S, this.look);
    S.covers = this.boxes.covers;
    if (this.selected) { const n = this.world.byId.get(this.selected); if (n) this.boxes.mark(S, n, 1, false); }
    if (this.keyed && document.activeElement === this.cv) { const n = this.middle(); if (n && n !== this.fill && n.id !== this.selected) this.boxes.mark(S, n, 0.5, false); }
    if (this.highlighted) { const n = this.boxFor(this.highlighted); if (n && n.frame === S.frame) this.boxes.mark(S, n, 0.9, true); }
    const own = this.claims.length;
    this.agents.step(S);
    this.links.step(S);
    this.layer(() => this.links.draw(S));
    this.layer(() => this.agents.draw(S));
    this.body();
    // the card of a line that is pointed at lies above the agents
    this.layer(() => this.links.over?.(S));
    // and over everything the card of the agent that is pointed at or chosen
    this.layer(() => this.agents.over?.(S));
    this.chips.length = 0;
    for (let i = own; i < this.claims.length; i++) this.chips.push(this.claims[i]);
    this.whereabouts();
    this.afterZoom();
    this.pointing(dt);
    this.tell();
    this.cost.push(performance.now() - t0);
    if (this.cost.length > 240) this.cost.shift();
  }

  /** Atlas's body goes where the agents' layer has it in this frame */
  private body() {
    const at = this.agents.atlas(), b = this.atlas, css = b.cv.style;
    css.display = at ? 'block' : 'none';
    if (!at) return;
    const side = Math.round((at.r * 1.75) / FILL);
    if (side !== b.side) { b.side = side; css.width = css.height = `${side}px`; }
    css.transform = `translate(${(at.x - side / 2).toFixed(2)}px,${(at.y - side / 2).toFixed(2)}px)`;
    css.opacity = at.a.toFixed(3);
    if (at.working !== b.working) b.run.set(b.working = at.working);
  }

  /** a layer leaves the canvas as it found it */
  private layer(draw: () => void) {
    const ctx = this.ctx;
    ctx.save();
    ctx.globalAlpha = 1;
    draw();
    ctx.restore();
  }

  private pointing(dt: number) {
    const p = this.pointer, tip = this.tip;
    let text = '';
    if (p && !this.grab && !this.pinching) {
      const h = this.hit(p.x, p.y, false), id = h?.id ?? null;
      if (id !== (this.hovered?.id ?? null)) { this.hovered = id ? { id, tip: h?.tip } : null; this.busy = true; }
      this.cv.style.cursor = h ? 'pointer' : 'grab';
      text = h?.tip ?? (h?.n && !this.flight && (h.n.pw < 60 || h.n.ph < 18 || textW(this.ctx, h.n.name, `600 12px ${F_SANS}`) > h.n.pw - 30) ? h.n.name : '');
    } else if (this.hovered) { this.hovered = null; this.busy = true; }
    if (text) tip.text = text;
    const to = text ? 1 : 0;
    if (tip.a !== to) { tip.a = clamp(tip.a + Math.sign(to - tip.a) * dt * 7, 0, 1); this.busy = true; }
    if (!p || tip.a <= 0 || !tip.text) return;
    const ctx = this.ctx, fo = `500 12px ${F_SANS}`, lines = tip.text.split('\n').slice(0, 4).map((l) => fit(ctx, l, 320, fo));
    const w = Math.max(...lines.map((l) => textW(ctx, l, fo))) + 18, h = lines.length * 17 + 9;
    const x = clamp(p.x + 14, 6, this.w - w - 6), y = p.y + 20 + h > this.h ? p.y - h - 10 : p.y + 20;
    ctx.globalAlpha = tip.a;
    ctx.fillStyle = C.card3;
    ctx.beginPath(); ctx.roundRect(x, y, w, h, 7); ctx.fill();
    ctx.font = fo; ctx.fillStyle = C.text; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    lines.forEach((l, i) => ctx.fillText(l, x + 9, y + 13.5 + i * 17));
    ctx.globalAlpha = 1;
  }
}
