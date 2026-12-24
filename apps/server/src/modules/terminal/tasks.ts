// What a project offers to run: the scripts of its package.json and the targets of its Makefile.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TerminalTask, TerminalTasks } from '@atlas/protocol';

const MAX_BYTES = 512 * 1024;
const MAX_TASKS = 60;
/** The name goes into a command line, and the file may come from anyone: a name with other characters is left out. */
const SAFE = /^[A-Za-z0-9_][\w.:@/-]*$/;
/** what one runs most comes first */
const FIRST = ['test', 'check', 'build', 'lint', 'typecheck', 'dev', 'start'];

const text = (file: string) => { try { return statSync(file).size <= MAX_BYTES ? readFileSync(file, 'utf8') : ''; } catch { return ''; } };

export function scriptTasks(json: string, runner: string): TerminalTask[] {
  let scripts: unknown;
  try { scripts = (JSON.parse(json.replace(/^\uFEFF/, '')) as { scripts?: unknown }).scripts; } catch { return []; }
  if (typeof scripts !== 'object' || !scripts) return [];
  const own = Object.keys(scripts);
  return Object.entries(scripts)
    // pretest and posttest run with test
    .filter(([name, run]) => typeof run === 'string' && SAFE.test(name) && !own.some((o) => name === `pre${o}` || name === `post${o}`))
    .map(([name, run]) => ({ name, command: `${runner} run ${name}`, detail: run as string, from: 'package.json' as const }));
}

export function makeTasks(makefile: string): TerminalTask[] {
  const out = new Map<string, TerminalTask>();
  const lines = makefile.split(/\r?\n/);
  lines.forEach((line, i) => {
    const m = /^([^\s:=#%$][^:=#%$]*?)\s*::?(?!=)\s*([^=]*)$/.exec(line);
    if (!m) return;
    for (const name of m[1].split(/\s+/)) {
      if (!SAFE.test(name) || /[/.]/.test(name) || out.has(name)) continue; // files are no tasks
      out.set(name, { name, command: `make ${name}`, detail: /^\t[@-]*(.*)$/.exec(lines[i + 1] ?? '')?.[1] ?? m[2].trim(), from: 'Makefile' });
    }
  });
  return [...out.values()];
}

function runnerOf(folder: string): string {
  for (const [file, name] of [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun']]) if (existsSync(join(folder, file))) return name;
  return 'npm';
}

const rank = (t: TerminalTask) => { const i = FIRST.indexOf(t.name); return i < 0 ? FIRST.length : i; };

/** The tasks of a folder, or of the nearest folder above it that has any, up to `top`. */
export function tasksOf(folder: string, top = folder): TerminalTasks {
  for (let dir = folder; ; dir = dirname(dir)) {
    const make = ['Makefile', 'makefile', 'GNUmakefile'].map((n) => join(dir, n)).find((f) => existsSync(f));
    const tasks = [...scriptTasks(text(join(dir, 'package.json')), runnerOf(dir)), ...(make ? makeTasks(text(make)) : [])];
    if (tasks.length) return { folder: dir, tasks: tasks.sort((a, b) => rank(a) - rank(b)).slice(0, MAX_TASKS) };
    if (dir === top || dirname(dir) === dir) return { folder, tasks: [] };
  }
}
