// Temporary folders for tests. Everything a test process makes lies in one folder of its own, which goes when the
// process ends. What a killed run leaves behind is removed by the next one. Tests use tempDir() instead of mkdtemp.
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** atlas-test-<pid>-<random> */
export const TEST_DIR = /^atlas-test-(\d+)-[A-Za-z0-9_-]{6}$/;

let root: string | undefined;

/** Windows does not delete an open file: remember the databases the tests open, to close them at the end. */
const open = new Set<DatabaseSync>();
const { exec } = DatabaseSync.prototype;
DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string) { open.add(this); return exec.call(this, sql); };

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
const wipe = (dir: string) => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* the next run tries again */ } };

function begin(): string {
  for (const n of readdirSync(tmpdir())) {
    const pid = TEST_DIR.exec(n)?.[1];
    if (pid && !alive(Number(pid))) wipe(join(tmpdir(), n));
  }
  const dir = mkdtempSync(join(tmpdir(), `atlas-test-${process.pid}-`));
  process.on('exit', () => {
    for (const db of open) { try { db.close(); } catch { /* closed by the test */ } }
    wipe(dir);
  });
  return dir;
}

/** A new empty folder; `prefix` begins its name. */
export function tempDir(prefix = 'dir-'): string {
  root ??= begin();
  mkdirSync(root, { recursive: true });
  return mkdtempSync(join(root, prefix));
}
