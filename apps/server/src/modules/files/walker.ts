// One walk over a place: lists folders with bounded concurrency, hands entries over in batches,
// and gives the event loop room between batches so the server stays responsive on very large trees.
import { lstat, readdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import type { IgnoreMatcher } from './ignore.ts';

export interface Entry {
  path: string;
  name: string;
  ext: string;
  dir: boolean;
  size: number;
  modified: number;
}

export interface WalkOptions {
  root: string;
  matcher: IgnoreMatcher;
  /** folders listed at the same time */
  dirs: number;
  /** files measured at the same time within one folder */
  stats: number;
  onBatch(entries: Entry[]): void;
  cancelled?: () => boolean;
}

class Gate {
  private free: number;
  private waiting: (() => void)[] = [];
  constructor(n: number) { this.free = n; }
  async take() {
    if (this.free > 0) { this.free--; return; }
    await new Promise<void>((r) => this.waiting.push(r));
  }
  give() {
    const next = this.waiting.shift();
    if (next) next(); else this.free++;
  }
}

const BATCH = 1000;
const yieldLoop = () => new Promise<void>((r) => setImmediate(r));

export async function walk(opts: WalkOptions): Promise<{ files: number; dirs: number }> {
  const { root, matcher } = opts;
  const gate = new Gate(opts.dirs);
  let buffer: Entry[] = [];
  let files = 0;
  let dirs = 0;

  const flush = async () => {
    if (!buffer.length) return;
    const out = buffer;
    buffer = [];
    opts.onBatch(out);
    await yieldLoop();
  };

  async function scan(dir: string): Promise<string[]> {
    let list;
    try { list = await readdir(dir, { withFileTypes: true }); } catch { return []; }
    if (list.some((d) => d.name === '.gitignore' && !d.isDirectory())) {
      try { matcher.seed(dir, await readFile(join(dir, '.gitignore'), 'utf8')); } catch { matcher.seed(dir, null); }
    } else {
      matcher.seed(dir, null);
    }
    const subdirs: string[] = [];
    const todo: { path: string; name: string }[] = [];
    for (const d of list) {
      const path = join(dir, d.name);
      if (d.isSymbolicLink()) {
        if (!matcher.ignores(path, false)) todo.push({ path, name: d.name });
      } else if (d.isDirectory()) {
        if (matcher.ignores(path, true)) continue;
        subdirs.push(path);
        buffer.push({ path, name: d.name, ext: '', dir: true, size: 0, modified: 0 });
        dirs++;
      } else if (d.isFile()) {
        if (!matcher.ignores(path, false)) todo.push({ path, name: d.name });
      }
    }
    for (let i = 0; i < todo.length; i += opts.stats) {
      const chunk = todo.slice(i, i + opts.stats);
      const stats = await Promise.all(chunk.map((f) => lstat(f.path).catch(() => null)));
      chunk.forEach((f, k) => {
        const st = stats[k];
        if (!st) return;
        buffer.push({ path: f.path, name: f.name, ext: extname(f.name).slice(1).toLowerCase(), dir: false, size: st.size, modified: Math.round(st.mtimeMs) });
        files++;
      });
    }
    if (buffer.length >= BATCH) await flush();
    return subdirs;
  }

  async function visit(dir: string): Promise<void> {
    if (opts.cancelled?.()) return;
    await gate.take();
    let sub: string[];
    try { sub = await scan(dir); } finally { gate.give(); }
    await Promise.all(sub.map(visit));
  }

  await visit(root);
  await flush();
  return { files, dirs };
}
