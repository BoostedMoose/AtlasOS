// Programs AtlasOS brings along itself (.tools/): running them once, unpacking a download, finding a file in it.
import { execFile } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const win = process.platform === 'win32';

export function isFile(p: string) {
  try { return statSync(p).isFile(); } catch { return false; }
}

export function run(cmd: string, args: string[], timeout = 120_000): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? ((err as { code?: number }).code ?? 1) : 0;
      resolve({ code: typeof code === 'number' ? code : 1, out: String(stdout) + String(stderr) });
    });
  });
}

/** A .zip (Windows) or .tar.gz into an existing folder. */
export async function extract(archive: string, into: string, timeout = 120_000) {
  if (win) {
    const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
    const r = await run(tar, ['-xf', archive, '-C', into], timeout);
    if (r.code === 0) return;
    const ps = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Expand-Archive -LiteralPath '${archive.replace(/'/g, "''")}' -DestinationPath '${into.replace(/'/g, "''")}' -Force`], timeout);
    if (ps.code !== 0) throw new Error(`The download could not be unpacked (${(r.out || ps.out).trim().slice(0, 200)}).`);
  } else {
    const r = await run('tar', ['-xzf', archive, '-C', into], timeout);
    if (r.code !== 0) throw new Error(`The download could not be unpacked; is "tar" installed? (${r.out.trim().slice(0, 200)})`);
  }
}

export function findFile(dir: string, name: string): string | undefined {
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
