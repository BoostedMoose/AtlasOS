// How agents look: tokens, their signs, the pills beside them, and the short effects of what they do.
import type { Verb } from '@atlas/protocol';
import { along, bend } from './agents-kin.ts';
import type { Mate, Mode } from './agents-model.ts';
import type { Quad, View } from './view.ts';
import { C, F_SANS, RGB, clamp, fit, glow, rgba, smooth, textW } from './theme.ts';

type Ctx = CanvasRenderingContext2D;
const TAU = Math.PI * 2;
const DARK = '16,16,20';

/** the outline of a token: round for Claude, six corners for Codex, a square for a local model */
export function shape(ctx: Ctx, provider: Mate['provider'], x: number, y: number, r: number) {
  ctx.beginPath();
  if (provider === 'claude') { ctx.arc(x, y, r, 0, TAU); return; }
  if (provider === 'local') { ctx.roundRect(x - r * 0.88, y - r * 0.88, r * 1.76, r * 1.76, r * 0.42); return; }
  const R = r * 1.06;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU, b = ((i + 1) / 6) * TAU, ax = Math.cos(a) * R, ay = Math.sin(a) * R, bx = Math.cos(b) * R, by = Math.sin(b) * R;
    const px = x + ax + (bx - ax) * 0.2, py = y + ay + (by - ay) * 0.2;
    if (i) ctx.quadraticCurveTo(x + ax, y + ay, px, py); else ctx.moveTo(px, py);
    ctx.lineTo(x + ax + (bx - ax) * 0.8, y + ay + (by - ay) * 0.8);
  }
  ctx.quadraticCurveTo(x + R, y, x + R - R * 0.1, y + R * 0.1732);
  ctx.closePath();
}

/** the sign of a provider, for a token that does nothing just now; u: half its size */
function mark(ctx: Ctx, provider: Mate['provider'], x: number, y: number, u: number) {
  ctx.beginPath();
  if (provider === 'claude') {
    for (let i = 0; i < 8; i++) { const a = (i / 8) * TAU + 0.2; ctx.moveTo(x + Math.cos(a) * u * 0.28, y + Math.sin(a) * u * 0.28); ctx.lineTo(x + Math.cos(a) * u, y + Math.sin(a) * u); }
  } else if (provider === 'codex') {
    ctx.moveTo(x - u * 0.35, y - u * 0.75); ctx.lineTo(x - u, y); ctx.lineTo(x - u * 0.35, y + u * 0.75);
    ctx.moveTo(x + u * 0.35, y - u * 0.75); ctx.lineTo(x + u, y); ctx.lineTo(x + u * 0.35, y + u * 0.75);
  } else {
    ctx.rect(x - u * 0.55, y - u * 0.55, u * 1.1, u * 1.1);
    for (const k of [-0.28, 0.28]) { ctx.moveTo(x + k * u, y - u); ctx.lineTo(x + k * u, y - u * 0.55); ctx.moveTo(x + k * u, y + u * 0.55); ctx.lineTo(x + k * u, y + u); }
  }
  ctx.stroke();
}

/** the sign of what is being done; t in seconds, still: without loops */
function sign(ctx: Ctx, verb: Verb, x: number, y: number, u: number, t: number, still: boolean) {
  ctx.beginPath();
  switch (verb) {
    case 'read': {
      ctx.moveTo(x - u * 0.8, y - u * 0.6); ctx.lineTo(x + u * 0.8, y - u * 0.6);
      ctx.moveTo(x - u * 0.8, y); ctx.lineTo(x + u * 0.8, y);
      ctx.moveTo(x - u * 0.8, y + u * 0.6); ctx.lineTo(x + u * 0.25, y + u * 0.6);
      break;
    }
    case 'edit':
      ctx.moveTo(x - u * 0.85, y + u * 0.85); ctx.lineTo(x - u * 0.6, y + u * 0.15); ctx.lineTo(x + u * 0.45, y - u * 0.9);
      ctx.lineTo(x + u * 0.9, y - u * 0.45); ctx.lineTo(x - u * 0.15, y + u * 0.6); ctx.closePath();
      break;
    case 'search':
      ctx.arc(x - u * 0.18, y - u * 0.18, u * 0.6, 0, TAU);
      ctx.moveTo(x + u * 0.28, y + u * 0.28); ctx.lineTo(x + u * 0.88, y + u * 0.88);
      break;
    case 'run':
      ctx.moveTo(x - u * 0.85, y - u * 0.6); ctx.lineTo(x - u * 0.2, y); ctx.lineTo(x - u * 0.85, y + u * 0.6);
      if (still || (t * 1.6) % 1 < 0.6) { ctx.moveTo(x + u * 0.1, y + u * 0.65); ctx.lineTo(x + u * 0.9, y + u * 0.65); }
      break;
    case 'web':
      ctx.arc(x, y, u * 0.88, 0, TAU);
      ctx.moveTo(x - u * 0.88, y); ctx.lineTo(x + u * 0.88, y);
      ctx.moveTo(x + u * 0.4, y); ctx.ellipse(x, y, u * 0.4, u * 0.88, 0, 0, TAU);
      break;
    case 'delegate':
      ctx.moveTo(x - u * 0.85, y); ctx.lineTo(x - u * 0.1, y); ctx.lineTo(x + u * 0.75, y - u * 0.65);
      ctx.moveTo(x - u * 0.1, y); ctx.lineTo(x + u * 0.75, y + u * 0.65);
      break;
    default:
      for (let i = -1; i <= 1; i++) { ctx.moveTo(x + i * u * 0.62 + 0.01, y); ctx.lineTo(x + i * u * 0.62, y); }
  }
  ctx.stroke();
}

export interface Look {
  provider: Mate['provider'];
  rgb: string;
  mode: Mode;
  /** null: its provider's sign */
  verb: Verb | null;
  /** 0..1 */
  a: number;
  /** selected or under the pointer */
  hot: boolean;
  /** offset of its loops, so that not all turn in step */
  phase: number;
}

export function token(ctx: Ctx, x: number, y: number, r: number, k: Look, t: number, still: boolean) {
  if (k.a < 0.02 || r < 1) return;
  const waits = k.mode === 'waiting', failed = k.mode === 'failed', quiet = k.mode === 'idle' || k.mode === 'done';
  const ring = waits ? RGB.warn : failed ? RGB.bad : k.rgb;
  const was = ctx.globalAlpha;
  ctx.globalAlpha = was * k.a * (quiet && !k.hot ? 0.62 : 1);
  if (!quiet || k.hot) glow(ctx, ring, x, y, r * (k.hot ? 2.7 : 2.1), waits ? 0.6 : k.hot ? 0.55 : 0.34);
  if (waits && !still) {
    // two slow rings, half a turn apart
    for (let i = 0; i < 2; i++) {
      const p = (t / 2.6 + i / 2 + k.phase) % 1;
      ctx.beginPath(); ctx.arc(x, y, r + 2 + p * r * 1.25, 0, TAU);
      ctx.strokeStyle = rgba(RGB.warn, 0.75 * (1 - p) * (1 - p)); ctx.lineWidth = 1.8; ctx.stroke();
    }
  }
  // a dark rim keeps the token apart from whatever lies under it
  shape(ctx, k.provider, x, y, r + 1.5);
  ctx.fillStyle = rgba(DARK, 0.95); ctx.fill();
  shape(ctx, k.provider, x, y, r * 0.82);
  ctx.fillStyle = waits ? C.warn : failed ? rgba(RGB.bad, 0.26) : rgba(k.rgb, quiet ? 0.1 : 0.36); ctx.fill();
  ctx.lineWidth = Math.max(1, r * 0.1);
  ctx.strokeStyle = waits ? C.warn : failed ? C.bad : rgba(k.rgb, quiet ? 0.55 : 0.95); ctx.stroke();

  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  if (k.mode === 'working') {
    const R = r + 2.5, a = still ? -Math.PI / 2 : (t * 2.1 + k.phase * TAU) % TAU;
    ctx.beginPath(); ctx.arc(x, y, R, 0, TAU); ctx.strokeStyle = rgba(k.rgb, 0.2); ctx.lineWidth = 2; ctx.stroke();
    ctx.beginPath(); ctx.arc(x, y, R, a, a + 1.9); ctx.strokeStyle = rgba(k.rgb, 1); ctx.lineWidth = 2.2; ctx.stroke();
  }
  const u = r * (r < 11 ? 0.46 : 0.4);
  ctx.lineWidth = Math.max(1.2, r * 0.125);
  if (waits || failed) {
    ctx.strokeStyle = waits ? '#17130a' : C.bad; ctx.lineWidth = Math.max(1.6, r * 0.19);
    ctx.beginPath(); ctx.moveTo(x, y - u * 0.95); ctx.lineTo(x, y + u * 0.2); ctx.moveTo(x, y + u * 0.95); ctx.lineTo(x, y + u * 0.96); ctx.stroke();
  } else if (k.mode === 'done') {
    ctx.strokeStyle = rgba(k.rgb, 1); ctx.lineWidth = Math.max(1.5, r * 0.16);
    ctx.beginPath(); ctx.moveTo(x - u * 0.8, y + u * 0.05); ctx.lineTo(x - u * 0.2, y + u * 0.65); ctx.lineTo(x + u * 0.85, y - u * 0.6); ctx.stroke();
  } else {
    ctx.strokeStyle = k.verb ? C.text : rgba(k.rgb, 1);
    if (k.verb) sign(ctx, k.verb, x, y, u, t + k.phase, still); else mark(ctx, k.provider, x, y, u);
  }
  if (k.hot) { ctx.beginPath(); ctx.arc(x, y, r + 5.5, 0, TAU); ctx.strokeStyle = rgba(RGB.text, 0.85); ctx.lineWidth = 1.4; ctx.stroke(); }
  ctx.globalAlpha = was;
}

/** how many subagents are folded into their agent, on the shoulder of its token; also "+4" beside those that are shown */
export function count(ctx: Ctx, x: number, y: number, r: number, text: string, rgb: string, a: number) {
  if (a < 0.02) return;
  const was = ctx.globalAlpha, font = `700 ${Math.max(9, Math.round(r * 1.15))}px ${F_SANS}`;
  ctx.globalAlpha = was * a;
  ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fillStyle = rgba(DARK, 0.97); ctx.fill(); ctx.lineWidth = 1.3; ctx.strokeStyle = rgba(rgb, 0.9); ctx.stroke();
  ctx.font = font; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = C.text; ctx.fillText(text, x, y + 0.5); ctx.textAlign = 'left';
  ctx.globalAlpha = was;
}

/** the living line from an agent to its subagent; glint: where its light is, 0..1, or -1 */
export function thread(ctx: Ctx, ax: number, ay: number, bx: number, by: number, near: boolean, rgb: string, a: number, hot: boolean, glint: number) {
  if (a < 0.02) return;
  const [cx, cy] = bend(ax, ay, bx, by, near);
  ctx.beginPath(); ctx.moveTo(ax, ay); ctx.quadraticCurveTo(cx, cy, bx, by);
  ctx.lineCap = 'round';
  ctx.lineWidth = 5; ctx.strokeStyle = rgba(rgb, (hot ? 0.22 : 0.12) * a); ctx.stroke();
  ctx.lineWidth = hot ? 2.2 : 1.7; ctx.strokeStyle = rgba(rgb, (hot ? 1 : 0.75) * a); ctx.stroke();
  if (glint < 0) return;
  along(ax, ay, bx, by, near, glint, at);
  const f = Math.sin(Math.PI * glint) * a;
  glow(ctx, rgb, at.x, at.y, 8, f);
  ctx.beginPath(); ctx.arc(at.x, at.y, 1.7, 0, TAU); ctx.fillStyle = rgba(RGB.text, 0.95 * f); ctx.fill();
}
const at = { x: 0, y: 0 };

/** the way of the subagents that circle their agent */
export function orbit(ctx: Ctx, x: number, y: number, rad: number, rgb: string, a: number) {
  if (a < 0.02) return;
  ctx.beginPath(); ctx.arc(x, y, rad, 0, TAU); ctx.lineWidth = 1; ctx.strokeStyle = rgba(rgb, 0.24 * a); ctx.stroke();
}

/** Atlas: a calm white orb; it breathes while it answers */
export function orb(ctx: Ctx, x: number, y: number, r: number, k: Look, t: number, still: boolean) {
  if (k.a < 0.02) return;
  const was = ctx.globalAlpha, on = k.mode === 'working', b = on && !still ? 0.5 + 0.5 * Math.sin(t * 2.2) : on ? 0.7 : 0;
  ctx.globalAlpha = was * k.a;
  glow(ctx, RGB.teal, x, y, r * (2.2 + b * 1.1), on ? 0.6 + b * 0.35 : 0.32);
  ctx.beginPath(); ctx.arc(x, y, r + 1, 0, TAU); ctx.fillStyle = rgba(DARK, 0.95); ctx.fill();
  ctx.lineWidth = 1.3; ctx.strokeStyle = rgba(RGB.teal, on ? 0.95 : 0.6); ctx.stroke();
  ctx.beginPath(); ctx.arc(x, y, r * (0.42 + b * 0.16), 0, TAU); ctx.fillStyle = rgba(RGB.text, on ? 1 : 0.8); ctx.fill();
  ctx.beginPath(); ctx.ellipse(x, y, r * 0.98, r * 0.34, -0.45, 0, TAU); ctx.lineWidth = 1.1; ctx.strokeStyle = rgba(RGB.text, on ? 0.6 : 0.32); ctx.stroke();
  if (k.hot) { ctx.beginPath(); ctx.arc(x, y, r + 5, 0, TAU); ctx.strokeStyle = rgba(RGB.text, 0.85); ctx.lineWidth = 1.4; ctx.stroke(); }
  ctx.globalAlpha = was;
}

/** several agents in a box too small for them: how many, and a share of the ring for each */
export function cluster(ctx: Ctx, x: number, y: number, r: number, of: Mate[], a: number, t: number, still: boolean) {
  const was = ctx.globalAlpha, waits = of.some((m) => m.mode === 'waiting'), n = of.length;
  ctx.globalAlpha = was * a;
  glow(ctx, waits ? RGB.warn : RGB.text2, x, y, r * 2.1, waits ? 0.55 : 0.16);
  if (waits && !still) {
    const p = (t / 2.6) % 1;
    ctx.beginPath(); ctx.arc(x, y, r + 3 + p * r * 1.2, 0, TAU); ctx.strokeStyle = rgba(RGB.warn, 0.75 * (1 - p) * (1 - p)); ctx.lineWidth = 1.8; ctx.stroke();
  }
  ctx.beginPath(); ctx.arc(x, y, r + 1.5, 0, TAU); ctx.fillStyle = rgba(DARK, 0.96); ctx.fill();
  ctx.lineCap = 'butt'; ctx.lineWidth = 3;
  const turn = still || !of.some((m) => m.mode === 'working') ? 0 : t * 0.35, gap = 0.12;
  for (let i = 0; i < n; i++) {
    const m = of[i];
    ctx.beginPath(); ctx.arc(x, y, r - 1, turn + (i / n) * TAU + gap, turn + ((i + 1) / n) * TAU - gap);
    ctx.strokeStyle = m.mode === 'waiting' ? C.warn : m.mode === 'failed' ? C.bad : rgba(m.rgb, m.mode === 'working' ? 1 : 0.45); ctx.stroke();
  }
  const font = `700 ${Math.round(r * 0.86)}px ${F_SANS}`;
  ctx.font = font; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = waits ? C.warn : C.text;
  ctx.fillText(String(n), x, y + 0.5);
  ctx.textAlign = 'left';
  ctx.globalAlpha = was;
}

// ── pills ──
const NAME = `600 12px ${F_SANS}`, LINE = `11px ${F_SANS}`, SMALL = `600 11px ${F_SANS}`, SAID = `10.5px ${F_SANS}`;
export interface Pill { name: string; line: string; /** "+12 −3" */ nums: string; w: number; h: number; /** a subagent's: all in one line; how far the name goes */ slim?: number }

/** what fits beside a token of radius r; level 1: the name, 2: also what it does */
export function pill(ctx: Ctx, m: Mate, line: string, level: 1 | 2, r: number, max: number): Pill {
  const pre = r + 9, end = 11, room = Math.max(40, max - pre - end);
  const name = fit(ctx, m.name, room, NAME) || m.name.slice(0, 3);
  if (level === 1) return { name, line: '', nums: '', w: pre + textW(ctx, name, NAME) + end, h: 22 };
  const cut = / [+−]\d+( −\d+)?$/.exec(line), nums = cut ? cut[0] : '', nw = nums ? textW(ctx, nums, LINE) : 0;
  const text = fit(ctx, cut ? line.slice(0, cut.index) : line, Math.max(30, room - nw), LINE);
  return { name, line: text, nums, w: pre + Math.max(textW(ctx, name, NAME), textW(ctx, text, LINE) + nw) + end, h: 34 };
}

/** the pill of a subagent: its name and what it does in one line */
export function slim(ctx: Ctx, m: Mate, line: string, level: 1 | 2, r: number, max: number): Pill {
  const pre = r + 7, end = 9, room = Math.max(40, max - pre - end), full = textW(ctx, m.name, SMALL);
  // the name comes first; what it does gets what is left, if that is enough to say something
  const name = full <= room ? m.name : fit(ctx, m.name, room, SMALL) || m.name.slice(0, 3), nw = textW(ctx, name, SMALL), left = room - nw - 7;
  const said = level === 2 && left >= 34 ? fit(ctx, line, left, SAID) : '';
  return { name, line: said, nums: '', w: pre + nw + (said ? 7 + textW(ctx, said, SAID) : 0) + end, h: 20, slim: nw };
}

/** drawn from the middle of the token outwards; w: how wide it is just now */
export function drawPill(ctx: Ctx, x: number, y: number, r: number, side: 1 | -1, p: Pill, w: number, k: Look) {
  if (k.a < 0.02 || w < r + 6) return;
  const was = ctx.globalAlpha, waits = k.mode === 'waiting', failed = k.mode === 'failed', quiet = k.mode === 'idle' || k.mode === 'done';
  ctx.globalAlpha = was * k.a * (quiet && !k.hot ? 0.7 : 1);
  const l = side > 0 ? x : x - w, t = y - p.h / 2;
  ctx.beginPath(); ctx.roundRect(l, t, w, p.h, Math.min(p.h / 2, 13));
  ctx.fillStyle = waits ? 'rgba(38,30,14,.95)' : rgba(DARK, 0.9); ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = waits ? rgba(RGB.warn, 0.85) : failed ? rgba(RGB.bad, 0.7) : rgba(k.rgb, k.hot ? 0.9 : 0.42); ctx.stroke();
  const open = w >= p.w - 1.5;
  if (!open) { ctx.save(); ctx.beginPath(); ctx.rect(l, t, w - 3, p.h); ctx.clip(); }
  const tx = side > 0 ? x + r + (p.slim === undefined ? 9 : 7) : l + (p.slim === undefined ? 11 : 9);
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  if (p.slim !== undefined) {
    ctx.font = SMALL; ctx.fillStyle = C.text; ctx.fillText(p.name, tx, y + 0.5);
    if (p.line) { ctx.font = SAID; ctx.fillStyle = waits ? C.warn : failed ? C.bad : C.muted; ctx.fillText(p.line, tx + p.slim + 7, y + 0.5); }
    if (!open) ctx.restore();
    ctx.globalAlpha = was;
    return;
  }
  ctx.font = NAME; ctx.fillStyle = C.text;
  ctx.fillText(p.name, tx, p.line ? y - 6.5 : y + 0.5);
  if (p.line) {
    ctx.font = LINE; ctx.fillStyle = waits ? C.warn : failed ? C.bad : C.text2;
    ctx.fillText(p.line, tx, y + 8);
    if (p.nums) { ctx.fillStyle = rgba(k.rgb, 1); ctx.fillText(p.nums, tx + textW(ctx, p.line, LINE), y + 8); }
  }
  if (!open) ctx.restore();
  ctx.globalAlpha = was;
}

// ── tags on boxes ──
const TAG = `600 10.5px ${F_SANS}`;
export const tagW = (ctx: Ctx, s: string) => Math.ceil(textW(ctx, s, TAG)) + 14;
export function tag(ctx: Ctx, x: number, y: number, w: number, s: string, rgb: string, a: number, full = false) {
  const was = ctx.globalAlpha;
  ctx.globalAlpha = was * a;
  ctx.beginPath(); ctx.roundRect(x, y, w, 17, 8.5);
  ctx.fillStyle = full ? rgba(rgb, 0.95) : rgba(DARK, 0.96); ctx.fill();
  if (!full) { ctx.lineWidth = 1; ctx.strokeStyle = rgba(rgb, 0.45); ctx.stroke(); }
  ctx.font = TAG; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = full ? '#17130a' : rgba(rgb, 1);
  ctx.fillText(s, x + w / 2, y + 9); ctx.textAlign = 'left';
  ctx.globalAlpha = was;
}

// ── chips at the edge ──
const CHIP = `600 11.5px ${F_SANS}`;
export const chipSize = (ctx: Ctx, name: string, phone: boolean, n = 1) => ({ name: fit(ctx, name, phone ? (n > 3 ? 54 : 74) : 120, CHIP), h: phone ? 28 : 26 });
export const chipW = (ctx: Ctx, name: string) => 34 + textW(ctx, name, CHIP);
export function chip(ctx: Ctx, x: number, y: number, w: number, h: number, dir: number | null, name: string, k: Look, t: number, still: boolean) {
  const was = ctx.globalAlpha, rgb = k.mode === 'waiting' ? RGB.warn : k.mode === 'failed' ? RGB.bad : k.rgb;
  ctx.globalAlpha = was * k.a;
  ctx.beginPath(); ctx.roundRect(x - w / 2, y - h / 2, w, h, h / 2);
  ctx.fillStyle = k.mode === 'waiting' ? 'rgba(38,30,14,.95)' : rgba(DARK, 0.92); ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = rgba(rgb, k.hot ? 1 : 0.6); ctx.stroke();
  let tx = x - w / 2 + 12;
  if (dir !== null) {
    const px = x - w / 2 + 14, q = k.mode === 'working' && !still ? Math.sin(t * 3 + k.phase * TAU) * 1.2 : 0;
    ctx.save(); ctx.translate(px, y); ctx.rotate(dir);
    ctx.beginPath(); ctx.moveTo(6 + q, 0); ctx.lineTo(q - 4, -5); ctx.lineTo(q - 1.5, 0); ctx.lineTo(q - 4, 5); ctx.closePath();
    ctx.fillStyle = rgba(rgb, 1); ctx.fill(); ctx.restore();
    tx = px + 11;
  }
  ctx.font = CHIP; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillStyle = C.text;
  ctx.fillText(name, tx, y + 0.5);
  ctx.globalAlpha = was;
}

// ── what they do ──
/** a line runs down a box once */
export function scan(ctx: Ctx, view: View, q: Quad, rgb: string, p: number) {
  const k = smooth(p), y = q.y0 + (q.y1 - q.y0) * k, a = Math.sin(Math.PI * p);
  const l = q.x0 + (q.x3 - q.x0) * k, r = q.x1 + (q.x2 - q.x1) * k, band = Math.min(26, (q.y1 - q.y0) * 0.3);
  ctx.save();
  view.trace(ctx, q, 0); ctx.clip();
  for (let i = 0; i < 4; i++) { ctx.fillStyle = rgba(rgb, 0.05 * a); ctx.fillRect(l, y - band * (1 - i / 4), r - l, band * (1 - i / 4)); }
  ctx.fillStyle = rgba(rgb, 0.7 * a); ctx.fillRect(l, y - 0.75, r - l, 1.5);
  ctx.restore();
}

/** the edge of a box flares up and lets go of a ring */
export function pulse(ctx: Ctx, view: View, q: Quad, rgb: string, p: number) {
  const a = (1 - p) * (1 - p), d = smooth(p) * 9;
  view.trace(ctx, q, 0); ctx.fillStyle = rgba(rgb, 0.2 * a); ctx.fill();
  ctx.lineWidth = 2.4; ctx.strokeStyle = rgba(rgb, a); ctx.stroke();
  view.trace(ctx, { x0: q.x0 - d, x1: q.x1 + d, x2: q.x2 + d, x3: q.x3 - d, y0: q.y0 - d, y1: q.y1 + d }, d);
  ctx.lineWidth = 1.4; ctx.strokeStyle = rgba(rgb, 0.7 * a); ctx.stroke();
}

/** a beam turns once around over a folder */
export function radar(ctx: Ctx, view: View, q: Quad, x: number, y: number, R: number, rgb: string, p: number) {
  const a = Math.sin(Math.PI * Math.min(1, p * 1.02)), head = p * TAU * 1.15 - Math.PI / 2;
  ctx.save();
  view.trace(ctx, q, 0); ctx.clip();
  for (let i = 0; i < 6; i++) { ctx.beginPath(); ctx.moveTo(x, y); ctx.arc(x, y, R, head - 0.16 * (i + 1), head); ctx.closePath(); ctx.fillStyle = rgba(rgb, 0.045 * a); ctx.fill(); }
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + Math.cos(head) * R, y + Math.sin(head) * R); ctx.strokeStyle = rgba(rgb, 0.65 * a); ctx.lineWidth = 1.4; ctx.stroke();
  ctx.beginPath(); ctx.arc(x, y, R * smooth(p), 0, TAU); ctx.strokeStyle = rgba(rgb, 0.28 * a); ctx.lineWidth = 1; ctx.stroke();
  ctx.restore();
}

/** arcs that leave upwards: something is fetched from outside */
export function outwards(ctx: Ctx, x: number, y: number, r: number, rgb: string, p: number) {
  ctx.lineCap = 'round'; ctx.lineWidth = 1.5;
  for (let i = 0; i < 3; i++) {
    const q = clamp(p * 1.5 - i * 0.18, 0, 1);
    if (q <= 0 || q >= 1) continue;
    ctx.beginPath(); ctx.arc(x, y, r + 5 + q * 17, -Math.PI / 2 - 0.55, -Math.PI / 2 + 0.55); ctx.strokeStyle = rgba(rgb, 0.8 * Math.sin(Math.PI * q)); ctx.stroke();
  }
}

/** a number that rises and goes */
export function rising(ctx: Ctx, x: number, y: number, add: number, del: number, rgb: string, p: number) {
  const a = p < 0.15 ? p / 0.15 : 1 - Math.pow((p - 0.15) / 0.85, 2), up = 20 * (1 - Math.pow(1 - p, 3));
  const font = `700 12px ${F_SANS}`, s1 = add ? `+${add}` : '', s2 = del ? `−${del}` : '', w1 = s1 ? textW(ctx, s1 + ' ', font) : 0;
  const l = x - (w1 + (s2 ? textW(ctx, s2, font) : 0)) / 2;
  ctx.font = font; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.lineWidth = 3.5; ctx.lineJoin = 'round'; ctx.strokeStyle = rgba(DARK, 0.85 * a);
  if (s1) { ctx.strokeText(s1, l, y - up); ctx.fillStyle = rgba(rgb, a); ctx.fillText(s1, l, y - up); }
  if (s2) { ctx.strokeText(s2, l + w1, y - up); ctx.fillStyle = rgba(RGB.text2, a); ctx.fillText(s2, l + w1, y - up); }
}

/** the tail of something that flies: points from the head backwards, a ribbon that thins out */
export function comet(ctx: Ctx, pts: Float32Array, n: number, r: number, rgb: string, a: number) {
  let lx = 0, ly = 0, rx = 0, ry = 0;
  for (let i = 0; i < n; i++) {
    const j = Math.min(i + 1, n - 1), h = Math.max(0, i - 1), x = pts[i * 2], y = pts[i * 2 + 1];
    const dx = pts[j * 2] - pts[h * 2], dy = pts[j * 2 + 1] - pts[h * 2 + 1], d = Math.hypot(dx, dy), k = 1 - i / (n - 1), w = r * 0.62 * k;
    const nx = d < 0.01 ? 0 : (-dy / d) * w, ny = d < 0.01 ? 0 : (dx / d) * w;
    if (i) {
      ctx.beginPath(); ctx.moveTo(lx, ly); ctx.lineTo(x + nx, y + ny); ctx.lineTo(x - nx, y - ny); ctx.lineTo(rx, ry); ctx.closePath();
      ctx.fillStyle = rgba(rgb, a * 0.7 * k * k); ctx.fill();
    }
    lx = x + nx; ly = y + ny; rx = x - nx; ry = y - ny;
  }
}
