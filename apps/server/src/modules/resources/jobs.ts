// The downloads going on: started, paused, gone on with after a restart. What is on the disk says how far each is;
// the list itself is one small file.
import { existsSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ActionError } from '../../kernel/actions.ts';
import { newId } from '../../kernel/store.ts';
import { fetchPart } from './download.ts';
import type { Fetching } from './download.ts';
import type { Part } from './sources.ts';

export type Kind = 'model' | 'knowledge';
export interface Job {
  id: string;
  kind: Kind;
  title: string;
  /** the resources folder it goes into, and the place in it */
  folder: string;
  dir: string;
  parts: Part[];
  /** files this download has finished itself; cancelling removes only these */
  made: string[];
  state: 'running' | 'paused' | 'failed' | 'done';
  reason?: string;
}
export interface JobView { id: string; kind: Kind; title: string; dir: string; state: Job['state']; reason?: string; bytes: number; got: number; perSec: number }

/** left free on the drive, so the system can go on working */
export const RESERVE = 5e9;
const gb = (n: number) => `${(n / 1e9).toFixed(1)} GB`;
const sizeOf = (p: string) => { try { return statSync(p).size; } catch { return 0; } };

/** The folder itself, or the nearest one above it that is there. */
function nearest(dir: string): string | undefined {
  for (let d = dir; ; d = dirname(d)) {
    if (existsSync(d)) return d;
    if (dirname(d) === d) return undefined;
  }
}
export async function freeBytes(dir: string): Promise<number | undefined> {
  const d = nearest(dir);
  return d === undefined ? undefined : statfs(d).then((s) => s.bavail * s.bsize, () => undefined);
}
const driveOf = (dir: string): string | number => { try { return statSync(nearest(dir) ?? dir).dev; } catch { return dir; } };

interface Deps {
  file: string;
  done(job: Job): void;
  failed(job: Job): void;
  free?: typeof freeBytes;
  fetching?: Partial<Fetching>;
}

export function createJobs(deps: Deps) {
  const free = deps.free ?? freeBytes;
  const live = new Map<string, { stop: AbortController; got: Map<string, number>; perSec: number; ended: Promise<void> }>();
  let list: Job[] = [];
  try {
    const saved = JSON.parse(readFileSync(deps.file, 'utf8')) as Job[];
    if (Array.isArray(saved)) list = saved.filter((j) => j?.id && Array.isArray(j.parts) && j.state !== 'done');
  } catch { /* none yet */ }

  function save() {
    writeFileSync(`${deps.file}.tmp`, JSON.stringify(list, null, 1));
    renameSync(`${deps.file}.tmp`, deps.file);
  }
  const total = (j: Job) => j.parts.reduce((n, p) => n + p.size, 0);
  const gotOf = (j: Job) => {
    const now = live.get(j.id)?.got;
    return j.parts.reduce((n, p) => n + (now?.get(p.name) ?? Math.min(p.size, sizeOf(join(j.dir, p.name)) || sizeOf(join(j.dir, `${p.name}.part`)))), 0);
  };
  const need = (id: string) => {
    const j = list.find((x) => x.id === id);
    if (!j) throw new ActionError('This download does not exist any more.');
    return j;
  };

  /** Room for `bytes` more in the folder, next to what the running downloads will still write there? Says what is missing. */
  async function short(folder: string, bytes: number): Promise<string | undefined> {
    const have = await free(folder);
    if (have === undefined) return `${folder} cannot be reached.`;
    const drive = driveOf(folder);
    const others = list.filter((j) => j.state === 'running' && driveOf(j.folder) === drive).reduce((n, j) => n + total(j) - gotOf(j), 0);
    return have - others - RESERVE >= bytes ? undefined : `${folder} has ${gb(Math.max(0, have - others))} free; ${gb(bytes)} are needed, and ${gb(RESERVE)} stay free for the system.`;
  }

  function run(j: Job) {
    const stop = new AbortController();
    const at = { stop, got: new Map<string, number>(), perSec: 0, ended: Promise.resolve() };
    live.set(j.id, at);
    j.state = 'running';
    delete j.reason;
    save();
    // speed over the last seconds
    let last = gotOf(j);
    const meter = setInterval(() => { const now = gotOf(j); const s = Math.max(0, now - last) / 2; at.perSec = at.perSec ? at.perSec * 0.7 + s * 0.3 : s; last = now; }, 2000);
    meter.unref();
    at.ended = (async () => {
      for (const p of j.parts) {
        const fetched = await fetchPart(p, j.dir, { ...deps.fetching, signal: stop.signal, got: (n) => at.got.set(p.name, n) });
        if (fetched) { j.made.push(p.name); save(); }
      }
      j.state = 'done';
    })().catch((e: Error) => {
      if (!stop.signal.aborted) { j.state = 'failed'; j.reason = e.message; }
    }).finally(() => {
      clearInterval(meter);
      live.delete(j.id);
      if (stop.signal.aborted) return;
      save();
      if (j.state === 'done') deps.done(j); else deps.failed(j);
    });
  }

  async function halt(j: Job) {
    const at = live.get(j.id);
    at?.stop.abort(new Error('stopped'));
    await at?.ended;
  }

  return {
    short,
    list: (): JobView[] => list.map((j) => ({
      id: j.id, kind: j.kind, title: j.title, dir: j.dir, state: j.state, ...(j.reason ? { reason: j.reason } : {}),
      bytes: total(j), got: j.state === 'done' ? total(j) : gotOf(j), perSec: Math.round(live.get(j.id)?.perSec ?? 0),
    })),
    async start(want: Pick<Job, 'kind' | 'title' | 'folder' | 'dir' | 'parts'>): Promise<Job> {
      const same = (j: Job) => j.dir === want.dir && j.parts.some((p) => !/^mmproj/i.test(p.name) && want.parts.some((x) => x.name === p.name));
      if (want.parts.every((p) => sizeOf(join(want.dir, p.name)) === p.size)) throw new ActionError(`${want.title} is there already.`);
      const missing = await short(want.folder, want.parts.reduce((n, p) => n + p.size - Math.min(p.size, sizeOf(join(want.dir, p.name)) || sizeOf(join(want.dir, `${p.name}.part`))), 0));
      if (missing) throw new ActionError(`Not enough space: ${missing} Choose a folder on another drive in Settings → Resources.`);
      if (list.some((j) => j.state !== 'done' && same(j))) throw new ActionError(`${want.title} is in the list of downloads already.`);
      const j: Job = { ...want, id: newId('d'), made: [], state: 'running' };
      list = [...list.filter((x) => !(x.state === 'done' && same(x))), j];
      run(j);
      return j;
    },
    async pause(id: string) {
      const j = need(id);
      if (j.state !== 'running') return;
      await halt(j);
      j.state = 'paused';
      save();
    },
    async resume(id: string) {
      const j = need(id);
      if (j.state === 'done' || live.has(j.id)) return;
      const missing = await short(j.folder, total(j) - gotOf(j));
      if (missing) throw new ActionError(`Not enough space: ${missing}`);
      if (!live.has(j.id)) run(j);
    },
    /** Ends a download and removes what it wrote; a finished one only leaves the list. */
    async cancel(id: string) {
      const j = need(id);
      await halt(j);
      list = list.filter((x) => x.id !== id);
      if (j.state !== 'done') {
        // eyes shared with another size of the same model stay
        const shared = new Set(list.filter((x) => x.dir === j.dir).flatMap((x) => x.parts.map((p) => p.name)));
        for (const p of j.parts) {
          if (shared.has(p.name)) continue;
          rmSync(join(j.dir, `${p.name}.part`), { force: true });
          if (j.made.includes(p.name)) rmSync(join(j.dir, p.name), { force: true });
        }
        // the folders made for it, as long as they are empty
        if (j.kind === 'model') for (const d of [j.dir, dirname(j.dir)]) { try { rmdirSync(d); } catch { break; } }
      }
      save();
    },
    /** What was running when AtlasOS stopped goes on. */
    begin() { for (const j of list) if (j.state === 'running' && !live.has(j.id)) run(j); },
    async stop() {
      const ends = [...live.values()].map((l) => { l.stop.abort(new Error('AtlasOS stops')); return l.ended; });
      await Promise.all(ends);
    },
  };
}
