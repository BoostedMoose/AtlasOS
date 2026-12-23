// What was touched and by whom. Heat cools over ten minutes; two hands in one file within a quarter of an hour are a
// conflict. Kept by path, so that it survives every change of the boxes and gathers wherever a box is drawn.
import type { Node } from './types.ts';

export const COOL = 10 * 60e3, CLASH = 15 * 60e3;
/** touch: read; edit: by an agent; change: seen on the disk, by nobody we know */
export type Touch = 'read' | 'edit' | 'change';
const WEIGHT: Record<Touch, number> = { edit: 1, change: 0.5, read: 0.38 };
/** a change on the disk this close to an agent's edit is that edit */
const SAME = 8e3;
const MOST = 800, EACH = 60;

interface Mark { who: string | null; kind: Touch; ts: number; add: number; del: number }

/** the heat of one box */
export interface Spot {
  node: Node;
  /** 0..1 */
  a: number;
  /** the agent it owes most of its heat to; null: nobody we know */
  who: string | null;
  edits: number;
  add: number;
  del: number;
  /** the box is the touched file or folder itself, not something around it */
  exact: boolean;
  /** hands in one file, when there are two or more */
  clash: number;
  /** files that are contested, for a tip */
  files: string[];
}

export const heatOf = (kind: Touch, age: number) => {
  if (age >= COOL) return 0;
  const k = 1 - Math.max(0, age) / COOL;
  return WEIGHT[kind] * k * (0.45 + 0.55 * k);
};

export class Heat {
  private marks = new Map<string, Mark[]>();
  rev = 0;

  touch(path: string, who: string | null, kind: Touch, ts: number, add = 0, del = 0) {
    let l = this.marks.get(path);
    if (l) this.marks.delete(path); // to the end: the map keeps the order of the last touch
    else l = [];
    if (kind === 'change' && l.some((m) => m.kind === 'edit' && Math.abs(m.ts - ts) < SAME)) { this.marks.set(path, l); return; }
    if (kind === 'edit') l = l.filter((m) => m.kind !== 'change' || Math.abs(m.ts - ts) >= SAME);
    l.push({ who, kind, ts, add, del });
    if (l.length > EACH) l.shift();
    this.marks.set(path, l);
    if (this.marks.size > MOST) this.marks.delete(this.marks.keys().next().value!);
    this.rev++;
  }

  /** the hands that edited this file at about the same time; fewer than two: no conflict */
  clash(path: string, now: number, hand: (id: string) => string = (id) => id): string[] {
    const last = new Map<string, number>();
    for (const m of this.marks.get(path) ?? []) if (m.kind === 'edit' && m.who && now - m.ts < CLASH) { const h = hand(m.who); last.set(h, Math.max(last.get(h) ?? 0, m.ts)); }
    return last.size > 1 ? [...last.keys()] : [];
  }

  /** the heat in the boxes that are drawn now, by key of the box */
  gather(at: (path: string) => Node | null, now: number, hand?: (id: string) => string): Map<string, Spot> {
    const out = new Map<string, Spot>(), most = new Map<string, Map<string | null, number>>();
    for (const [path, all] of this.marks) {
      const l = all.filter((m) => now - m.ts < CLASH);
      if (l.length !== all.length) { if (l.length) this.marks.set(path, l); else { this.marks.delete(path); continue; } }
      const node = at(path);
      if (!node) continue;
      const own = new Map<string | null, number>();
      let edits = 0, add = 0, del = 0;
      for (const m of l) {
        own.set(m.who, Math.max(own.get(m.who) ?? 0, heatOf(m.kind, now - m.ts)));
        if (m.kind === 'edit' && now - m.ts < COOL) { edits++; add += m.add; del += m.del; }
      }
      const hands = this.clash(path, now, hand).length;
      let s = out.get(node.key);
      if (!s) { out.set(node.key, (s = { node, a: 0, who: null, edits: 0, add: 0, del: 0, exact: false, clash: 0, files: [] })); most.set(node.key, new Map()); }
      s.edits += edits; s.add += add; s.del += del;
      s.exact ||= node.path === path;
      if (hands > 1) { s.clash = Math.max(s.clash, hands); s.files.push(path); }
      const sum = most.get(node.key)!;
      for (const [who, a] of own) { s.a = 1 - (1 - s.a) * (1 - a); sum.set(who, (sum.get(who) ?? 0) + a); }
    }
    for (const [key, s] of out) {
      let top = 0;
      for (const [who, a] of most.get(key)!) if (a > top + 1e-9) { top = a; s.who = who; }
      if (s.a < 0.01 && !s.clash) out.delete(key);
    }
    return out;
  }
}
