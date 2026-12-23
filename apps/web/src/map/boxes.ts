// The boxes of the world on the canvas: machines, drives, pins, projects, folders, files. A box that is large enough
// on the screen opens: its face (name, how much is in it, how recent it is) gives way to its contents. Surfaces lie on
// each other in steps of tone, not in frames; colour is left to agents, states and what has just changed.
import { flatten, isVector, Thumbs } from '../atlas/thumbs.ts';
import { C, F_MONO, F_SANS, RGB, agoShort, bytesOf, clamp, fit, fmtDisk, fmtSize, hashStr, lerp, num, rgba, smooth, str, textW, typeRgb } from './theme.ts';
import type { Box, Node, Rect, Stage } from './types.ts';
import { inQuad, type Quad } from './view.ts';

/** what lives on in a box while the world is built anew around it */
export interface Life {
  /** where it came from and how long it has been gliding to its place, s; −1: it is there */
  from: Rect;
  glide: number;
  /** seconds since it appeared; it fades in */
  age: number;
  /** wants to be open, and is on the way (0..1) */
  want: boolean;
  open: number;
  /** 0..1: how far its name gives way to an agent */
  hush: number;
  hover: number;
  /** when its contents were asked for last, s of the day's clock (the map's own stands still while it rests), and how often */
  asked: number;
  tries: number;
  /** mean size of its kids, world units */
  kw: number;
  kh: number;
}
export type Living = Node & { a: Life };
export const lifeOf = (n: Node) => (n as Living).a;

export interface Ghost { rect: Rect; lum: number; age: number }

/** what the engine adds to the stage for the boxes */
export interface Look {
  /** the camera is not flying: contents may be asked for */
  calm: boolean;
  /** weight of every layer, 0..1, on its way when it was switched */
  weight: Record<'projects' | 'apps' | 'memory' | 'files', number>;
  highlight: string | null;
  ghosts: Ghost[];
  /** chips the agents and links put on the map in the last frame: names make room for them */
  chips: Box[];
  now: number;
  need(n: Node, what: 'folder' | 'file' | 'thumb'): void;
}

// ───────────────────────── tones ─────────────────────────

/** the way from the ground to the lightest surface (theme.ts SURFACE), as a scale of lightness */
const DARK = [14, 14, 17], LIGHT = [47, 47, 55];
const tones = new Map<number, string>();
/** lightness 0 (ground) .. 1; rgb: mixed in by `amount` */
function tone(l: number, tint?: string, amount = 0): string {
  const i = Math.round(clamp(l, -0.3, 1.6) * 60) + 30, m = tint ? Math.round(clamp(amount, 0, 1) * 40) : 0;
  const key = i + m * 200 + (m ? (tintIndex(tint!) + 1) * 10_000 : 0);
  let s = tones.get(key);
  if (!s) {
    const k = (i - 30) / 60, t = m ? tint!.split(',').map(Number) : DARK;
    s = `rgb(${DARK.map((d, j) => { const v = d + (LIGHT[j] - d) * k; return Math.round(v + (t[j] - v) * (m / 40)); }).join()})`;
    tones.set(key, s);
  }
  return s;
}
const tints: string[] = [];
const tintIndex = (rgb: string) => { const i = tints.indexOf(rgb); return i < 0 ? tints.push(rgb) - 1 : i; };

/** what has just changed is warmer than the rest */
const WARM = '251,146,96';
/** 1 just now, falling to nothing within ten minutes: older things are neutral, so that warmth says something */
const heatOf = (last: number, now: number) => { const k = 1 - (now - last) / 6e5; return last > 0 && k > 0 ? Math.min(1, k) ** 1.6 : 0; };
/** which parts are alive, over days: for the bars on a closed box */
const livelyOf = (last: number, now: number) => (last > 0 ? 1 / (1 + Math.max(0, now - last) / 8e7) : 0);

// ───────────────────────── glyphs ─────────────────────────

type Pen = (c: CanvasRenderingContext2D) => void;
const line = (...p: number[]): Pen => (c) => { c.moveTo(p[0], p[1]); for (let i = 2; i < p.length; i += 2) c.lineTo(p[i], p[i + 1]); };
const rect = (x: number, y: number, w: number, h: number, r = 1.5): Pen => (c) => c.roundRect(x, y, w, h, r);
const ring = (x: number, y: number, r: number): Pen => (c) => { c.moveTo(x + r, y); c.arc(x, y, r, 0, 7); };
const PAGE: Pen = line(9.5, 1.8, 3.5, 1.8, 3.5, 14.2, 12.5, 14.2, 12.5, 4.8, 9.5, 1.8, 9.5, 4.8, 12.5, 4.8);
/** on a grid of 16 */
const GLYPH: Record<string, Pen[]> = {
  machine: [rect(1.5, 2.5, 13, 8.5), line(5.5, 13.8, 10.5, 13.8), line(8, 11, 8, 13.8)],
  drive: [rect(1.8, 4, 12.4, 8), line(4.2, 9.4, 8, 9.4), ring(11.4, 9.4, 0.5)],
  net: [rect(1.8, 2, 12.4, 6.4), ring(11.4, 5.2, 0.5), line(8, 8.4, 8, 12), line(2.5, 13, 13.5, 13), ring(8, 13, 1)],
  pin: [line(5.6, 1.8, 10.4, 1.8), line(6.4, 1.8, 6.4, 6.6, 4.2, 9.2, 11.8, 9.2, 9.6, 6.6, 9.6, 1.8), line(8, 9.2, 8, 14.2)],
  project: [ring(4.6, 3.6, 1.7), ring(4.6, 12.4, 1.7), ring(11.4, 5.6, 1.7), line(4.6, 5.3, 4.6, 10.7), (c) => { c.moveTo(11.4, 7.3); c.quadraticCurveTo(11.2, 9.6, 4.8, 9.8); }],
  folder: [line(1.8, 12.6, 1.8, 3.4, 6.2, 3.4, 7.8, 5.2, 14.2, 5.2, 14.2, 12.6, 1.8, 12.6)],
  app: [rect(1.8, 2.6, 12.4, 10.8, 2), line(1.8, 5.8, 14.2, 5.8), ring(4.1, 4.2, 0.35)],
  model: [rect(4, 4, 8, 8), line(6, 1.6, 6, 4), line(10, 1.6, 10, 4), line(6, 12, 6, 14.4), line(10, 12, 10, 14.4), line(1.6, 6, 4, 6), line(1.6, 10, 4, 10), line(12, 6, 14.4, 6), line(12, 10, 14.4, 10)],
  book: [line(8, 3.6, 8, 13.4), (c) => { c.moveTo(8, 3.6); c.quadraticCurveTo(5, 1.8, 1.8, 2.8); c.lineTo(1.8, 12.4); c.quadraticCurveTo(5, 11.6, 8, 13.4); c.quadraticCurveTo(11, 11.6, 14.2, 12.4); c.lineTo(14.2, 2.8); c.quadraticCurveTo(11, 1.8, 8, 3.6); }],
  text: [PAGE, line(5.6, 8, 10.4, 8), line(5.6, 10.8, 9, 10.8)],
  code: [line(5.4, 4.4, 1.8, 8, 5.4, 11.6), line(10.6, 4.4, 14.2, 8, 10.6, 11.6), line(9, 3, 7, 13)],
  data: [(c) => { c.moveTo(6, 2.4); c.quadraticCurveTo(4, 2.4, 4, 4.4); c.lineTo(4, 6.4); c.quadraticCurveTo(4, 8, 2.2, 8); c.quadraticCurveTo(4, 8, 4, 9.6); c.lineTo(4, 11.6); c.quadraticCurveTo(4, 13.6, 6, 13.6); c.moveTo(10, 2.4); c.quadraticCurveTo(12, 2.4, 12, 4.4); c.lineTo(12, 6.4); c.quadraticCurveTo(12, 8, 13.8, 8); c.quadraticCurveTo(12, 8, 12, 9.6); c.lineTo(12, 11.6); c.quadraticCurveTo(12, 13.6, 10, 13.6); }],
  image: [rect(1.8, 2.8, 12.4, 10.4), ring(5.2, 6, 1), line(2.4, 12, 6.4, 8.4, 8.6, 10.4, 11, 7.6, 13.8, 10.8)],
  media: [rect(1.8, 2.8, 12.4, 10.4), line(6.6, 5.6, 10.6, 8, 6.6, 10.4, 6.6, 5.6)],
  board: [rect(1.8, 1.8, 12.4, 12.4), rect(6, 6, 4, 4, 0.6), line(6, 8, 3.8, 8, 3.8, 4), line(10, 8, 12.2, 8, 12.2, 12)],
  file: [PAGE],
};
const FILE_GLYPH: [RegExp, string][] = [
  [/\.(ts|tsx|js|jsx|mjs|cjs|vue|svelte|py|rb|lua|sh|ps1|bat|cmd|c|h|cpp|hpp|cc|rs|go|java|kt|cs|swift|zig|asm|s|css|scss|less|html)$/i, 'code'],
  [/\.(json|ya?ml|toml|ini|xml|cfg|conf|lock|dtsi?|csv|sql|db)$/i, 'data'],
  [/\.(png|jpe?g|gif|webp|bmp|ico|heic|tiff?|svg)$/i, 'image'],
  [/\.(mp4|mov|mkv|webm|avi|mp3|wav|flac|ogg|m4a)$/i, 'media'],
  [/\.(kicad_\w+|step|stp|stl|3mf|gcode|gbr|dxf|blend|obj|glb|fbx)$/i, 'board'],
  [/\.(md|txt|rst|pdf|docx?|odt|rtf|tex|log)$/i, 'text'],
];
const fileGlyphs = new Map<string, string>();
function glyphOf(n: Node): string {
  switch (n.kind) {
    case 'machine': case 'pin': case 'folder': return n.kind;
    case 'drive': return n.thing?.attrs.network || n.thing?.attrs.type === 'network' ? 'net' : 'drive';
    case 'project': return 'project';
    case 'place': case 'area': return 'folder';
    case 'app': return n.thing?.kind === 'model' ? 'model' : n.thing?.kind === 'knowledge' || n.thing?.kind === 'memory' ? 'book' : 'app';
    case 'file': {
      const ext = n.name.slice(n.name.lastIndexOf('.'));
      let g = fileGlyphs.get(ext);
      if (!g) fileGlyphs.set(ext, (g = FILE_GLYPH.find(([re]) => re.test(ext))?.[1] ?? 'file'));
      return g;
    }
    default: return '';
  }
}
const sprites = new Map<string, HTMLCanvasElement>();
/** a line glyph, drawn once per colour and size and then only copied */
function glyph(ctx: CanvasRenderingContext2D, name: string, rgb: string, x: number, y: number, size: number) {
  const pens = GLYPH[name];
  if (!pens) return;
  const s = Math.max(8, Math.round(size / 2) * 2), k = name + s + rgb;
  let c = sprites.get(k);
  if (!c) {
    c = document.createElement('canvas');
    c.width = c.height = s * 3;
    const g = c.getContext('2d')!;
    g.scale((s * 3) / 16, (s * 3) / 16);
    g.strokeStyle = `rgb(${rgb})`;
    g.lineWidth = s < 14 ? 1.5 : 1.25;
    g.lineCap = g.lineJoin = 'round';
    g.beginPath();
    for (const p of pens) p(g);
    g.stroke();
    if (sprites.size > 400) sprites.clear();
    sprites.set(k, c);
  }
  ctx.drawImage(c, x, y, size, size);
}

/** the soft shadow under a raised box: a few wide, thin layers that follow its shape */
function shadow(s: Stage, q: Quad, radius: number, spread: number, a: number) {
  const ctx = s.ctx, was = ctx.globalAlpha, fill = ctx.fillStyle;
  ctx.globalAlpha = was * a;
  ctx.fillStyle = '#000';
  for (let i = 3; i > 0; i--) {
    const o = (spread * i) / 3;
    s.view.trace(ctx, { x0: q.x0 - o, x1: q.x1 + o, y0: q.y0 - o * 0.4, x2: q.x2 + o, x3: q.x3 - o, y1: q.y1 + o * 1.3 }, radius + o);
    ctx.fill();
  }
  ctx.globalAlpha = was;
  ctx.fillStyle = fill;
}

/** a line that is a comment in most languages */
const COMMENT = /^\s*(\/\/|\/?\*|#(?!include|define|if|end))/;

// ───────────────────────── boxes ─────────────────────────

interface Name { n: Node; x: number; y: number; w: number; font: string; color: string; text: string; a: number }

/** s after which a folder that is still not listed, or could not be read, is asked for again */
const AGAIN = 10;
const unread = (n: Node) => !!n.thing?.attrs.unread;

const font = (px: number, weight: number, family = F_SANS) => `${weight} ${Math.round(px * 2) / 2}px ${family}`;

export class Boxes {
  /** s until an open box that has no listing yet is asked for again; Infinity: there is none in view */
  wake = Infinity;
  /** boxes drawn in the last frame, outermost first */
  drawn: Node[] = [];
  private names: Name[] = [];
  private thumbs: Thumbs;
  private pictures = new Map<string, HTMLCanvasElement | HTMLImageElement | null>();
  private sheets = new Map<string, { head: string; pic: HTMLCanvasElement }>();
  private ready: () => void;
  private s!: Stage;
  private k!: Look;

  constructor(ready: () => void) { this.ready = ready; this.thumbs = new Thumbs(ready); }

  draw(s: Stage, k: Look) {
    this.s = s; this.k = k;
    this.drawn.length = 0; this.names.length = 0; this.wake = Infinity;
    const { ctx, world } = s;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    world.root.frame = s.frame; world.root.open = world.root.shown = 1;
    for (const m of world.root.kids) this.visit(m, 1, 0);
    for (const g of k.ghosts) this.ghost(g);
    ctx.globalAlpha = 1;
    this.writeNames();
    ctx.globalAlpha = 1;
  }

  /** px per world unit at the box: at its middle, or at the part of it that is in view */
  private scale(r: Rect): number {
    const v = this.s.view, b = v.bounds;
    if (v.cam.tilt < 1e-3) return v.cam.zoom;
    return v.at(r.x, clamp(r.y + r.h / 2, b.y + b.h * 0.1, b.y + b.h * 0.9)).s;
  }

  private visit(n: Node, alpha: number, under: number) {
    const s = this.s, a = lifeOf(n), r = n.live;
    const q = s.view.quad(r);
    if (!q) return;
    const px = this.scale(r);
    n.pw = r.w * px; n.ph = r.h * px * Math.cos(s.view.cam.tilt);
    const least = Math.min(n.pw, n.ph);
    if (least < 1.6 && Math.max(n.pw, n.ph) < 60) return;
    alpha *= clamp((least - 1.6) / 3, 0, 1);
    // new boxes fade in from the first frame they are in view
    if (a.age < 0.4) { a.age = s.reduced ? 1 : a.age + Math.max(s.dt, 0.004); alpha *= clamp(a.age / 0.4, 0, 1); s.busy(); }
    if (alpha < 0.01) return;
    n.frame = s.frame; n.shown = alpha;
    this.drawn.push(n);
    this.opening(n, a, px);
    const hot = s.hover !== null && n.id === s.hover ? 1 : 0;
    if (a.hover !== hot) { a.hover = s.reduced ? hot : clamp(a.hover + Math.sign(hot - a.hover) * s.dt * 8, 0, 1); s.busy(); }
    const lum = this.surface(n, a, q, alpha, under);
    // the face is gone before the contents come: two texts on each other cannot be read
    if (n.open < 0.5) this.face(n, a, q, alpha * (1 - n.open * 2) ** 2, px);
    this.head(n, a, q, alpha, px);
    if (n.open > 0.02) {
      const inner = alpha * smooth(clamp((n.open - 0.25) / 0.75, 0, 1));
      if (n.kind === 'file') this.page(n, q, inner);
      else if (n.kids.length) for (const c of n.kids) this.visit(c, inner, lum);
      else this.hollow(n, a, q, inner, px);
    }
  }

  /** large enough to look into? It opens in a moment of its own, however fast the camera comes */
  private opening(n: Node, a: Life, px: number) {
    const s = this.s, had = a.want, k = had ? 0.86 : 1, headPx = n.head * px * Math.cos(s.view.cam.tilt);
    let want = false;
    if (n.kind === 'machine' || n.kind === 'dock') want = true;
    else if (n.kind === 'app' || n.kind === 'more') want = false;
    else if (n.kind === 'file') want = n.pw > (s.phone ? 200 : 300) * k && n.ph > (s.phone ? 130 : 180) * k;
    else if (n.kids.length) {
      const [mw, mh] = n.kind === 'drive' && s.phone ? [46, 24] : n.kind === 'pin' || n.kind === 'drive' || n.kind === 'place' ? [26, 14] : s.phone ? [38, 20] : [32, 16];
      want = a.kw * px > mw * k && a.kh * px > mh * k && headPx > 14 * k;
    } else want = n.pw > (s.phone ? 150 : n.kind === 'drive' ? 300 : 210) * k && n.ph > (s.phone ? 84 : 120) * k;
    a.want = want;
    const to = want ? 1 : 0;
    if (a.open !== to) {
      a.open = s.reduced || (s.dt === 0) ? to : clamp(a.open + (want ? s.dt / 0.3 : -s.dt / 0.22), 0, 1);
      s.busy();
    }
    n.open = a.open;
    if (!want || !this.k.calm) return;
    if (n.kind === 'file') { if (n.thing && n.thing.attrs.head === undefined && n.thing.attrs.image === undefined) this.ask(n, 'file', 30); }
    // a box that already shows its parts can wait until it is looked at for itself
    else if ((!n.listed || unread(n)) && n.id && (!n.kids.length || n.pw > (s.phone ? 230 : 420))) {
      this.ask(n, 'folder', AGAIN);
      this.wake = Math.min(this.wake, a.asked + AGAIN - this.k.now / 1000);
    }
  }

  private ask(n: Node, what: 'folder' | 'file' | 'thumb', again: number) {
    const a = lifeOf(n), now = this.k.now / 1000;
    if (!n.id || now - a.asked < again) return;
    a.asked = now;
    a.tries++;
    this.k.need(n, what);
  }

  private weight(n: Node): number {
    const w = this.k.weight;
    switch (n.kind) {
      case 'app': return n.thing?.kind === 'knowledge' || n.thing?.kind === 'memory' ? w.memory : w.apps;
      case 'project': case 'area': return w.projects;
      case 'folder': case 'file': case 'more': return Math.max(w.files, n.parent?.kind === 'project' || n.parent?.kind === 'area' ? w.projects : 0);
      default: return 1;
    }
  }

  /** the ground a box gives its contents; returns its lightness */
  private surface(n: Node, a: Life, q: Quad, alpha: number, under: number): number {
    const s = this.s, ctx = s.ctx, w = this.weight(n);
    if (n.kind === 'dock' || n.kind === 'more') return under;
    // open: a step up from what it lies on, by turns so that deep nesting does not run into the light
    const well = n.kind === 'machine' ? 0.1 : n.kind === 'drive' ? 0.24 : n.kind === 'pin' ? 0.27 : n.kind === 'file' ? under + 0.22 : under > 0.4 ? under - 0.13 : under + 0.14;
    const heat = n.kind === 'machine' || n.kind === 'drive' || n.kind === 'pin' ? 0 : heatOf(n.last, this.k.now);
    const raised = n.kind === 'machine' ? 0.1 : n.kind === 'drive' ? 0.3 : under + (n.kind === 'file' ? 0.3 : 0.36);
    const o = smooth(n.open);
    let l = raised + (well - raised) * o + a.hover * (n.open > 0.5 ? 0.06 : 0.16);
    l = under + (l - under) * (0.35 + 0.65 * w);
    ctx.globalAlpha = alpha;
    const small = Math.min(n.pw, n.ph), high = q.y1 - q.y0;
    if (n.kind === 'file') ctx.fillStyle = tone(l, typeRgb(n.name), (0.045 + heat * 0.03) * w * (1 - o * 0.6));
    else ctx.fillStyle = tone(l, WARM, heat * 0.05 * w * (1 - o * 0.8));
    if (small < 9) {
      // specks: four corners will do
      ctx.beginPath(); ctx.moveTo(q.x0, q.y0); ctx.lineTo(q.x1, q.y0); ctx.lineTo(q.x2, q.y1); ctx.lineTo(q.x3, q.y1); ctx.fill();
      return l;
    }
    const radius = n.kind === 'machine' ? clamp(small * 0.04, 8, 22) : clamp(small * 0.07, 2.5, n.kind === 'pin' || n.kind === 'drive' ? 16 : 13);
    if (n.pw > 90 && high > 50 && high < s.view.h * 1.6) shadow(s, q, radius, clamp(small * 0.035, 3, 10), 0.11 - o * 0.04);
    s.view.trace(ctx, q, radius);
    ctx.fill();
    if (small > 22) {
      // light falls on the upper edge
      ctx.globalAlpha = alpha * (0.05 + (1 - o) * 0.05 + a.hover * 0.1);
      ctx.fillStyle = C.text;
      const x0 = Math.max(q.x0 + radius, -4), x1 = Math.min(q.x1 - radius, s.view.w + 4);
      if (x1 > x0) ctx.fillRect(x0, q.y0, x1 - x0, 1);
      // and it glows a while where something has just changed
      if (heat > 0.02 && x1 > x0) { ctx.globalAlpha = alpha * heat * w * (0.75 - o * 0.35); ctx.fillStyle = C.hot; ctx.fillRect(x0, q.y0, x1 - x0, 1.5); }
      ctx.globalAlpha = alpha;
    }
    return l;
  }

  /** where the name of a box stands: at the same place whether it is open or not */
  private headline(n: Node, q: Quad, px: number) {
    const band = n.head * px * Math.cos(this.s.view.cam.tilt), high = n.ph;
    const big = n.kind === 'machine' || n.kind === 'pin' ? 21 : n.kind === 'project' ? 18 : 16;
    const least = n.kind === 'machine' || n.kind === 'pin' ? 12 : 10.5;
    const fs = clamp(band * 0.5, least, Math.min(big, 13 + band * 0.07));
    const y = q.y0 + Math.min(high / 2, lerp(clamp(band / 2, fs * 0.5 + 6, 32), clamp(band / 2, 0, 32), smooth(n.open)));
    return { fs, y, band };
  }

  private head(n: Node, a: Life, q: Quad, alpha: number, px: number) {
    const s = this.s, ctx = s.ctx;
    if (n.kind === 'dock' || n.pw < 34 || n.ph < 13) return;
    const { fs, y } = this.headline(n, q, px);
    const high = n.ph, w = 0.3 + 0.7 * this.weight(n), pad = clamp(n.pw * 0.03, 5, 14);
    const f = (y - q.y0) / Math.max(1, q.y1 - q.y0), l = q.x0 + (q.x3 - q.x0) * f, r = q.x1 + (q.x2 - q.x1) * f;
    // the name stays with the part of the box that is in view
    const left = clamp(s.area.l + 8, l + pad, Math.max(l + pad, r - 120)), right = Math.min(r - pad, Math.max(s.area.r - 8, left + 40));
    if (n.kind === 'more') {
      const text = `+${n.more}`;
      this.names.push({ n, x: (l + r) / 2 - textW(ctx, text, font(11, 500)) / 2, y: (q.y0 + q.y1) / 2, w: 40, font: font(11, 500), color: C.muted, text, a: alpha * w });
      return;
    }
    // a header that leaves the view is told by the shell's trail
    if (n.open > 0.5 && y - fs < s.area.t && n.pw > 150) return;
    const structure = n.kind === 'machine' || n.kind === 'pin' || n.kind === 'drive' || n.open > 0.5;
    const icon = right - left > 62 && (structure || high > 17);
    let x = left;
    ctx.globalAlpha = alpha * w;
    if (icon) {
      const g = fs * 1.15, kind = glyphOf(n);
      if (kind) { glyph(ctx, kind, n.kind === 'file' ? typeRgb(n.name) : RGB.muted, x, y - g / 2, g); x += g + clamp(fs * 0.45, 4, 7); }
    }
    let end = right;
    if (right - left > 170 && high > 16) end = this.aside(n, left, right, x, y, fs, alpha * w) - 10;
    const weight = n.kind === 'file' ? 500 : 600, fo = font(fs, weight), text = fit(ctx, n.name, end - x, fo);
    if (!text) return;
    const color = n.kind === 'machine' || n.kind === 'pin' || n.kind === 'project' || n.open > 0.5 ? C.text : C.text2;
    const name: Name = { n, x, y, w: textW(ctx, text, fo), font: fo, color, text, a: alpha * w };
    if (structure) { this.write(name); s.claim({ x: left - 2, y: y - fs * 0.75, w: x - left + name.w + 4, h: fs * 1.5 }); if (end + 10 < right) s.claim({ x: end + 10, y: y - fs * 0.7, w: right - end - 10, h: fs * 1.4 }); } else this.names.push(name);
  }

  /** what is said at the right end of a header; returns where it begins */
  private aside(n: Node, left: number, right: number, nameX: number, y: number, fs: number, alpha: number): number {
    const s = this.s, ctx = s.ctx, t = n.thing, small = font(clamp(fs - 2, 10, 12), 400);
    let end = right;
    ctx.globalAlpha = alpha;
    if (t?.state === 'bad' || t?.state === 'offline') {
      ctx.fillStyle = t.state === 'bad' ? C.bad : C.muted;
      ctx.beginPath(); ctx.arc(end - 3.5, y, 3, 0, 7); ctx.fill();
      end -= 14;
    }
    const least = nameX + Math.min(textW(ctx, n.name, font(fs, 600)), (right - left) * 0.6) + 14;
    let text = '';
    if (n.kind === 'drive') {
      const used = num(t?.attrs.usedGb), total = num(t?.attrs.totalGb);
      if (used !== undefined && total) {
        const free = `${fmtDisk(Math.max(0, total - used))} free`, w = clamp((right - left) * 0.16, 34, 84);
        if (end - w > least) { this.usage(end - w, y - 1.5, w, 3, used / total); end -= w + 9; }
        text = free;
      }
      const mount = str(t?.attrs.mount);
      if (mount && mount !== n.name) { const both = text ? `${mount}  ·  ${text}` : mount; if (end - textW(ctx, both, small) > least) text = both; }
    } else if (n.kind === 'machine') text = t?.state === 'offline' ? 'offline' : t?.summary ?? '';
    else if (n.kind === 'file') text = fmtSize(bytesOf(t!));
    else if (n.kind === 'app') text = '';
    else if (n.open > 0.5) {
      const count = num(t?.attrs.files);
      text = n.kind === 'pin' ? '' : [str(t?.attrs.branch), count ? `${count} files` : '', n.last ? agoShort(this.k.now - n.last) : ''].filter(Boolean).join('  ·  ');
    }
    const w = text ? textW(ctx, text, small) : 0;
    if (w && end - w > least) {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = C.muted;
      if (ctx.font !== small) ctx.font = small;
      ctx.fillText(text, end - w, y + 0.5);
      end -= w;
    }
    return end;
  }

  private usage(x: number, y: number, w: number, h: number, share: number) {
    const ctx = this.s.ctx, a = ctx.globalAlpha;
    ctx.fillStyle = C.text;
    ctx.globalAlpha = a * 0.1;
    ctx.beginPath(); ctx.roundRect(x, y, w, h, h / 2); ctx.fill();
    ctx.globalAlpha = a * (share > 0.92 ? 0.85 : 0.45);
    ctx.beginPath(); ctx.roundRect(x, y, Math.max(h, w * clamp(share, 0, 1)), h, h / 2); ctx.fill();
    ctx.globalAlpha = a;
  }

  /** what a closed box says about itself below its name */
  private face(n: Node, a: Life, q: Quad, alpha: number, px: number) {
    const s = this.s, ctx = s.ctx, w = this.weight(n), t = n.thing;
    alpha *= 0.25 + 0.75 * w;
    if (alpha < 0.02 || n.pw < 46 || n.ph < 34 || n.kind === 'more' || n.kind === 'dock' || n.kind === 'machine') return;
    const { fs, y } = this.headline(n, q, px), pad = clamp(n.pw * 0.03, 5, 14), low = q.y1 - pad;
    const f = (y - q.y0) / Math.max(1, q.y1 - q.y0), x0 = q.x0 + (q.x3 - q.x0) * f + pad, x1 = q.x1 + (q.x2 - q.x1) * f - pad;
    const second = y + fs * 0.7 + 8;
    ctx.globalAlpha = alpha;
    if (n.kind === 'file') { this.preview(n, a, x0, x1, y + fs * 0.75 + 4, low, alpha); return; }
    const small = font(clamp(fs - 2, 10, 12), 400);
    let text = '';
    if (n.kind === 'app') text = t?.state === 'running' ? 'running' : t?.state ?? '';
    else if (n.kind === 'drive') { if (x1 - x0 <= 170) { const u = num(t?.attrs.usedGb), g = num(t?.attrs.totalGb); text = u !== undefined && g ? `${fmtDisk(Math.max(0, g - u))} free` : str(t?.attrs.mount) ?? ''; } }
    else { const c = num(t?.attrs.files), k = n.kids.reduce((m, x) => m + (x.kind === 'more' ? x.more : 1), 0), what = n.kind === 'pin' ? 'project' : 'part'; text = [c ? `${c} files` : k ? `${k} ${what}${k > 1 ? 's' : ''}` : '', n.last ? agoShort(this.k.now - n.last) : ''].filter(Boolean).join(' · '); }
    if (text && second + 6 < low) {
      const says = fit(ctx, text, x1 - x0, small);
      if (says) { ctx.fillStyle = heatOf(n.last, this.k.now) > 0.5 && n.kind !== 'app' && n.kind !== 'drive' ? C.text2 : C.muted; if (ctx.font !== small) ctx.font = small; ctx.fillText(says, x0, second); }
    }
    if (n.kind === 'app') { if (t?.state === 'running' && x1 - x0 > 40) { ctx.fillStyle = C.ok; ctx.globalAlpha = alpha * 0.8; ctx.beginPath(); ctx.arc(x1 - 2, y, 2.5, 0, 7); ctx.fill(); } return; }
    if (low - second < 18) return;
    if (n.kind === 'drive') {
      const used = num(t?.attrs.usedGb), total = num(t?.attrs.totalGb);
      // a wide one has the bar in its header
      const bar = used !== undefined && !!total && x1 - x0 <= 170, top = text ? second + 11 : y + fs * 0.75 + 8;
      if (bar) this.usage(x0, low - 3, x1 - x0, 3, used / total);
      const floor = bar ? low - 9 : low;
      if (floor - top > 22 && x1 - x0 > 84 && n.kids.length) this.inside(n, x0, x1, top, floor, alpha);
      return;
    }
    // room for more: what lies in it, as faint tiles with names
    if (low - second > 34 && x1 - x0 > 84 && n.kids.length) { this.inside(n, x0, x1, second + 11, low, alpha); return; }
    // one bar per part, as high as it is recent; folders with files: what kinds they are
    const kids = n.kids, m = Math.min(kids.length, Math.floor((x1 - x0) / 5));
    if (!m) return;
    const step = Math.min(9, (x1 - x0) / m), top = Math.min(low - second - 8, 22);
    for (let i = 0; i < m; i++) {
      const c = kids[i], h = livelyOf(c.last, this.k.now);
      ctx.globalAlpha = alpha * (0.22 + h * 0.5);
      ctx.fillStyle = c.kind === 'file' ? `rgb(${typeRgb(c.name)})` : C.text2;
      const high = c.kind === 'file' ? 3 : 2 + top * h;
      ctx.fillRect(x0 + i * step, low - high, step - 2, high);
    }
  }

  /** the first parts of a closed box, line by line; where an agent stands they step back */
  private inside(n: Node, x0: number, x1: number, y0: number, y1: number, alpha: number) {
    const s = this.s, ctx = s.ctx, fo = font(10.5, 400), high = 17, gap = 4, chips = this.k.chips;
    let x = x0, y = y0;
    for (const c of n.kids) {
      if (c.kind === 'more') continue;
      const text = fit(ctx, c.name, Math.min(92, x1 - x0 - 12), fo);
      if (!text) continue;
      const w = textW(ctx, text, fo) + 12;
      if (x + w > x1 && x > x0) { x = x0; y += high + gap; }
      if (y + high > y1) break;
      const a = lifeOf(c);
      let hit = 0;
      for (const b of chips) if (b.x < x + w + 3 && b.x + b.w > x - 3 && b.y < y + high + 2 && b.y + b.h > y - 2) { hit = 1; break; }
      if (a.hush !== hit) { a.hush = s.reduced ? hit : clamp(a.hush + Math.sign(hit - a.hush) * s.dt * 6, 0, 1); s.busy(); }
      const show = alpha * (1 - a.hush), fresh = heatOf(c.last, this.k.now);
      if (show > 0.02) {
        ctx.globalAlpha = show * (0.045 + fresh * 0.05);
        ctx.fillStyle = C.text;
        ctx.beginPath(); ctx.roundRect(x, y, w, high, 4); ctx.fill();
        ctx.globalAlpha = show * (0.88 + fresh * 0.12);
        ctx.fillStyle = C.muted;
        if (ctx.font !== fo) ctx.font = fo;
        ctx.fillText(text, x + 6, y + high / 2 + 0.5);
      }
      x += w + gap;
    }
  }

  /** a file's tile: the picture or the first lines below its name */
  private preview(n: Node, a: Life, x0: number, x1: number, y0: number, y1: number, alpha: number) {
    const s = this.s, ctx = s.ctx, w = x1 - x0, h = y1 - y0, t = n.thing;
    if (!t || w < 56 || h < 32) return;
    const src = str(t.attrs.image), head = str(t.attrs.head);
    if (!src && !head) { if (this.k.calm && t.attrs.head === undefined) this.ask(n, 'thumb', 1.5); return; }
    const pic = src ? this.thumbs.picture(src) : this.sheet(n.key, head!, w < 190);
    if (!pic) return;
    ctx.globalAlpha = alpha * 0.92;
    if (src) {
      const k = Math.min(w / pic.width, h / pic.height, 1.5);
      ctx.drawImage(pic, x0 + (w - pic.width * k) / 2, y0 + (h - pic.height * k) / 2, pic.width * k, pic.height * k);
      return;
    }
    // a page is cut off at the bottom, between two lines
    const step = w < 190 ? 34 : 20, sh = Math.min(pic.height, Math.floor((pic.width * h) / w / step) * step);
    if (sh < step) return;
    ctx.drawImage(pic, 0, 0, pic.width, sh, x0, y0, w, (w * sh) / pic.width);
  }

  /** the first lines of a file on a clear ground, so that they stand on the tile itself; small: fewer and larger ones */
  private sheet(key: string, head: string, small: boolean): HTMLCanvasElement {
    const k = small ? 1.7 : 1, id = key + (small ? '\0s' : ''), had = this.sheets.get(id);
    if (had?.head === head) return had.pic;
    const pic = document.createElement('canvas');
    pic.width = 360; pic.height = 480;
    const g = pic.getContext('2d')!;
    g.textBaseline = 'top';
    let y = 2;
    for (const raw of head.split('\n')) {
      if (y > 480) break;
      const l = raw.replace(/\t/g, '  ').trimEnd(), title = /^#{1,3}\s/.test(l);
      g.font = `${title ? '600 ' : ''}${(title ? 16 : 14.5) * k}px ${F_MONO}`;
      g.fillStyle = title ? C.text : COMMENT.test(l) ? C.muted : C.text2;
      g.fillText(l.slice(0, 60), 0, y);
      y += 20 * k;
    }
    if (this.sheets.size >= 160) this.sheets.delete(this.sheets.keys().next().value!);
    this.sheets.delete(id);
    this.sheets.set(id, { head, pic });
    return pic;
  }

  private picture(src: string): { im: CanvasImageSource; w: number; h: number } | null {
    const had = this.pictures.get(src);
    if (had instanceof HTMLCanvasElement) return { im: had, w: had.width, h: had.height };
    if (had !== undefined) return had && had.complete && had.naturalWidth && !isVector(src) ? { im: had, w: had.naturalWidth, h: had.naturalHeight } : null;
    if (this.pictures.size > 24) this.pictures.delete(this.pictures.keys().next().value!);
    const im = new Image();
    im.decoding = 'async';
    im.onload = () => { if (isVector(src)) this.pictures.set(src, flatten(im, im.naturalWidth || 400, im.naturalHeight || 300, 2000, src)); this.ready(); };
    im.onerror = () => { this.pictures.set(src, null); };
    im.src = src;
    this.pictures.set(src, im);
    return null;
  }

  /** an opened file: its picture, its first lines, or as many bars as it has lines */
  private page(n: Node, q: Quad, alpha: number) {
    const s = this.s, ctx = s.ctx, t = n.thing;
    if (!t || alpha < 0.02) return;
    const px = this.scale(n.live), r = n.live, tl = s.view.at(r.x, r.y);
    // whole box, also where it leaves the view: the text must not slide along with the cut
    const W = r.w * px, H = r.h * px, pad = clamp(W * 0.03, 8, 40), { fs } = this.headline(n, q, px);
    const x0 = tl.x + pad, y0 = tl.y + Math.max(n.head * px, fs * 2 + 6) + pad * 0.3, w = W - 2 * pad, h = H - (y0 - tl.y) - pad;
    if (w < 40 || h < 20) return;
    ctx.globalAlpha = alpha;
    const src = str(t.attrs.image), head = str(t.attrs.head);
    if (src) {
      let im = this.picture(src);
      if (!im) { const p = this.thumbs.picture(src); if (p) im = { im: p, w: p.width, h: p.height }; }
      if (im) { const k = Math.min(w / im.w, h / im.h), iw = im.w * k, ih = im.h * k; ctx.imageSmoothingQuality = 'high'; ctx.drawImage(im.im, x0 + (w - iw) / 2, y0 + (h - ih) / 2, iw, ih); return; }
      return;
    }
    const size = clamp(w / 52, 4, 44), step = size * 1.5;
    const from = Math.max(0, Math.floor((-20 - y0) / step)), to = Math.min(Math.floor(h / step), Math.ceil((s.view.h + 20 - y0) / step));
    if (head) {
      const lines = head.split('\n'), fo = `${size.toFixed(1)}px ${F_MONO}`, cols = Math.floor(w / (size * 0.55));
      ctx.font = fo;
      for (let i = from; i < Math.min(to, lines.length); i++) {
        const text = lines[i].replace(/\t/g, '    ').slice(0, cols);
        if (!text) continue;
        ctx.fillStyle = COMMENT.test(text) ? C.muted : C.text2;
        ctx.fillText(text, x0, y0 + (i + 0.5) * step);
      }
      return;
    }
    const total = num(t.attrs.lines) ?? Math.max(1, Math.round((bytesOf(t) || 600) / 34));
    ctx.fillStyle = C.text2;
    ctx.globalAlpha = alpha * 0.16;
    for (let i = from; i < Math.min(to, total); i++) {
      const at = (hashStr(n.key + ':' + i) % 4) * 0.05 * w, len = (0.25 + ((hashStr(n.key + '/' + i) % 100) / 100) * 0.55) * w;
      ctx.fillRect(x0 + at, y0 + i * step + step * 0.35, len, Math.max(1, size * 0.4));
    }
  }

  /** open, but nothing to show: empty, or still being listed */
  private hollow(n: Node, a: Life, q: Quad, alpha: number, px: number) {
    const s = this.s, ctx = s.ctx, { y, fs } = this.headline(n, q, px);
    if (alpha < 0.02) return;
    const top = y + fs + 6, mid = (Math.max(top, 0) + Math.min(q.y1, s.view.h)) / 2, cx = (Math.max(q.x0, 0) + Math.min(q.x1, s.view.w)) / 2;
    const failed = unread(n), waits = !n.listed && !failed && !!n.id && a.tries < 2;
    if (!waits) {
      const fo = font(12, 400), text = failed ? 'could not be read' : n.listed ? 'empty' : n.id ? 'not listed' : '';
      ctx.globalAlpha = alpha * 0.9; ctx.fillStyle = C.muted; ctx.font = fo;
      if (text) ctx.fillText(text, cx - textW(ctx, text, fo) / 2, mid);
      return;
    }
    // a few tiles where the contents will be, a light passing over them
    const w = Math.min(q.x1, s.view.w + 200) - Math.max(q.x0, -200), h = Math.min(q.y1, s.view.h + 200) - top, pad = clamp(w * 0.03, 6, 16);
    const cols = clamp(Math.round(w / 130), 2, 6), rows = clamp(Math.round(h / 74), 1, 4), cw = (w - pad * (cols + 1)) / cols, ch = Math.min(64, (h - pad * (rows + 1)) / rows);
    if (ch < 6 || cw < 6) return;
    ctx.fillStyle = C.text;
    for (let i = 0; i < cols * rows; i++) {
      const c = i % cols, r = (i / cols) | 0, wave = s.reduced ? 0.5 : 0.5 + 0.5 * Math.sin(s.t * 3.4 - (c + r) * 0.8);
      ctx.globalAlpha = alpha * (0.035 + wave * 0.05);
      ctx.beginPath(); ctx.roundRect(Math.max(q.x0, -200) + pad + c * (cw + pad), top + pad + r * (ch + pad), cw, ch, 6); ctx.fill();
    }
    if (!s.reduced) s.ambient();
  }

  private ghost(g: Ghost) {
    const q = this.s.view.quad(g.rect);
    if (!q || q.x1 - q.x0 < 3) return;
    this.s.ctx.globalAlpha = 1 - g.age / 0.35;
    this.s.ctx.fillStyle = tone(g.lum);
    this.s.view.trace(this.s.ctx, q, 6);
    this.s.ctx.fill();
  }

  // ───────────────────────── names ─────────────────────────

  private write(m: Name) {
    const ctx = this.s.ctx;
    ctx.globalAlpha = m.a;
    ctx.fillStyle = m.color;
    if (ctx.font !== m.font) ctx.font = m.font;
    ctx.fillText(m.text, m.x, m.y);
  }

  /** names on closed tiles step back softly where an agent's chip lies */
  private writeNames() {
    const s = this.s, chips = this.k.chips;
    for (const m of this.names) {
      const a = lifeOf(m.n);
      let hit = 0;
      for (const c of chips) if (c.x < m.x + m.w + 2 && c.x + c.w > m.x - 2 && c.y < m.y + 7 && c.y + c.h > m.y - 7) { hit = 1; break; }
      if (a.hush !== hit) { a.hush = s.reduced ? hit : clamp(a.hush + Math.sign(hit - a.hush) * s.dt * 6, 0, 1); s.busy(); }
      m.a *= 1 - a.hush * 0.85;
      this.write(m);
    }
  }

  /** a line around what is selected or pointed at elsewhere; what fills the view needs none */
  mark(s: Stage, n: Node, alpha: number, breathe: boolean) {
    const q = s.view.quad(n.live);
    if (!q || n.frame !== s.frame) return;
    const w = s.area.r - s.area.l, h = s.area.b - s.area.t;
    let a = alpha * clamp((0.82 - Math.max(n.pw / w, n.ph / h)) * 6, breathe ? 0.4 : 0, 1);
    if (breathe && !s.reduced) { a *= 0.7 + 0.3 * Math.sin(s.t * 4); s.ambient(); }
    if (a < 0.02) return;
    const o = 2.5, ctx = s.ctx;
    ctx.globalAlpha = 1;
    s.view.trace(ctx, { x0: q.x0 - o, x1: q.x1 + o, y0: q.y0 - o, x2: q.x2 + o, x3: q.x3 - o, y1: q.y1 + o }, clamp(Math.min(n.pw, n.ph) * 0.07, 2.5, 13) + o);
    ctx.strokeStyle = rgba(RGB.text, a * 0.22); ctx.lineWidth = 5; ctx.stroke();
    ctx.strokeStyle = rgba(RGB.text, a * 0.85); ctx.lineWidth = 1.5; ctx.stroke();
    ctx.lineWidth = 1;
  }

  /** the box under a point: the innermost one that is large enough to be meant */
  hit(s: Stage, x: number, y: number, touch: boolean): { n: Node; head: boolean } | null {
    const least = touch ? 26 : 9, slop = touch ? 14 : 0;
    let n: Node = s.world.root, found: Node | null = null;
    for (;;) {
      let next: Node | null = null, near = slop + 1;
      for (let i = n.kids.length - 1; i >= 0; i--) {
        const c = n.kids[i];
        if (c.frame !== s.frame || c.shown < 0.3) continue;
        const q = s.view.quad(c.live);
        if (!q) continue;
        if (inQuad(q, x, y)) { next = c; break; }
        // a finger beside a small tile means the tile
        const d = Math.max(Math.min(q.x0, q.x3) - x, x - Math.max(q.x1, q.x2), q.y0 - y, y - q.y1);
        if (d < near && Math.max(c.pw, c.ph) < 160) { near = d; next = c; }
      }
      if (!next) break;
      if (Math.min(next.pw, next.ph) < least && next.kind !== 'app') break;
      if (next.kind !== 'dock') found = next;
      n = next;
      if (next.open < 0.5) break;
    }
    if (!found) return null;
    const q = s.view.quad(found.live)!, { y: hy, fs } = this.headline(found, q, this.scale(found.live));
    return { n: found, head: y < hy + fs + 4 };
  }
}
