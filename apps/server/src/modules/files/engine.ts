// The file index: one SQLite table for every place, built by a walk, kept current by a watcher,
// compared against the disk at start. Places on another machine or a network share are walked
// periodically in the background instead of watched. Also owns the drive and place things on the map.
import { lstat, stat } from 'node:fs/promises';
import { basename, dirname, extname, resolve, sep } from 'node:path';
import { watch } from 'chokidar';
import type { FSWatcher } from 'chokidar';
import type { Json } from '@atlas/protocol';
import type { ModuleContext } from '../../kernel/module.ts';
import { DATA_DIR, pinsOf } from '../../kernel/config.ts';
import type { PlaceConfig } from '../../kernel/config.ts';
import { slug } from '../../kernel/store.ts';
import { IgnoreMatcher, SKIPPED_DIRS } from './ignore.ts';
import { walk } from './walker.ts';
import type { Entry } from './walker.ts';
import { REACH_MS, detectDrives, driveFor, driveKey, drivesMark, rootOf, sameHost, hostOf, serverAnswers, shareOf } from './drives.ts';
import type { DriveInfo } from './drives.ts';
import { askDrive, hangs } from './probe.ts';
import { isInside } from './guard.ts';

export const MIGRATIONS = [
  `CREATE TABLE files (
     path TEXT PRIMARY KEY, place TEXT NOT NULL, name TEXT NOT NULL, lname TEXT NOT NULL,
     ext TEXT NOT NULL, dir INTEGER NOT NULL, size INTEGER NOT NULL, modified INTEGER NOT NULL
   ) WITHOUT ROWID;
   CREATE INDEX files_place ON files (place);`,
  // place:<id> → which folder the index of that place was completed for; drives → the drives as last seen
  'CREATE TABLE files_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);',
];

/** how often a remote place or share is compared with the disk */
const REMOTE_EVERY_MS = 20 * 60 * 1000;
/** how often the numbers of the drives are read, and how often it is only checked whether one came or went */
const DRIVES_EVERY_MS = 2 * 60 * 1000;
const PLUGGED_EVERY_MS = 15 * 1000;
/** one file.changed event per project within this window */
/** a file touched longer ago than this is not news */
const JUST_NOW_MS = 10 * 60_000;
const EVENT_WINDOW_MS = 4000;
/** paths named in one file.changed event */
const EVENT_PATHS = 20;

interface Rt {
  cfg: PlaceConfig;
  key: string;
  remote: boolean;
  matcher: IgnoreMatcher;
  watcher?: FSWatcher;
  timer?: NodeJS.Timeout;
  cancel: boolean;
  walking: boolean;
  /** a complete index of this folder exists (also from an earlier run): comparing it with the disk happens quietly */
  indexed: boolean;
  /** the folder cannot be read right now */
  offline: boolean;
  /** a folder behind the network that has not answered yet whether it is there */
  unasked: boolean;
  dirty: boolean;
  aggTimer?: NodeJS.Timeout;
  pending: Map<string, string>;
  flushTimer?: NodeJS.Timeout;
  rescanTimer?: NodeJS.Timeout;
  files: number;
  sizeGb: number;
  lastActivity: number;
}

export interface Hit { name: string; path: string; place: string; size: number; modified: number; dir: boolean }

const gb = (bytes: number) => Math.round((bytes / 1024 ** 3) * 1000) / 1000;
const placeKey = (p: PlaceConfig) => `${p.path}|${p.machine ?? ''}`;

export class FileEngine {
  private ctx: ModuleContext;
  private rts = new Map<string, Rt>();
  private drives: DriveInfo[] = [];
  private timers: NodeJS.Timeout[] = [];
  private looking?: Promise<void>;
  private mark?: string;
  private lanes: Record<'local' | 'remote', Promise<void>> = { local: Promise.resolve(), remote: Promise.resolve() };
  private bursts = new Map<string, { count: number; timer: NodeJS.Timeout; place: string; paths: Set<string> }>();
  private stopped = false;
  private closed: () => (file: string) => boolean;
  /** pinned folders that were not there at the last look */
  private lost = new Set<string>();
  /** runs after drives and places were shown anew */
  onShown?: () => void;

  /** `closed`: whether a file lies where only the owner looks; asked anew for every event */
  constructor(ctx: ModuleContext, closed: () => (file: string) => boolean = () => () => false) {
    this.ctx = ctx;
    this.closed = closed;
  }

  private get db() { return this.ctx.db; }
  private get machineId() { return this.ctx.config.value.machine.id; }

  /**
   * With the drives of the last run the places are on the map when this resolves. Asking the system about the
   * drives takes a second or more, so that happens in the background (the first time, the places wait for it).
   */
  async start() {
    const places = () => this.ctx.config.value.places;
    this.drives = await this.savedDrives();
    const known = this.drives.length > 0;
    if (known) await this.sync(places());
    void this.look().then(() => (known ? undefined : this.sync(places()))).catch((e) => this.ctx.log.error('places could not be shown', e));
    this.timers = [setInterval(() => void this.look(), DRIVES_EVERY_MS), setInterval(() => void this.watchDrives(), PLUGGED_EVERY_MS)];
    for (const t of this.timers) t.unref();
  }

  /** Current numbers of the drives; places that were not reachable are tried again. */
  private look(): Promise<void> {
    this.looking ??= (async () => {
      await this.refreshDrives();
      if (this.stopped) return;
      // a stick that was pulled out takes its places along; a place without an answer in time stays as it is
      for (const rt of [...this.rts.values()]) {
        if (rt.offline || rt.unasked) continue;
        const { path } = rt.cfg;
        if (this.driveOf(path).state === 'offline' || (!rt.remote && (await this.exists(path)) === false)) await this.leave(rt);
      }
      for (const { path } of pinsOf(this.ctx.config.value)) {
        if ([...this.rts.values()].some((rt) => rt.cfg.path === path)) continue;
        const there = this.driveOf(path).state === 'offline' ? false : await this.exists(path);
        if (there) this.lost.delete(path); else if (there === false) this.lost.add(path);
      }
      if (this.stopped) return;
      this.publishAll();
      for (const rt of this.rts.values()) {
        if (rt.offline && this.driveOf(rt.cfg.path).state !== 'offline') this.enqueue(rt, rt.remote ? 'remote' : 'local');
      }
    })().finally(() => { this.looking = undefined; });
    return this.looking;
  }

  /** A stick that was plugged in or pulled out shows within seconds. */
  private async watchDrives() {
    if (this.looking || this.stopped) return;
    const mark = await drivesMark(this.drives);
    const changed = this.mark !== undefined && mark !== this.mark;
    this.mark = mark;
    if (changed) await this.look();
  }

  /** The folder of a local place is gone. Its watcher ends, for it would not come back with the folder; the index stays. */
  private async leave(rt: Rt) {
    rt.offline = true;
    rt.pending.clear();
    for (const t of [rt.flushTimer, rt.rescanTimer]) clearTimeout(t);
    rt.flushTimer = rt.rescanTimer = undefined;
    const w = rt.watcher;
    rt.watcher = undefined;
    await w?.close().catch(() => {});
    if (!rt.cancel) this.publish(rt);
  }

  private remembered(key: string): string | undefined {
    return this.db.get<{ value: string }>('SELECT value FROM files_state WHERE key = ?', key)?.value;
  }

  private remember(key: string, value: string) {
    this.db.run('INSERT INTO files_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value);
  }

  /** The drives of the last run that are still there. Network drives are not asked here: that can wait, the start cannot. */
  private async savedDrives(): Promise<DriveInfo[]> {
    let list: DriveInfo[];
    try {
      list = JSON.parse(this.remembered('drives') ?? '[]') as DriveInfo[];
      if (!Array.isArray(list) || !list.every((d) => typeof d?.mount === 'string' && typeof d.label === 'string')) return [];
    } catch {
      return [];
    }
    const there = await Promise.all(list.map((d) => d.network || this.exists(rootOf(d.mount), list)));
    return list.filter((_, i) => there[i]).map((d) => (d.network ? { ...d, state: 'unknown' } : d));
  }

  async stop() {
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    for (const rt of [...this.rts.values()]) await this.teardown(rt);
    for (const b of this.bursts.values()) clearTimeout(b.timer);
  }

  // ── places ──

  /** Make the running state match the configured places: index new ones, drop removed ones. */
  async sync(places: PlaceConfig[]) {
    if (this.stopped) return;
    const want = new Map(places.map((p) => [p.id, p]));
    for (const rt of [...this.rts.values()]) {
      const next = want.get(rt.cfg.id);
      if (!next || placeKey(next) !== rt.key) {
        await this.teardown(rt);
        this.db.run('DELETE FROM files WHERE place = ?', rt.cfg.id);
        this.db.run('DELETE FROM files_state WHERE key = ?', `place:${rt.cfg.id}`);
        this.ctx.store.remove(`place:${rt.cfg.id}`);
        this.rts.delete(rt.cfg.id);
      }
    }
    // only disks are waited for; what lies behind the network says so when it answers
    const near = places.filter((p) => !this.rts.has(p.id) && !this.isRemote(p));
    const there = new Map(await Promise.all(near.map(async (p) => [p.id, !!(await this.exists(p.path))] as const)));
    if (this.stopped) return;
    this.publishDrives();
    for (const p of places) {
      const rt = this.rts.get(p.id);
      if (rt) {
        rt.cfg = p;
        this.publish(rt);
        continue;
      }
      this.add(p, there.get(p.id));
    }
    for (const row of this.db.all<{ place: string }>('SELECT DISTINCT place FROM files')) {
      if (!want.has(row.place)) this.db.run('DELETE FROM files WHERE place = ?', row.place);
    }
    this.publishDrives();
    this.onShown?.();
  }

  private isRemote(p: PlaceConfig): boolean {
    return !!p.machine || this.isNetwork(resolve(p.path));
  }

  /** Whether a folder is there; undefined when nobody can say in time. Behind a machine that is off, no file is touched. */
  async exists(path: string, drives = this.drives): Promise<boolean | undefined> {
    const full = resolve(path);
    const { network } = driveFor(full, drives);
    if (network && !(await this.answers(full))) return undefined;
    return askDrive(await driveKey(full, drives), network, () => stat(full).then(() => true, () => false), REACH_MS);
  }

  /** `there`: undefined while nobody has asked */
  private add(cfg: PlaceConfig, there: boolean | undefined) {
    const key = placeKey(cfg);
    const indexedFor = this.remembered(`place:${cfg.id}`);
    // the settings were changed while the server was off: what is indexed belongs to another folder
    if (indexedFor !== undefined && indexedFor !== key) this.db.run('DELETE FROM files WHERE place = ?', cfg.id);
    const rt: Rt = {
      cfg, key, remote: this.isRemote(cfg), indexed: indexedFor === key, offline: there === false, unasked: there === undefined,
      matcher: new IgnoreMatcher(resolve(cfg.path), undefined, [DATA_DIR]),
      cancel: false, walking: false, dirty: false, pending: new Map(), files: 0, sizeGb: 0, lastActivity: 0,
    };
    this.rts.set(cfg.id, rt);
    this.aggregate(rt);
    this.publish(rt, rt.indexed ? undefined : 'Waiting to be indexed');
    if (rt.unasked) {
      // not left to the index: that takes one remote place after the other
      void this.exists(cfg.path).then((ok) => {
        if (rt.cancel || this.stopped || !rt.unasked) return;
        rt.unasked = false;
        rt.offline = !ok;
        this.publish(rt, rt.indexed ? undefined : 'Waiting to be indexed');
      });
    }
    if (rt.remote) {
      this.enqueue(rt, 'remote');
      rt.timer = setInterval(() => this.enqueue(rt, 'remote'), REMOTE_EVERY_MS);
      rt.timer.unref();
    } else {
      this.enqueue(rt, 'local');
    }
  }

  private async teardown(rt: Rt) {
    rt.cancel = true;
    clearInterval(rt.timer);
    clearTimeout(rt.aggTimer);
    clearTimeout(rt.flushTimer);
    clearTimeout(rt.rescanTimer);
    const w = rt.watcher;
    rt.watcher = undefined;
    await w?.close().catch(() => {});
  }

  private enqueue(rt: Rt, lane: 'local' | 'remote') {
    this.lanes[lane] = this.lanes[lane].then(() => this.index(rt, lane)).catch((e) => this.ctx.log.error('index failed', e));
  }

  // ── indexing ──

  private async index(rt: Rt, lane: 'local' | 'remote') {
    if (rt.cancel || this.stopped || rt.walking) return;
    const root = resolve(rt.cfg.path);
    const there = await this.exists(root);
    rt.unasked = false;
    if (rt.cancel || this.stopped || rt.walking) return;
    // a disk that is only slow keeps its state and its watcher
    if (there === undefined && !rt.remote && rt.watcher) return;
    if (!there) return this.leave(rt);
    rt.offline = false;
    rt.walking = true;
    this.publish(rt);
    if (lane === 'local' && !rt.watcher) this.watch(rt, root);
    const known = new Map<string, { size: number; modified: number; dir: number }>();
    for (const r of this.db.all<{ path: string; size: number; modified: number; dir: number }>('SELECT path, size, modified, dir FROM files WHERE place = ?', rt.cfg.id)) {
      known.set(r.path, r);
    }
    const started = Date.now();
    let seen = 0;
    let lastPublish = 0;
    try {
      await walk({
        root, matcher: rt.matcher,
        // a share that dies meanwhile keeps the calls it got
        dirs: lane === 'remote' ? 1 : 6,
        stats: lane === 'remote' ? 2 : 24,
        cancelled: () => rt.cancel,
        onBatch: (batch) => {
          this.db.tx(() => {
            for (const e of batch) {
              const old = known.get(e.path);
              known.delete(e.path);
              seen++;
              if (old && old.size === e.size && old.modified === e.modified && old.dir === (e.dir ? 1 : 0)) continue;
              this.put(rt.cfg.id, e);
            }
          });
          if (!rt.indexed && Date.now() - lastPublish > 1500) {
            lastPublish = Date.now();
            this.publish(rt, `Indexing: ${seen.toLocaleString('en-US')} entries`);
          }
        },
      });
      if (rt.cancel) return;
      // the share went away during the walk: what was not seen is not gone
      if (known.size && !(await this.exists(root))) return await this.leave(rt);
      if (rt.cancel) return;
      const gone = [...known.keys()];
      for (let i = 0; i < gone.length; i += 500) {
        this.db.tx(() => { for (const p of gone.slice(i, i + 500)) this.db.run('DELETE FROM files WHERE path = ?', p); });
        await new Promise<void>((r) => setImmediate(r));
      }
      rt.indexed = true;
      this.remember(`place:${rt.cfg.id}`, rt.key);
      this.ctx.store.clear(`files-index:${rt.cfg.id}`);
    } catch (e) {
      this.ctx.store.notice(`Place "${rt.cfg.name}" could not be indexed`, `${(e as Error).message}. The next attempt is made automatically.`, `place:${rt.cfg.id}`, { level: 3, key: `files-index:${rt.cfg.id}` });
    } finally {
      rt.walking = false;
    }
    this.aggregate(rt);
    this.publish(rt);
    if (!rt.cancel) {
      this.ctx.log.info(`${rt.cfg.id}: ${rt.files.toLocaleString('en-US')} files in ${((Date.now() - started) / 1000).toFixed(1)} s${rt.remote ? ' (not watched)' : ''}`);
    }
  }

  private put(place: string, e: Entry) {
    this.db.run(
      `INSERT INTO files (path, place, name, lname, ext, dir, size, modified) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (path) DO UPDATE SET place = excluded.place, name = excluded.name, lname = excluded.lname, ext = excluded.ext,
         dir = excluded.dir, size = excluded.size, modified = excluded.modified`,
      e.path, place, e.name, e.name.toLowerCase(), e.ext, e.dir ? 1 : 0, e.size, e.modified,
    );
  }

  /** Index a folder tree that appeared through an action (a moved or renamed folder). */
  async addTree(path: string, place: string) {
    const rt = this.rts.get(place);
    if (!rt) return;
    await walk({ root: path, matcher: rt.matcher, dirs: 4, stats: 16, onBatch: (b) => this.db.tx(() => { for (const e of b) this.put(place, e); }) });
    await this.touch(path, place);
  }

  /** Called by actions that changed the disk themselves, so the index is right before the watcher reports. */
  async touch(path: string, place: string) {
    try {
      const st = await lstat(path);
      const name = basename(path);
      this.put(place, { path, name, ext: extname(name).slice(1).toLowerCase(), dir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, modified: st.isDirectory() ? 0 : Math.round(st.mtimeMs) });
    } catch { /* gone */ }
    const rt = this.rts.get(place);
    if (rt) this.markDirty(rt);
  }

  forget(path: string, place: string) {
    this.dropPath(path);
    const rt = this.rts.get(place);
    if (rt) this.markDirty(rt);
  }

  private dropPath(path: string) {
    this.db.run('DELETE FROM files WHERE path = ?', path);
    const prefix = path.endsWith(sep) ? path : path + sep;
    const upper = prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1);
    this.db.run('DELETE FROM files WHERE path >= ? AND path < ?', prefix, upper);
  }

  // ── watching ──

  private watch(rt: Rt, root: string) {
    const ignored = (p: string, st?: { isDirectory(): boolean }) => {
      if (p === root) return false;
      if (!st) return SKIPPED_DIRS.has(basename(p).toLowerCase()) || rt.matcher.ignores(p, true) || rt.matcher.ignores(p, false);
      return rt.matcher.ignores(p, st.isDirectory());
    };
    const w = watch(root, { ignoreInitial: true, ignored, followSymlinks: false, persistent: true });
    w.on('all', (event, path) => {
      rt.pending.set(path, event);
      rt.flushTimer ??= setTimeout(() => void this.flush(rt), 250);
    });
    w.on('error', (e) => this.ctx.log.warn(`${rt.cfg.id}: watcher: ${(e as Error).message}`));
    rt.watcher = w;
  }

  private async flush(rt: Rt) {
    rt.flushTimer = undefined;
    const batch = [...rt.pending];
    rt.pending.clear();
    // the folder itself went, with the drive or without: its files did not change
    if (batch.some(([path, event]) => event === 'unlinkDir' && path === resolve(rt.cfg.path))) return this.leave(rt);
    for (const [path, event] of batch) {
      if (rt.cancel) return;
      if (basename(path) === '.gitignore') {
        rt.matcher.invalidate(dirname(path));
        clearTimeout(rt.rescanTimer);
        rt.rescanTimer = setTimeout(() => this.enqueue(rt, 'local'), 3000);
      }
      if (event === 'unlink' || event === 'unlinkDir') {
        this.dropPath(path);
        if (event === 'unlink') this.noteChange(rt, path);
        continue;
      }
      try {
        const st = await lstat(path);
        const name = basename(path);
        const isDir = st.isDirectory();
        this.put(rt.cfg.id, { path, name, ext: isDir ? '' : extname(name).slice(1).toLowerCase(), dir: isDir, size: isDir ? 0 : st.size, modified: isDir ? 0 : Math.round(st.mtimeMs) });
        // the watcher also names files it only sees for the first time; those did not change now
        if (!isDir && Date.now() - Math.max(st.mtimeMs, st.ctimeMs) < JUST_NOW_MS) this.noteChange(rt, path);
      } catch { this.dropPath(path); }
    }
    this.markDirty(rt);
  }

  private markDirty(rt: Rt) {
    rt.dirty = true;
    rt.aggTimer ??= setTimeout(() => {
      rt.aggTimer = undefined;
      if (rt.cancel) return;
      this.aggregate(rt);
      this.publish(rt);
    }, 5000);
  }

  /** file.changed, at most one event per project per window, with the number of changes and the first of the paths. */
  private noteChange(rt: Rt, path: string) {
    if (rt.cfg.kind !== 'projects') return;
    const rel = path.slice(resolve(rt.cfg.path).length).split(sep).filter(Boolean);
    if (rel.length < 2) return;
    const thing = `project:${slug(rel[0])}`;
    const b = this.bursts.get(thing);
    if (b) {
      b.count++;
      if (b.paths.size < EVENT_PATHS) b.paths.add(path);
      return;
    }
    const burst = {
      count: 1, place: rt.cfg.id, paths: new Set([path]),
      timer: setTimeout(() => {
        this.bursts.delete(thing);
        const closed = this.closed();
        const paths = [...burst.paths].filter((p) => !closed(p));
        this.ctx.store.emit('file.changed', {
          thing, text: `${burst.count} file${burst.count === 1 ? '' : 's'} changed`,
          data: { count: burst.count, place: burst.place, ...(paths.length ? { paths } : {}) },
        });
      }, EVENT_WINDOW_MS),
    };
    burst.timer.unref();
    this.bursts.set(thing, burst);
  }

  // ── numbers and things ──

  private aggregate(rt: Rt) {
    const r = this.db.get<{ n: number; s: number | null; m: number | null }>(
      'SELECT COUNT(*) AS n, SUM(size) AS s, MAX(modified) AS m FROM files WHERE place = ? AND dir = 0', rt.cfg.id);
    rt.files = r?.n ?? 0;
    rt.sizeGb = gb(r?.s ?? 0);
    rt.lastActivity = r?.m ?? 0;
    rt.dirty = false;
  }

  private driveId(drive: DriveInfo) {
    return `drive:${this.machineId}-${slug(drive.mount)}`;
  }

  /** The machine a drive belongs to: a share of a machine from the settings is that machine's, everything else is this one's. */
  private ownerOf(drive: DriveInfo): string {
    const host = drive.network ? hostOf(drive.remote) : undefined;
    return (host && this.ctx.config.value.machines?.find((m) => sameHost(m.host, host))?.id) || this.machineId;
  }

  /** The drive of a path as it is now: offline when it was there and is no longer. */
  private driveOf(path: string): DriveInfo {
    const drive = driveFor(resolve(path), this.drives);
    if (this.drives.includes(drive)) return drive;
    return { ...drive, state: this.drives.length && !drive.network ? 'offline' : 'unknown' };
  }

  /** A pinned folder that was not there at the last look. */
  isLost(path: string): boolean {
    return this.lost.has(path);
  }

  /** What a folder hangs on: its drive, or the machine the settings name when the drive is not that machine's. */
  homeOf(path: string, machine?: string): { drive: DriveInfo; parent: string } {
    const drive = this.driveOf(path);
    return { drive, parent: !machine || machine === this.ownerOf(drive) ? this.driveId(drive) : `machine:${machine}` };
  }

  /** `progress`: what is shown while the first index is being built */
  private publish(rt: Rt, progress?: string) {
    const { parent } = this.homeOf(rt.cfg.path, rt.cfg.machine);
    const building = !rt.indexed && (rt.walking || !!progress);
    const wasOffline = this.ctx.store.things.get(`place:${rt.cfg.id}`)?.state === 'offline';
    this.ctx.store.upsert({
      id: `place:${rt.cfg.id}`, kind: 'place', name: rt.cfg.name, parent, source: 'files',
      ...(rt.unasked ? {} : { state: rt.offline ? 'offline' : building ? 'starting' : 'ok' }),
      summary: rt.offline ? (rt.cfg.machine ? 'Not reachable' : 'Folder not found')
        : building ? progress ?? 'Indexing…'
        : `${rt.files.toLocaleString('en-US')} files, ${rt.sizeGb} GB${rt.remote ? ', checked periodically' : ''}`,
      attrs: {
        path: rt.cfg.path, kind: rt.cfg.kind, zone: rt.cfg.zone, sizeGb: rt.sizeGb, files: rt.files,
        lastActivity: rt.lastActivity, watched: !rt.remote, ...(rt.cfg.machine ? { machine: rt.cfg.machine } : {}),
      } as Record<string, Json>,
    });
    // its pin says the same
    if (wasOffline !== rt.offline) this.onShown?.();
  }

  /** Show drives and places again: whose a share is may have changed with the settings. */
  refresh() {
    if (!this.stopped) this.publishAll();
  }

  private publishAll() {
    this.publishDrives();
    for (const rt of this.rts.values()) this.publish(rt);
    this.onShown?.();
  }

  private publishDrives() {
    const shown = new Map<string, DriveInfo>();
    for (const d of this.drives) if (!shown.has(this.driveId(d))) shown.set(this.driveId(d), d);
    // the drive of a place or pin stays, also while it is unplugged
    const pins = pinsOf(this.ctx.config.value).map((p) => ({ path: p.path, machine: this.placeOf(resolve(p.path))?.machine }));
    for (const { path, machine } of [...[...this.rts.values()].map((rt) => rt.cfg), ...pins]) {
      const { drive, parent } = this.homeOf(path, machine);
      if (parent === this.driveId(drive) && !shown.has(parent)) shown.set(parent, drive);
    }
    this.ctx.store.sync('files', 'drive', [...shown].map(([id, d]) => ({
      id, name: d.label ? `${d.label} (${d.mount})` : d.mount, parent: `machine:${this.ownerOf(d)}`,
      ...(d.state === 'unknown' ? {} : { state: d.state ?? 'ok' }),
      summary: d.state === 'offline' ? 'Not reachable'
        : d.totalGb ? `${d.usedGb} of ${d.totalGb} GB used${d.network ? ', network' : ''}` : d.state === 'unknown' ? 'No answer yet' : d.network ? 'network' : undefined,
      attrs: {
        mount: d.mount, label: d.label, fsType: d.fsType, usedGb: d.usedGb, totalGb: d.totalGb,
        ...(d.network ? { network: true } : {}), ...(d.remote ? { remote: d.remote } : {}),
      },
    })));
  }

  private async refreshDrives() {
    try {
      const shares = [...this.ctx.config.value.places, ...pinsOf(this.ctx.config.value)].map((p) => shareOf(resolve(p.path))).filter((s) => s !== undefined);
      const found = await detectDrives(this.drives, shares);
      if (!found) return;
      this.drives = found;
      this.remember('drives', JSON.stringify(found));
    } catch (e) {
      this.ctx.log.warn('drives could not be read:', (e as Error).message);
    }
  }

  /** Whether it makes sense to touch this path now: a drive behind another machine is asked only when that machine answers. */
  async answers(path: string): Promise<boolean> {
    const d = driveFor(path, this.drives);
    return !d.network || (!hangs(d.mount) && (await serverAnswers(d.remote, d.fsType)));
  }

  mountOf(path: string): string {
    return driveFor(path, this.drives).mount;
  }

  isNetwork(path: string): boolean {
    return driveFor(path, this.drives).network;
  }

  /** Where network drives are mounted. */
  networkMounts(): string[] {
    return this.drives.filter((d) => d.network).map((d) => d.mount);
  }

  // ── queries ──

  search(query: string, opts: { place?: string; limit?: number; skipPlaces?: string[] } = {}): Hit[] {
    const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!tokens.length) return [];
    const where = tokens.map(() => 'instr(lname, ?) > 0');
    const args: unknown[] = [...tokens];
    if (opts.place) { where.push('place = ?'); args.push(opts.place); }
    if (opts.skipPlaces?.length) { where.push(`place NOT IN (${opts.skipPlaces.map(() => '?').join(', ')})`); args.push(...opts.skipPlaces); }
    const first = tokens[0];
    const rows = this.db.all<{ name: string; path: string; place: string; size: number; modified: number; dir: number }>(
      `SELECT name, path, place, size, modified, dir FROM files WHERE ${where.join(' AND ')}
       ORDER BY (lname = ?) DESC, (instr(lname, ?) = 1) DESC, dir ASC, modified DESC LIMIT ?`,
      ...args, first, first, Math.min(Math.max(opts.limit ?? 50, 1), 500),
    );
    return rows.map((r) => ({ ...r, dir: !!r.dir }));
  }

  roots(): string[] {
    return this.drives.map((d) => d.mount);
  }

  /** place id by id or name, for search filters */
  placeId(ref: string): string | undefined {
    const p = this.ctx.config.value.places.find((x) => x.id === ref || x.name.toLowerCase() === ref.toLowerCase());
    return p?.id;
  }

  /** the place a real path belongs to, for the project of a path */
  placeOf(path: string): PlaceConfig | undefined {
    return this.ctx.config.value.places.find((p) => isInside(resolve(p.path), path));
  }
}
