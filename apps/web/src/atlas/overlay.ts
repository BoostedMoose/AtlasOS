// Folders and files the map lists on demand, below areas and folder places. The server publishes the estate down to
// areas only; deeper levels are listed when the owner opens them (file.list) and live only in this browser. The
// shell keeps one Overlay, merges it into the things it hands the renderer, and never puts it into the store.
// Pure: no DOM, no fetching.
import type { Json, Thing } from '@atlas/protocol';

/** an entry of file.list */
export interface Entry { name: string; path: string; dir: boolean; size?: number; modified?: number }

interface Listing {
  /** ids of the entries, in the order they came */
  ids: string[];
  /** when it was listed and when it was last on the way to the selection */
  at: number;
  used: number;
  /** the folder holds more than file.list returns */
  truncated: boolean;
  error: string | null;
}

export const OVERLAY_SOURCE = 'overlay';
const PREFIX = /^(folder|file):/;

export class Overlay {
  private things = new Map<string, Thing>();
  private lists = new Map<string, Listing>();
  /** attributes added to things of either kind (a preview's first lines, an image) */
  private patches = new Map<string, { attrs: Record<string, Json>; rev: number }>();
  private rev = 0;
  /** goes up with every change, so that a merge only has to run when something changed */
  version = 0;

  /** things kept before old listings go, and listings kept */
  private max: number;
  private maxLists: number;
  constructor(max = 6000, maxLists = 40) {
    this.max = max;
    this.maxLists = maxLists;
  }

  has(id: string) { return this.things.has(id); }
  get(id: string): Thing | undefined {
    const t = this.things.get(id);
    const p = t && this.patches.get(id);
    return t && p ? { ...t, attrs: { ...t.attrs, ...p.attrs } } : t;
  }
  listing(parent: string): Readonly<Listing> | undefined { return this.lists.get(parent); }
  get size() { return this.things.size; }
  /** every thing of the overlay, as the context panel looks them up */
  all(): Thing[] { return [...this.things.keys()].map((id) => this.get(id)!); }

  /** id of an entry below a parent: folder:<area or place>/<path below it>, file:… likewise */
  childId(parent: string, name: string, dir: boolean) {
    const base = this.things.has(parent) ? parent.replace(PREFIX, '') : parent;
    return (dir ? 'folder:' : 'file:') + base + '/' + name;
  }

  /**
   * The entries of the folder `parent` stands for; replaces what was listed there before. Sub-folders that are
   * still there keep what was listed in them. dirsOnly: a folder place shows its folders only.
   */
  put(parent: string, entries: Entry[], now: number, opts: { dirsOnly?: boolean; truncated?: boolean; error?: string } = {}) {
    const old = this.lists.get(parent);
    const ids: string[] = [];
    const keep = new Set<string>();
    for (const e of entries) {
      if (opts.dirsOnly && !e.dir) continue;
      const id = this.childId(parent, e.name, e.dir);
      if (keep.has(id)) continue;
      keep.add(id);
      ids.push(id);
      const prev = this.things.get(id);
      // a file that was changed gets a new preview
      if (prev && !e.dir && (prev.attrs.modified !== e.modified || prev.attrs.size !== e.size)) this.patches.delete(id);
      const attrs: Record<string, Json> = { path: e.path };
      if (!e.dir && e.size !== undefined) attrs.size = e.size;
      if (e.modified !== undefined) attrs.modified = e.modified;
      if (prev?.attrs.files !== undefined) attrs.files = prev.attrs.files;
      this.things.set(id, {
        id, kind: e.dir ? 'folder' : 'file', name: e.name, parent, source: OVERLAY_SOURCE, origin: 'found',
        updatedAt: prev && prev.attrs.modified === attrs.modified && prev.attrs.size === attrs.size ? prev.updatedAt : e.modified ?? now, attrs,
      });
    }
    if (old) for (const id of old.ids) if (!keep.has(id)) this.forget(id);
    this.lists.set(parent, { ids, at: now, used: Math.max(now, old?.used ?? 0), truncated: !!opts.truncated, error: opts.error ?? null });
    // a listed folder knows how much it holds
    const self = this.things.get(parent);
    if (self && !opts.error) this.things.set(parent, { ...self, attrs: { ...self.attrs, files: ids.length } });
    this.version++;
  }

  /** a thing, everything listed below it, and its own listing */
  private forget(id: string) {
    const l = this.lists.get(id);
    if (l) for (const k of l.ids) this.forget(k);
    this.lists.delete(id);
    this.things.delete(id);
    this.patches.delete(id);
  }

  /** drop what was listed below a parent (the parent stays) */
  drop(parent: string) {
    const l = this.lists.get(parent);
    if (!l) return;
    for (const k of l.ids) this.forget(k);
    this.lists.delete(parent);
    this.version++;
  }

  /** add attributes to a thing (of the overlay or the server's); they are merged in until it leaves */
  patch(id: string, attrs: Record<string, Json>) {
    const p = this.patches.get(id);
    this.patches.set(id, { attrs: { ...p?.attrs, ...attrs }, rev: ++this.rev });
    this.version++;
  }
  patched(id: string) { return this.patches.get(id)?.attrs; }

  /** the listings on the way to the selection were used now: they are the last to go */
  touch(path: string[], now: number) {
    for (const id of path) { const l = this.lists.get(id); if (l) l.used = now; }
  }

  /**
   * Keep the overlay small: while it holds more than its limits, the listing used longest ago goes, with all that
   * was listed below it. Listings in `keep` (the way to the selection) stay whatever their size.
   */
  evict(keep: Iterable<string>) {
    const safe = new Set(keep);
    let gone = false;
    while (this.things.size > this.max || this.lists.size > this.maxLists) {
      let oldest: string | null = null, t = Infinity;
      for (const [id, l] of this.lists) if (!safe.has(id) && l.used < t) { t = l.used; oldest = id; }
      if (!oldest) break;
      const l = this.lists.get(oldest)!;
      for (const k of l.ids) this.forget(k);
      this.lists.delete(oldest);
      gone = true;
    }
    // previews of the server's things are not tied to a listing: the oldest go beyond a few hundred
    for (const id of this.patches.keys()) {
      if (this.patches.size <= 200) break;
      if (!safe.has(id)) { this.patches.delete(id); gone = true; }
    }
    if (gone) this.version++;
    return gone;
  }

  /**
   * The server's things with the overlay merged in: patches applied (a patched thing counts as changed, so that
   * the renderer draws it anew), overlay things added below parents that still exist. A thing the server knows
   * by the same id wins over the overlay's.
   */
  merge(base: Thing[]): Thing[] {
    if (!this.things.size && !this.patches.size) return base;
    const known = new Set<string>();
    const out: Thing[] = [];
    for (const t of base) {
      known.add(t.id);
      const p = this.patches.get(t.id);
      out.push(p ? { ...t, attrs: { ...t.attrs, ...p.attrs }, updatedAt: t.updatedAt + p.rev } : t);
    }
    // only things whose chain of parents reaches one of the server's (an area that was removed takes its folders along)
    const live = new Map<string, boolean>();
    const reaches = (t: Thing, depth = 0): boolean => {
      let ok = live.get(t.id);
      if (ok !== undefined) return ok;
      const up = t.parent ? this.things.get(t.parent) : undefined;
      ok = !known.has(t.id) && !!t.parent && (known.has(t.parent) || (!!up && depth < 64 && reaches(up, depth + 1)));
      live.set(t.id, ok);
      return ok;
    };
    for (const t of this.things.values()) {
      if (!reaches(t)) continue;
      const p = this.patches.get(t.id);
      out.push(p ? { ...t, attrs: { ...t.attrs, ...p.attrs }, updatedAt: t.updatedAt + p.rev } : t);
    }
    return out;
  }
}

/** the ids from a thing up to the top, the thing first; lookup finds things of the server and of the overlay */
export function ancestry(id: string | null, lookup: (id: string) => Thing | undefined): string[] {
  const out: string[] = [];
  for (let cur = id ?? undefined, i = 0; cur && i < 64; i++) {
    out.push(cur);
    cur = lookup(cur)?.parent;
  }
  return out;
}
