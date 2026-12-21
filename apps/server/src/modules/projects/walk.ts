// Bounded walk through one project: honours .gitignore, skips build and dependency folders,
// stops at a file count, a depth and a deadline so a large repo or a slow share cannot stall the server.
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import ignore from 'ignore';
import type { Ignore } from 'ignore';
import { pool, withTimeout } from './util.ts';

export interface WalkFile {
  /** path relative to the project, forward slashes */
  rel: string;
  size: number;
  mtime: number;
}

export interface WalkResult {
  files: WalkFile[];
  /** top-level folders that were walked (not ignored, not build output) */
  topDirs: string[];
  truncated: boolean;
  lastActivity: number;
}

export interface WalkOptions {
  maxFiles?: number;
  maxDepth?: number;
  /** per file-system call; set for network shares */
  opTimeoutMs?: number;
  /** absolute time (ms) after which the walk stops and returns what it has */
  deadline?: number;
}

/** Build output, dependencies, caches and tool folders: never areas, never scanned. */
export const SKIP_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', '.venv', 'venv', '__pycache__', 'dist', 'build', 'out', 'target', '.tools',
  '.next', '.nuxt', '.svelte-kit', '.cache', '.parcel-cache', '.turbo', 'coverage', '.pio', '.gradle', '.idea', 'obj',
  '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox', '.terraform', 'vendor', 'site-packages', 'Pods', 'DerivedData',
  '.atlas', 'bower_components', 'jspm_packages', '.expo', '.vs', 'tmp', 'temp',
]);
const SKIP_DIR_PATTERNS = [/-backups$/i, /^cmake-build-/i, /^_autosave/i, /\.egg-info$/i];
/** hidden folders that carry configuration worth reading */
const HIDDEN_ALLOWED = new Set(['.vscode', '.github', '.devcontainer', '.gitlab']);
const SKIP_FILES = [/^fp-info-cache$/, /\.lck$/, /^~/, /\.kicad_prl$/, /\.blend\d+$/, /^Thumbs\.db$/i, /^\.DS_Store$/];

export function skipDir(name: string): boolean {
  if (SKIP_DIRS.has(name)) return true;
  if (name.startsWith('.') && !HIDDEN_ALLOWED.has(name)) return true;
  return SKIP_DIR_PATTERNS.some((r) => r.test(name));
}

interface IgnoreLayer {
  /** relative directory the rules belong to, '' for the root */
  base: string;
  ig: Ignore;
}

async function readText(file: string, opTimeoutMs?: number): Promise<string | null> {
  try {
    const p = readFile(file, 'utf8');
    return await (opTimeoutMs ? withTimeout(p, opTimeoutMs, `reading ${file}`) : p);
  } catch {
    return null;
  }
}

function ignored(layers: IgnoreLayer[], rel: string, dir: boolean): boolean {
  for (const l of layers) {
    const sub = l.base ? (rel.startsWith(l.base + '/') ? rel.slice(l.base.length + 1) : null) : rel;
    if (sub && l.ig.ignores(dir ? sub + '/' : sub)) return true;
  }
  return false;
}

export async function walk(root: string, opts: WalkOptions = {}): Promise<WalkResult> {
  const maxFiles = opts.maxFiles ?? 20000;
  const maxDepth = opts.maxDepth ?? 12;
  const t = opts.opTimeoutMs;
  const timed = <T>(p: Promise<T>, what: string) => (t ? withTimeout(p, t, what) : p);
  const out: WalkResult = { files: [], topDirs: [], truncated: false, lastActivity: 0 };

  const rootLayers: IgnoreLayer[] = [];
  const exclude = await readText(join(root, '.git', 'info', 'exclude'), t);
  if (exclude) rootLayers.push({ base: '', ig: ignore().add(exclude) });

  const queue: { rel: string; depth: number; layers: IgnoreLayer[] }[] = [{ rel: '', depth: 0, layers: rootLayers }];
  while (queue.length) {
    if (opts.deadline && Date.now() > opts.deadline) { out.truncated = true; break; }
    const { rel, depth, layers: inherited } = queue.shift()!;
    const abs = rel ? join(root, rel) : root;
    let entries;
    try {
      entries = await timed(readdir(abs, { withFileTypes: true }), `listing ${abs}`);
    } catch {
      if (!rel) throw new Error(`cannot list ${root}`);
      continue;
    }
    let layers = inherited;
    if (entries.some((e) => e.name === '.gitignore' && e.isFile())) {
      const text = await readText(join(abs, '.gitignore'), t);
      if (text) layers = [...inherited, { base: rel, ig: ignore().add(text) }];
    }
    const files: string[] = [];
    for (const e of entries) {
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (skipDir(e.name) || ignored(layers, childRel, true)) continue;
        if (depth === 0) out.topDirs.push(e.name);
        if (depth + 1 < maxDepth) queue.push({ rel: childRel, depth: depth + 1, layers });
        else out.truncated = true;
      } else if (e.isFile()) {
        if (SKIP_FILES.some((r) => r.test(e.name)) || ignored(layers, childRel, false)) continue;
        files.push(childRel);
      }
    }
    if (out.files.length + files.length > maxFiles) {
      files.length = Math.max(0, maxFiles - out.files.length);
      out.truncated = true;
    }
    const stats = await pool(files, t ? 8 : 32, async (f) => {
      try {
        const s = await timed(stat(join(root, f)), `reading ${f}`);
        return { rel: f, size: s.size, mtime: Math.round(s.mtimeMs) };
      } catch {
        return null;
      }
    });
    for (const s of stats) if (s) {
      out.files.push(s);
      if (s.mtime > out.lastActivity) out.lastActivity = s.mtime;
    }
    if (out.files.length >= maxFiles) { out.truncated = true; break; }
  }
  return out;
}

const LANG: Record<string, string> = {
  ts: 'TypeScript', tsx: 'TypeScript', mts: 'TypeScript', cts: 'TypeScript',
  js: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript', jsx: 'JavaScript',
  py: 'Python', pyi: 'Python', ipynb: 'Jupyter',
  c: 'C', h: 'C', cpp: 'C++', cc: 'C++', cxx: 'C++', hpp: 'C++', hh: 'C++', hxx: 'C++', ino: 'Arduino',
  s: 'Assembly', asm: 'Assembly', rs: 'Rust', go: 'Go', java: 'Java', kt: 'Kotlin', kts: 'Kotlin', scala: 'Scala',
  cs: 'C#', fs: 'F#', swift: 'Swift', m: 'Objective-C', mm: 'Objective-C', rb: 'Ruby', php: 'PHP', lua: 'Lua',
  sh: 'Shell', bash: 'Shell', zsh: 'Shell', ps1: 'PowerShell', psm1: 'PowerShell', bat: 'Batch', cmd: 'Batch',
  html: 'HTML', htm: 'HTML', css: 'CSS', scss: 'CSS', sass: 'CSS', less: 'CSS', vue: 'Vue', svelte: 'Svelte',
  dart: 'Dart', zig: 'Zig', nim: 'Nim', jl: 'Julia', r: 'R', ex: 'Elixir', exs: 'Elixir', erl: 'Erlang', hs: 'Haskell',
  ml: 'OCaml', clj: 'Clojure', sql: 'SQL', v: 'Verilog', sv: 'Verilog', vhd: 'VHDL', vhdl: 'VHDL', tex: 'TeX',
  kicad_sch: 'KiCad', kicad_pcb: 'KiCad', kicad_pro: 'KiCad', kicad_mod: 'KiCad', kicad_sym: 'KiCad',
  sch: 'KiCad', blend: 'Blender', scad: 'OpenSCAD', stl: 'CAD', step: 'CAD', stp: 'CAD', '3mf': 'CAD', f3d: 'CAD',
  gd: 'GDScript', glsl: 'GLSL', hlsl: 'HLSL', wgsl: 'WGSL', proto: 'Protobuf',
};
const DOC_LANG: Record<string, string> = { md: 'Markdown', rst: 'reStructuredText', txt: 'Text' };

export function extOf(name: string): string {
  const base = name.slice(name.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

/** Languages by share of files: up to four, each at least a tenth of the code files. Documents count only when there is no code. */
export function languages(files: { rel: string }[]): string[] {
  const count = new Map<string, number>();
  const docs = new Map<string, number>();
  for (const f of files) {
    const ext = extOf(f.rel);
    const lang = LANG[ext];
    if (lang) count.set(lang, (count.get(lang) ?? 0) + 1);
    else if (DOC_LANG[ext]) docs.set(DOC_LANG[ext], (docs.get(DOC_LANG[ext]) ?? 0) + 1);
  }
  const use = count.size ? count : docs;
  const total = [...use.values()].reduce((a, b) => a + b, 0);
  return [...use.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .filter(([, n], i) => i === 0 || n / total >= 0.1)
    .slice(0, 4)
    .map(([l]) => l);
}
