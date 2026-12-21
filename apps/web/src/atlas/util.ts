// Small helpers shared by the Atlas renderer: maths, hashing, formatting and the house-style palette.
import type { Json, Thing } from '@atlas/protocol';

export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
export const smooth = (t: number) => t * t * (3 - 2 * t);

/** FNV-1a; stable across sessions, used wherever a position or an offset must come from an id. */
export function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export const F_SANS = '-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Inter,"Helvetica Neue",Arial,sans-serif';
export const F_MONO = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';

/** House style (mocks/BRIEF.md, src/tokens.css). Channels are kept as "r,g,b" strings for rgba(). */
export const C = {
  ground: '#0e0e11', ground2: '#131316', card: '#18181c', card2: '#1e1e23', card3: '#26262c',
  line: '#2a2a30', line2: '#36363d',
  text: '#f2f1f4', text2: '#c2c0c8', muted: '#8e8c96',
  tealFill: '#109482', teal: '#61d1c2',
  ok: '#45e85a', warn: '#f2b33d', bad: '#f2657a', hot: '#ff8a3d',
  violet: '#9085e9', blue: '#3987e5',
} as const;
export const RGB = {
  ground: '14,14,17', ground2: '19,19,22', card: '24,24,28', line2: '54,54,61',
  text: '242,241,244', text2: '194,192,200', muted: '142,140,150',
  tealFill: '16,148,130', teal: '97,209,194', warn: '242,179,61', bad: '242,101,122', ok: '69,232,90',
  violet: '144,133,233', blue: '57,135,229',
} as const;

export const num = (v: Json | undefined): number | undefined => (typeof v === 'number' && isFinite(v) ? v : undefined);
export const str = (v: Json | undefined): string | undefined => (typeof v === 'string' ? v : undefined);

/** Time of the last thing that happened to a thing, in ms. */
export function lastOf(t: Thing): number {
  return num(t.attrs.lastActivity) ?? num(t.attrs.modified) ?? num(t.attrs.lastCommit) ?? t.updatedAt ?? 0;
}

/** Size in bytes, from whichever attribute the module delivers. */
export function bytesOf(t: Thing): number {
  return num(t.attrs.size) ?? (num(t.attrs.sizeGb) !== undefined ? (num(t.attrs.sizeGb) as number) * 1e9 : 0);
}

export function fmtAgo(ms: number): string {
  const s = Math.max(0, ms / 1000) | 0;
  if (s < 20) return 'just now';
  if (s < 60) return s + 's ago';
  if (s < 3600) return ((s / 60) | 0) + ' min ago';
  if (s < 86400) return ((s / 3600) | 0) + ' h ago';
  return ((s / 86400) | 0) + ' d ago';
}
export function agoShort(ms: number): string {
  const s = Math.max(0, ms / 1000) | 0;
  return s < 60 ? 'now' : s < 3600 ? ((s / 60) | 0) + 'm' : s < 86400 ? ((s / 3600) | 0) + 'h' : ((s / 86400) | 0) + 'd';
}
export function fmtDur(ms: number): string {
  const s = Math.max(0, ms / 1000) | 0;
  if (s < 60) return s + 's';
  if (s < 3600) return ((s / 60) | 0) + 'm ' + String(s % 60).padStart(2, '0') + 's';
  return ((s / 3600) | 0) + 'h ' + String(((s % 3600) / 60) | 0).padStart(2, '0') + 'm';
}
export function fmtSize(b: number): string {
  if (b < 1024) return Math.round(b) + ' B';
  const u = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { b /= 1024; i++; } while (b >= 1024 && i < 3);
  return (b >= 100 ? Math.round(b) : b.toFixed(1)) + ' ' + u[i];
}
/** Drives are sold in decimal units. */
export function fmtDisk(gb: number): string {
  return gb >= 1000 ? +(gb / 1000).toFixed(2) + ' TB' : Math.round(gb) + ' GB';
}

const QUANT = /^(UD|I?Q\d(_[A-Z0-9]+)*|F16|BF16|FP16|FP8|FP4|GGUF|AWQ|GPTQ|EXL2|MLX|\d+bit)$/i;

/**
 * A short name for the map and what it leaves out, for names that are long by nature: a model file
 * ("Qwen4-35B-A3B-UD-Q4_K_M-instruction" → "Qwen4-35B-A3B", "Q4_K_M · instruction") or a title with a
 * qualifier ("Wikipedia (English, no pictures)" → "Wikipedia", "English, no pictures").
 */
export function shortName(name: string, kind?: string): { name: string; qual: string } {
  let n = name.trim();
  if (kind === 'model') {
    n = n.replace(/^.*[\\/]/, '').replace(/\.(gguf|safetensors|bin)$/i, '').replace(/-\d{5}-of-\d{5}$/i, '');
    const parts = n.split('-');
    const at = parts.findIndex((p, i) => i > 0 && QUANT.test(p));
    if (at > 0) return { name: parts.slice(0, at).join('-'), qual: parts.slice(at).filter((p) => p.toUpperCase() !== 'UD').join(' · ') };
    return { name: n, qual: '' };
  }
  const m = /^(.+?)\s*[([]([^)\]]+)[)\]]\s*$/.exec(n) ?? /^(.+?)\s+[-–·:|]\s+(.+)$/.exec(n);
  if (m && m[1].length >= 3) return { name: m[1].trim(), qual: m[2].trim() };
  return { name: n, qual: '' };
}

export function sprite(rgb: string, size: number, core = 0.12): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gr.addColorStop(0, `rgba(${rgb},1)`);
  gr.addColorStop(core, `rgba(${rgb},.5)`);
  gr.addColorStop(0.42, `rgba(${rgb},.1)`);
  gr.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = gr;
  g.fillRect(0, 0, size, size);
  return c;
}
