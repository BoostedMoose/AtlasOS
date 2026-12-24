// How the relation lines look: strokes, comets, chevrons, names at the edge and the card of the line under the pointer.
import type { Box, Pt, Stage } from './types.ts';
import { C, F_SANS, RGB, clamp, fit, glow, smooth, textW } from './theme.ts';
import { curve, lengthOf, piece, pointAt, slopeAt } from './links-geo.ts';
import type { Curve } from './links-geo.ts';
import type { Words } from './links-model.ts';
import { OPEN_DASH, STYLE } from './links-rules.ts';
import type { Look } from './links-rules.ts';

const channels = (rgb: string) => rgb.split(',').map(Number);
function mix(a: string, b: string, t: number): string {
  const p = channels(a), q = channels(b);
  return p.map((v, i) => Math.round(v + (q[i] - v) * t)).join(',');
}

/** thin lines are cool and grey: colour is for agents */
const COOL = mix(RGB.text2, RGB.blue, 0.38), COOL_HI = mix(RGB.text, RGB.blue, 0.22);
export const RGB_OF: Record<Exclude<Look, 'agent'>, string> = { work: RGB.text, data: COOL, tie: RGB.muted };

/** colours from the one end to the other, made once per pair: a gradient without a gradient */
const STEPS = 12;
const ramps = new Map<string, string[]>();
export function rampOf(a: string, b: string): string[] {
  const k = a + '>' + b;
  let r = ramps.get(k);
  if (!r) ramps.set(k, (r = Array.from({ length: STEPS }, (_, i) => `rgb(${mix(a, b, i / (STEPS - 1))})`)));
  return r;
}

export interface Paint {
  c: Curve;
  look: Look;
  /** pending: dashed */
  open: boolean;
  alpha: number;
  /** 0..1: how much of it is drawn, from its start */
  grow: number;
  /** 0..1: the owner looks at it */
  lit: number;
  rgbA: string;
  rgbB: string;
  /** an end lies off the screen: fade there */
  offA: boolean;
  offB: boolean;
  /** more than one relation in this line */
  many: number;
}

const SOLID: number[] = [];
const cut = curve(), p: Pt = { x: 0, y: 0 }, d: Pt = { x: 0, y: 0 };

/** 1 well inside the free part of the screen, 0 at its edge */
function inner(s: Stage, x: number, y: number): number {
  const a = s.area, m = s.phone ? 44 : 80;
  return smooth(clamp(Math.min(x - a.l, a.r - x, y - a.t, a.b - y) / m, 0, 1));
}

function run(ctx: CanvasRenderingContext2D, c: Curve) {
  ctx.beginPath();
  ctx.moveTo(c[0], c[1]);
  ctx.bezierCurveTo(c[2], c[3], c[4], c[5], c[6], c[7]);
  ctx.stroke();
}

export function stroke(s: Stage, L: Paint) {
  const ctx = s.ctx, agent = L.look === 'agent', off = L.offA || L.offB;
  const len = lengthOf(L.c), end = L.grow;
  if (end <= 0.01) return;
  // how each kind looks: the table in links-rules.ts, which the legend shows too
  const style = STYLE[L.look];
  const width = style.width + L.lit * style.lit + Math.min(1.2, (L.many - 1) * 0.35);
  const dash = L.open ? OPEN_DASH : style.dash.length ? style.dash : SOLID;
  const ramp = agent ? rampOf(L.rgbA, L.rgbB) : null;
  ctx.lineCap = style.round && !L.open ? 'round' : 'butt';
  ctx.setLineDash(dash);
  const whole = end >= 1 ? L.c : piece(L.c, 0, end, cut);
  if (!ramp && !off) {
    ctx.strokeStyle = L.lit > 0.5 && L.look !== 'work' ? `rgb(${COOL_HI})` : `rgb(${L.rgbA})`;
    ctx.globalAlpha = L.alpha;
    ctx.lineWidth = width;
    run(ctx, whole);
  } else {
    if (ramp && !off) {
      // a wide faint stroke below stands in for a glow
      ctx.strokeStyle = ramp[STEPS >> 1];
      ctx.globalAlpha = L.alpha * (0.09 + 0.08 * L.lit);
      ctx.lineWidth = width + 6;
      ctx.setLineDash(SOLID);
      run(ctx, whole);
      ctx.setLineDash(dash);
    }
    const n = off ? 14 : STEPS;
    if (!ramp) ctx.strokeStyle = `rgb(${L.rgbA})`;
    let at = 0;
    for (let i = 0; i < n; i++) {
      const t0 = (i / n) * end, t1 = ((i + 1) / n) * end;
      const c = piece(L.c, t0, t1, seg);
      pointAt(L.c, (t0 + t1) / 2, p);
      const a = L.alpha * (off ? inner(s, p.x, p.y) : 1);
      if (dash.length) { ctx.lineDashOffset = at; at += lengthOf(c); }
      if (a < 0.012) continue;
      if (ramp) ctx.strokeStyle = ramp[Math.min(STEPS - 1, Math.floor(((t0 + t1) / 2) * STEPS))];
      ctx.globalAlpha = a;
      // thicker where it starts: the direction can be read without an arrow
      ctx.lineWidth = agent ? width * (1.25 - 0.5 * t0) : width;
      run(ctx, c);
    }
    ctx.lineDashOffset = 0;
  }
  if (dash.length) ctx.setLineDash(SOLID);
  ctx.lineCap = 'butt';
  if (style.arrow && L.alpha > 0.2 && end > 0.98 && !L.offB && len > 26) chevron(ctx, L, ramp ? ramp[STEPS - 1] : L.lit > 0.5 ? `rgb(${COOL_HI})` : `rgb(${L.rgbA})`);
  ctx.globalAlpha = 1;
}
const seg = curve();

function chevron(ctx: CanvasRenderingContext2D, L: Paint, col: string) {
  pointAt(L.c, 1, p); slopeAt(L.c, 0.97, d);
  const l = Math.hypot(d.x, d.y) || 1, ux = d.x / l, uy = d.y / l, k = L.look === 'agent' ? 7 : 5.5, w = k * 0.62;
  ctx.globalAlpha = L.alpha;
  ctx.fillStyle = col;
  ctx.beginPath();
  ctx.moveTo(p.x + ux * 1.5, p.y + uy * 1.5);
  ctx.lineTo(p.x - ux * k - uy * w, p.y - uy * k + ux * w);
  ctx.lineTo(p.x - ux * k * 0.6, p.y - uy * k * 0.6);
  ctx.lineTo(p.x - ux * k + uy * w, p.y - uy * k - ux * w);
  ctx.closePath();
  ctx.fill();
}

/** something runs along the line: a bright head and a tail that thins out; at: 0..1 */
export function comet(s: Stage, L: Paint, at: number, back: boolean) {
  const ctx = s.ctx, len = lengthOf(L.c) || 1, tail = Math.min(0.3, 70 / len), n = 5;
  const env = Math.min(1, at / 0.12, (1 - at) / 0.12) * Math.max(0.6, L.alpha), t = back ? 1 - at : at, dir = back ? 1 : -1;
  const agent = L.look === 'agent';
  ctx.lineCap = 'round';
  for (let i = n - 1; i >= 0; i--) {
    const u0 = clamp(t + dir * tail * (i / n), 0, 1), u1 = clamp(t + dir * tail * ((i + 1) / n), 0, 1);
    if (u0 === u1) continue;
    const c = piece(L.c, Math.min(u0, u1), Math.max(u0, u1), seg);
    ctx.strokeStyle = agent ? rampOf(L.rgbA, L.rgbB)[Math.min(STEPS - 1, Math.floor(u0 * STEPS))] : `rgb(${RGB.text})`;
    ctx.globalAlpha = env * (1 - i / n) * 0.85 * inner(s, c[0], c[1]);
    ctx.lineWidth = 2.6 * (1 - i / (n + 2));
    run(ctx, c);
  }
  ctx.lineCap = 'butt';
  pointAt(L.c, t, p);
  const a = env * inner(s, p.x, p.y);
  ctx.globalAlpha = 1;
  glow(ctx, agent ? (t < 0.5 ? L.rgbA : L.rgbB) : RGB.text2, p.x, p.y, 13, a * 0.75);
  ctx.globalAlpha = a;
  ctx.fillStyle = C.text;
  ctx.beginPath(); ctx.arc(p.x, p.y, 1.9, 0, 6.2832); ctx.fill();
  ctx.globalAlpha = 1;
}

const F_CHIP = '500 10.5px ' + F_SANS, F_NUM = '600 10px ' + F_SANS;
const box: Box = { x: 0, y: 0, w: 0, h: 0 };

export function pill(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath(); ctx.roundRect(x, y, w, h, r);
}

/** a word on the line, where there is room for it; false: there was none */
export function chip(s: Stage, text: string, x: number, y: number, a: number, col: string, always = false): boolean {
  const ctx = s.ctx, num = text.length < 3, font = num ? F_NUM : F_CHIP, w = Math.max(16, textW(ctx, text, font) + (num ? 8 : 12)), h = 16;
  box.x = clamp(x - w / 2, s.area.l + 4, s.area.r - w - 4); box.y = clamp(y - h / 2, s.area.t + 4, s.area.b - h - 4); box.w = w; box.h = h;
  if (!s.claim({ ...box }) && !always) return false;
  ctx.globalAlpha = a;
  ctx.fillStyle = C.ground2; pill(ctx, box.x, box.y, w, h, 8); ctx.fill();
  ctx.strokeStyle = C.line2; ctx.lineWidth = 1; ctx.stroke();
  ctx.font = font; ctx.fillStyle = col; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, box.x + w / 2, box.y + h / 2 + 0.5);
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; ctx.globalAlpha = 1;
  return true;
}

/** the name of an end that lies off the screen, where the line leaves the view */
export function edgeName(s: Stage, L: Paint, atEnd: boolean, name: string, a: number) {
  let t = atEnd ? 1 : 0;
  for (let i = 0; i < 24; i++) {
    pointAt(L.c, t, p);
    if (Math.min(p.x - s.area.l, s.area.r - p.x, p.y - s.area.t, s.area.b - p.y) > 22) break;
    t += atEnd ? -1 / 24 : 1 / 24;
  }
  chip(s, fit(s.ctx, name, 150, F_CHIP), p.x, p.y, a, C.text2);
}

const F_NAME = '600 12px ' + F_SANS, F_VERB = '12px ' + F_SANS, F_NOTE = '11px ' + F_SANS;

export interface CardLine extends Words { rgbFrom: string | null; rgbTo: string | null; open: boolean }

function wrap(ctx: CanvasRenderingContext2D, text: string, max: number, lines: number): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest && out.length < lines) {
    if (textW(ctx, rest, F_NOTE) <= max || out.length === lines - 1) { out.push(fit(ctx, rest, max, F_NOTE)); break; }
    let k = fit(ctx, rest, max, F_NOTE).length - 1;
    const sp = rest.lastIndexOf(' ', k);
    if (sp > k * 0.5) k = sp;
    out.push(rest.slice(0, k).trim());
    rest = rest.slice(k).trim();
  }
  return out;
}

const cards = new Map<string, { w: number; h: number; rows: { x: CardLine; names: [string, string]; notes: string[] }[]; more: number }>();
/** what the line under the pointer is: both ends, how they belong together, and why it is believed */
/** hints: lines below the relations, e.g. why the line is shown */
export function card(s: Stage, key: string, make: () => CardLine[], x: number, y: number, a: number, hints: string[]) {
  const ctx = s.ctx, pad = 11, max = Math.min(340, s.area.r - s.area.l - 20) - pad * 2;
  const k = key + '|' + max + '|' + hints.join('|');
  let m = cards.get(k);
  if (!m) {
    const all = make(), rows = all.slice(0, 4).map((r) => {
      const v = textW(ctx, r.verb, F_VERB) + 12, room = max - v, wf = textW(ctx, r.from, F_NAME), wt = textW(ctx, r.to, F_NAME);
      const mf = wf + wt <= room ? wf : Math.max(room / 2, room - wt), f = fit(ctx, r.from, mf, F_NAME);
      return { x: r, names: [f, fit(ctx, r.to, room - Math.min(wf, mf), F_NAME)] as [string, string], notes: wrap(ctx, r.note, max, all.length > 1 ? 1 : 3) };
    });
    let w = Math.max(0, ...hints.map((t) => textW(ctx, t, F_NOTE))), h = pad * 2 - 4;
    for (const r of rows) {
      w = Math.max(w, textW(ctx, r.names[0], F_NAME) + textW(ctx, r.names[1], F_NAME) + textW(ctx, r.x.verb, F_VERB) + 12, ...r.notes.map((n) => textW(ctx, n, F_NOTE)));
      h += 17 + r.notes.length * 15 + 5;
    }
    if (all.length > 4) h += 17;
    h += hints.length * 16;
    if (cards.size > 60) cards.clear();
    cards.set(k, (m = { w: Math.min(max, w) + pad * 2, h, rows, more: all.length - rows.length }));
  }
  const gap = s.phone ? 30 : 16;
  const X = clamp(x - m.w / 2, s.area.l + 8, Math.max(s.area.l + 8, s.area.r - m.w - 8));
  const Y = y - gap - m.h >= s.area.t + 8 ? y - gap - m.h : Math.min(y + gap, s.area.b - m.h - 8);
  s.claim({ x: X, y: Y, w: m.w, h: m.h });
  ctx.globalAlpha = a;
  ctx.fillStyle = C.card2; pill(ctx, X, Y, m.w, m.h, 9); ctx.fill();
  ctx.strokeStyle = C.line2; ctx.lineWidth = 1; ctx.stroke();
  let ty = Y + pad + 8;
  for (const r of m.rows) {
    let tx = X + pad;
    ctx.font = F_NAME; ctx.fillStyle = r.x.rgbFrom ? `rgb(${r.x.rgbFrom})` : C.text; ctx.fillText(r.names[0], tx, ty);
    tx += textW(ctx, r.names[0], F_NAME) + 6;
    ctx.font = F_VERB; ctx.fillStyle = C.text2; ctx.fillText(r.x.verb, tx, ty);
    tx += textW(ctx, r.x.verb, F_VERB) + 6;
    ctx.font = F_NAME; ctx.fillStyle = r.x.rgbTo ? `rgb(${r.x.rgbTo})` : C.text; ctx.fillText(r.names[1], tx, ty);
    ty += 16;
    ctx.font = F_NOTE; ctx.fillStyle = C.muted;
    for (const n of r.notes) { ctx.fillText(n, X + pad, ty); ty += 15; }
    ty += 6;
  }
  ctx.font = F_NOTE; ctx.fillStyle = C.text2;
  if (m.more > 0) { ctx.fillText(`and ${m.more} more`, X + pad, ty); ty += 17; }
  for (const t of hints) { ctx.fillText(fit(ctx, t, m.w - pad * 2, F_NOTE), X + pad, ty); ty += 16; }
  ctx.globalAlpha = 1;
}
