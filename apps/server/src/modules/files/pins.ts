// Pinned folders: what the owner wants to see large on the map. They stand in the settings (map.pins); without an entry
// there, every place that holds projects is pinned. A pin only names a folder: it opens no contents.
import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import type { Json, Thing } from '@atlas/protocol';
import type { ModuleContext } from '../../kernel/module.ts';
import { pinsOf } from '../../kernel/config.ts';
import type { PinConfig } from '../../kernel/config.ts';
import { slug } from '../../kernel/store.ts';
import { within } from './probe.ts';
import type { FileEngine } from './engine.ts';

export class PinError extends Error {}

/** how long a folder may take to say that it is there before it is pinned */
const PIN_MS = 5000;
/** as paths are compared: `C:` is the drive, not the current folder on it */
const full = (p: string) => resolve(/^[A-Za-z]:$/.test(p) && process.platform === 'win32' ? p + '\\' : p);
const key = (p: string) => (process.platform === 'win32' ? full(p).toLowerCase() : full(p));

export class Pins {
  private ctx: ModuleContext;
  private engine: FileEngine;

  constructor(ctx: ModuleContext, engine: FileEngine) {
    this.ctx = ctx;
    this.engine = engine;
  }

  /** The place or project at exactly this folder. */
  private target(path: string): Thing | undefined {
    const at = (t: Thing) => typeof t.attrs.path === 'string' && key(t.attrs.path) === key(path);
    return this.ctx.store.byKind('place').find(at) ?? this.ctx.store.byKind('project').find(at);
  }

  /** The same folder has the same id at every start and in every order. */
  private id(path: string): string {
    const place = this.ctx.config.value.places.find((p) => key(p.path) === key(path));
    return `pin:${place ? slug(place.id) : `${slug(basename(full(path)) || path)}-${createHash('sha1').update(key(path)).digest('hex').slice(0, 6)}`}`;
  }

  publish() {
    const { value } = this.ctx.config;
    // pins come after the places they stand for: whoever looks for a name finds the place first
    if (!value.places.every((p) => this.ctx.store.things.has(`place:${p.id}`))) return;
    const things = new Map<string, Omit<Thing, 'updatedAt' | 'source' | 'kind'>>();
    for (const pin of pinsOf(value)) {
      const id = this.id(pin.path);
      if (things.has(id)) continue;
      const path = full(pin.path);
      const place = value.places.find((p) => key(p.path) === key(path));
      const target = this.target(path);
      const { drive, parent } = this.engine.homeOf(path, this.engine.placeOf(path)?.machine);
      things.set(id, {
        id, name: pin.name || target?.name || place?.name || basename(path) || drive.label || drive.mount, parent,
        state: drive.state === 'offline' || target?.state === 'offline' || (!target && this.engine.isLost(pin.path)) ? 'offline' : 'ok',
        attrs: { path, order: things.size, ...(target ? { target: target.id } : {}) },
      });
    }
    this.ctx.store.sync('files', 'pin', [...things.values()]);
  }

  /** The list as it stands in the file, so entries stay as the owner wrote them; before the first change, the default. */
  private written(): Json[] {
    const list = (this.ctx.config.file.map as { pins?: Json } | undefined)?.pins;
    return Array.isArray(list) ? list : pinsOf(this.ctx.config.value).map(({ path }) => ({ path }));
  }

  private save(pins: Json[]) {
    if (this.ctx.config.issues.some((i) => i.key === 'settings:file')) throw new PinError('The settings file cannot be read, so nothing was saved. Correct it first.');
    const map = this.ctx.config.file.map;
    this.ctx.config.set('map', { ...(map && typeof map === 'object' && !Array.isArray(map) ? map as Record<string, Json> : {}), pins });
    this.engine.refresh();
  }

  async pin(input: string, name?: string): Promise<string> {
    const path = full(input);
    if (!(await this.engine.answers(path))) throw new PinError(`The drive of ${path} does not answer right now.`);
    const st = await within(stat(path).then((s) => ({ dir: s.isDirectory() }), () => ({ dir: undefined })), PIN_MS);
    if (!st) throw new PinError(`${path} did not answer in time.`);
    if (!st.dir) throw new PinError(st.dir === undefined ? `The folder ${path} does not exist or cannot be opened.` : `${path} is a file. Only folders can be pinned.`);
    const list = this.written();
    const old = list.findIndex((p) => this.is(p, path));
    if (old < 0) this.save([...list, { path, ...(name ? { name } : {}) }]);
    else if (name) this.save(list.map((p, i) => (i === old ? { ...(p as Record<string, Json>), name } : p)));
    return this.id(path);
  }

  unpin(input: string): string {
    const path = full(input);
    const list = this.written();
    const rest = list.filter((p) => !this.is(p, path));
    if (rest.length === list.length) throw new PinError(`${path} is not pinned.`);
    this.save(rest);
    return path;
  }

  private is(entry: Json, path: string): boolean {
    const p = (entry as unknown as Partial<PinConfig> | null)?.path;
    return typeof p === 'string' && key(p) === key(path);
  }
}
