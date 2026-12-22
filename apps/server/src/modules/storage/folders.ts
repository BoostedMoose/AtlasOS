// Sizes of folders, without following links, and the folders broken-off test runs left in the temporary folder.
import { readdirSync } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';

/** Everything below a folder; 0 when it does not exist. */
export async function folderSize(dir: string): Promise<{ bytes: number; count: number }> {
  let bytes = 0;
  let count = 0;
  const open = [dir];
  while (open.length) {
    const at = open.pop()!;
    const entries = await readdir(at, { withFileTypes: true }).catch(() => []);
    for (const e of entries) if (e.isDirectory()) open.push(join(at, e.name));
    const files = entries.filter((e) => e.isFile());
    for (let i = 0; i < files.length; i += 64) {
      const sizes = await Promise.all(files.slice(i, i + 64).map((f) => lstat(join(at, f.name)).then((s) => s.size, () => 0)));
      for (const s of sizes) bytes += s;
    }
    count += files.length;
  }
  return { bytes, count };
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };

/** Folders made by src/testing/temp.ts whose process has ended. */
export function testLeftovers(temp: string): string[] {
  let names: string[] = [];
  try { names = readdirSync(temp); } catch { /* no temporary folder */ }
  return names.filter((n) => { const pid = /^atlas-test-(\d+)-[A-Za-z0-9_-]{6}$/.exec(n)?.[1]; return !!pid && !alive(Number(pid)); }).map((n) => join(temp, n));
}
