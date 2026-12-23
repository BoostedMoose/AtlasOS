// The places of the boxes, kept in this browser so that a new page looks like the last one. What world.ts remembers is
// plain data; here it is checked on the way in (it may be old, cut off or from another version) and bounded on the way out.
import type { Cells } from './world-grid.ts';

const KEY = 'atlas.map', VERSION = 1;
/** most characters written: well below what a browser grants a page */
const MOST = 400_000;
/** written this long after a change, ms: moving boxes come in bursts */
const LATER = 6000;

const names = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const count = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 1000;
function sound(key: string, v: unknown): boolean {
  if (!v || typeof v !== 'object') return false;
  if (key.startsWith('tiers:')) { const t = v as { day?: unknown; big?: unknown; order?: unknown }; return typeof t.day === 'number' && names(t.big) && names(t.order); }
  const g = v as Partial<Cells>;
  return count(g.c) && count(g.r) && Array.isArray(g.s) && g.s.length <= g.c * g.r && g.s.every((x) => typeof x === 'string' || names(x));
}

/** what was written, without everything that is not as it should be */
export function read(text: string | null): Map<string, unknown> {
  const out = new Map<string, unknown>();
  if (!text) return out;
  try {
    const d = JSON.parse(text) as { v?: unknown; m?: unknown };
    if (d?.v !== VERSION || !Array.isArray(d.m)) return out;
    for (const e of d.m) if (Array.isArray(e) && typeof e[0] === 'string' && sound(e[0], e[1])) out.set(e[0], e[1]);
  } catch { /* not ours, or cut off: begin anew */ }
  return out;
}

/** as text of `most` characters at most: what was placed first goes first */
export function write(memory: Map<string, unknown>, most = MOST): string {
  const parts: string[] = [];
  let size = 20;
  for (const e of [...memory].reverse()) {
    const s = JSON.stringify(e);
    if (size + s.length + 1 > most) break;
    size += s.length + 1;
    parts.push(s);
  }
  return `{"v":${VERSION},"m":[${parts.reverse().join()}]}`;
}

export interface Keep {
  memory: Map<string, unknown>;
  /** the world was built anew: write what changed, some time */
  touch(): void;
  /** write now, if anything changed: the page goes away */
  flush(): void;
}

/** store: where it is kept; null: for this page only */
export function keep(store: Pick<Storage, 'getItem' | 'setItem'> | null): Keep {
  let last: string | null = null, timer: ReturnType<typeof setTimeout> | undefined;
  try { last = store?.getItem(KEY) ?? null; } catch { store = null; }
  const memory = read(last);
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!store) return;
    const text = write(memory);
    if (text === last) return;
    last = text;
    try { store.setItem(KEY, text); } catch { /* full or private: for this page only */ store = null; }
  };
  return { memory, flush, touch() { if (store && timer === undefined) timer = setTimeout(flush, LATER); } };
}
