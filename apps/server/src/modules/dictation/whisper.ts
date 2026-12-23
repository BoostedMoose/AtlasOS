// whisper.cpp, the program that turns speech into text, and its model. AtlasOS brings its own copy (.tools/whisper):
// one official build and one model, both fixed here with their checksums. It runs on the processor, because the local
// model fills the graphics card, and only while something is being transcribed.
import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { ROOT } from '../../kernel/config.ts';
import { extract, findFile, isFile, run } from '../../kernel/unpack.ts';
import { download } from '../local/runtime.ts';
import type { Asset } from '../local/runtime.ts';

export const TOOL_DIR = join(ROOT, '.tools', 'whisper');
const win = process.platform === 'win32';
export const EXE = win ? 'whisper-cli.exe' : 'whisper-cli';
const VERSION = 'b5907';

const build = (name: string, size: number, sha: string): Asset => ({ name, size, digest: `sha256:${sha}`, browser_download_url: `https://github.com/ggml-org/whisper.cpp/releases/download/${VERSION}/${name}` });
const BUILDS: Record<string, Asset> = {
  'win32-x64': build('whisper-bin-x64.zip', 9168428, 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b'),
  'win32-arm64': build('whisper-bin-win-cpu-arm64.zip', 4379517, '4e522946827dcbc517d3cd7ee8d6cfe760e8143076924ac8513622694aa3ccfd'),
  'linux-x64': build('whisper-bin-ubuntu-x64.tar.gz', 10413708, 'a6199027fe5b4239c84171d2bca4c0ff44ec86a515494d5a39b237b212d429bd'),
  'linux-arm64': build('whisper-bin-ubuntu-arm64.tar.gz', 4623550, 'da2e86ac058e1db0281167355428665b82c0d92e4506d186a3894bec55ceefef'),
};
/** Many languages. On an i7-14700K it takes about 2.5 s for a short recording; large-v3-turbo took 10 s for the same text. */
const MODEL: Asset = {
  name: 'ggml-small-q5_1.bin', size: 190085487, digest: 'sha256:ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb',
  browser_download_url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin',
};

export const buildFor = (platform: string = process.platform, arch: string = process.arch): Asset | undefined => BUILDS[`${platform}-${arch}`];
export const downloadMb = () => Math.round((MODEL.size + (buildFor()?.size ?? 0)) / 1048576);

export interface Whisper { exe: string; model: string }

export function findWhisper(root = TOOL_DIR): Whisper | undefined {
  const w = { exe: join(root, VERSION, EXE), model: join(root, MODEL.name) };
  return isFile(w.exe) && isFile(w.model) ? w : undefined;
}

/** Fetches what is missing. The files get their place only once they are complete and checked. */
export async function installWhisper(say: (text: string) => void, root = TOOL_DIR): Promise<Whisper> {
  const asset = buildFor();
  if (!asset) throw new Error(`There is no official whisper.cpp build for ${process.platform} / ${process.arch}.`);
  mkdirSync(root, { recursive: true });
  const work = mkdtempSync(join(root, '.install-'));
  try {
    const home = join(root, VERSION);
    if (!isFile(join(home, EXE))) {
      const archive = join(work, asset.name);
      await download(asset, archive, say);
      say(`Unpacking ${asset.name} ...`);
      const out = join(work, 'out');
      mkdirSync(out);
      await extract(archive, out);
      const exe = findFile(out, EXE);
      if (!exe) throw new Error(`The download does not contain ${EXE}.`);
      if (!win) chmodSync(exe, 0o755);
      const r = await run(exe, ['--help']);
      if (r.code !== 0) throw new Error(`whisper.cpp does not start here (${r.out.trim().slice(0, 200) || `exit code ${r.code}`}).`);
      rmSync(home, { recursive: true, force: true });
      renameSync(dirname(exe), home);
    }
    if (!isFile(join(root, MODEL.name))) {
      const file = join(work, MODEL.name);
      await download(MODEL, file, say);
      renameSync(file, join(root, MODEL.name));
    }
    return { exe: join(home, EXE), model: join(root, MODEL.name) };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** One line of text from what whisper-cli prints: a line for each segment. */
export const plainText = (out: string) => out.replace(/\s+/g, ' ').trim();

/** names it would otherwise write as it hears them ("Atlas aus") */
const WORDS = 'AtlasOS, Atlas, Claude, Codex, ComfyUI.';

export const argsFor = (w: Whisper, wav: string, threads: number) =>
  ['-m', w.model, '-f', wav, '-l', 'auto', '-t', String(threads), '--prompt', WORDS, '--no-timestamps', '--no-prints', '--suppress-nst'];

export function transcribe(w: Whisper, wav: string, signal: AbortSignal): Promise<string> {
  const threads = Math.min(16, Math.max(2, Math.floor(availableParallelism() * 0.6)));
  return new Promise((resolve, reject) => {
    execFile(w.exe, argsFor(w, wav, threads), { windowsHide: true, signal, timeout: 5 * 60_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve(plainText(stdout));
      if (signal.aborted) return reject(err);
      reject(new Error(err.killed ? 'it took longer than five minutes' : stderr.trim().split('\n').at(-1)?.slice(0, 200) || err.message.slice(0, 200)));
    });
  });
}
