// The file index: one SQLite table for every place, built by a walk, kept current by a watcher,
// compared against the disk at start. Places on another machine or a network share are walked
// periodically in the background instead of watched. Also owns the drive and place things on the map.
import { lstat, stat } from 'node:fs/promises';
import { basename, dirname, extname, resolve, sep } from 'node:path';
import { watch } from 'chokidar';
import type { FSWatcher } from 'chokidar';
import type { Json } from '@atlas/protocol';
import type { ModuleContext } from '../../kernel/module.ts';
import { DATA_DIR } from '../../kernel/config.ts';
import type { PlaceConfig } from '../../kernel/config.ts';
import { slug } from '../../kernel/store.ts';
import { IgnoreMatcher, SKIPPED_DIRS } from './ignore.ts';
import { walk } from './walker.ts';
import type { Entry } from './walker.ts';
import { detectDrives, driveFor } from './drives.ts';
import type { DriveInfo } from './drives.ts';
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
/** how long a folder or drive may take to answer before it counts as not reachable for now */
const REACH_MS = 1500;
/** one file.changed event per project within this window */
const EVENT_WINDOW_MS = 4000;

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
  dirty: boolean;
  aggTimer?: NodeJS.Timeout;
  pending: Map<string, string>;
  flushTimer?: NodeJS.Timeout;
  rescanTimer?: NodeJS.Timeout;
  files: number;
  sizeGb: number;
  lastActivity: number;
  driveId?: string;
}

export interface Hit { name: string; path: string; place: string; size: number; modified: number; dir: boolean }

const gb = (bytes: number) => Math.round((bytes / 1024 ** 3) * 1000) / 1000;
const placeKey = (p: PlaceConfig) => `${p.path}|${p.machine ?? ''}`;

/** Never waits longer than REACH_MS: a share whose machine is off can take half a minute to say so. */
async function reachable(path: string): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<boolean>((r) => { timer = setTimeout(() => r(false), REACH_MS); });
  return Promise.race([stat(path).then(() => true, () => false), late]).finally(() => clearTimeout(timer));
}

export class FileEngine {
  private ctx: ModuleContext;
  private rts = new Map<string, Rt>();
  private drives: DriveInfo[] = [];
  private drivesTimer?: NodeJS.Timeout;
  private lanes: Record<'local' | 'remote', Promise<void>> = { local: Promise.resolve(), remote: Promise.resolve() };
  private bursts = new Map<string, { count: number; timer: NodeJS.Timeout; place: string }>();
  private stopped = false;

  constructor(ctx: ModuleContext) {
    this.ctx = ctx;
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
    this.drivesTimer = setInterval(() => void this.look(), 2 * 60 * 1000);
    this.drivesTimer.unref();
  }

  /** Current numbers of the drives; places that were not reachable are tried again. */
  private async look() {
    await this.refreshDrives();
    if (this.stopped) return;
    this.publishAll();
    for (const rt of this.rts.values()) if (rt.offline) this.enqueue(rt, rt.remote ? 'remote' : 'local');
  }

  private remembered(key: string): string | undefined {
    return this.db.get<{ value: string }>('SELECT value FROM files_state WHERE key = ?', key)?.value;
  }

  private remember(key: string, value: string) {
    this.db.run('INSERT INTO files_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value);
  }

  /** The drives of the last run that are still there. */
  private async savedDrives(): Promise<DriveInfo[]> {
    let list: DriveInfo[];
    try {
      list = JSON.parse(this.remembered('drives') ?? '[]') as DriveInfo[];
      if (!Array.isArray(list) || !list.every((d) => typeof d?.mount === 'string' && typeof d.label === 'string')) return [];
    } catch {
      return [];
    }
    const there = await Promise.all(list.map((d) => reachable(d.mount.endsWith(sep) ? d.mount : d.mount + sep)));
    return list.filter((_, i) => there[i]);
  }

  async stop() {
    this.stopped = true;
    clearInterval(this.drivesTimer);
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
    const there = new Map(await Promise.all(places.filter((p) => !this.rts.has(p.id)).map(async (p) => [p.id, await reachable(resolve(p.path))] as const)));
    if (this.stopped) return;
    for (const p of places) {
      const rt = this.rts.get(p.id);
      if (rt) {
        rt.cfg = p;
        this.publish(rt);
        continue;
      }
      this.add(p, there.get(p.id) ?? true);
    }
    for (const row of this.db.all<{ place: string }>('SELECT DISTINCT place FROM files')) {
      if (!want.has(row.place)) this.db.run('DELETE FROM files WHERE place = ?', row.place);
    }
    this.publishDrives();
  }

  private add(cfg: PlaceConfig, there: boolean) {
    const drive = driveFor(resolve(cfg.path), this.drives);
    const key = placeKey(cfg);
    const indexedFor = this.remembered(`place:${cfg.id}`);
    // the settings were changed while the server was off: what is indexed belongs to another folder
    if (indexedFor !== undefined && indexedFor !== key) this.db.run('DELETE FROM files WHERE place = ?', cfg.id);
    const rt: Rt = {
      cfg, key, remote: !!cfg.machine || drive.network, indexed: indexedFor === key, offline: !there,
      matcher: new IgnoreMatcher(resolve(cfg.path), undefined, [DATA_DIR]),
      cancel: false, walking: false, dirty: false, pending: new Map(), files: 0, sizeGb: 0, lastActivity: 0,
    };
    this.rts.set(cfg.id, rt);
    this.aggregate(rt);
    this.publish(rt, rt.indexed ? undefined : 'Waiting to be indexed');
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
    rt.offline = !(await reachable(root));
    if (rt.cancel || this.stopped || rt.walking) return;
    if (rt.offline) return this.publish(rt);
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
        dirs: lane === 'remote' ? 2 : 6,
        stats: lane === 'remote' ? 6 : 24,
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
      if (known.size && !(await reachable(root))) { rt.offline = true; return this.publish(rt); }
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
        if (!isDir) this.noteChange(rt, path);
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

  /** file.changed, at most one event per project per window, with the number of changes. */
  private noteChange(rt: Rt, path: string) {
    if (rt.cfg.kind !== 'projects') return;
    const rel = path.slice(resolve(rt.cfg.path).length).split(sep).filter(Boolean);
    if (rel.length < 2) return;
    const thing = `project:${slug(rel[0])}`;
    const b = this.bursts.get(thing);
    if (b) { b.count++; return; }
    const burst = {
      count: 1, place: rt.cfg.id,
      timer: setTimeout(() => {
        this.bursts.delete(thing);
        this.ctx.store.emit('file.changed', { thing, text: `${burst.count} file${burst.count === 1 ? '' : 's'} changed`, data: { count: burst.count, place: burst.place } });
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

  /** `progress`: what is shown while the first index is being built */
  private publish(rt: Rt, progress?: string) {
    const drive = driveFor(resolve(rt.cfg.path), this.drives);
    const parent = rt.cfg.machine ? `machine:${rt.cfg.machine}` : this.driveId(drive);
    rt.driveId = rt.cfg.machine ? undefined : parent;
    const building = !rt.indexed && (rt.walking || !!progress);
    this.ctx.store.upsert({
      id: `place:${rt.cfg.id}`, kind: 'place', name: rt.cfg.name, parent, source: 'files',
      state: rt.offline ? 'offline' : building ? 'starting' : 'ok',
      summary: rt.offline ? (rt.cfg.machine ? 'Not reachable' : 'Folder not found')
        : building ? progress ?? 'Indexing…'
        : `${rt.files.toLocaleString('en-US')} files, ${rt.sizeGb} GB${rt.remote ? ', checked periodically' : ''}`,
      attrs: {
        path: rt.cfg.path, kind: rt.cfg.kind, zone: rt.cfg.zone, sizeGb: rt.sizeGb, files: rt.files,
        lastActivity: rt.lastActivity, watched: !rt.remote, ...(rt.cfg.machine ? { machine: rt.cfg.machine } : {}),
      } as Record<string, Json>,
    });
  }

  private publishAll() {
    for (const rt of this.rts.values()) this.publish(rt);
    this.publishDrives();
  }

  private publishDrives() {
    const used = new Map<string, DriveInfo>();
    for (const rt of this.rts.values()) {
      if (rt.cfg.machine) continue;
      const d = driveFor(resolve(rt.cfg.path), this.drives);
      used.set(this.driveId(d), d);
    }
    this.ctx.store.sync('files', 'drive', [...used].map(([id, d]) => ({
      id, name: d.label ? `${d.label} (${d.mount})` : d.mount, parent: `machine:${this.machineId}`, state: 'ok' as const,
      summary: d.totalGb ? `${d.usedGb} of ${d.totalGb} GB used${d.network ? ', network' : ''}` : d.network ? 'network' : undefined,
      attrs: { mount: d.mount, label: d.label, fsType: d.fsType, usedGb: d.usedGb, totalGb: d.totalGb, network: d.network },
    })));
  }

  private async refreshDrives() {
    try {
      const found = await detectDrives();
      if (!found.length) return;
      this.drives = found;
      this.remember('drives', JSON.stringify(found));
    } catch (e) {
      this.ctx.log.warn('drives could not be read:', (e as Error).message);
    }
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
