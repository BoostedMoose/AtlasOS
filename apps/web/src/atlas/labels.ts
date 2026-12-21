// Labels over the map. Each frame the renderer queues the labels it wants; they are placed by priority so they
// never overlap each other, the panels' free-space edges or marks drawn on the canvas, then written into a pool
// of HTML elements in the labels layer. Primary labels try more places before they give way; a label that finds
// no free place is left out rather than drawn over another one.
import { clamp, F_MONO, RGB } from './util.ts';

export interface Label {
  primary: boolean;
  /** placement order, highest first: see PRI */
  pri: number;
  /** anchor (top-left of the text unless align says otherwise), CSS px */
  x: number;
  y: number;
  a: number;
  t1: string;
  f1: string;
  h1: number;
  c1: string;
  /** a second, quieter run on the first line */
  t1b?: string;
  f1b?: string;
  c1b?: string;
  t2?: string;
  f2?: string;
  h2?: number;
  c2?: string;
  maxW?: number;
  align?: 'center' | 'right';
  /** offsets to try, in order */
  tries?: number[][];
  /** only draw if at least this much of the label fits at its own x */
  strict?: number;
  /** leader line from (ax, ay) to the label */
  lead?: string;
  ax?: number;
  ay?: number;
  /** framed label: border colour */
  box?: string;
  /** the layer the label belongs to: a raised layer covers the labels of the layers below it */
  lv?: number;
}
export interface Box { x: number; y: number; w: number; h: number }

/**
 * Label priorities. What is selected or highlighted wins, then what needs the owner, then what is running; the
 * frame of the estate (machines, drives, places) comes next, the rest after it (a value from `rest` up to 99).
 */
export const PRI = { selected: 400, waiting: 300, running: 200, frame: 150, rest: 0 } as const;
export function pri(s: { sel?: boolean; waiting?: boolean; running?: boolean }, rest: number): number {
  return s.sel ? PRI.selected + rest : s.waiting ? PRI.waiting + rest : s.running ? PRI.running + rest : rest;
}
export interface Area { l: number; r: number; t: number; b: number }

const PRIMARY_TRIES = [[0, 0], [0, 14], [0, -14], [0, 28], [0, -28], [10, 0], [-10, 0], [0, -44], [0, 44], [24, -20], [24, 20], [-30, -20], [0, -60], [40, 0], [90, -30], [120, 0], [150, -50], [90, 40], [-160, -30], [0, -90]];
const ONE = [[0, 0]];

interface Slot {
  el: HTMLDivElement;
  a: HTMLSpanElement;
  b: HTMLSpanElement;
  c: HTMLDivElement;
  key: string;
  pos: string;
  op: string;
}

let styled = false;
function injectStyle() {
  if (styled || typeof document === 'undefined') return;
  styled = true;
  const halo = `rgba(${RGB.ground},.92)`;
  const s = document.createElement('style');
  s.textContent = `
.atl-labels{position:absolute;inset:0;overflow:hidden;pointer-events:none;contain:strict}
.atl-l{position:absolute;left:0;top:0;white-space:nowrap;will-change:transform;
  text-shadow:0 0 2px ${halo},0 0 3px ${halo},1px 0 1px ${halo},-1px 0 1px ${halo},0 1px 1px ${halo},0 -1px 1px ${halo},1px 1px 2px ${halo},-1px -1px 2px ${halo}}
.atl-l.box{background:rgba(${RGB.ground},.85);border:1px solid;border-radius:6px;padding:3px 5px 2px;margin:-4px 0 0 -6px;text-shadow:none}
.atl-l>div{display:block}
.atl-l .b{margin-left:10px}`;
  document.head.appendChild(s);
}

export class Labels {
  queue: Label[] = [];
  /** marks drawn on the canvas this frame that labels must not cover */
  pins: Box[] = [];
  /** screen areas of raised layers this frame; labels of lower layers keep out of them */
  covers: (Box & { lv: number })[] = [];
  private pool: Slot[] = [];
  private widths = new Map<string, number>();
  private el: HTMLElement;
  private ctx: CanvasRenderingContext2D;

  constructor(el: HTMLElement, ctx: CanvasRenderingContext2D) {
    injectStyle();
    this.el = el;
    this.ctx = ctx;
    el.classList.add('atl-labels');
  }

  push(L: Label) {
    this.queue.push(L);
  }

  /** text width in CSS px, remembered: labels are measured again every frame */
  measure(s: string, font: string): number {
    const k = font + '\u0001' + s;
    let w = this.widths.get(k);
    if (w === undefined) {
      this.ctx.font = font;
      w = this.ctx.measureText(s).width;
      if (this.widths.size > 20000) this.widths.clear();
      this.widths.set(k, w);
    }
    return w;
  }

  fitText(s: string, maxW: number, font: string = this.ctx.font): string {
    return fitWith(this.measureFn, s, maxW, font);
  }
  private measureFn = (s: string, font: string) => this.measure(s, font);

  /** place everything queued this frame; leader lines go onto the canvas (the context's transform is CSS px) */
  place(area: Area, blocked: Box[] = []) {
    const ctx = this.ctx;
    const out = placeLabels(this.queue, area, blocked.concat(this.pins), this.covers, this.measureFn);
    this.pins = [];
    this.covers = [];
    this.queue = [];
    let used = 0;
    for (const P of out) {
      const L = P.L;
      if (L.lead && L.ax !== undefined && L.ay !== undefined) {
        ctx.globalAlpha = L.a;
        ctx.strokeStyle = L.lead;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(L.ax, L.ay);
        ctx.lineTo(P.x - 2, P.y + L.h1 * 0.6);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      this.write(used++, L, P.t1, P.t1b, P.t2, P.x, P.y);
    }
    for (let i = used; i < this.pool.length; i++) {
      const s = this.pool[i];
      if (s.op !== '0') { s.el.style.opacity = '0'; s.op = '0'; }
    }
  }

  private slot(i: number): Slot {
    let s = this.pool[i];
    if (s) return s;
    const el = document.createElement('div');
    el.className = 'atl-l';
    const l1 = document.createElement('div');
    const a = document.createElement('span');
    const b = document.createElement('span');
    b.className = 'b';
    l1.append(a, b);
    const c = document.createElement('div');
    el.append(l1, c);
    this.el.appendChild(el);
    s = { el, a, b, c, key: '', pos: '', op: '' };
    this.pool[i] = s;
    return s;
  }

  private write(i: number, L: Label, t1: string, t1b: string, t2: string, x: number, y: number) {
    const s = this.slot(i);
    const key = [t1, L.f1, L.c1, L.h1, t1b, L.f1b, L.c1b, t2, L.f2, L.c2, L.h2, L.box].join('\u0001');
    if (s.key !== key) {
      s.key = key;
      s.el.classList.toggle('box', !!L.box);
      s.el.style.borderColor = L.box ?? '';
      s.a.textContent = t1;
      s.a.style.font = L.f1;
      s.a.style.color = L.c1;
      s.a.parentElement!.style.lineHeight = L.h1 + 'px';
      s.a.parentElement!.style.height = L.h1 + 'px';
      s.b.textContent = t1b;
      s.b.style.display = t1b ? '' : 'none';
      if (t1b) { s.b.style.font = L.f1b!; s.b.style.color = L.c1b ?? `rgb(${RGB.muted})`; }
      s.c.textContent = t2;
      s.c.style.display = t2 ? '' : 'none';
      if (t2) {
        s.c.style.font = L.f2 ?? '11px ' + F_MONO;
        s.c.style.color = L.c2 ?? `rgb(${RGB.muted})`;
        s.c.style.lineHeight = L.h2 + 'px';
      }
    }
    const pos = `translate(${x.toFixed(1)}px,${(y - 1).toFixed(1)}px)`;
    if (s.pos !== pos) { s.el.style.transform = pos; s.pos = pos; }
    const op = L.a >= 0.995 ? '1' : L.a.toFixed(2);
    if (s.op !== op) { s.el.style.opacity = op; s.op = op; }
  }

  clear() {
    for (const s of this.pool) s.el.remove();
    this.pool = [];
  }
}

export type Measure = (s: string, font: string) => number;

/** the longest start of s, with an ellipsis, that fits in maxW */
export function fitWith(measure: Measure, s: string, maxW: number, font: string): string {
  if (measure(s, font) <= maxW) return s;
  let lo = 3, hi = s.length - 1;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (measure(s.slice(0, m) + '…', font) <= maxW) lo = m; else hi = m - 1;
  }
  return s.slice(0, lo).replace(/[\s.,_·-]+$/, '') + '…';
}

/**
 * A name that does not fit on one line, broken after a space or dash so that its first part fits in maxW:
 * "Local model" becomes ["Local", "model"]. A name with no such break (or that fits) is returned whole.
 */
export function splitName(measure: Measure, s: string, maxW: number, font: string): [string, string] {
  if (measure(s, font) <= maxW) return [s, ''];
  for (let i = s.length - 1; i >= 3; i--) {
    const c = s[i - 1];
    const brk = c === ' ' || c === '-' || c === '_' || c === '.' || s[i] === ' ';
    if (!brk) continue;
    const head = s.slice(0, i).trimEnd();
    if (head.length >= 3 && measure(head, font) <= maxW) return [head, s.slice(i).trim()];
  }
  return [s, ''];
}

export interface Placed { L: Label; t1: string; t1b: string; t2: string; x: number; y: number; r: Box }

/**
 * Where each label goes. Labels are taken by priority (selected, needs the owner, running, then the rest; see
 * the renderer's pri values) and each takes the first of its offsets that is free of everything placed before
 * it, of the pins and of raised layers above its own. A label that finds no free place is left out: labels
 * never overprint each other. Pure, so that it can be tested without a page.
 */
export function placeLabels(queue: Label[], area: Area, blocked: Box[], covers: (Box & { lv: number })[], measure: Measure): Placed[] {
  const placed: Box[] = blocked.slice();
  const over = (r: Box, q: Box) => r.x < q.x + q.w && r.x + r.w > q.x && r.y < q.y + q.h && r.y + r.h > q.y;
  const hit = (r: Box, lv: number) => {
    for (const q of placed) if (over(r, q)) return true;
    for (const c of covers) if (c.lv > lv && over(r, c)) return true;
    return false;
  };
  const Q = queue.slice().sort((a, b) => b.pri - a.pri);
  const out: Placed[] = [];
  for (const L of Q) {
    if (L.a <= 0.02) continue;
    // anchors outside the visible scene are not drawn at all, never squeezed in at the edge
    if (L.x > area.r - 10 || L.x < area.l - 60 || L.y < area.t - 40 || L.y > area.b + 6) continue;
    const t1 = L.maxW ? fitWith(measure, L.t1, L.maxW, L.f1) : L.t1;
    let w = measure(t1, L.f1), h = L.h1;
    let t1b = '';
    if (L.t1b) {
      t1b = L.maxW ? fitWith(measure, L.t1b, Math.max(0, L.maxW - w - 10), L.f1b!) : L.t1b;
      if (t1b !== L.t1b && t1b.length < L.t1b.length * 0.7) t1b = '';
      if (t1b) w += 10 + measure(t1b, L.f1b!);
    }
    let t2 = L.t2 ?? '';
    if (t2) {
      const f2 = L.f2 ?? '11px ' + F_MONO;
      if (L.maxW) t2 = fitWith(measure, t2, L.maxW, f2);
      w = Math.max(w, measure(t2, f2));
      h += L.h2!;
    }
    const tries = L.tries ?? (L.primary ? PRIMARY_TRIES : ONE);
    if (L.strict && (L.x < area.l - 4 || L.x + Math.min(w, L.strict) > area.r + 4)) continue;
    const pad = L.box ? 6 : 3;
    for (const [dx, dy] of tries) {
      let x = L.x + dx + (L.align === 'center' ? -w / 2 : L.align === 'right' ? -w : 0);
      const y = L.y + dy;
      x = clamp(x, area.l + 4, Math.max(area.l + 4, area.r - w - 4));
      const r = { x: x - pad, y: y - pad + 1, w: w + pad * 2, h: h + pad + 1 };
      if (!hit(r, L.lv ?? 0)) {
        placed.push(r);
        out.push({ L, t1, t1b, t2, x, y, r });
        break;
      }
    }
  }
  return out;
}
