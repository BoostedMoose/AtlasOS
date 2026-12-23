// llama.cpp, the program that runs the local model. AtlasOS brings its own copy: the official build for this
// machine from the releases of ggml-org/llama.cpp, one folder per version in .tools/llama. current.json names the
// one in use, so an update never touches the files of a running model and the version before stays as a way back.
import { createHash } from 'node:crypto';
import { createWriteStream, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ROOT } from '../../kernel/config.ts';
import { extract, findFile, isFile, run } from '../../kernel/unpack.ts';

export const RELEASES = 'https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=10';
export const TOOL_DIR = join(ROOT, '.tools', 'llama');
const win = process.platform === 'win32';
export const EXE = win ? 'llama-server.exe' : 'llama-server';
const SLOW_MS = 15 * 60_000;

export type Backend = 'cuda' | 'vulkan' | 'cpu';
export interface Asset { name: string; size: number; digest?: string | null; browser_download_url: string; state?: string }
export interface Release { tag_name: string; draft?: boolean; assets: Asset[] }
export interface Build { tag: string; backend: Backend; files: Asset[] }
/** current.json */
interface Current { dir: string; tag: string; backend: Backend; previous?: string }
export interface Installed { path: string; dir: string; tag: string; backend: Backend }

// ── the copy in use ──

function readCurrent(root: string): Current | undefined {
  try {
    const c = JSON.parse(readFileSync(join(root, 'current.json'), 'utf8')) as Current;
    return typeof c?.dir === 'string' && /^[\w.-]+$/.test(c.dir) ? c : undefined;
  } catch { return undefined; }
}

export function findLlama(root = TOOL_DIR): Installed | undefined {
  const c = readCurrent(root);
  if (!c) return undefined;
  const dir = join(root, c.dir);
  const path = join(dir, EXE);
  return isFile(path) ? { path, dir, tag: c.tag, backend: c.backend } : undefined;
}

// ── choosing the download ──

const numbers = (v: string) => v.split('.').map(Number);
const newer = (a: string, b: string) => {
  const [x, y] = [numbers(a), numbers(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] ?? 0) - (y[i] ?? 0); if (d) return d; }
  return 0;
};

/** The CUDA version the graphics driver supports, from the head of nvidia-smi's output. */
export const cudaOf = (smi: string) => /CUDA(?: UMD)? Version:\s*(\d+(?:\.\d+)?)/.exec(smi)?.[1];

/** The builds of a release this machine can use, best first. A CUDA build newer than the driver is left out. */
export function buildsFor(r: Release, on: { platform: string; arch: string; cuda?: string }): Build[] {
  const os = on.platform === 'win32' ? 'win' : on.platform === 'linux' ? 'ubuntu' : undefined;
  if (!os || !['x64', 'arm64'].includes(on.arch)) return [];
  const end = `-${on.arch}${os === 'win' ? '\\.zip' : '\\.tar\\.gz'}$`;
  const files = r.assets.filter((a) => !a.state || a.state === 'uploaded');
  const find = (re: string) => files.find((a) => new RegExp(re).test(a.name));
  const out: Build[] = [];
  if (on.cuda) {
    const versions = files.map((a) => new RegExp(`^llama-b\\d+-bin-${os}-cuda-([\\d.]+)${end}`).exec(a.name)?.[1]).filter((v): v is string => !!v);
    for (const v of versions.filter((x) => newer(x, on.cuda!) <= 0).sort((a, b) => newer(b, a))) {
      const id = v.replace(/\./g, '\\.');
      const main = find(`^llama-b\\d+-bin-${os}-cuda-${id}${end}`);
      const libs = find(`^cudart-llama-(?:b\\d+-)?bin-${os}-cuda-${id}${end}`);
      if (main && libs) { out.push({ tag: r.tag_name, backend: 'cuda', files: [main, libs] }); break; }
    }
  }
  const vulkan = find(`^llama-b\\d+-bin-${os}-vulkan${end}`);
  if (vulkan) out.push({ tag: r.tag_name, backend: 'vulkan', files: [vulkan] });
  const cpu = find(`^llama-b\\d+-bin-${os}${os === 'win' ? '-cpu' : ''}${end}`);
  if (cpu) out.push({ tag: r.tag_name, backend: 'cpu', files: [cpu] });
  return out;
}

/** The newest release with the best kind of build; the very newest may still be missing files. */
export function pickBuilds(releases: Release[], on: Parameters<typeof buildsFor>[1]): Build[] {
  const rank: Backend[] = ['cuda', 'vulkan', 'cpu'];
  let best: Build[] = [];
  for (const r of releases) {
    if (r.draft) continue;
    const b = buildsFor(r, on);
    if (b.length && (!best.length || rank.indexOf(b[0].backend) < rank.indexOf(best[0].backend))) best = b;
  }
  return best;
}

// ── install ──

type Say = (text: string) => void;
const mb = (bytes: number) => `${Math.round(bytes / 1048576)} MB`;

/** Fetch a published file and check it against its SHA-256; without one, or with a wrong one, nothing is kept. Also used by dictation. */
export async function download(a: Asset, to: string, say: Say) {
  const sum = /^sha256:([0-9a-f]{64})$/i.exec(a.digest ?? '')?.[1]?.toLowerCase();
  if (!sum) throw new Error(`No checksum is published for ${a.name}; nothing was installed.`);
  const res = await fetch(a.browser_download_url, { redirect: 'follow', signal: AbortSignal.timeout(2 * 3_600_000) });
  if (!res.ok || !res.body) throw new Error(`The download of ${a.name} failed (${res.status}).`);
  const hash = createHash('sha256');
  let got = 0;
  let told = 0;
  const count = new Transform({
    transform(chunk: Buffer, _enc, next) {
      hash.update(chunk);
      got += chunk.length;
      const pct = Math.floor((got / a.size) * 10) * 10;
      if (pct > told && pct < 100) { told = pct; say(`Downloading ${a.name}: ${pct} % of ${mb(a.size)}`); }
      next(null, chunk);
    },
  });
  say(`Downloading ${a.name} (${mb(a.size)}) ...`);
  await pipeline(Readable.fromWeb(res.body as never), count, createWriteStream(to));
  if (hash.digest('hex') !== sum) throw new Error(`The checksum of ${a.name} does not match the published one; it was thrown away.`);
}

/** Does this build start here, and does it see a graphics card? */
async function works(exe: string, backend: Backend): Promise<string | undefined> {
  const v = await run(exe, ['--version']);
  if (v.code !== 0) return `it does not start (${v.out.trim().slice(0, 200) || `exit code ${v.code}`})`;
  if (backend === 'cpu') return undefined;
  const d = await run(exe, ['--list-devices']);
  return new RegExp(`^\\s*${backend}\\d+:`, 'im').test(d.out) ? undefined : 'it finds no graphics card';
}

export async function installLlama(say: Say, root = TOOL_DIR): Promise<Installed> {
  say('Looking up the current llama.cpp build at github.com/ggml-org/llama.cpp ...');
  let releases: Release[];
  try {
    const res = await fetch(RELEASES, { headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`it answered ${res.status}`);
    releases = await res.json() as Release[];
  } catch (e) {
    throw new Error(`The llama.cpp downloads at github.com cannot be reached (${(e as Error).message}). Check the internet connection.`);
  }
  const smi = await run('nvidia-smi', [], 15_000);
  const builds = pickBuilds(releases, { platform: process.platform, arch: process.arch, cuda: smi.code === 0 ? cudaOf(smi.out) : undefined });
  if (!builds.length) throw new Error(`There is no official llama.cpp build for ${process.platform} / ${process.arch}. Use another model server and enter its address in Settings → Models.`);

  mkdirSync(root, { recursive: true });
  const before = readCurrent(root);
  let why = '';
  for (const b of builds) {
    const name = `${b.tag}-${b.backend}`;
    const have = findLlama(root);
    if (have && have.tag === b.tag && have.backend === b.backend) { say(`llama.cpp ${b.tag} (${b.backend}) is already installed.`); return have; }
    const work = mkdtempSync(join(root, '.install-'));
    try {
      const out = join(work, 'out');
      let home = '';
      for (const [i, a] of b.files.entries()) {
        const archive = join(work, a.name);
        await download(a, archive, say);
        say(`Unpacking ${a.name} ...`);
        const into = i ? join(work, `more${i}`) : out;
        mkdirSync(into);
        await extract(archive, into, SLOW_MS);
        rmSync(archive, { force: true });
        if (!i) {
          const exe = findFile(out, EXE);
          if (!exe) throw new Error(`The download does not contain ${EXE}.`);
          home = dirname(exe);
        } else {
          moveFiles(into, home);
        }
      }
      if (!win) chmodSync(join(home, EXE), 0o755);
      const wrong = await works(join(home, EXE), b.backend);
      if (wrong) { why = `llama.cpp ${name}: ${wrong}`; say(`${why}. Trying the next kind of build.`); continue; }
      const dir = join(root, name);
      rmSync(dir, { recursive: true, force: true });
      renameSync(home, dir);
      const next: Current = { dir: name, tag: b.tag, backend: b.backend, ...(before && before.dir !== name ? { previous: before.dir } : {}) };
      writeFileSync(join(root, 'current.json.tmp'), JSON.stringify(next, null, 2));
      renameSync(join(root, 'current.json.tmp'), join(root, 'current.json'));
      prune(root, next);
      say(`llama.cpp ${b.tag} (${b.backend}) is installed in ${dir}.`);
      return { path: join(dir, EXE), dir, tag: b.tag, backend: b.backend };
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
  throw new Error(`No llama.cpp build works on this machine. ${why}.`);
}

/** Every file below `from`, straight into `to`: the libraries belong next to the program. */
function moveFiles(from: string, to: string) {
  for (const e of readdirSync(from, { withFileTypes: true })) {
    const p = join(from, e.name);
    if (e.isDirectory()) moveFiles(p, to);
    else if (!existsSync(join(to, e.name))) renameSync(p, join(to, e.name));
  }
}

/** Only versions this file installed, and never the one in use or the one before it. */
function prune(root: string, c: Current) {
  for (const e of readdirSync(root, { withFileTypes: true })) {
    if (!e.isDirectory() || !/^b\d+-(cuda|vulkan|cpu)$/.test(e.name) || e.name === c.dir || e.name === c.previous) continue;
    try { rmSync(join(root, e.name), { recursive: true, force: true }); } catch { /* still in use; next time */ }
  }
}
