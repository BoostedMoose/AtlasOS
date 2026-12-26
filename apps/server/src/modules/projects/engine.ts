// The projects engine: finds projects in the places, keeps machines, projects, areas and relations in the model,
// indexes briefings and sheets, and stays current through a watcher (local places) or periodic rescans (shares).
import { readdir, readFile, stat } from 'node:fs/promises';
import { hostname, platform, release, type, version } from 'node:os';
import { join, relative, resolve as resolvePath, sep } from 'node:path';
import { watch } from 'chokidar';
import type { FSWatcher } from 'chokidar';
import type { Json, Sheet, Thing } from '@atlas/protocol';
import type { ModuleContext } from '../../kernel/module.ts';
import type { PlaceConfig } from '../../kernel/config.ts';
import { ROOT } from '../../kernel/config.ts';
import { slug } from '../../kernel/store.ts';
import { ATLAS_DIR, readAtlasFile, readBriefing, readSheetFile, readSheets, templates } from './atlasdir.ts';
import type { AtlasAgent, AtlasLink, SheetFile } from './atlasdir.ts';
import { gitFiles, gitInfo } from './git.ts';
import { CATEGORY_ORDER, category, extractIdentity, extractRefs, normalizeRemote } from './refs.ts';
import type { Identity, Ref } from './refs.ts';
import { appConfigRelations, cloneRelations, evidenceFiles, ownerOf, resolveRefs } from './relations.ts';
import type { FoundRelation, KnownApp, KnownProject } from './relations.ts';
import { Snapshot, SNAPSHOT_TABLES } from './snapshot.ts';
import type { SavedPlace, SavedProject } from './snapshot.ts';
import { languages, skipDir, walk } from './walk.ts';
import { findProject } from './match.ts';
import type { MatchTier } from './match.ts';
import type { WalkFile } from './walk.ts';
import { isInside, isMissing, isMounted, mountOf, pathKey, plain, pool, posix, withTimeout } from './util.ts';

const SOURCE = 'projects';
/** limits for reading file contents during relation detection, per project */
const LOCAL_LIMITS = { files: 2500, fileBytes: 1024 * 1024, totalBytes: 40 * 1024 * 1024, walkFiles: 20000, opTimeout: 0, walkMs: 60_000, gitTimeout: 15_000 };
const REMOTE_LIMITS = { files: 800, fileBytes: 512 * 1024, totalBytes: 8 * 1024 * 1024, walkFiles: 8000, opTimeout: 8_000, walkMs: 45_000, gitTimeout: 10_000 };
const GIT_REFRESH_MS = 5 * 60_000;
const LOCAL_FULL_MS = 60 * 60_000;
const REMOTE_LIGHT_MS = 5 * 60_000;
const REMOTE_FULL_MS = 30 * 60_000;
const SELF_WRITE_MS = 5_000;
/** how long the check of the saved map may hold up the start, per place; a place that takes longer counts as not reachable for now */
const CHECK_LOCAL_MS = 4_000;
const CHECK_REMOTE_MS = 2_000;
const SAVE_MS = 1_000;

/** SavedProject: what survives a restart. `key` is the id without the `project:` prefix, and the prefix of area ids. */
export interface ProjectState extends SavedProject {
  id: string;
  slug: string;
  path: string;
  place: PlaceConfig;
  machine: string;
  remote: boolean;
  aliases: string[];
  /** `names` of all manifests together */
  identity: Identity;
  sheets: Map<string, SheetFile>;
  offline: boolean;
}

interface PlaceStatus {
  reachable: boolean | null;
  reason?: string;
  /** project folders at the last look; empty when the place's own folder is gone */
  folders?: Set<string>;
  /** root of the volume the place lies on, to tell a deleted folder from a drive that is not connected */
  mount?: string;
  noticed?: boolean;
  scanning?: Promise<void>;
  again?: boolean;
  lastFull: number;
}

const emptyIdentity = (): Identity => ({ npm: [], python: [], cargo: [] });
function identityOf(names: SavedProject['names']): Identity {
  const all = emptyIdentity();
  for (const file of Object.keys(names).sort()) {
    for (const k of ['npm', 'python', 'cargo'] as const) for (const n of names[file][k] ?? []) if (!all[k].includes(n)) all[k].push(n);
  }
  return all;
}
const byPosition = (a: Ref, b: Ref) => a.file.localeCompare(b.file) || a.line - b.line;
/** The path a remote machine itself uses for a mounted folder: P:\home\owner\x → /home/owner/x. */
function nativeAliases(place: PlaceConfig, path: string): string[] {
  if (!place.machine) return [];
  const m = /^[A-Za-z]:[\\/](.*)$/.exec(path);
  return m ? ['/' + m[1].replace(/\\/g, '/').replace(/\/+$/, '')] : [];
}

export class Engine {
  projects = new Map<string, ProjectState>();
  private ctx: ModuleContext;
  private places = new Map<string, PlaceStatus>();
  private watchers = new Map<string, FSWatcher>();
  private timers: NodeJS.Timeout[] = [];
  private debounces = new Map<string, NodeJS.Timeout>();
  private selfWrites = new Map<string, number>();
  private foundIds = new Set<string>();
  private started = false;
  /** told after every look at a place, also during the first scan, which reports no single project */
  readonly scanned = new Set<() => void>();
  private stopped = false;
  private seenBefore: boolean;
  private templateList: string[] = [];
  private tracks: Record<'local' | 'remote', Promise<void>> = { local: Promise.resolve(), remote: Promise.resolve() };
  private snapshot: Snapshot;
  private unsaved = new Set<string>();
  private saveTimer?: NodeJS.Timeout;

  constructor(ctx: ModuleContext) {
    this.ctx = ctx;
    ctx.db.migrate('projects', ['CREATE TABLE projects_files (path TEXT PRIMARY KEY, mtime INTEGER NOT NULL)', SNAPSHOT_TABLES]);
    this.snapshot = new Snapshot(ctx.db);
    this.seenBefore = !!ctx.db.get('SELECT 1 AS x FROM projects_files LIMIT 1');
  }

  get config() {
    return this.ctx.config.value;
  }

  get localMachine() {
    return slug(this.config.machine.id);
  }

  // ── lifecycle ──

  async start() {
    this.templateList = await templates(join(ROOT, 'harness', 'sheets'));
    this.upsertMachines();
    this.setupWatchers();
    this.timers.push(setInterval(() => this.refreshGitAll(false), GIT_REFRESH_MS));
    this.timers.push(setInterval(() => this.rescanAll('periodic', 'local'), LOCAL_FULL_MS));
    this.timers.push(setInterval(() => this.rescanAll('periodic', 'remote'), REMOTE_LIGHT_MS));
    this.ctx.config.onChange((_cfg, changed) => {
      if (changed.includes('machines') && !changed.some((c) => ['places', 'machine', 'git'].includes(c))) {
        this.upsertMachines();
      } else if (changed.some((c) => ['places', 'machine', 'git'].includes(c))) {
        this.upsertMachines();
        this.setupWatchers();
        this.rescanAll('settings changed').catch((e) => this.ctx.log.error('rescan failed', e));
      } else if (changed.includes('apps')) {
        this.recomputeRelations();
      }
    });
    this.ctx.store.on('file.changed', (e) => {
      const path = typeof e.data?.path === 'string' ? e.data.path : undefined;
      const id = path ? this.forPath(path)?.id : e.thing;
      const p = id ? this.projects.get(id) : undefined;
      if (p && !p.remote) this.debounce(`git:${p.id}`, 3000, () => this.refreshGit(p));
    });
    // the first full comparison runs in the background, so the server answers at once
    this.rescanAll('start').then(() => { this.started = true; }, (e) => this.ctx.log.error('first scan failed', e));
  }

  async stop() {
    this.stopped = true;
    this.saveNow();
    for (const t of this.timers) clearInterval(t);
    for (const t of this.debounces.values()) clearTimeout(t);
    await Promise.all([...this.watchers.values()].map((w) => w.close().catch(() => {})));
    this.watchers.clear();
  }

  private debounce(key: string, ms: number, fn: () => unknown) {
    if (this.stopped) return;
    clearTimeout(this.debounces.get(key));
    this.debounces.set(key, setTimeout(() => {
      this.debounces.delete(key);
      Promise.resolve().then(fn).catch((e) => this.ctx.log.warn(`${key} failed:`, plain(e)));
    }, ms));
  }

  /** Remember a file this module writes, so its own watcher event is not announced twice. */
  markWrite(file: string) {
    this.selfWrites.set(pathKey(file), Date.now());
  }

  private wroteRecently(file: string) {
    const k = pathKey(file);
    const t = this.selfWrites.get(k);
    if (t === undefined) return false;
    if (Date.now() - t < SELF_WRITE_MS) return true;
    this.selfWrites.delete(k);
    return false;
  }

  // ── the map of the last run ──

  /**
   * Put the projects of the last run back on the map. Runs before the server answers anyone, and only shows what is
   * confirmed: places that are still in the settings, projects, areas and relations whose folders and files still
   * exist. A place that cannot be read right now (drive not connected, machine off, no answer in time) keeps its
   * projects, shown as offline; one whose own folder is gone from a connected drive loses them.
   * What changed inside the projects is found by the scan that follows.
   */
  async restore() {
    const t0 = Date.now();
    this.templateList = await templates(join(ROOT, 'harness', 'sheets'));
    // local places first: file calls to a share that does not answer would hold up theirs
    const saved = this.snapshot.load(this.projectPlaces()).sort((a, b) => Number(!!a.place.machine) - Number(!!b.place.machine));
    await Promise.all(saved.map((s) => this.restorePlace(s)));
    await Promise.all(saved.map((s) => this.checkEvidence(s.place)));
    if (!this.projects.size) return;
    this.upsertMachines();
    for (const p of this.projects.values()) this.publish(p);
    this.recomputeRelations();
    this.ctx.log.info(`${this.projects.size} projects of the last run are on the map after ${Date.now() - t0} ms`);
  }

  private async restorePlace({ place, mount, projects }: SavedPlace) {
    const st = this.status(place);
    st.mount = mount;
    let list = projects.map((s): ProjectState => ({ ...this.newProject(place, s.folder), ...s, id: `project:${s.key}`, identity: identityOf(s.names) }));
    try {
      const { folders, checked } = await withTimeout(this.checkPlace(place, list), place.machine ? CHECK_REMOTE_MS : CHECK_LOCAL_MS, `checking ${place.path}`);
      st.reachable = true;
      st.folders = folders;
      for (const apply of checked.values()) apply();
      for (const p of list) if (!checked.has(p)) this.snapshot.remove(p.id);
      list = list.filter((p) => checked.has(p));
    } catch (e) {
      st.reachable = false;
      st.reason = plain(e);
      if (await this.placeGone(st, e)) {
        st.folders = new Set();
        for (const p of list) this.snapshot.remove(p.id);
        list = [];
      }
      for (const p of list) p.offline = true;
    }
    for (const p of list) this.projects.set(p.id, p);
  }

  /** What is left of saved projects on disk. Changes nothing itself, so a check that comes too late has no effect. */
  private async checkPlace(place: PlaceConfig, list: ProjectState[]): Promise<{ folders: Set<string>; checked: Map<ProjectState, () => void> }> {
    const folders = new Set(await this.listFolders(place));
    const checked = new Map<ProjectState, () => void>();
    await pool(list.filter((p) => folders.has(p.folder)), 8, async (p) => {
      let entries;
      try {
        entries = await readdir(p.path, { withFileTypes: true });
      } catch (e) {
        if (!isMissing(e)) checked.set(p, () => {});
        return;
      }
      const [git, atlas] = await Promise.all([gitFiles(p.path, this.gitOpts(p)), this.readAtlas(p)]);
      const names = new Set(entries.map((e) => e.name));
      const dirs = new Set(entries.filter((e) => e.isDirectory()).map((e) => e.name));
      // a folder is an area as long as there is a file in it
      await Promise.all(p.topDirs.map(async (d) => {
        for (const f of dirs.has(d) ? p.files : []) {
          if (f.rel.startsWith(d + '/') && await stat(join(p.path, f.rel)).then(() => true, (e) => !isMissing(e))) return;
        }
        dirs.delete(d);
        names.delete(d);
      }));
      checked.set(p, () => {
        p.topDirs = p.topDirs.filter((d) => dirs.has(d));
        p.files = p.files.filter((f) => names.has(f.rel.split('/', 1)[0]));
        p.git = git.git ? { ...git, dirty: p.git.dirty, lastCommit: p.git.lastCommit } : git;
        Object.assign(p, atlas);
      });
    });
    return { folders, checked };
  }

  /** The files that relations rest on: one that is gone takes its references along, a changed one is read again. */
  private async checkEvidence(place: PlaceConfig) {
    const list = [...this.projects.values()].filter((p) => p.place.id === place.id && !p.offline);
    const known = this.known();
    const apps = this.apps();
    const applies: (() => void)[] = [];
    const check = pool(list, 4, async (p) => {
      const files = evidenceFiles(known.find((k) => k.id === p.id)!, p.refs, known, apps, this.localMachine);
      for (const f of Object.keys(p.names)) files.add(f);
      await pool([...files], 8, async (rel) => {
        const before = p.files.find((f) => f.rel === rel);
        let now: WalkFile | undefined;
        try {
          const s = await stat(join(p.path, rel));
          now = { rel, size: s.size, mtime: Math.round(s.mtimeMs) };
          if (before?.size === now.size && before.mtime === now.mtime) return;
        } catch (e) {
          if (!isMissing(e)) return;
        }
        const facts = now && await this.readFacts(p, rel);
        applies.push(() => {
          p.files = [...p.files.filter((f) => f.rel !== rel), ...(now ? [now] : [])];
          p.refs = [...p.refs.filter((r) => r.file !== rel), ...(facts?.refs ?? [])].sort(byPosition);
          const { [rel]: _old, ...names } = p.names;
          p.names = facts?.names ? { ...names, [rel]: facts.names } : names;
          p.identity = identityOf(p.names);
        });
      });
    });
    try {
      await withTimeout(check, place.machine ? CHECK_REMOTE_MS : CHECK_LOCAL_MS, `checking ${place.path}`);
      for (const apply of applies) apply();
    } catch (e) {
      const st = this.status(place);
      st.reachable = false;
      st.reason = plain(e);
      for (const p of list) p.offline = true;
    }
  }

  /** A place that cannot be listed: true when its folder was deleted or moved, false when its drive or machine is just not there now. */
  private async placeGone(st: PlaceStatus, e: unknown): Promise<boolean> {
    if (!isMissing(e) || !st.mount) return false;
    return withTimeout(isMounted(st.mount), CHECK_REMOTE_MS, 'looking for the drive').catch(() => false);
  }

  private saveSoon(p: ProjectState) {
    if (!p.scannedAt) return;
    this.unsaved.add(p.id);
    this.saveTimer ??= setTimeout(() => this.saveNow(), SAVE_MS);
  }

  private saveNow() {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    const list = [...this.unsaved].flatMap((id) => { const p = this.projects.get(id); return p ? [{ id, place: p.place.id, state: p }] : []; });
    this.unsaved.clear();
    try {
      if (list.length) this.snapshot.save(list);
    } catch (e) {
      this.ctx.log.warn('the map could not be saved for the next start:', plain(e));
    }
  }

  // ── machines ──

  machineId(id?: string) {
    return `machine:${id ? slug(id) : this.localMachine}`;
  }

  upsertMachines() {
    const cfg = this.config;
    const os = platform() === 'win32' ? version() : `${type()} ${release()}`;
    const list: Omit<Thing, 'updatedAt' | 'source' | 'kind'>[] = [{
      id: this.machineId(), name: cfg.machine.name, state: 'ok', summary: os, origin: 'found',
      attrs: { host: hostname(), local: true, os },
    }];
    for (const m of cfg.machines) {
      const places = cfg.places.filter((p) => p.machine === m.id);
      const status = places.map((p) => this.places.get(p.id)?.reachable);
      const offline = status.some((s) => s === false) && !status.some((s) => s === true);
      const online = status.some((s) => s === true);
      list.push({
        id: this.machineId(m.id), name: m.name, origin: 'found',
        ...(offline ? { state: 'offline' as const, summary: 'not reachable' } : online ? { state: 'ok' as const } : {}),
        attrs: { host: m.host ?? null, local: false, os: null },
      });
    }
    // other modules may add to a machine (reachability, stats): keep what they wrote
    for (const m of list) {
      const old = this.ctx.store.things.get(m.id);
      if (!old) continue;
      m.attrs = { ...old.attrs, ...m.attrs };
      if (!m.state && old.state) m.state = old.state;
      if (!m.summary && old.summary) m.summary = old.summary;
    }
    this.ctx.store.sync(SOURCE, 'machine', list);
  }

  // ── places and watchers ──

  private projectPlaces() {
    return this.config.places.filter((p) => p.kind === 'projects');
  }

  private status(place: PlaceConfig): PlaceStatus {
    let st = this.places.get(place.id);
    if (!st) this.places.set(place.id, (st = { reachable: null, lastFull: 0 }));
    return st;
  }

  /** The folders of a place that count as projects. */
  private async listFolders(place: PlaceConfig): Promise<string[]> {
    const list = readdir(place.path, { withFileTypes: true });
    const entries = await (place.machine ? withTimeout(list, REMOTE_LIMITS.opTimeout, `listing ${place.path}`) : list);
    return entries.filter((e) => e.isDirectory() && !e.name.startsWith('.') && !skipDir(e.name)).map((e) => e.name).sort();
  }

  private setupWatchers() {
    const want = new Map(this.projectPlaces().filter((p) => !p.machine).map((p) => [p.id, p]));
    for (const [id, w] of this.watchers) {
      const p = want.get(id);
      if (!p || (w as FSWatcher & { atlasPath?: string }).atlasPath !== p.path) {
        w.close().catch(() => {});
        this.watchers.delete(id);
      }
    }
    for (const place of want.values()) {
      if (this.watchers.has(place.id)) continue;
      const root = resolvePath(place.path);
      const ignored = (p: string) => {
        const rel = relative(root, p);
        if (!rel) return false;
        if (rel.startsWith('..')) return true;
        const parts = rel.split(sep);
        if (parts[0].startsWith('.') || skipDir(parts[0])) return true;
        if (parts.length === 1) return false;
        if (parts[1] === ATLAS_DIR) return parts.length > 4;
        if (parts[1] === '.git') return !(parts.length === 2 || (parts.length === 3 && (parts[2] === 'HEAD' || parts[2] === 'index')));
        if (parts[1] === '.gitmodules') return parts.length !== 2;
        return true;
      };
      try {
        const w = watch(root, {
          depth: 3, ignoreInitial: true, ignored, ignorePermissionErrors: true,
          awaitWriteFinish: { stabilityThreshold: 300, pollInterval: 100 },
        }) as FSWatcher & { atlasPath?: string };
        w.atlasPath = place.path;
        w.on('all', (event, p) => this.onWatch(place, root, event, p));
        w.on('error', (e) => this.ctx.log.warn(`watcher on ${place.path}:`, plain(e)));
        this.watchers.set(place.id, w);
      } catch (e) {
        this.ctx.log.warn(`cannot watch ${place.path}:`, plain(e));
      }
    }
  }

  /** Run a move with the watchers of the places around the path closed, then watch again and see what is there now. */
  async unwatched<T>(path: string, move: () => Promise<T>): Promise<T> {
    const places = this.projectPlaces().filter((p) => !p.machine && isInside(resolvePath(p.path), resolvePath(path)));
    for (const p of places) {
      const w = this.watchers.get(p.id);
      this.watchers.delete(p.id);
      await w?.close().catch(() => {});
    }
    try {
      return await move();
    } finally {
      if (!this.stopped && places.length) {
        this.setupWatchers();
        for (const p of places) this.debounce(`place:${p.id}`, 500, () => this.scanPlace(p, 'light'));
      }
    }
  }

  private onWatch(place: PlaceConfig, root: string, event: string, path: string) {
    const parts = relative(root, path).split(sep);
    if (!parts[0]) return;
    if (parts.length === 1) {
      if (event === 'addDir' || event === 'unlinkDir') this.debounce(`place:${place.id}`, 1500, () => this.scanPlace(place, 'light'));
      return;
    }
    const p = [...this.projects.values()].find((x) => x.place.id === place.id && x.folder === parts[0]);
    if (!p) {
      this.debounce(`place:${place.id}`, 1500, () => this.scanPlace(place, 'light'));
      return;
    }
    if (parts[1] === '.git' || parts[1] === '.gitmodules') {
      this.debounce(`git:${p.id}`, 1000, () => this.refreshGit(p));
      return;
    }
    if (parts[1] !== ATLAS_DIR) return;
    if (parts.length === 2 || parts[2] === 'atlas.json') {
      this.debounce(`atlas:${p.id}`, 500, () => this.refreshAtlas(p));
      return;
    }
    if (parts[2] === 'briefing' && parts.length === 4 && parts[3].endsWith('.md')) {
      if (event === 'unlinkDir' || event === 'addDir') return;
      const section = parts[3].slice(0, -3);
      if (this.wroteRecently(path)) return;
      this.debounce(`brief:${path}`, 300, () => this.briefingChanged(p, section, path, event === 'unlink'));
      return;
    }
    if (parts[2] === 'sheets' && parts.length === 4) {
      if (event === 'unlinkDir' || event === 'addDir' || !/\.(json|md)$/i.test(parts[3])) return;
      if (this.wroteRecently(path)) return;
      this.debounce(`sheet:${path}`, 300, () => this.sheetChanged(p, path, event === 'unlink'));
    }
  }

  // ── scanning ──

  /** Full comparison of every place (or only local / remote ones). */
  async rescanAll(reason: string, only?: 'local' | 'remote'): Promise<void> {
    const t0 = Date.now();
    const parts = this.rescanParts(reason, only);
    await Promise.all([parts.local, parts.remote]);
    if (reason !== 'periodic') this.ctx.log.info(`${reason}: ${this.projects.size} projects scanned in ${Date.now() - t0} ms`);
  }

  /** Local and remote places are scanned on separate tracks, so a slow share never holds up the local projects. Each track is serialised. */
  rescanParts(reason: string, only?: 'local' | 'remote'): { local: Promise<void>; remote: Promise<void> } {
    if (!only) {
      // projects of places that are gone from the settings leave the map
      const ids = new Set(this.projectPlaces().map((p) => p.id));
      for (const p of [...this.projects.values()]) if (!ids.has(p.place.id)) this.removeProject(p);
    }
    const track = (which: 'local' | 'remote') => {
      if (only && only !== which) return Promise.resolve();
      const run = async () => {
        const places = this.projectPlaces().filter((p) => (which === 'remote') === !!p.machine);
        if (which === 'local') {
          for (const place of places) await this.scanPlace(place, 'full');
        } else {
          await Promise.all(places.map((place) => {
            const st = this.places.get(place.id);
            const full = reason !== 'periodic' || !st || Date.now() - st.lastFull > REMOTE_FULL_MS;
            return this.scanPlace(place, full ? 'full' : 'light');
          }));
        }
        this.recomputeRelations();
      };
      const next = this.tracks[which].then(run, run);
      this.tracks[which] = next.catch(() => {});
      return next;
    };
    return { local: track('local'), remote: track('remote') };
  }

  /** One place: list its folders, add new projects, remove vanished ones. full: walk and read every project again. */
  scanPlace(place: PlaceConfig, depth: 'full' | 'light'): Promise<void> {
    const st = this.status(place);
    if (st.scanning) {
      // a full scan waits for the running one; a light one is folded into a single follow-up
      if (depth === 'full') return st.scanning.catch(() => {}).then(() => this.scanPlace(place, 'full'));
      st.again = true;
      return st.scanning;
    }
    st.scanning = this.scanPlaceNow(place, depth, st).finally(() => {
      st.scanning = undefined;
      for (const fn of this.scanned) fn();
      if (st.again) {
        st.again = false;
        this.scanPlace(place, 'light').catch(() => {});
      }
    });
    return st.scanning;
  }

  private async scanPlaceNow(place: PlaceConfig, depth: 'full' | 'light', st: PlaceStatus) {
    const remote = !!place.machine;
    let folders: string[];
    try {
      folders = await this.listFolders(place);
      st.folders = new Set(folders);
      this.setReachable(place, true);
    } catch (e) {
      const gone = await this.placeGone(st, e);
      if (gone) {
        st.folders = new Set();
        for (const p of [...this.projects.values()]) if (p.place.id === place.id) this.removeProject(p);
      }
      this.setReachable(place, false, plain(e), gone);
      return;
    }
    st.mount = await withTimeout(mountOf(place.path), REMOTE_LIMITS.opTimeout, 'looking for the drive').catch(() => st.mount);
    this.snapshot.savePlace(place, st.mount ?? '');
    let changed = false;
    // the place's settings may have changed: zone and name follow, a new folder means new projects
    for (const p of [...this.projects.values()]) {
      if (p.place.id !== place.id) continue;
      if (pathKey(p.path) !== pathKey(join(place.path, p.folder)) || !!p.place.machine !== !!place.machine) { this.removeProject(p); changed = true; }
      else if (p.place !== place) { p.place = place; changed = true; }
    }
    const known = [...this.projects.values()].filter((p) => p.place.id === place.id);
    const present = new Set(folders);
    for (const p of known) if (!present.has(p.folder)) { this.removeProject(p); changed = true; }
    for (const p of known) if (p.offline && present.has(p.folder)) { p.offline = false; this.publish(p); }
    const fresh: ProjectState[] = [];
    for (const folder of folders) {
      let p = known.find((k) => k.folder === folder);
      if (!p) {
        p = this.newProject(place, folder);
        this.projects.set(p.id, p);
        fresh.push(p);
      }
    }
    const targets = depth === 'full' ? folders.map((f) => known.find((k) => k.folder === f) ?? fresh.find((k) => k.folder === f)!) : fresh;
    await pool(targets, remote ? 2 : 3, (p) => this.scanProject(p).catch((e) => this.ctx.log.warn(`scan of ${p.path} failed:`, plain(e))));
    if (depth === 'light' && remote) await pool(known.filter((p) => present.has(p.folder)), 2, (p) => this.refreshGit(p));
    if (depth === 'full') st.lastFull = Date.now();
    if (fresh.length || changed || depth === 'full') {
      if (this.started) {
        for (const p of fresh) this.ctx.store.emit('project.added', { thing: p.id, text: `${p.folder} appeared in ${place.name}` });
      }
      if (depth !== 'full') this.recomputeRelations();
    }
  }

  private setReachable(place: PlaceConfig, ok: boolean, reason?: string, gone = false) {
    const st = this.places.get(place.id)!;
    const before = st.reachable;
    st.reachable = ok;
    st.reason = reason;
    if (ok) {
      if (before === false) this.ctx.log.info(`${place.path} is reachable again`);
      st.noticed = false;
      this.ctx.store.clear(`place:${place.id}`);
      if (place.machine) this.ctx.store.clear(`machine-offline:${place.machine}`);
    } else {
      for (const p of this.projects.values()) if (p.place.id === place.id && !p.offline) { p.offline = true; this.publish(p); }
      if (!st.noticed) {
        st.noticed = true;
        const machine = this.config.machines.find((m) => m.id === place.machine);
        const what = machine ? `Machine "${machine.name}" is not reachable` : `Place "${place.name}" is not reachable`;
        if (gone) {
          this.ctx.store.notice(`The folder of place "${place.name}" is gone`,
            `${place.path} does not exist any more, although its drive is there, so its projects have left the map. If the folder was moved, change the path in Settings → Folders.`, `place:${place.id}`, { level: 2, key: `place:${place.id}` });
        } else this.ctx.store.notice(what, place.machine
          ? `The folder ${place.path} could not be read (${reason}). Its projects are shown as offline and AtlasOS tries again every ${REMOTE_LIGHT_MS / 60_000} minutes. Check that the share is mounted and the machine is on.`
          : `The folder ${place.path} could not be read (${reason}). Its projects are shown as offline. Check the folder in Settings → Folders, then rescan.`,
          place.machine ? this.machineId(place.machine) : `place:${place.id}`,
          // a machine that is switched off is normal; a local folder that cannot be read is not
          place.machine ? { level: 3, key: `machine-offline:${place.machine}` } : { level: 2, key: `place:${place.id}` });
      }
    }
    if (before !== ok && place.machine) this.upsertMachines();
  }

  private newProject(place: PlaceConfig, folder: string): ProjectState {
    const s = slug(folder);
    let key = place.machine ? `${slug(place.machine)}.${s}` : s;
    if ([...this.projects.values()].some((p) => p.key === key && p.place.id !== place.id)) key = `${slug(place.id)}.${s}`;
    const path = join(place.path, folder);
    return {
      id: `project:${key}`, key, slug: s, folder, path, place, machine: place.machine ? slug(place.machine) : this.localMachine,
      remote: !!place.machine, aliases: nativeAliases(place, path),
      git: { git: false, branch: null, dirty: null, lastCommit: null, remotes: [], submodules: [] },
      files: [], topDirs: [], truncated: false, lastActivity: 0, languages: [], refs: [], names: {}, identity: emptyIdentity(),
      atlas: { exists: false, data: {}, problems: [] }, hasAtlasDir: false, sheets: new Map(), offline: false, scannedAt: 0,
    };
  }

  private removeProject(p: ProjectState) {
    this.projects.delete(p.id);
    this.snapshot.remove(p.id);
    for (const a of this.ctx.store.children(p.id)) if (a.kind === 'area' && a.source === SOURCE) this.ctx.store.remove(a.id);
    this.ctx.store.remove(p.id);
    if (this.started) this.ctx.store.emit('project.removed', { text: `${p.folder} left ${p.place.name}`, data: { project: p.id } });
  }

  /** Walk, git, file contents, .atlas: everything about one project. */
  async scanProject(p: ProjectState) {
    const limits = p.remote ? REMOTE_LIMITS : LOCAL_LIMITS;
    const deadline = Date.now() + limits.walkMs;
    const [w, git] = await Promise.all([
      walk(p.path, { maxFiles: limits.walkFiles, opTimeoutMs: limits.opTimeout || undefined, deadline }),
      gitInfo(p.path, this.gitOpts(p)),
    ]);
    p.files = w.files;
    p.topDirs = w.topDirs;
    p.truncated = w.truncated;
    p.lastActivity = w.lastActivity;
    p.languages = languages(w.files);
    p.git = git;
    await this.readContents(p, deadline);
    await this.loadAtlas(p);
    p.scannedAt = Date.now();
    this.publish(p);
  }

  /** Read the files that can carry references, most telling first, within the limits. */
  private async readContents(p: ProjectState, deadline: number) {
    const limits = p.remote ? REMOTE_LIMITS : LOCAL_LIMITS;
    const order = (rel: string) => CATEGORY_ORDER.indexOf(category(rel)!);
    const candidates = p.files
      .filter((f) => f.size > 0 && f.size <= limits.fileBytes && category(f.rel))
      .sort((a, b) => order(a.rel) - order(b.rel) || a.rel.split('/').length - b.rel.split('/').length || a.rel.localeCompare(b.rel));
    let budget = limits.totalBytes;
    const chosen: WalkFile[] = [];
    for (const f of candidates) {
      if (chosen.length >= limits.files || budget - f.size < 0) continue;
      budget -= f.size;
      chosen.push(f);
    }
    const refs: Ref[] = [];
    const names: SavedProject['names'] = {};
    const extraDeadline = Math.max(deadline, Date.now() + 20_000);
    await pool(chosen, p.remote ? 4 : 8, async (f) => {
      const facts = (Date.now() > extraDeadline ? undefined : await this.readFacts(p, f.rel))
        // not read this time (a slow share): what is known about the file still holds
        ?? { refs: p.refs.filter((r) => r.file === f.rel), names: p.names[f.rel] };
      refs.push(...facts.refs);
      if (facts.names) names[f.rel] = facts.names;
    });
    p.refs = refs.sort(byPosition);
    p.names = names;
    p.identity = identityOf(names);
  }

  /** What one file points at, and the names it publishes the project under. undefined: it could not be read. */
  private async readFacts(p: ProjectState, rel: string): Promise<{ refs: Ref[]; names?: Partial<Identity> } | undefined> {
    let text: string;
    try {
      const r = readFile(join(p.path, rel), 'utf8');
      text = await (p.remote ? withTimeout(r, REMOTE_LIMITS.opTimeout, `reading ${rel}`) : r);
    } catch {
      return undefined;
    }
    if (text.slice(0, 2000).includes('\u0000')) return { refs: [] };
    const names = rel.split('/').length <= 3 ? extractIdentity(rel, text) : {};
    return { refs: extractRefs(rel, p.path, text), ...(Object.keys(names).length ? { names } : {}) };
  }

  /** .atlas/: atlas.json, briefing files (for the start comparison) and sheets. */
  private async loadAtlas(p: ProjectState) {
    const t = p.remote ? REMOTE_LIMITS.opTimeout : undefined;
    Object.assign(p, await this.readAtlas(p));
    if (!p.hasAtlasDir) return;
    for (const f of p.sheets.values()) {
      const changed = this.recordSeen(f.file, f.sheet?.updatedAt ?? 0);
      if (changed && (this.started || this.seenBefore)) this.announceSheet(p, f);
    }
    const sections = await readBriefing(p.path, undefined, t);
    for (const [section, data] of Object.entries(sections)) {
      const file = join(p.path, ATLAS_DIR, 'briefing', `${section}.md`);
      if (this.recordSeen(file, data.updatedAt) && (this.started || this.seenBefore)) {
        this.ctx.store.emit('briefing.updated', { thing: p.id, text: `${p.folder}: ${section} updated`, data: { section, author: data.author, chars: data.text.length } });
      }
    }
  }

  private async readAtlas(p: ProjectState): Promise<Pick<ProjectState, 'atlas' | 'hasAtlasDir' | 'sheets'>> {
    const t = p.remote ? REMOTE_LIMITS.opTimeout : undefined;
    const atlas = await readAtlasFile(p.path, t);
    let hasAtlasDir = false;
    try {
      const s = await (t ? withTimeout(stat(join(p.path, ATLAS_DIR)), t, 'reading .atlas') : stat(join(p.path, ATLAS_DIR)));
      hasAtlasDir = s.isDirectory();
    } catch { /* none */ }
    const files = hasAtlasDir ? await readSheets(p.path, { thing: p.id, templates: this.templateList, timeoutMs: t }) : [];
    return { atlas, hasAtlasDir, sheets: new Map(files.map((f) => [this.fileId(f.file), f])) };
  }

  /** true if the file is new or changed since the index last saw it */
  recordSeen(file: string, mtime: number): boolean {
    const key = pathKey(file);
    const row = this.ctx.db.get<{ mtime: number }>('SELECT mtime FROM projects_files WHERE path = ?', key);
    if (row && row.mtime === mtime) return false;
    this.ctx.db.run('INSERT INTO projects_files (path, mtime) VALUES (?, ?) ON CONFLICT (path) DO UPDATE SET mtime = excluded.mtime', key, mtime);
    return true;
  }

  fileId(file: string) {
    return file.slice(file.lastIndexOf(sep) + 1).replace(/\.(json|md)$/i, '');
  }

  private gitOpts(p: ProjectState) {
    const limits = p.remote ? REMOTE_LIMITS : LOCAL_LIMITS;
    const drive = p.remote ? /^[A-Za-z]:/.exec(p.place.path)?.[0] : undefined;
    return {
      git: this.config.git || 'git', timeoutMs: limits.gitTimeout, slow: p.remote,
      mapPath: drive && p.aliases.length ? (posixPath: string) => drive + posixPath.replace(/\//g, '\\') : undefined,
    };
  }

  async refreshGit(p: ProjectState) {
    if (!this.projects.has(p.id)) return;
    const before = JSON.stringify(p.git.remotes) + JSON.stringify(p.git.submodules);
    p.git = await gitInfo(p.path, this.gitOpts(p));
    this.publish(p);
    if (JSON.stringify(p.git.remotes) + JSON.stringify(p.git.submodules) !== before) this.recomputeRelations();
  }

  private async refreshGitAll(remote: boolean) {
    const list = [...this.projects.values()].filter((p) => p.remote === remote && !p.offline);
    await pool(list, 3, (p) => this.refreshGit(p).catch(() => {}));
  }

  async refreshAtlas(p: ProjectState) {
    if (!this.projects.has(p.id)) return;
    await this.loadAtlas(p);
    if (p.atlas.problems.length) {
      this.ctx.store.emit('atlas.problem', { thing: p.id, text: `${p.folder}/.atlas/atlas.json: ${p.atlas.problems.join('; ')}` });
    }
    this.publish(p);
    this.recomputeRelations();
  }

  async briefingChanged(p: ProjectState, section: string, file: string, removed: boolean) {
    if (removed) {
      this.ctx.db.run('DELETE FROM projects_files WHERE path = ?', pathKey(file));
      this.ctx.store.emit('briefing.updated', { thing: p.id, text: `${p.folder}: ${section} removed`, data: { section, removed: true } });
      return;
    }
    const data = (await readBriefing(p.path, section))[section];
    if (!data) return;
    this.recordSeen(file, data.updatedAt);
    const limit = this.config.limits.briefingSectionChars;
    this.ctx.store.emit('briefing.updated', {
      thing: p.id, text: `${p.folder}: ${section} updated${data.author ? ` by ${data.author}` : ''}`,
      data: { section, author: data.author, chars: data.text.length, overLimit: data.text.length > limit },
    });
    if (!p.hasAtlasDir) { p.hasAtlasDir = true; this.publish(p); }
  }

  private async sheetChanged(p: ProjectState, file: string, removed: boolean) {
    const id = this.fileId(file);
    if (removed) {
      p.sheets.delete(id);
      this.ctx.db.run('DELETE FROM projects_files WHERE path = ?', pathKey(file));
      this.ctx.store.emit('sheet.removed', { thing: p.id, text: `${p.folder}: sheet ${id} removed`, data: { sheet: `${p.key}/${id}` } });
      return;
    }
    const f = await readSheetFile(file, { thing: p.id, templates: this.templateList });
    p.sheets.set(id, f);
    this.recordSeen(file, f.sheet?.updatedAt ?? 0);
    this.announceSheet(p, f);
  }

  announceSheet(p: ProjectState, f: SheetFile) {
    const id = `${p.key}/${this.fileId(f.file)}`;
    if (f.sheet) {
      this.ctx.store.emit('sheet.published', {
        thing: f.sheet.thing, text: `${f.sheet.title} (${f.sheet.template})`,
        data: { sheet: id, project: p.id, template: f.sheet.template, author: f.sheet.author ?? null },
      });
    } else {
      this.ctx.store.emit('sheet.invalid', { thing: p.id, text: `${p.folder}/.atlas/sheets/${this.fileId(f.file)}: ${f.problem}`, data: { sheet: id, problem: f.problem ?? null } });
    }
  }

  // ── things ──

  /** Project thing and its areas into the model. */
  publish(p: ProjectState) {
    if (!this.projects.has(p.id)) return;
    const atlasName = typeof p.atlas.data.name === 'string' ? p.atlas.data.name : undefined;
    const lastActivity = Math.max(p.lastActivity, p.git.lastCommit ?? 0) || null;
    const bits = [
      p.git.branch,
      p.git.dirty ? `${p.git.dirty} changed` : null,
      p.languages.slice(0, 3).join(', ') || null,
    ].filter(Boolean);
    const remote = p.git.remotes[0];
    this.ctx.store.upsert({
      id: p.id, kind: 'project', name: atlasName || p.folder, parent: `place:${p.place.id}`, source: SOURCE, origin: 'found',
      state: p.offline ? 'offline' : 'ok',
      summary: (typeof p.atlas.data.summary === 'string' && p.atlas.data.summary) || bits.join(' · ') || undefined,
      attrs: {
        path: p.path, slug: p.slug, git: p.git.git, branch: p.git.branch, dirty: p.git.dirty, lastCommit: p.git.lastCommit,
        lastActivity, languages: p.languages, hasAtlas: p.hasAtlasDir, zone: p.place.zone,
        machine: p.machine, place: p.place.id, remote: remote ? (normalizeRemote(remote) ?? remote) : null,
        files: p.files.length, truncated: p.truncated, aliases: p.atlas.data.aliases ?? [],
        // it says itself how it starts as an app (docs/APPS.md)
        procfile: !p.remote && p.files.some((f) => f.rel === 'Procfile'),
      },
    });
    this.publishAreas(p);
    this.saveSoon(p);
  }

  private publishAreas(p: ProjectState) {
    const declared = p.atlas.data.areas?.length ? p.atlas.data.areas : undefined;
    const stats = (paths: string[]) => {
      let files = 0;
      let last = 0;
      const prefixes = paths.map((x) => posix(x).replace(/^\.?\/+|\/+$/g, ''));
      for (const f of p.files) {
        if (prefixes.some((pre) => !pre || f.rel === pre || f.rel.startsWith(pre + '/'))) {
          files++;
          if (f.mtime > last) last = f.mtime;
        }
      }
      return { files, lastActivity: last || null };
    };
    const areas: Omit<Thing, 'updatedAt' | 'source' | 'kind'>[] = [];
    if (declared) {
      const used = new Set<string>();
      for (const a of declared) {
        let id = `area:${p.key}/${slug(a.id ?? a.name)}`;
        while (used.has(id)) id += '-';
        used.add(id);
        const paths = a.paths ?? [a.name];
        areas.push({
          id, name: a.name, parent: p.id, origin: 'declared', ...(a.summary ? { summary: a.summary } : {}),
          attrs: { path: join(p.path, paths[0]), paths, ...stats(paths) },
        });
      }
    } else {
      for (const dir of p.topDirs) {
        if (dir.startsWith('.')) continue;
        const s = stats([dir]);
        if (!s.files) continue;
        areas.push({ id: `area:${p.key}/${slug(dir)}`, name: dir, parent: p.id, origin: 'found', attrs: { path: join(p.path, dir), ...s } });
      }
    }
    const store = this.ctx.store;
    const keep = new Set(areas.map((a) => a.id));
    for (const t of store.children(p.id)) if (t.kind === 'area' && t.source === SOURCE && !keep.has(t.id)) store.remove(t.id);
    for (const a of areas) store.upsert({ ...a, kind: 'area', source: SOURCE, state: p.offline ? 'offline' : undefined });
  }

  // ── relations ──

  private known(): KnownProject[] {
    return [...this.projects.values()].map((p) => ({
      id: p.id, path: p.path, aliases: p.aliases, machine: p.machine,
      remotes: p.git.remotes.map((r) => normalizeRemote(r)).filter((r): r is string => !!r),
      identity: p.identity,
    }));
  }

  private apps(): KnownApp[] {
    return this.config.apps.map((a) => {
      let port: number | undefined;
      let host: string | undefined;
      try {
        if (a.url) {
          const u = new URL(a.url);
          host = u.hostname.toLowerCase();
          port = u.port ? Number(u.port) : undefined;
        }
      } catch { /* not a URL */ }
      return { thing: `app:${slug(a.id)}`, port, host, machine: a.machine ? slug(a.machine) : undefined, cwd: a.cwd, project: a.project };
    });
  }

  /** A link target in atlas.json: a thing id, a project name, or an app id. */
  resolveTarget(ref: string): string | undefined {
    const r = ref.trim();
    if (!r) return undefined;
    if (this.ctx.store.things.has(r)) return r;
    if (/^[a-z]+:\S/.test(r) && !/^[A-Za-z]:[\\/]/.test(r)) return r;
    const project = this.resolve(r);
    if (project) return project.id;
    const app = this.config.apps.find((a) => a.id.toLowerCase() === r.toLowerCase() || a.name.toLowerCase() === r.toLowerCase());
    return app ? `app:${slug(app.id)}` : undefined;
  }

  private declaredRelations(): { list: FoundRelation[]; dismissed: { from: string; to: string; kind?: string }[] } {
    const list: FoundRelation[] = [];
    const dismissed: { from: string; to: string; kind?: string }[] = [];
    for (const p of this.projects.values()) {
      const one = (l: AtlasLink) => {
        const to = this.resolveTarget(l.to);
        const from = l.from ? this.resolveTarget(l.from) : p.id;
        return to && from ? { from, to } : undefined;
      };
      for (const l of p.atlas.data.links ?? []) {
        const r = one(l);
        if (!r || r.from === r.to) continue;
        list.push({ ...r, kind: l.kind ?? 'references', evidence: l.note || `declared in ${p.folder}/.atlas/atlas.json`, attrs: { file: `${p.folder}/.atlas/atlas.json` } });
      }
      for (const l of p.atlas.data.dismissed ?? []) {
        const r = one(l);
        if (r) dismissed.push({ ...r, ...(l.kind ? { kind: l.kind } : {}) });
      }
    }
    return { list, dismissed };
  }

  relationDecision(from: string, to: string, kind: string): 'declared' | 'dismissed' | undefined {
    const { list, dismissed } = this.declaredRelations();
    if (list.some((r) => r.from === from && r.to === to && r.kind === kind)) return 'declared';
    if (dismissed.some((d) => d.from === from && d.to === to && (!d.kind || d.kind === kind))) return 'dismissed';
    return undefined;
  }

  recomputeRelations() {
    const known = this.known();
    const apps = this.apps();
    let found: FoundRelation[] = [];
    for (const p of this.projects.values()) found.push(...resolveRefs(known.find((k) => k.id === p.id)!, p.refs, known, apps, this.localMachine));
    found.push(...appConfigRelations(known, apps, (ref) => this.resolve(ref)?.id));
    found.push(...cloneRelations(known));
    const { list: declared, dismissed } = this.declaredRelations();
    const pair = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
    const declaredPairs = new Set(declared.map((r) => pair(r.from, r.to)));
    const isDismissed = (r: { from: string; to: string; kind: string }) => dismissed.some((d) => d.from === r.from && d.to === r.to && (!d.kind || d.kind === r.kind));
    found = found.filter((r) => !declaredPairs.has(pair(r.from, r.to)) && !isDismissed(r));

    const store = this.ctx.store;
    store.syncRelations(SOURCE, 'found', found.map((r) => ({ from: r.from, to: r.to, kind: r.kind, evidence: r.evidence, attrs: r.attrs })));
    store.syncRelations(SOURCE, 'declared', declared.map((r) => ({ from: r.from, to: r.to, kind: r.kind, evidence: r.evidence, attrs: r.attrs })));

    // decisions recorded in the files also hold for suggestions other modules make
    for (const r of [...store.relations.values()]) {
      if (r.origin !== 'suggested') continue;
      if (declaredPairs.has(pair(r.from, r.to))) store.unrelate(r.id);
      else if (isDismissed(r) && r.status !== 'dismissed') store.relate({ ...r, status: 'dismissed' });
    }

    const ids = new Set([...store.relations.values()].filter((r) => r.source === SOURCE && r.origin === 'found').map((r) => r.id));
    if (this.started) {
      for (const r of store.relations.values()) {
        if (r.source === SOURCE && r.origin === 'found' && !this.foundIds.has(r.id)) {
          store.emit('relation.found', { thing: r.from, to: r.to, text: `${r.kind}: ${r.evidence ?? ''}`, data: { relation: r.id, kind: r.kind } });
        }
      }
    }
    this.foundIds = ids;
  }

  // ── lookups (the projects service) ──

  list(): ProjectState[] {
    return [...this.projects.values()].sort((a, b) => Number(a.remote) - Number(b.remote) || a.folder.localeCompare(b.folder));
  }

  resolve(ref: string): Thing | undefined {
    return this.find(ref).thing;
  }

  /** resolve, saying how the name was matched and which projects came into question */
  find(ref: string): { thing?: Thing; tier?: MatchTier; candidates: Thing[] } {
    const r = String(ref ?? '').trim();
    if (!r) return { candidates: [] };
    const thing = (id: string) => this.ctx.store.things.get(id);
    const exact = (t: Thing | undefined) => (t ? { thing: t, tier: 'exact' as const, candidates: [t] } : { candidates: [] });
    if (this.projects.has(r)) return exact(thing(r));
    if (this.projects.has(`project:${r.toLowerCase()}`)) return exact(thing(`project:${r.toLowerCase()}`));
    if (/^[A-Za-z]:[\\/]|^\/|^\\\\/.test(r)) return exact(this.forPath(r));
    const m = findProject(r, this.list().map((p) => ({
      id: p.id, names: [p.key, p.slug, String(thing(p.id)?.name ?? p.folder), ...(p.atlas.data.aliases ?? [])], remote: p.remote,
    })));
    const candidates = m.candidates.map(thing).filter((t): t is Thing => !!t);
    const hit = m.id ? thing(m.id) : undefined;
    return hit ? { thing: hit, tier: m.tier, candidates } : { candidates };
  }

  /** what `.atlas/atlas.json` says about starting agents in a project */
  agentDefaults(id: string): AtlasAgent | undefined {
    return this.projects.get(id)?.atlas.data.agent;
  }

  forPath(path: string): Thing | undefined {
    const owner = ownerOf(path.startsWith('/') && process.platform === 'win32' ? path : resolvePath(path), this.known());
    return owner ? this.ctx.store.things.get(owner.id) : undefined;
  }

  /**
   * Whether a project id names nothing any more. false while that is not known: a place it may lie in has not
   * been looked at yet or is not reachable.
   */
  missing(id: string): boolean {
    if (this.projects.has(id)) return false;
    return this.projectPlaces().every((place) => {
      const st = this.places.get(place.id);
      const own = place.machine ? [slug(place.machine), slug(place.id)] : [slug(place.id)];
      if (st?.folders && (st.reachable || !st.folders.size)) {
        return ![...st.folders].some((f) => id === `project:${slug(f)}` || own.some((pre) => id === `project:${pre}.${slug(f)}`));
      }
      return !!place.machine && !own.some((pre) => id.startsWith(`project:${pre}.`));
    });
  }

  stateFor(ref: string): ProjectState | undefined {
    const t = this.resolve(ref);
    return t ? this.projects.get(t.id) : undefined;
  }

  pathOf(id: string): string | undefined {
    const p = this.projects.get(id);
    if (p) return p.path;
    const t = this.ctx.store.things.get(id);
    if (t?.kind === 'area' && t.source === SOURCE && typeof t.attrs.path === 'string') return t.attrs.path;
    return undefined;
  }

  /** every sheet: `project-key/file-id` → sheet with that id */
  sheets(): { id: string; project: ProjectState; file: string; sheet: Sheet }[] {
    const out: { id: string; project: ProjectState; file: string; sheet: Sheet }[] = [];
    for (const p of this.list()) {
      for (const [fid, f] of p.sheets) if (f.sheet) out.push({ id: `${p.key}/${fid}`, project: p, file: f.file, sheet: { ...f.sheet, id: `${p.key}/${fid}` } });
    }
    return out;
  }

  sheetTemplates() {
    return this.templateList;
  }

  placeStatus() {
    return [...this.places.entries()].map(([id, s]) => ({ place: id, reachable: s.reachable, reason: s.reason ?? null })) as unknown as Json;
  }
}
