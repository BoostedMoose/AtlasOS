// Numbers for the chart template: value range, readable ticks, stacking, which x labels fit.
import type { Chart } from './types.ts';

export const SERIES_COLOURS = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#9085e9'];

export interface Ticks { min: number; max: number; step: number; ticks: number[] }

/** Round tick values covering [lo, hi] with about `count` intervals (1, 2, 2.5, 5 × 10^n steps). */
export function niceTicks(lo: number, hi: number, count = 4, integer = false): Ticks {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) { lo = 0; hi = 1; }
  if (lo > hi) [lo, hi] = [hi, lo];
  if (hi === lo) { const d = Math.abs(hi) > 0 ? Math.abs(hi) * 0.1 : 1; lo -= d; hi += d; if (lo < 0 && hi - 2 * d >= 0) lo = 0; }
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const steps = integer && mag <= 1 ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10];
  const step = Math.max(integer ? 1 : 0, steps.map((k) => k * mag).find((k) => k >= raw * 0.999) ?? 10 * mag);
  const min = Math.floor(lo / step + 1e-9) * step;
  const max = Math.ceil(hi / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let v = min; v <= max + step * 1e-6; v += step) ticks.push(Math.round(v / step) * step);
  return { min, max: max > min ? max : min + step, step, ticks };
}

/** Value range of a chart: bars and stacks start at zero, lines hug their data. */
export function valueRange(c: Chart): [number, number] {
  const vals: number[] = [];
  if (c.type === 'stacked') {
    for (let i = 0; i < c.x.length; i++) {
      let pos = 0, neg = 0;
      for (const s of c.series) { const v = s.values[i] ?? 0; if (v >= 0) pos += v; else neg += v; }
      vals.push(pos, neg);
    }
  } else for (const s of c.series) for (const v of s.values) if (v !== null) vals.push(v);
  if (!vals.length) return [0, 1];
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (c.type !== 'line') { lo = Math.min(0, lo); hi = Math.max(0, hi); }
  else if (lo > 0 && lo < (hi - lo) * 0.6) lo = 0;
  return [lo, hi];
}

/** Bottom and top of each stacked segment, per x and series. */
export function stack(c: Chart): { y0: number; y1: number }[][] {
  const out = c.series.map(() => [] as { y0: number; y1: number }[]);
  for (let i = 0; i < c.x.length; i++) {
    let pos = 0, neg = 0;
    c.series.forEach((s, k) => {
      const v = s.values[i] ?? 0;
      if (v >= 0) { out[k].push({ y0: pos, y1: pos + v }); pos += v; }
      else { out[k].push({ y0: neg + v, y1: neg }); neg += v; }
    });
  }
  return out;
}

/** Show every n-th x label so labels of about labelW never overlap in the available width. */
export function labelStride(n: number, available: number, labelW: number): number {
  if (n <= 1) return 1;
  const per = available / n;
  return Math.max(1, Math.ceil((labelW + 10) / Math.max(per, 1)));
}

/** Short number for axes and tips: 1234 → 1,234; 0.25 → 0.25; 1500000 → 1.5M. */
export function fmtNum(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e6) return `${+(v / 1e6).toFixed(1)}M`;
  if (a >= 1e4) return `${+(v / 1e3).toFixed(1)}k`;
  if (Number.isInteger(v)) return v.toLocaleString('en-US');
  return String(+v.toFixed(a < 1 ? 3 : a < 10 ? 2 : 1));
}
