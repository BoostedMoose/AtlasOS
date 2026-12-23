// What the map listed on demand: folders and files of the whole machine, below drives, pins, places, projects and
// areas. They live in this browser only. The shell keeps one Listings (shell/overlay.ts), merges it into the things it
// hands the map, and never puts it into the store. Pure: no DOM, no fetching.
import type { Json, Thing } from '@atlas/protocol';
import { inside, norm } from './paths.ts';

/** an entry of fs.list or file.list */
export interface Entry { name: string; path: string; dir: boolean; size?: number; modified?: number }

interface Listing {
  /** the folder's path, as it was asked for */
  path: string;
  /** ids of the entries, in the order they came */
  ids: string[];
  /** when it was listed, and when it was last of use */
  at: number;
  used: number;
  /** entries the folder has, also those that were not sent */
  total: number;
  /** why it could not be read; what an earlier listing found stays */
  error: string | null;
  /** it was read at least once */
  read: boolean;
}

export const OVERLAY_SOURCE = 'overlay';
const PREFIX = /^(folder|file):/;
export type Lookup = (id: string) => Thing | undefined;

export const pathOf = (t: Thing | undefined): string | null => {
  const p = t?.attrs.path ?? (t?.kind === 'drive' ? t.attrs.mount : undefined);
  // "C:" alone is the folder a program happens to stand in, not the drive
  return typeof p === 'string' ? (/^[a-z]:$/i.test(p) ? p + '\\' : p) : null;
};

/** id of an entry below a parent: folder:<drive, place, project or area>/<path below it>, file:… likewise */
export const childId = (parent: string, name: string, dir: boolean) => `${dir ? 'folder:' : 'file:'}${parent.replace(PREFIX, '')}/${name}`;

/** A folder on the way to something known, before anybody listed the folder it is in: its id says where it lies. */
export function between(id: string, lookup: Lookup): Thing | undefined {
  if (!id.startsWith('folder:')) return undefined;
  const rest = id.slice(7);
  for (let i = rest.lastIndexOf('/'); i > 0; i = rest.lastIndexOf('/', i - 1)) {
    const base = rest.slice(0, i), top = lookup(base) ?? lookup('folder:' + base), path = pathOf(top);
    if (!top || path === null) continue;
    const names = rest.slice(i + 1).split('/'), sep = path.includes('\\') ? '\\' : '/', name = names[names.length - 1];
    return {
      id, kind: 'folder', name, parent: names.length > 1 ? 'folder:' + rest.slice(0, rest.lastIndexOf('/')) : top.id, source: OVERLAY_SOURCE, origin: 'found',
      updatedAt: top.updatedAt, attrs: { path: path.replace(/[\\/]+$/, '') + sep + names.join(sep), way: true },
    };
  }
  return undefined;
}

export class Listings {
  private things = new Map<string, Thing>();
  private lists = new Map<string, Listing>();
  /** listings by the path they are of */
  private at = new Map<string, Set<string>>();
  /** attributes added to things of either kind (a preview's first lines, an image) */
  private patches = new Map<string, { attrs: Record<string, Json>; rev: number }>();
  /** a merged thing stays the same object while nothing in it changed */
  private made = new Map<string, { base: Thing; rev: number; list: Listing | undefined; out: Thing }>();
  private rev = 0;
  /** goes up with every change, so that a merge only has to run when something changed */
  version = 0;

  /** things and listings kept before the ones longest out of use go */
  private max: number;
  private maxLists: number;
  constructor(max = 12_000, maxLists = 240) {
    this.max = max;
    this.maxLists = maxLists;
  }

  has(id: string) { return this.things.has(id); }
  get(id: string): Thing | undefined { const t = this.things.get(id); return t && this.dressed(t); }
  listing(id: string): Readonly<Listing> | undefined { return this.lists.get(id); }
  patched(id: string) { return this.patches.get(id)?.attrs; }
  get size() { return this.things.size; }

  /** a thing with its patches, and with the mark of a listed folder */
  private dressed(t: Thing): Thing {
    const p = this.patches.get(t.id), list = this.lists.get(t.id);
    if (!p && !list) return t;
    const was = this.made.get(t.id), rev = p?.rev ?? 0;
    if (was && was.base === t && was.rev === rev && was.list === list) return was.out;
    const out: Thing = {
      ...t, attrs: { ...t.attrs, ...(list?.read ? { listed: list.at, entries: list.total } : {}), ...(list?.error && !list.read ? { unread: list.error } : {}), ...(list?.read && t.source === OVERLAY_SOURCE ? { files: list.total } : {}), ...p?.attrs },
      updatedAt: t.updatedAt + rev,
    };
    this.made.set(t.id, { base: t, rev, list, out });
    return out;
  }

  /** a folder between two known ones becomes a thing of its own, up to the first one that is known */
  private adopt(of: Thing, lookup: Lookup) {
    for (let t: Thing | undefined = of; t && t.source === OVERLAY_SOURCE && !this.things.has(t.id) && !lookup(t.id); t = t.parent ? this.things.get(t.parent) ?? lookup(t.parent) ?? between(t.parent, (id) => this.things.get(id) ?? lookup(id)) : undefined) this.things.set(t.id, t);
  }

  /**
   * The entries of the folder `of`; replaces what was listed there before. Sub-folders that are still there keep what
   * was listed in them. lookup: finds the things of the server.
   */
  put(of: Thing, path: string, entries: Entry[], now: number, lookup: Lookup, opts: { total?: number } = {}) {
    this.adopt(of, lookup);
    const old = this.lists.get(of.id), ids: string[] = [], keep = new Set<string>();
    for (const e of entries) {
      const id = childId(of.id, e.name, e.dir);
      if (keep.has(id)) continue;
      keep.add(id);
      ids.push(id);
      const prev = this.things.get(id);
      const same = prev && !prev.attrs.way && prev.attrs.modified === e.modified && (e.dir || prev.attrs.size === e.size);
      if (same) continue;
      // a file that was changed gets a new preview
      if (prev && !e.dir) this.patches.delete(id);
      const attrs: Record<string, Json> = { path: e.path };
      if (!e.dir && e.size !== undefined) attrs.size = e.size;
      if (e.modified !== undefined) attrs.modified = e.modified;
      this.things.set(id, { id, kind: e.dir ? 'folder' : 'file', name: e.name, parent: of.id, source: OVERLAY_SOURCE, origin: 'found', updatedAt: e.modified ?? now, attrs });
    }
    if (old) for (const id of old.ids) if (!keep.has(id)) this.forget(id);
    this.lists.set(of.id, { path, ids, at: now, used: Math.max(now, old?.used ?? 0), total: Math.max(ids.length, opts.total ?? 0), error: null, read: true });
    this.note(of.id, path);
  }
  private note(id: string, path: string) {
    const key = norm(path), there = this.at.get(key);
    if (there) there.add(id); else this.at.set(key, new Set([id]));
    this.version++;
  }

  /** The folder could not be read. It does not count as listed; if it was read before, it keeps what was found then. */
  fail(of: Thing, path: string, error: string, now: number, lookup: Lookup) {
    const old = this.lists.get(of.id);
    if (!old) this.adopt(of, lookup);
    // a listing that was good keeps its time, so that it soon counts as old
    this.lists.set(of.id, old?.read ? { ...old, error } : { path, ids: [], at: now, used: Math.max(now, old?.used ?? 0), total: 0, error, read: false });
    this.note(of.id, path);
  }
  /** the folders whose last request failed, the one of use last at the end */
  failed(): { id: string; path: string }[] {
    return [...this.lists].filter(([, l]) => l.error).sort((a, b) => a[1].used - b[1].used).map(([id, l]) => ({ id, path: l.path }));
  }

  private unlist(id: string) {
    const l = this.lists.get(id);
    if (!l) return;
    this.lists.delete(id);
    const key = norm(l.path), there = this.at.get(key);
    there?.delete(id);
    if (there && !there.size) this.at.delete(key);
    for (const k of l.ids) this.forget(k);
  }
  /** a thing, its own listing and everything below it */
  private forget(id: string) {
    this.unlist(id);
    this.things.delete(id);
    this.patches.delete(id);
    this.made.delete(id);
  }

  /** add attributes to a thing (listed here or the server's); they are merged in until it leaves */
  patch(id: string, attrs: Record<string, Json>) {
    this.patches.set(id, { attrs: { ...this.patches.get(id)?.attrs, ...attrs }, rev: ++this.rev });
    this.version++;
  }

  /** these listings are of use now: they are the last to go */
  touch(ids: Iterable<string>, now: number) {
    for (const id of ids) { const l = this.lists.get(id); if (l) l.used = now; }
  }

  /**
   * Something was written at a path. Returns the listed folders that have to be read again, `news` when the entry is
   * not known there yet. A known file counts as changed at once, and its preview goes.
   */
  wrote(path: string, now: number): { id: string; path: string; news: boolean }[] {
    const p = norm(path);
    for (let cut = p.lastIndexOf('/'), below = p; cut >= 0; below = p.slice(0, cut), cut = below.lastIndexOf('/')) {
      const there = this.at.get(p.slice(0, cut));
      if (!there) continue;
      const out: { id: string; path: string; news: boolean }[] = [];
      for (const id of there) {
        const l = this.lists.get(id)!;
        const known = l.ids.find((k) => norm(String(this.things.get(k)?.attrs.path ?? '')) === below);
        if (known && below === p) {
          const t = this.things.get(known)!;
          this.things.set(known, { ...t, updatedAt: now, attrs: { ...t.attrs, modified: now } });
          this.patches.delete(known);
          this.version++;
        }
        // a new folder further down shows up in the one above it; one that is known was never opened
        if (!known || below === p) out.push({ id, path: l.path, news: !known });
      }
      return out;
    }
    return [];
  }

  /**
   * Keep it small: beyond the limits the listing longest out of use goes, with all that was listed below it. What is
   * in `keep` stays; so does what was of use in the last minute, because it may well be in view.
   */
  evict(keep: Iterable<string>, now: number) {
    const safe = new Set(keep);
    let gone = false;
    if (this.things.size > this.max || this.lists.size > this.maxLists) {
      const old = [...this.lists].filter(([id, l]) => !safe.has(id) && now - l.used > 60_000).sort((a, b) => a[1].used - b[1].used);
      for (const [id] of old) {
        if (this.things.size <= this.max * 0.8 && this.lists.size <= this.maxLists * 0.8) break;
        // a folder that holds one that is needed stays
        if ([...safe].some((s) => s.replace(PREFIX, '').startsWith(id.replace(PREFIX, '') + '/'))) continue;
        this.unlist(id);
        gone = true;
      }
    }
    // previews of the server's things hang on no listing: the oldest go beyond a few hundred
    for (const id of this.patches.keys()) {
      if (this.patches.size <= 300) break;
      if (!safe.has(id)) { this.patches.delete(id); gone = true; }
    }
    if (gone) this.version++;
    return gone;
  }

  /** The server's things with everything listed below them. A thing the server knows by the same id wins. */
  merge(base: Thing[]): Thing[] {
    if (!this.things.size && !this.patches.size && !this.lists.size) return base;
    const known = new Set<string>(), out: Thing[] = [];
    for (const t of base) { known.add(t.id); out.push(this.dressed(t)); }
    // only what still hangs on one of the server's things (a project that was removed takes its folders along)
    const live = new Map<string, boolean>();
    const hangs = (t: Thing, deep = 0): boolean => {
      let ok = live.get(t.id);
      if (ok !== undefined) return ok;
      const up = t.parent ? this.things.get(t.parent) : undefined;
      ok = !!t.parent && (known.has(t.parent) || (!!up && deep < 64 && hangs(up, deep + 1)));
      live.set(t.id, ok);
      return ok;
    };
    for (const t of this.things.values()) if (!known.has(t.id) && hangs(t)) out.push(this.dressed(t));
    return out;
  }
}

/** the ids from a thing up to the top, the thing first */
export function ancestry(id: string | null, lookup: Lookup): string[] {
  const out: string[] = [];
  for (let cur = id ?? undefined, i = 0; cur && i < 64; i++) { out.push(cur); cur = lookup(cur)?.parent; }
  return out;
}

/** what a job works on: one drive or share, so that a slow one does not keep the others waiting */
const rootOf = (path: string) => { const p = norm(path); return p.startsWith('//') ? p.split('/').slice(0, 4).join('/') : p.slice(0, p.indexOf('/') < 0 ? undefined : p.indexOf('/')); };

interface Job { path: string; run: () => Promise<void>; force: boolean }
/** requests that wait; beyond that the oldest goes, and the map asks again if it is still in view */
const WAITING = 80;

/**
 * One request per folder, a few at a time and fewer per drive. Asked for last is served first: that is what is on the
 * screen now. A request that takes too long gives its place to others; its answer still counts.
 */
export class Queue {
  private waiting = new Map<string, Job>();
  /** has to run once more when it is done: something changed while it was running */
  private again = new Map<string, Job>();
  private running = new Map<string, string>();
  private slots = new Set<string>();
  private lanes: number;
  private perRoot: number;
  private patience: number;
  constructor(lanes = 5, perRoot = 3, patience = 8000) {
    this.lanes = lanes;
    this.perRoot = perRoot;
    this.patience = patience;
  }

  busy(id: string) { return this.running.has(id) || this.waiting.has(id); }
  /** force: what a request that is running already brings back is not new enough */
  add(id: string, path: string, run: () => Promise<void>, force = false) {
    const job: Job = { path, run, force: force || !!this.waiting.get(id)?.force };
    if (this.running.has(id)) { if (force) this.again.set(id, job); return; }
    this.waiting.delete(id);
    this.waiting.set(id, job);
    // nobody waits for what scrolled by long ago; a refresh nobody else would ask for goes last
    if (this.waiting.size > WAITING) this.waiting.delete(([...this.waiting].find(([, j]) => !j.force) ?? [this.waiting.keys().next().value!])[0]);
    this.next();
  }
  private once(id: string) {
    const job = this.again.get(id);
    if (this.again.delete(id)) this.waiting.set(id, job!);
    this.next();
  }
  private next() {
    for (const [id, job] of [...this.waiting].reverse()) {
      if (this.slots.size >= this.lanes) return;
      const root = rootOf(job.path);
      let same = 0;
      for (const s of this.slots) if (this.running.get(s) === root) same++;
      if (same >= this.perRoot) continue;
      this.waiting.delete(id);
      this.running.set(id, root);
      this.slots.add(id);
      const free = () => { if (this.slots.delete(id)) this.next(); };
      const late = setTimeout(free, this.patience);
      void job.run().catch(() => undefined).then(() => { clearTimeout(late); this.running.delete(id); this.slots.delete(id); this.once(id); });
    }
  }
}

/** whether a path lies in one of these folders (normalised) */
export const within = (path: string, roots: Iterable<string>) => { const p = norm(path); for (const r of roots) if (inside(r, p)) return true; return false; };
