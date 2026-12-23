// Looking for .zim files on this machine: every drive's top levels, folders named Kiwix, and what Kiwix Desktop remembers.
import { existsSync, openSync, readSync, closeSync, readFileSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

export interface FoundZim {
  path: string;
  sizeGb: number;
  title: string;
  /** where it was found: a folder scan or the Kiwix Desktop library */
  via: 'scan' | 'kiwix-desktop';
}

const SKIP = new Set([
  'windows', 'program files', 'program files (x86)', 'programdata', '$recycle.bin', 'system volume information', 'node_modules', '.git', 'appdata',
  'recovery', '$winreagent', 'config.msi', 'proc', 'sys', 'dev', 'snap', 'lost+found', 'windows.old', 'perflogs',
]);
const MAX_DEPTH = 3;
const KIWIX_EXTRA_DEPTH = 4;

export const GIB = 1024 ** 3;

/** Same check kiwix-serve starts with: a ZIM file begins with the magic number 0x044D495A. */
export function zimHeader(file: string): { ok: boolean; uuid?: string } {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r');
    const b = Buffer.alloc(24);
    if (readSync(fd, b, 0, 24, 0) < 24 || b.readUInt32LE(0) !== 0x044d495a) return { ok: false };
    const h = b.subarray(8, 24).toString('hex');
    return { ok: true, uuid: `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}` };
  } catch {
    return { ok: false };
  } finally {
    if (fd !== undefined) try { closeSync(fd); } catch { /* nothing to do */ }
  }
}

/** "wikipedia_en_all_nopic_2026-06.zim" → "Wikipedia · en · all · no pictures · 2026-06" */
export function titleFromName(file: string): string {
  const base = basename(file).replace(/\.zim(aa)?$/i, '');
  const flavour: Record<string, string> = { nopic: 'no pictures', maxi: 'with pictures', mini: 'intro only', novid: 'no videos' };
  const parts = base.split('_').filter(Boolean).map((p, i) => (i === 0 ? p[0].toUpperCase() + p.slice(1) : (flavour[p] ?? p)));
  return parts.join(' · ');
}

const withTimeout = <T>(p: Promise<T>, ms: number, fallback: T) => Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);

async function roots(): Promise<string[]> {
  if (process.platform === 'win32') {
    const letters = 'CDEFGHIJKLMNOPQRSTUVWXYZAB'.split('');
    const found = await Promise.all(letters.map(async (l) => {
      const root = `${l}:\\`;
      const ok = await withTimeout(stat(root).then(() => true, () => false), 1500, false);
      return ok ? root : null;
    }));
    return found.filter((r): r is string => !!r);
  }
  const out = new Set<string>([homedir(), '/srv', '/opt', '/data']);
  for (const base of ['/mnt', '/media', '/run/media']) {
    try {
      for (const e of await readdir(base, { withFileTypes: true })) {
        if (!e.isDirectory()) continue;
        out.add(join(base, e.name));
        if (base !== '/mnt') {
          try { for (const f of await readdir(join(base, e.name), { withFileTypes: true })) if (f.isDirectory()) out.add(join(base, e.name, f.name)); } catch { /* not readable */ }
        }
      }
    } catch { /* folder does not exist */ }
  }
  return [...out].filter((p) => existsSync(p));
}

/** Pull the attributes of every <book .../> in a Kiwix library file. */
export function parseLibrary(xml: string): { path: string; title?: string }[] {
  const out: { path: string; title?: string }[] = [];
  for (const m of xml.matchAll(/<book\b([^>]*)>/g)) {
    const get = (k: string) => new RegExp(`\\b${k}="([^"]*)"`).exec(m[1])?.[1]?.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    const path = get('path');
    if (path) out.push({ path, title: get('title') });
  }
  return out;
}

function desktopFiles(): { library: string[]; downloadDirs: string[] } {
  const home = homedir();
  const library = [
    process.env.APPDATA && join(process.env.APPDATA, 'kiwix-desktop', 'library.xml'),
    join(home, '.local', 'share', 'kiwix-desktop', 'library.xml'),
    join(home, '.local', 'share', 'Kiwix', 'kiwix-desktop', 'library.xml'),
    join(home, '.var', 'app', 'org.kiwix.desktop', 'data', 'kiwix-desktop', 'library.xml'),
    join(home, 'Library', 'Application Support', 'kiwix-desktop', 'library.xml'),
  ].filter((p): p is string => !!p && existsSync(p));
  const confs = [
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'kiwix-desktop', 'Kiwix-desktop.conf'),
    join(home, '.config', 'kiwix-desktop', 'Kiwix-desktop.conf'),
    join(home, '.config', 'Kiwix', 'Kiwix-desktop.conf'),
  ].filter((p): p is string => !!p && existsSync(p));
  const downloadDirs: string[] = [];
  for (const c of confs) {
    try {
      const m = /^\s*dir\s*=\s*(.+?)\s*$/m.exec(readFileSync(c, 'utf8'));
      if (m) downloadDirs.push(m[1].replace(/\\\\/g, '\\').replace(/^"|"$/g, ''));
    } catch { /* unreadable */ }
  }
  return { library, downloadDirs };
}

/**
 * Look for .zim files. `budgetMs` bounds the whole search; what was found by then is returned.
 * Folders are listed to a depth of three below each drive; folders named Kiwix are searched further.
 * `first`: folders to look into in any case, however deep they lie.
 */
export async function detectZims(perRootMs = 8000, first: string[] = []): Promise<{ found: FoundZim[]; incomplete: string[] }> {
  const found = new Map<string, FoundZim>();
  const incomplete = new Set<string>();

  const add = async (path: string, via: FoundZim['via'], title?: string) => {
    const key = process.platform === 'win32' ? path.toLowerCase() : path;
    if (found.has(key)) return;
    try {
      const s = await stat(path);
      if (!s.isFile()) return;
      found.set(key, { path, sizeGb: Math.round((s.size / GIB) * 10) / 10, title: title || titleFromName(path), via });
    } catch { /* gone or unreadable */ }
  };

  const walk = async (dir: string, depth: number, limit: number, root: string, deadline: number): Promise<void> => {
    if (Date.now() > deadline) { incomplete.add(root); return; }
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    const subs: Promise<void>[] = [];
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isFile()) {
        if (/\.zim$/i.test(e.name)) await add(full, 'scan');
      } else if (e.isDirectory()) {
        const name = e.name.toLowerCase();
        const kiwix = name.includes('kiwix');
        if (!kiwix && (SKIP.has(name) || (process.platform !== 'win32' && name.startsWith('.')))) continue;
        const sub = kiwix ? Math.max(limit, depth + 1 + KIWIX_EXTRA_DEPTH) : limit;
        if (depth + 1 <= sub) subs.push(walk(full, depth + 1, sub, root, deadline));
      }
    }
    await Promise.all(subs);
  };

  const { library, downloadDirs } = desktopFiles();
  for (const lib of library) {
    try {
      for (const b of parseLibrary(readFileSync(lib, 'utf8'))) await add(b.path, 'kiwix-desktop', b.title ? `${b.title} · ${basename(b.path).replace(/\.zim$/i, '')}` : undefined);
    } catch { /* unreadable library */ }
  }
  for (const d of [...first, ...downloadDirs]) await walk(d, 0, 1, d, Date.now() + perRootMs);
  // each drive gets its own time limit, so a slow network share cannot hold up the local disks
  await Promise.all((await roots()).map((r) => walk(r, 0, MAX_DEPTH, r, Date.now() + perRootMs)));
  return { found: [...found.values()].sort((a, b) => b.sizeGb - a.sizeGb), incomplete: [...incomplete] };
}

