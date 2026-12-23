// The local model as AtlasOS runs it: which file, with which command line, and what is missing for it.
// With providers.local.file set, AtlasOS starts its own llama.cpp; without it, whatever answers at baseUrl is used.
import { existsSync, readdirSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { ROOT } from '../../kernel/config.ts';
import type { Config } from '../../kernel/config.ts';
import { findLlama } from './runtime.ts';

type LocalConfig = Config['providers']['local'];

export interface Launch {
  /** AtlasOS runs the model itself */
  managed: boolean;
  command?: string;
  /** why there is no command, in plain words */
  problem?: string;
  /** the program is what is missing; AtlasOS fetches it on its own */
  missingTool?: boolean;
}

const tidy = (p: string | undefined) => (p ?? '').trim().replace(/^"(.*)"$/, '$1');

/** In double quotes, for splitCommand and for the shell alike. */
const quote = (s: string) => (process.platform === 'win32' ? `"${s}"` : `"${s.replace(/[\\"$`]/g, '\\$&')}"`);

/** The file with the model's eyes, when one lies next to it: without it the model takes no pictures. */
export function projectorFor(file: string): string | undefined {
  try {
    const hits = readdirSync(dirname(file)).filter((n) => /^mmproj.*\.gguf$/i.test(n)).sort();
    const pick = hits.find((n) => /f16/i.test(n) && !/bf16/i.test(n)) ?? hits[0];
    return pick && join(dirname(file), pick);
  } catch { return undefined; }
}

export function launchOf(lp: Partial<LocalConfig> | undefined, exe = findLlama()?.path): Launch {
  const file = tidy(lp?.file);
  if (!file) return { managed: false };
  if (!existsSync(file)) return { managed: true, problem: `The model file ${file} does not exist. Choose another one in Settings → Models.` };
  if (!exe) return { managed: true, missingTool: true, problem: 'llama.cpp, the program that runs the model, is not installed yet.' };
  const extra = (lp?.args ?? '').trim();
  const eyes = /(^|\s)--(no-)?mmproj\b/.test(extra) ? undefined : projectorFor(file);
  // read into memory in one go: mapped from the file, the parts beside the GPU come in piece by piece while the first
  // answer waits (measured with a 35 GB model: 89 s instead of 9), and Windows drops them again when memory is short
  const mode = /(^|\s)(-lm|--load-mode|--(no-)?mmap|--mlock)\b/.test(extra) ? [] : ['--load-mode none'];
  let port = '9931';
  try { port = new URL(lp?.baseUrl ?? '').port || '80'; } catch { /* the default */ }
  return {
    managed: true,
    command: [
      quote(exe), '-m', quote(file), ...(eyes ? ['--mmproj', quote(eyes)] : []),
      '--host 127.0.0.1 --port', port, '-c', String(lp?.contextTokens || 32768), '--jinja', ...mode, ...(extra ? [extra] : []),
    ].join(' '),
  };
}

// ── model files on this machine ──

export interface ModelFile { path: string; name: string; sizeGb: number; /** takes pictures */ vision: boolean }

const MAX_DEPTH = 6;
const PART = /-(\d{5})-of-(\d{5})\.gguf$/i;

/** Every model (.gguf) below the folders; the parts of a split model count as one. */
export async function findModels(folders: string[], msPerFolder = 8000): Promise<ModelFile[]> {
  const found = new Map<string, ModelFile>();
  async function walk(dir: string, depth: number, until: number) {
    if (depth > MAX_DEPTH || Date.now() > until) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const models = entries.filter((e) => !e.isDirectory() && /\.gguf$/i.test(e.name));
    const vision = models.some((e) => /^mmproj/i.test(e.name));
    for (const e of models) {
      const part = PART.exec(e.name);
      if (/^mmproj/i.test(e.name) || (part && Number(part[1]) !== 1)) continue;
      const stem = part ? e.name.slice(0, part.index) : '';
      const files = part ? models.filter((m) => m.name.startsWith(stem) && PART.exec(m.name)?.[2] === part[2]) : [e];
      if (part && files.length < Number(part[2])) continue; // an unfinished download
      // follows links: the Hugging Face cache keeps the data elsewhere
      const sizes = await Promise.all(files.map((f) => stat(join(dir, f.name)).then((s) => s.size, () => 0)));
      if (sizes.some((s) => !s)) continue;
      const path = join(dir, e.name);
      found.set(path, { path, name: (part ? stem : basename(e.name).replace(/\.gguf$/i, '')), sizeGb: Math.round(sizes.reduce((a, b) => a + b, 0) / 1e8) / 10, vision });
    }
    for (const e of entries) if (e.isDirectory() && e.name !== 'blobs' && e.name !== 'node_modules') await walk(join(dir, e.name), depth + 1, until);
  }
  await Promise.all([...new Set(folders)].map((f) => Promise.race([
    walk(f, 0, Date.now() + msPerFolder),
    new Promise<void>((r) => { setTimeout(r, msPerFolder).unref(); }),
  ])));
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Where models usually lie, and the folder of the one in use; `first`: AtlasOS's own resources. */
export function modelFolders(file: string, first: string[] = []): string[] {
  const home = homedir();
  const env = process.env;
  const own = tidy(file);
  const out = [
    ...first, join(ROOT, 'models'), join(home, 'models'),
    env.HF_HUB_CACHE ?? join(env.HF_HOME ?? join(home, '.cache', 'huggingface'), 'hub'),
    join(home, '.lmstudio', 'models'), join(home, '.cache', 'lm-studio', 'models'),
    join(env.LOCALAPPDATA ?? join(home, '.cache'), 'llama.cpp'),
  ];
  if (process.platform === 'win32') for (const d of 'CDEFGH') out.push(`${d}:\\LLM`, `${d}:\\models`);
  if (own) {
    const repo = /^(.*?)[\\/]models--[^\\/]+[\\/]/.exec(own)?.[1];
    out.push(repo ?? dirname(own));
  }
  return [...new Set(out.map((p) => resolve(p)))];
}
