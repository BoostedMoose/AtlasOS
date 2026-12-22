// The projects of the last run, kept in SQLite so the map is there at once after a restart. One row per project,
// written after every change. Whether a place is reachable is not in it: that is only true while it is looked at.
// The engine checks each row against the settings and the disk before it uses it (Engine.restore); a row that does
// not fit is dropped and its project is scanned like a new one.
import { createHash } from 'node:crypto';
import type { Db } from '../../kernel/db.ts';
import type { PlaceConfig } from '../../kernel/config.ts';
import { cleanAtlasFile } from './atlasdir.ts';
import type { AtlasFile } from './atlasdir.ts';
import type { GitInfo } from './git.ts';
import type { Identity, Ref } from './refs.ts';
import type { WalkFile } from './walk.ts';
import { pathKey } from './util.ts';

/** Raise it whenever the shape or the meaning of a saved row changes: older rows are then discarded. */
export const SNAPSHOT_VERSION = 1;

export const SNAPSHOT_TABLES = `CREATE TABLE projects_place (id TEXT PRIMARY KEY, key TEXT NOT NULL, mount TEXT NOT NULL);
  CREATE TABLE projects_state (id TEXT PRIMARY KEY, place TEXT NOT NULL, version INTEGER NOT NULL, json TEXT NOT NULL);`;

/** What a scan found out about one project. */
export interface SavedProject {
  key: string;
  folder: string;
  git: GitInfo;
  files: WalkFile[];
  topDirs: string[];
  truncated: boolean;
  lastActivity: number;
  languages: string[];
  refs: Ref[];
  /** names the project publishes itself under, by the manifest that says so */
  names: Record<string, Partial<Identity>>;
  /** read again at the start; the saved one counts while the place is not reachable */
  atlas: { exists: boolean; data: AtlasFile; problems: string[] };
  hasAtlasDir: boolean;
  scannedAt: number;
}

export interface SavedPlace {
  place: PlaceConfig;
  /** root of the volume the place lies on (see mountOf) */
  mount: string;
  projects: SavedProject[];
}

/** What makes a place the same place: another folder, machine or kind under the same id is a different one. */
export const placeKey = (p: PlaceConfig) => `${p.kind}|${pathKey(p.path)}|${p.machine ?? ''}`;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const texts = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

function encode(p: SavedProject): string {
  const { files, atlas, key, folder, git, topDirs, truncated, lastActivity, languages, refs, names, hasAtlasDir, scannedAt } = p;
  // files are many: a tuple each instead of an object
  return JSON.stringify({
    key, folder, git, files: files.map((f) => [f.rel, f.size, f.mtime]), topDirs, truncated, lastActivity, languages, refs, names,
    atlas: atlas.exists ? atlas.data : null, hasAtlasDir, scannedAt,
  });
}

/** null: not a row this version can use */
function decode(id: string, json: string): SavedProject | null {
  let v: unknown;
  try { v = JSON.parse(json); } catch { return null; }
  if (!isObj(v) || `project:${v.key}` !== id || typeof v.folder !== 'string' || !v.folder) return null;
  if (!isObj(v.git) || !texts(v.git.remotes) || !Array.isArray(v.git.submodules)) return null;
  if (!texts(v.topDirs) || !texts(v.languages) || typeof v.lastActivity !== 'number' || typeof v.scannedAt !== 'number') return null;
  if (!Array.isArray(v.files) || !v.files.every((f) => Array.isArray(f) && typeof f[0] === 'string' && typeof f[1] === 'number' && typeof f[2] === 'number')) return null;
  if (!Array.isArray(v.refs) || !v.refs.every((r) => isObj(r) && typeof r.file === 'string' && typeof r.type === 'string' && (r.type !== 'path' || texts(r.candidates)))) return null;
  if (!isObj(v.names) || !Object.values(v.names).every((n) => isObj(n) && Object.values(n).every(texts))) return null;
  const files = (v.files as [string, number, number][]).map(([rel, size, mtime]) => ({ rel, size, mtime }));
  const atlas = v.atlas ? { exists: true, ...cleanAtlasFile(v.atlas) } : { exists: false, data: {}, problems: [] };
  return { ...v, truncated: v.truncated === true, files, atlas, hasAtlasDir: v.hasAtlasDir === true } as unknown as SavedProject;
}

export class Snapshot {
  private db: Db;
  /** hash of what was last written per project, so an unchanged one costs no write */
  private written = new Map<string, string>();

  constructor(db: Db) {
    this.db = db;
  }

  /** The saved projects of the places as they are configured now. Rows of other places or versions, and unreadable ones, are deleted. */
  load(places: PlaceConfig[]): SavedPlace[] {
    const out = new Map<string, SavedPlace>();
    for (const r of this.db.all<{ id: string; key: string; mount: string }>('SELECT id, key, mount FROM projects_place')) {
      const place = places.find((p) => p.id === r.id);
      if (place && placeKey(place) === r.key) out.set(r.id, { place, mount: r.mount, projects: [] });
      else this.db.run('DELETE FROM projects_place WHERE id = ?', r.id);
    }
    for (const r of this.db.all<{ id: string; place: string; version: number; json: string }>('SELECT id, place, version, json FROM projects_state')) {
      const of = out.get(r.place);
      const saved = of && r.version === SNAPSHOT_VERSION ? decode(r.id, r.json) : null;
      if (of && saved) of.projects.push(saved);
      else this.remove(r.id);
    }
    return [...out.values()];
  }

  savePlace(place: PlaceConfig, mount: string) {
    this.db.run('INSERT INTO projects_place (id, key, mount) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET key = excluded.key, mount = excluded.mount',
      place.id, placeKey(place), mount);
  }

  save(list: { id: string; place: string; state: SavedProject }[]) {
    this.db.tx(() => {
      for (const { id, place, state } of list) {
        const json = encode(state);
        const hash = createHash('sha1').update(`${place}\n${json}`).digest('base64');
        if (this.written.get(id) === hash) continue;
        this.db.run(`INSERT INTO projects_state (id, place, version, json) VALUES (?, ?, ?, ?)
                     ON CONFLICT (id) DO UPDATE SET place = excluded.place, version = excluded.version, json = excluded.json`,
          id, place, SNAPSHOT_VERSION, json);
        this.written.set(id, hash);
      }
    });
  }

  remove(id: string) {
    this.written.delete(id);
    this.db.run('DELETE FROM projects_state WHERE id = ?', id);
  }
}
