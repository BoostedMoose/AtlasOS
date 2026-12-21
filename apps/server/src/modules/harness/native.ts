// Native memories of Claude Code and Codex, observed read-only and shown on the map as layer "native".
//  Claude Code: ~/.claude/projects/<folder path with every non-alphanumeric character as "-">/memory/*.md
//  Codex: ~/.codex/memories/*.md (machine-wide). Codex's own memory database is not read.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

export interface NativeMemory {
  provider: 'claude' | 'codex';
  file: string;
  name: string;
  text: string;
  modified: number;
}

const MAX_FILES = 20;
const MAX_CHARS = 600;

export const claudeKey = (path: string) => path.replace(/[^a-zA-Z0-9]/g, '-').toLowerCase();

function readDir(dir: string, provider: NativeMemory['provider']): NativeMemory[] {
  if (!existsSync(dir)) return [];
  const out: NativeMemory[] = [];
  let names: string[] = [];
  try { names = readdirSync(dir).filter((n) => n.endsWith('.md')).sort(); } catch { return []; }
  for (const n of names.slice(0, MAX_FILES)) {
    const file = join(dir, n);
    try {
      const st = statSync(file);
      if (!st.isFile()) continue;
      const fd = readFileSync(file, 'utf8');
      const text = fd.replace(/^---[\s\S]*?\n---\r?\n/, '').trim();
      out.push({ provider, file, name: basename(n, '.md'), text: text.length > MAX_CHARS ? text.slice(0, MAX_CHARS - 1) + '…' : text, modified: st.mtimeMs });
    } catch { /* skip */ }
  }
  return out;
}

/** Claude Code memories of one project folder. */
export function claudeMemories(home: string, projectPath: string): NativeMemory[] {
  const root = join(home, '.claude', 'projects');
  if (!existsSync(root)) return [];
  const want = claudeKey(projectPath);
  let dirs: string[] = [];
  try { dirs = readdirSync(root); } catch { return []; }
  const hit = dirs.find((d) => d.toLowerCase() === want);
  return hit ? readDir(join(root, hit, 'memory'), 'claude') : [];
}

export function codexMemories(home: string): NativeMemory[] {
  return readDir(join(home, '.codex', 'memories'), 'codex');
}
