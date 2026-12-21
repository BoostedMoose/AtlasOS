// Finding and installing kiwix-serve (kiwix-tools). The official builds live in a plain directory listing at
// download.kiwix.org; the newest file for this platform is picked from that listing, never from a fixed name.
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { ROOT } from '../../kernel/config.ts';

export const LISTING = 'https://download.kiwix.org/release/kiwix-tools/';
export const TOOL_DIR = join(ROOT, '.tools', 'kiwix');
const win = process.platform === 'win32';
export const EXE = win ? 'kiwix-serve.exe' : 'kiwix-serve';

function isFile(p: string) {
  try { return statSync(p).isFile(); } catch { return false; }
}

/** A path, or a bare name looked up on PATH (with the Windows extensions). */
export function resolveCommand(cmd: string): string | undefined {
  if (!cmd) return undefined;
  if (isAbsolute(cmd) || cmd.includes('/') || cmd.includes('\\')) return isFile(cmd) ? cmd : undefined;
  const exts = win ? ['', ...(process.env.PATHEXT ?? '.EXE').split(';').map((e) => e.toLowerCase())] : [''];
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = join(dir, cmd + ext);
      if (isFile(p)) return p;
    }
  }
  return undefined;
}

/** The configured command first, then the copy AtlasOS installed itself. */
export function findKiwixServe(configured: string): string | undefined {
  const own = join(TOOL_DIR, EXE);
  return resolveCommand(configured) ?? (isFile(own) ? own : undefined);
}

// ── choosing the download ──

const version = (name: string) => (/(\d+(?:\.\d+)*(?:-\d+)?)\.(?:zip|tar\.gz)$/.exec(name)?.[1] ?? '0').split(/[.-]/).map(Number);

export function compareVersions(a: number[], b: number[]) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** File names found in an Apache-style directory listing. */
export function listingFiles(html: string): string[] {
  return [...html.matchAll(/href="([^"/?]+)"/g)].map((m) => decodeURIComponent(m[1]));
}

/** The newest official build for this platform and CPU, or undefined if the listing has none. */
export function pickBuild(files: string[], platform = process.platform, arch = process.arch): string | undefined {
  let patterns: RegExp[];
  if (platform === 'win32') {
    patterns = [/^kiwix-tools_win-x86_64-[\d.-]+\.zip$/];
  } else if (platform === 'linux') {
    const cpu = ({ x64: 'x86_64', arm64: 'aarch64', arm: 'armv8', ia32: 'i586' } as Record<string, string>)[arch];
    if (!cpu) return undefined;
    patterns = [new RegExp(`^kiwix-tools_linux-${cpu}-[\\d.-]+\\.tar\\.gz$`), new RegExp(`^kiwix-tools_linux-${cpu}-musl-[\\d.-]+\\.tar\\.gz$`)];
  } else {
    return undefined;
  }
  for (const re of patterns) {
    const hits = files.filter((f) => re.test(f)).sort((a, b) => compareVersions(version(b), version(a)));
    if (hits.length) return hits[0];
  }
  return undefined;
}

// ── install ──

function run(cmd: string, args: string[], timeout = 120_000): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? ((err as { code?: number }).code ?? 1) : 0;
      resolve({ code: typeof code === 'number' ? code : 1, out: String(stdout) + String(stderr) });
    });
  });
}

async function extract(archive: string, into: string) {
  if (win) {
    const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
    const r = await run(tar, ['-xf', archive, '-C', into]);
    if (r.code === 0) return;
    const ps = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Expand-Archive -LiteralPath '${archive.replace(/'/g, "''")}' -DestinationPath '${into.replace(/'/g, "''")}' -Force`]);
    if (ps.code !== 0) throw new Error(`The download could not be unpacked (${(r.out || ps.out).trim().slice(0, 200)}).`);
  } else {
    const r = await run('tar', ['-xzf', archive, '-C', into]);
    if (r.code !== 0) throw new Error(`The download could not be unpacked; is "tar" installed? (${r.out.trim().slice(0, 200)})`);
  }
}

function findFile(dir: string, name: string): string | undefined {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isFile() && e.name === name) return p;
    if (e.isDirectory()) {
      const hit = findFile(p, name);
      if (hit) return hit;
    }
  }
  return undefined;
}

async function getText(url: string) {
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}.`);
  return res.text();
}

export async function installKiwixServe(say: (text: string) => void): Promise<{ path: string; version: string; file: string }> {
  say(`Looking up the current kiwix-tools build for ${process.platform} / ${process.arch} at download.kiwix.org ...`);
  let listing: string;
  try {
    listing = await getText(LISTING);
  } catch (e) {
    throw new Error(`download.kiwix.org cannot be reached (${(e as Error).message}). Check the internet connection, or install kiwix-tools yourself and put its path in Settings → Knowledge.`);
  }
  const file = pickBuild(listingFiles(listing));
  if (!file) throw new Error(`The official kiwix-tools list has no build for ${process.platform} / ${process.arch}. Install kiwix-tools yourself and put the path of kiwix-serve in Settings → Knowledge.`);

  mkdirSync(TOOL_DIR, { recursive: true });
  const work = mkdtempSync(join(TOOL_DIR, '.install-'));
  try {
    const archive = join(work, file);
    say(`Downloading ${file} ...`);
    const res = await fetch(LISTING + file, { redirect: 'follow', signal: AbortSignal.timeout(10 * 60_000) });
    if (!res.ok) throw new Error(`The download failed (${res.status}).`);
    const data = Buffer.from(await res.arrayBuffer());
    writeFileSync(archive, data);
    say(`Downloaded ${(data.length / 1048576).toFixed(1)} MB.`);

    try {
      const sum = (await getText(`${LISTING}${file}.md5`)).trim().split(/\s+/)[0]?.toLowerCase();
      if (!sum || !/^[0-9a-f]{32}$/.test(sum)) throw new Error('unreadable checksum file');
      const mine = createHash('md5').update(data).digest('hex');
      if (mine !== sum) throw new Error('The checksum of the download does not match the one published by Kiwix; it was thrown away.');
      say('Checksum (MD5, as published by Kiwix) matches.');
    } catch (e) {
      if ((e as Error).message.startsWith('The checksum')) throw e;
      throw new Error(`The checksum of the download could not be checked (${(e as Error).message}); nothing was installed.`);
    }

    say('Unpacking ...');
    const out = join(work, 'out');
    mkdirSync(out);
    await extract(archive, out);
    const exe = findFile(out, EXE);
    if (!exe) throw new Error(`The download does not contain ${EXE}.`);
    const from = join(exe, '..');
    for (const e of readdirSync(from, { withFileTypes: true })) {
      if (!e.isFile()) continue;
      const source = join(from, e.name);
      const target = join(TOOL_DIR, e.name);
      // a file that is already the same stays (a running kiwix-serve may be holding it)
      if (isFile(target) && statSync(target).size === statSync(source).size && readFileSync(target).equals(readFileSync(source))) continue;
      try {
        copyFileSync(source, target);
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
          throw new Error(`${e.name} in ${TOOL_DIR} is in use, probably by a running kiwix-serve. Switch the archives off in Settings → Knowledge (or stop that kiwix-serve) and press Install again.`);
        }
        throw err;
      }
    }
    const installed = join(TOOL_DIR, EXE);
    if (!win) chmodSync(installed, 0o755);
    const v = await run(installed, ['--version']);
    if (v.code !== 0) throw new Error(`kiwix-serve was installed but does not start (${v.out.trim().slice(0, 200)}).`);
    const ver = /kiwix-tools\s+([\d.]+)/i.exec(v.out)?.[1] ?? v.out.trim().split('\n')[0];
    say(`kiwix-serve ${ver} is installed in ${TOOL_DIR}.`);
    return { path: installed, version: ver, file };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

