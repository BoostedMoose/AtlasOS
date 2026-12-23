// One folder of the machine as the map shows it: names, sizes and dates, never contents. It must answer quickly for
// folders with thousands of entries and must not hang on a drive that does not answer.
import { lstat, opendir, readdir, realpath, stat } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import { basename, dirname, join, parse } from 'node:path';
import { LateError, MAX_HANGING, hangingCalls, timed } from './probe.ts';
import { isInside } from './guard.ts';

export interface FolderEntry { name: string; path: string; dir: boolean; size: number; modified: number; hidden: boolean }
export interface Folder { path: string; entries: FolderEntry[]; total: number; truncated: boolean }

export interface FolderOptions {
  /** also list what is hidden (marked as such) */
  hidden?: boolean;
  /** most entries that come back; folders go first */
  max?: number;
  /** time for everything; what is not measured by then comes without size and date */
  ms: number;
  /** the network drive it lies on, if it does */
  drive?: string;
  /** folders that are never listed, by whatever way they are reached (AtlasOS's own data) */
  closed?: string[];
  /** folders another machine stands behind: named, but not touched */
  mounts?: string[];
}

export class FolderError extends Error {}

const WIN = process.platform === 'win32';
const MAX_ENTRIES = 2000;
/** entries measured at once: never all of Node's four threads, and on a share not more than may hang */
const AT_ONCE = 3;
const AT_ONCE_REMOTE = 2;
/** a single entry that takes longer hangs */
const ENTRY_MS = 1500;

const same = (a: string, b: string) => (WIN ? a.toLowerCase() === b.toLowerCase() : a === b);
const order = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/** What belongs to the system: never of use on a map. The second list counts only right on a drive, where nobody else uses these names. */
const SYSTEM = /^(ntuser\.(dat|ini|pol).*|desktop\.ini|thumbs\.db|\.fuse_hidden.*|\.nfs[0-9a-f]{8,}|\.DS_Store)$/i;
const SYSTEM_AT_ROOT = /^(\$.*|system volume information|config\.msi|recovery|dumpstack\.log.*|(pagefile|hiberfil|swapfile)\.sys|bootmgr|bootnxt|bootsect\.bak|bootTel\.dat|found\.\d{3}|lost\+found|\.Trash-\d+|\.Trashes|\.Spotlight-V100|\.fseventsd)$/i;
const LINUX_ROOT = /^(proc|sys|dev|run)$/;
/** Hidden by Windows with an attribute that Node does not read; everything else that is hidden begins with a dot. */
const WINDOWS_HIDDEN = /^(appdata|programdata|msocache|onedrivetemp)$/i;

/** Real locations of all folders on the way to `path`, itself included. */
async function trail(path: string): Promise<string[]> {
  const all: string[] = [];
  for (let at = path; ; at = dirname(at)) {
    all.push(await realpath(at).catch(() => at));
    if (parse(at).root === at || dirname(at) === at) return all;
  }
}

/** Which folder it is on the disk, the same by every way there (a share of this very computer, a second mount). */
const identity = async (path: string): Promise<string | undefined> => {
  const s = await stat(path, { bigint: true }).catch(() => undefined);
  return s?.ino ? `${s.dev}:${s.ino}` : undefined;
};

export async function listFolder(path: string, opts: FolderOptions): Promise<Folder> {
  if (hangingCalls() >= MAX_HANGING) throw new FolderError('A drive that was asked before has not answered yet. Try again in a moment.');
  const until = Date.now() + opts.ms;
  const max = opts.max ?? MAX_ENTRIES;
  /** what the folder itself needs; the entries end earlier */
  const must = <T>(call: Promise<T>) => timed(call, Math.max(until + 500 - Date.now(), 1), opts.drive);
  try {
    return await read();
  } catch (e) {
    if (e instanceof LateError) throw new FolderError(`${path} did not answer in time.`);
    throw e;
  }

  async function read(): Promise<Folder> {
    const real = await must(realpath(path));
    const closed: string[] = [];
    const closedIds = new Set<string>();
    for (const c of opts.closed ?? []) {
      closed.push(c, await must(realpath(c).catch(() => c)));
      const id = await must(identity(c));
      if (id) closedIds.add(id);
    }
    const isClosed = (p: string) => closed.some((c) => isInside(c, p));
    const refuse = () => { throw new FolderError('That folder belongs to AtlasOS itself and is not shown.'); };
    if (isClosed(real) || isClosed(path)) refuse();
    if (closedIds.size) {
      for (let at = real; ; at = dirname(at)) {
        const id = await must(identity(at));
        if (id && closedIds.has(id)) refuse();
        if (dirname(at) === at) break;
      }
    }

    const atRoot = parse(path).root === path || !!opts.mounts?.some((m) => same(m, path));
    const all = await must(readdir(path, { withFileTypes: true }));
    // also the root of a Linux machine that is shared as a whole
    const linux = atRoot && ['etc', 'proc', 'sys'].every((n) => all.some((d) => d.name === n));
    const list: Dirent[] = [];
    for (const d of all) {
      if (SYSTEM.test(d.name) || (atRoot && SYSTEM_AT_ROOT.test(d.name)) || (linux && LINUX_ROOT.test(d.name)) || isClosed(join(real, d.name))) continue;
      // its folder may be reached by another way than the one its path was written down with
      if (d.isDirectory() && closed.some((c) => same(basename(c), d.name)) && closedIds.has((await must(identity(join(path, d.name)))) ?? '')) continue;
      list.push(d);
    }

    let gaveUp = false;
    let way: Promise<string[]> | undefined;
    /** What a link stands for. One that leads back to a folder on the way here is no folder, or opening it would never end. */
    async function link(at: string): Promise<{ dir: boolean; size: number; modified: number; off?: true; hidden?: true } | undefined> {
      const st = await stat(at, { bigint: true });
      // it answered after all, but nobody waits any more
      if (gaveUp) return undefined;
      const facts = { size: st.isDirectory() ? 0 : Number(st.size), modified: Number(st.mtimeMs) };
      if (!st.isDirectory()) return { dir: false, ...facts };
      const target = await realpath(at);
      if (isClosed(target) || (st.ino && closedIds.has(`${st.dev}:${st.ino}`))) return { dir: false, ...facts, off: true };
      // "Documents and Settings" and the like: links for old programs that nobody may open
      if (WIN && !gaveUp) {
        const refused = await opendir(at).then((d) => d.close().then(() => false), (e: NodeJS.ErrnoException) => ['EPERM', 'EACCES'].includes(e.code ?? ''));
        if (refused) return { dir: true, ...facts, hidden: true };
      }
      way ??= trail(path);
      return { dir: !(await way).some((w) => same(w, target)), ...facts };
    }

    /** `work` for each, some at once, until one hangs or the time is up. An entry that fails is left as it is. */
    async function each<T>(items: T[], atOnce: number, drive: string | undefined, work: (item: T) => Promise<void>) {
      let next = 0;
      let on = true;
      await Promise.all(Array.from({ length: atOnce }, async () => {
        while (on && next < items.length && Date.now() < until) {
          const item = items[next++];
          try {
            await timed(work(item), Math.min(ENTRY_MS, Math.max(until - Date.now(), 1)), drive);
          } catch (e) {
            if (e instanceof LateError) on = false;
          }
        }
      }));
      return on;
    }

    const links = new Map<string, Awaited<ReturnType<typeof link>>>();
    // one at a time, and none while anything hangs: they may lead anywhere, also to a dead share
    if (!hangingCalls()) {
      const followed = await each(list.filter((d) => d.isSymbolicLink()).slice(0, max), 1, 'link', async (d) => {
        const l = await link(join(path, d.name));
        if (!gaveUp) links.set(d.name, l);
      });
      gaveUp = !followed;
    }

    const isDir = (d: Dirent) => d.isDirectory() || !!links.get(d.name)?.dir;
    const isHidden = (d: Dirent) => d.name.startsWith('.') || (WIN && WINDOWS_HIDDEN.test(d.name)) || !!links.get(d.name)?.hidden;
    const shown = list.filter((d) => !links.get(d.name)?.off && (opts.hidden || !isHidden(d)));
    const dirs = shown.filter(isDir).sort((a, b) => order.compare(a.name, b.name));
    const files = shown.filter((d) => !isDir(d)).sort((a, b) => order.compare(a.name, b.name));
    const taken = [...dirs, ...files].slice(0, max);

    const entries = taken.map((d): FolderEntry => {
      const l = links.get(d.name);
      return { name: d.name, path: join(path, d.name), dir: isDir(d), size: l?.size ?? 0, modified: l?.modified ?? 0, hidden: isHidden(d) };
    });
    await each(entries.filter((e) => !links.get(e.name) && !opts.mounts?.some((m) => same(m, e.path))), opts.drive ? AT_ONCE_REMOTE : AT_ONCE, opts.drive, async (e) => {
      const st = await lstat(e.path); // in use or not allowed: the name is all there is
      e.size = e.dir ? 0 : st.size;
      e.modified = Math.round(st.mtimeMs);
    });
    return { path, entries, total: shown.length, truncated: shown.length > entries.length };
  }
}
