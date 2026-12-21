// Checks of a proposal's branch: type-check, unit tests, module load and web build, run in its worktree.
// The server runs these itself after the agent finished (its verdict does not depend on the agent's words);
// an agent runs the same from the command line inside its worktree:
//   node apps/server/src/modules/selfimprove/check.ts --base <commit>
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import type { Dirent } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CheckResult } from './proposal.ts';

const slash = (p: string) => p.replace(/\\/g, '/');

// ───────── changed files and the areas they belong to ─────────

/** The folder whose tests cover a changed file, or 'all' for shared code (kernel, protocol), or null (docs and the like). */
export function areaOf(file: string): string | 'all' | null {
  const f = slash(file);
  let m = /^modules\/([^/]+)\//.exec(f);
  if (m) return `modules/${m[1]}`;
  m = /^apps\/server\/src\/modules\/([^/]+)\//.exec(f);
  if (m) return `apps/server/src/modules/${m[1]}`;
  m = /^apps\/web\/src\/panels\/([^/]+)\//.exec(f);
  if (m) return `apps/web/src/panels/${m[1]}`;
  if (/^apps\/server\/src\/kernel\//.test(f) || /^packages\//.test(f) || /^apps\/server\/src\/index\.ts$/.test(f)) return 'all';
  if (/^apps\/(server|web)\/src\//.test(f)) return f.slice(0, f.lastIndexOf('/'));
  return null;
}

/** test folders for a set of changed files */
export function testAreas(files: string[]): string[] {
  const areas = new Set<string>();
  for (const f of files) {
    const a = areaOf(f);
    if (a === 'all') return ['apps/server/src', 'apps/web/src', 'modules'];
    if (a) areas.add(a);
  }
  return [...areas].sort();
}

/** module folders (server modules) touched by the change, for the load check */
export function moduleDirs(files: string[]): string[] {
  const out = new Set<string>();
  for (const f of files) {
    const m = /^(modules\/[^/]+|apps\/server\/src\/modules\/[^/]+)\//.exec(slash(f));
    if (m) out.add(m[1]);
  }
  return [...out].sort();
}

/** files outside the folders a new module or panel owns */
export function outsideOwnFolders(files: string[]): string[] {
  return files.filter((f) => !/^(modules\/[^/]+\/|apps\/web\/src\/panels\/[^/]+\/)/.test(slash(f)));
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'coverage']);
function findTests(root: string, dir: string, out: string[]) {
  let entries: Dirent[];
  try { entries = readdirSync(join(root, dir), { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.isSymbolicLink()) continue;
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) findTests(root, rel, out); }
    else if (e.isFile() && e.name.endsWith('.test.ts')) out.push(rel);
  }
}

/** tsc's "file(line,col): error TSxxxx: message" lines, grouped */
export function tscErrors(output: string): { count: number; files: string[] } {
  const files = new Set<string>();
  let count = 0;
  for (const line of output.split(/\r?\n/)) {
    const m = /^(.+?)\(\d+,\d+\): error TS\d+/.exec(line.trim());
    if (m) { count++; files.add(slash(m[1])); continue; }
    if (/^error TS\d+/.test(line.trim())) count++;
  }
  return { count, files: [...files] };
}

/** pass and fail counts from node --test (spec or tap reporter) */
export function testCounts(output: string): { tests: number; pass: number; fail: number } | null {
  const num = (k: string) => { const m = new RegExp(`^[#ℹ]\\s*${k}\\s+(\\d+)`, 'm').exec(output); return m ? Number(m[1]) : undefined; };
  const tests = num('tests'), pass = num('pass'), fail = num('fail');
  if (tests === undefined && pass === undefined) return null;
  return { tests: tests ?? (pass ?? 0) + (fail ?? 0), pass: pass ?? 0, fail: fail ?? 0 };
}

const tail = (s: string, max = 4000) => {
  const t = s.replace(/\u001b\[[0-9;]*m/g, '').trim();
  return t.length > max ? '…' + t.slice(t.length - max) : t;
};

// ───────── dependencies for a worktree ─────────

/** Walk up from a folder until `rel` exists below it. */
export function findUp(from: string, rel: string): string | undefined {
  let dir = resolve(from);
  for (let i = 0; i < 40; i++) {
    const p = join(dir, rel);
    if (existsSync(p)) return p;
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
  return undefined;
}

const isLink = (p: string) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };
const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };

/** A directory link: a junction on Windows (no admin rights needed), a symlink elsewhere. */
function link(target: string, at: string) {
  symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir');
}

/** Remove a link, never what it points to. Returns false if `p` is something else than a link. */
export function removeLink(p: string): boolean {
  if (!isLink(p)) return !existsSync(p);
  try { unlinkSync(p); } catch { rmdirSync(p); }
  return !isLink(p) && !existsSync(p);
}

export interface DepsLinks {
  /** a node_modules link next to the worktree folder, outside the worktree (shared by all worktrees there) */
  parent?: string;
  /** links inside the worktree: node_modules/@atlas/* → the worktree's own workspace packages */
  inside: string[];
}

/**
 * Make the installed dependencies visible to a worktree (git does not check out node_modules).
 * Node and TypeScript look for node_modules in every parent folder, so one link next to the worktree folder
 * (never inside it: `git worktree remove` on Windows follows junctions inside the tree and deletes their targets)
 * serves every worktree there; nothing is linked when a parent folder already holds the right node_modules.
 * The workspace packages (@atlas/*) are linked inside the worktree to its own copies, so a change to the
 * protocol is checked against itself.
 */
export function linkDeps(worktree: string, deps: string): DepsLinks {
  const out: DepsLinks = { inside: [] };
  const want = real(deps);
  const at = join(dirname(worktree), 'node_modules');
  const found = findUp(dirname(worktree), join('node_modules', 'typescript', 'package.json'));
  const foundRoot = found ? dirname(dirname(found)) : undefined;
  if (isLink(at) && real(at) === want) out.parent = at;
  else if (!foundRoot || real(foundRoot) !== want) {
    if (isLink(at)) removeLink(at);
    if (!existsSync(at)) link(want, at);
    if (isLink(at)) out.parent = at;
  }
  const scope = join(deps, '@atlas');
  if (existsSync(scope)) {
    const own: Record<string, string> = {};
    for (const name of readdirSync(scope)) {
      // the workspace packages are linked by npm to their folders in the main checkout; use the same folder here
      const target = real(join(scope, name));
      const rel = relative(dirname(want), target);
      if (!rel.startsWith('..') && existsSync(join(worktree, rel))) own[name] = join(worktree, rel);
    }
    if (Object.keys(own).length) {
      mkdirSync(join(worktree, 'node_modules', '@atlas'), { recursive: true });
      for (const [name, target] of Object.entries(own)) {
        const at = join(worktree, 'node_modules', '@atlas', name);
        if (isLink(at)) removeLink(at);
        if (!existsSync(at)) { link(target, at); out.inside.push(at); }
      }
    }
  }
  return out;
}

/** Remove what linkDeps made inside a worktree (before git removes the worktree). Returns false if something stayed. */
export function unlinkInside(worktree: string): boolean {
  const scope = join(worktree, 'node_modules', '@atlas');
  let ok = true;
  if (existsSync(scope) && !isLink(scope)) {
    for (const name of readdirSync(scope)) ok = removeLink(join(scope, name)) && ok;
    try { rmdirSync(scope); } catch { ok = false; }
    try { rmdirSync(join(worktree, 'node_modules')); } catch { /* holds other things; git ignores it */ }
  } else if (isLink(scope)) ok = removeLink(scope);
  return ok && !existsSync(scope);
}

// ───────── running the checks ─────────

export interface CheckInput {
  /** the worktree (or checkout) to check */
  root: string;
  /** files changed by the proposal, relative to root, forward slashes */
  files: string[];
  /** whether the proposal is a new module or panel (then changes elsewhere get a warning) */
  ownFoldersOnly?: boolean;
  /** module ids the running server already has; a new module must not reuse one */
  knownModules?: string[];
  /** module folders that did not exist before the change (only these are compared with knownModules) */
  newDirs?: string[];
  /** folder for scratch files (default: the system temp folder) */
  scratch?: string;
  /** ms per step */
  timeoutMs?: number;
  /** stop early (the server is stopping) */
  signal?: AbortSignal;
  /** progress for the log */
  onStep?: (name: string) => void;
}

interface Run { code: number | null; output: string; seconds: number; timedOut: boolean }

function run(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number, signal?: AbortSignal): Promise<Run> {
  const t0 = Date.now();
  return new Promise((done) => {
    const child = spawn(cmd, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    let out = '';
    const add = (b: Buffer) => { out += b.toString('utf8'); if (out.length > 400_000) out = out.slice(-200_000); };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    let timedOut = false;
    const kill = () => {
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      else { try { process.kill(-child.pid!, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }
    };
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
    const onAbort = () => kill();
    signal?.addEventListener('abort', onAbort, { once: true });
    const finish = (code: number | null) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      done({ code, output: out, seconds: Math.round((Date.now() - t0) / 100) / 10, timedOut });
    };
    child.on('error', (e) => { out += `\n${e.message}`; finish(null); });
    child.on('close', (code) => finish(code));
  });
}

/**
 * Rebuild the web app of a checkout and put the result into apps/web/dist.
 * It builds into a scratch folder first, so a failed build leaves the served app as it was.
 */
export async function buildWeb(root: string, timeoutMs = 5 * 60_000): Promise<{ ok: boolean; seconds: number; output?: string }> {
  const vite = findUp(root, join('node_modules', 'vite', 'bin', 'vite.js'));
  if (!vite) return { ok: false, seconds: 0, output: 'vite was not found (node_modules is missing)' };
  const scratch = mkdtempSync(join(tmpdir(), 'atlas-web-'));
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' };
    const r = await run(process.execPath, [vite, 'build', '--outDir', scratch, '--emptyOutDir', '--logLevel', 'warn'], join(root, 'apps', 'web'), env, timeoutMs);
    if (r.code !== 0 || !existsSync(join(scratch, 'index.html'))) return { ok: false, seconds: r.seconds, output: tail(r.output) };
    const dist = join(root, 'apps', 'web', 'dist');
    cpSync(scratch, dist, { recursive: true, force: true });
    // hashed files of the build before are no longer referenced
    const fresh = new Set(existsSync(join(scratch, 'assets')) ? readdirSync(join(scratch, 'assets')) : []);
    if (existsSync(join(dist, 'assets'))) for (const f of readdirSync(join(dist, 'assets'))) if (!fresh.has(f)) rmSync(join(dist, 'assets', f), { recursive: true, force: true });
    return { ok: true, seconds: r.seconds };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Environment for code from the branch: its own data, config, harness and memory folders, never the server's. */
function isolatedEnv(scratch: string, root: string): NodeJS.ProcessEnv {
  // only what a program needs to run at all: keys and tokens in the server's environment are not handed to branch code
  const keep = new Set(['PATH', 'PATHEXT', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
    'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'USERNAME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TZ', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS']);
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (keep.has(k.toUpperCase())) env[k] = v;
  for (const d of ['data', 'harness', 'memory', 'home', 'proposals']) mkdirSync(join(scratch, d), { recursive: true });
  Object.assign(env, {
    ATLAS_DATA: join(scratch, 'data'), ATLAS_CONFIG: join(scratch, 'atlas.config.json'), ATLAS_HARNESS: join(scratch, 'harness'),
    ATLAS_MEMORY: join(scratch, 'memory'), ATLAS_HOME: join(scratch, 'home'), ATLAS_PROPOSALS: join(scratch, 'proposals'), ATLAS_SELF: root,
    NODE_NO_WARNINGS: '1', FORCE_COLOR: '0', NO_COLOR: '1',
  });
  return env;
}

const LOADER = `import { pathToFileURL } from 'node:url';
const [file, known] = process.argv.slice(2);
try {
  const m = await import(pathToFileURL(file).href);
  const d = m.default;
  if (!d || typeof d.id !== 'string' || !d.id || typeof d.setup !== 'function') { console.log('index.ts must default-export defineModule({ id, name, setup })'); process.exit(2); }
  if (known && known.split(',').includes(d.id)) { console.log('a module with the id "' + d.id + '" is already loaded in AtlasOS; choose another id'); process.exit(3); }
  console.log('loads as module "' + d.id + '" (' + (d.name ?? '') + ')');
} catch (e) { console.log(e && e.stack ? e.stack : String(e)); process.exit(1); }
`;

/** Run every check that applies to the change. Never throws for a failing check; each result says what happened. */
export async function runChecks(input: CheckInput): Promise<CheckResult[]> {
  const { root, files } = input;
  const timeout = input.timeoutMs ?? 5 * 60_000;
  const node = process.execPath;
  const results: CheckResult[] = [];
  const scratchBase = input.scratch ?? tmpdir();
  mkdirSync(scratchBase, { recursive: true });
  const scratch = mkdtempSync(join(scratchBase, 'check-'));
  const env = isolatedEnv(scratch, root);
  const step = (name: string) => input.onStep?.(name);
  const tsc = findUp(root, join('node_modules', 'typescript', 'bin', 'tsc'));
  const touches = (re: RegExp) => files.some((f) => re.test(f));

  try {
    if (!tsc) {
      results.push({ name: 'types', command: 'tsc', level: 'fail', seconds: 0, summary: 'TypeScript was not found from this folder (node_modules is missing). Install the dependencies of AtlasOS (npm install) in the main checkout.' });
    } else {
      const tscCheck = async (name: string, project: string, shown: string) => {
        step(name);
        const r = await run(node, [tsc, '-p', project, '--noEmit', '--pretty', 'false'], root, env, timeout, input.signal);
        const e = tscErrors(r.output);
        const inChanged = e.files.filter((f) => files.includes(f));
        const level = r.code === 0 ? 'ok' : 'fail';
        const summary = r.timedOut ? `stopped after ${Math.round(timeout / 1000)} s`
          : r.code === 0 ? 'no type errors'
          : `${e.count || 'some'} type error(s)${e.files.length ? ` in ${e.files.slice(0, 4).join(', ')}${e.files.length > 4 ? ', …' : ''}` : ''}${e.files.length && !inChanged.length ? ' (none in the changed files)' : ''}`;
        results.push({ name, command: shown, level, seconds: r.seconds, summary, output: r.code === 0 ? undefined : tail(r.output) });
      };
      await tscCheck('types: server', 'apps/server', 'tsc -p apps/server --noEmit');
      if (existsSync(join(root, 'modules')) && readdirSync(join(root, 'modules')).some((d) => existsSync(join(root, 'modules', d, 'index.ts')))) {
        // the top-level modules/ folder has no tsconfig of its own: check it with the server's settings
        // (type libraries are looked up from this file's folder, so point at the ones the worktree sees)
        const cfg = join(scratch, 'tsconfig.modules.json');
        const types = findUp(root, join('node_modules', '@types', 'node'));
        writeFileSync(cfg, JSON.stringify({
          extends: slash(join(root, 'apps', 'server', 'tsconfig.json')),
          ...(types ? { compilerOptions: { typeRoots: [slash(dirname(types))] } } : {}),
          include: [slash(join(root, 'modules')) + '/**/*.ts'],
        }, null, 2));
        await tscCheck('types: modules', cfg, 'tsc (server settings) on modules/');
      }
      if (touches(/^(apps\/web\/|packages\/)/)) await tscCheck('types: web', 'apps/web', 'tsc -p apps/web --noEmit');
    }

    const areas = testAreas(files);
    const tests: string[] = [];
    for (const a of areas) findTests(root, a, tests);
    if (!tests.length) {
      results.push({
        name: 'tests', command: 'node --test', level: areas.length ? 'warn' : 'skip', seconds: 0,
        summary: areas.length ? `no unit tests in ${areas.join(', ')}` : 'no code with tests was changed',
      });
    } else {
      step('tests');
      const r = await run(node, ['--test', '--test-reporter=spec', ...tests], root, env, timeout, input.signal);
      const c = testCounts(r.output);
      const ok = r.code === 0;
      results.push({
        name: 'tests', command: `node --test ${tests.length > 3 ? `(${tests.length} files)` : tests.join(' ')}`, level: ok ? 'ok' : 'fail', seconds: r.seconds,
        summary: r.timedOut ? `stopped after ${Math.round(timeout / 1000)} s` : c ? `${c.pass} of ${c.tests} passed${c.fail ? `, ${c.fail} failed` : ''} (${tests.length} file${tests.length === 1 ? '' : 's'})` : ok ? 'passed' : 'failed',
        output: tail(r.output, ok ? 1500 : 4000),
      });
    }

    const loader = join(scratch, 'load.mjs');
    writeFileSync(loader, LOADER);
    for (const dir of moduleDirs(files)) {
      const index = join(root, dir, 'index.ts');
      if (!existsSync(index)) continue;
      step(`load ${dir}`);
      const known = input.newDirs?.includes(dir) ? (input.knownModules ?? []).join(',') : '';
      const r = await run(node, [loader, index, known], root, env, 60_000, input.signal);
      results.push({ name: `load: ${dir}`, command: `import ${dir}/index.ts`, level: r.code === 0 ? 'ok' : 'fail', seconds: r.seconds, summary: tail(r.output.split('\n')[0] ?? '', 300) || (r.code === 0 ? 'loads' : 'does not load'), output: r.code === 0 ? undefined : tail(r.output) });
    }

    if (touches(/^(apps\/web\/|packages\/)/)) {
      const vite = findUp(root, join('node_modules', 'vite', 'bin', 'vite.js'));
      if (!vite) results.push({ name: 'web build', command: 'vite build', level: 'warn', seconds: 0, summary: 'vite was not found; the web build was not tried' });
      else {
        step('web build');
        const outDir = join(scratch, 'web-dist');
        const r = await run(node, [vite, 'build', '--outDir', outDir, '--emptyOutDir', '--logLevel', 'warn'], join(root, 'apps', 'web'), env, timeout, input.signal);
        results.push({ name: 'web build', command: 'vite build (into a scratch folder)', level: r.code === 0 ? 'ok' : 'fail', seconds: r.seconds, summary: r.code === 0 ? 'the web app builds' : 'the web app does not build', output: r.code === 0 ? undefined : tail(r.output) });
      }
    }

    if (input.ownFoldersOnly) {
      const outside = outsideOwnFolders(files);
      results.push(outside.length
        ? { name: 'scope', command: 'git diff --name-only', level: 'warn', seconds: 0, summary: `changes outside its own folders: ${outside.slice(0, 6).join(', ')}${outside.length > 6 ? ', …' : ''}` }
        : { name: 'scope', command: 'git diff --name-only', level: 'ok', seconds: 0, summary: 'only its own folders changed' });
    }
  } finally {
    try { rmSync(scratch, { recursive: true, force: true }); } catch { /* a test may still hold a file; the temp folder is cleaned by the system */ }
  }
  return results;
}

export const passed = (results: CheckResult[]) => results.every((r) => r.level !== 'fail');

// ───────── command line ─────────

function gitLines(cwd: string, args: string[]): string[] {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? r.stdout.split('\n').map((l) => l.trim()).filter(Boolean) : [];
}

/** files changed since `base`: committed, staged, unstaged and new */
export function changedSince(root: string, base: string): string[] {
  const set = new Set<string>([
    ...gitLines(root, ['diff', '--name-only', base]),
    ...gitLines(root, ['ls-files', '--others', '--exclude-standard']),
  ]);
  return [...set].map(slash).sort();
}

async function main() {
  const args = process.argv.slice(2);
  const at = args.indexOf('--base');
  const root = gitLines(process.cwd(), ['rev-parse', '--show-toplevel'])[0] ?? process.cwd();
  const base = at >= 0 ? args[at + 1] : (gitLines(root, ['merge-base', 'HEAD', '@{upstream}'])[0] ?? 'HEAD');
  const files = changedSince(root, base);
  console.log(`Checking ${files.length} changed file(s) since ${base.slice(0, 10)} in ${root}`);
  const results = await runChecks({ root, files, ownFoldersOnly: args.includes('--own-folders') });
  for (const r of results) {
    console.log(`\n[${r.level.toUpperCase()}] ${r.name}: ${r.summary}`);
    if (r.output && r.level !== 'ok') console.log(r.output);
  }
  const ok = passed(results);
  console.log(ok ? '\nAll checks passed.' : '\nSome checks failed. Fix them and run this again.');
  process.exit(ok ? 0 : 1);
}

/** where this script lies in every checkout, for the agent's task */
export const CHECK_SCRIPT = 'apps/server/src/modules/selfimprove/check.ts';

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
