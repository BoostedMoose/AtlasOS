// Colours and small drawing helpers of the map. The surfaces are quiet, so that colour always means something:
// an agent, a state, or something that has just changed.
import { C, RGB } from '../atlas/util.ts';

export { C, RGB, F_MONO, F_SANS, clamp, lerp, ease, smooth, hashStr, num, str, fmtAgo, agoShort, fmtDur, fmtSize, fmtDisk, bytesOf, lastOf } from '../atlas/util.ts';

/** One colour per agent, as "r,g,b". Amber, orange and red are missing on purpose: they mean "waits for you" and "failed". Neighbours in the list are far apart. */
export const AGENT_RGB = ['97,209,194', '167,139,250', '163,230,53', '244,114,182', '96,165,250', '203,213,225', '232,121,249', '74,222,128', '103,232,249', '129,140,248'] as const;

/** Hands out agent colours: as long as there are colours left, no two agents on the map share one. */
export class Palette {
  private of = new Map<string, number>();
  /** call with the agents on the map, oldest first; an agent keeps its colour while it is there */
  assign(ids: string[]) {
    const live = new Set(ids);
    for (const id of [...this.of.keys()]) if (!live.has(id)) this.of.delete(id);
    for (const id of ids) {
      if (this.of.has(id)) continue;
      const used = AGENT_RGB.map((_, i) => [...this.of.values()].filter((v) => v === i).length);
      this.of.set(id, used.indexOf(Math.min(...used)));
    }
  }
  rgb(id: string): string { return AGENT_RGB[this.of.get(id) ?? 0]; }
}
/** the one palette of the page: the map and the panels give an agent the same colour */
export const palette = new Palette();

/** surfaces from the ground up */
export const SURFACE = { ground: C.ground, machine: '#121215', panel: '#17171b', card: '#1d1d22', tile: '#25252b', tileHi: '#2f2f37', line: 'rgba(255,255,255,.07)', lineHi: 'rgba(255,255,255,.16)' } as const;

export const rgba = (rgb: string, a: number) => `rgba(${rgb},${a < 0 ? 0 : a > 1 ? 1 : +a.toFixed(3)})`;

const TYPE_RGB: [RegExp, string][] = [
  [/\.(ts|tsx|js|jsx|mjs|cjs|vue|svelte)$/i, '96,165,250'],
  [/\.(py|rb|lua|sh|ps1|bat|cmd)$/i, '163,230,53'],
  [/\.(c|h|cpp|hpp|cc|rs|go|java|kt|cs|swift|zig|asm|s)$/i, '167,139,250'],
  [/\.(css|scss|less|html|svg)$/i, '244,114,182'],
  [/\.(json|ya?ml|toml|ini|xml|cfg|conf|lock|dts|dtsi)$/i, '148,163,184'],
  [/\.(md|txt|rst|pdf|docx?|odt|rtf|tex)$/i, '226,232,240'],
  [/\.(png|jpe?g|gif|webp|bmp|ico|heic|tiff?|mp4|mov|mkv|webm|mp3|wav|flac|ogg)$/i, '251,146,96'],
  [/\.(kicad_\w+|step|stp|stl|3mf|gcode|gbr|dxf|blend|obj|glb|fbx)$/i, '97,209,194'],
];
/** a faint tint by kind of file, so that a folder can be read at a glance */
export const typeRgb = (name: string): string => TYPE_RGB.find(([re]) => re.test(name))?.[1] ?? RGB.muted;

/** a soft round glow, prepared once per colour */
const glows = new Map<string, HTMLCanvasElement>();
export function glow(ctx: CanvasRenderingContext2D, rgb: string, x: number, y: number, r: number, a: number) {
  if (a <= 0.01 || r < 1) return;
  let g = glows.get(rgb);
  if (!g) {
    g = document.createElement('canvas');
    g.width = g.height = 96;
    const c = g.getContext('2d')!, gr = c.createRadialGradient(48, 48, 0, 48, 48, 48);
    gr.addColorStop(0, `rgba(${rgb},.9)`);
    gr.addColorStop(0.25, `rgba(${rgb},.38)`);
    gr.addColorStop(0.6, `rgba(${rgb},.09)`);
    gr.addColorStop(1, `rgba(${rgb},0)`);
    c.fillStyle = gr;
    c.fillRect(0, 0, 96, 96);
    glows.set(rgb, g);
  }
  const was = ctx.globalCompositeOperation, alpha = ctx.globalAlpha;
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = Math.min(1, a) * alpha;
  ctx.drawImage(g, x - r, y - r, r * 2, r * 2);
  ctx.globalCompositeOperation = was;
  ctx.globalAlpha = alpha;
}

/** A value with inertia, critically damped: pulls to its target without overshoot (bounce > 0: with a little). */
export class Spring {
  v: number;
  vel = 0;
  constructor(v = 0) { this.v = v; }
  /** time: about how long it takes, s. true: still moving */
  to(target: number, dt: number, time = 0.35, bounce = 0): boolean {
    if (dt <= 0) return Math.abs(target - this.v) > 1e-4;
    const w = 4.6 / time, z = 1 - bounce;
    for (let left = Math.min(dt, 0.1); left > 1e-6; left -= 1 / 120) {
      const h = Math.min(left, 1 / 120);
      this.vel += (w * w * (target - this.v) - 2 * z * w * this.vel) * h;
      this.v += this.vel * h;
    }
    return true;
  }
  settled(target: number, eps: number) {
    if (Math.abs(target - this.v) > eps || Math.abs(this.vel) > eps * 8) return false;
    this.v = target; this.vel = 0;
    return true;
  }
}

const widths = new Map<string, number>();
/** text width in px, remembered */
export function textW(ctx: CanvasRenderingContext2D, s: string, font: string): number {
  const k = font + '\u0001' + s;
  let w = widths.get(k);
  if (w === undefined) {
    if (ctx.font !== font) ctx.font = font;
    w = ctx.measureText(s).width;
    if (widths.size > 20_000) widths.clear();
    widths.set(k, w);
  }
  return w;
}
/** the longest start of s, with an ellipsis, that fits; '' when not even two letters do */
export function fit(ctx: CanvasRenderingContext2D, s: string, max: number, font: string): string {
  if (textW(ctx, s, font) <= max) return s;
  let lo = 0, hi = s.length - 1;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (textW(ctx, s.slice(0, m) + '…', font) <= max) lo = m; else hi = m - 1;
  }
  return lo < 2 ? '' : s.slice(0, lo).replace(/[\s.,_·-]+$/, '') + '…';
}

/** the agents on the map, oldest first: whoever shows agents calls palette.assign with this before asking for colours */
export function agentIds(things: Iterable<{ id: string; kind: string; attrs: Record<string, unknown> }>): string[] {
  const at = (a: Record<string, unknown>) => (typeof a.startedAt === 'number' ? a.startedAt : 0);
  return [...things].filter((t) => t.kind === 'agent').sort((a, b) => at(a.attrs) - at(b.attrs) || (a.id < b.id ? -1 : 1)).map((t) => t.id);
}
