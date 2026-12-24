// A backup is a folder data/backup-YYYY-MM-DD with the database, the settings and the owner's rules. Not in it: sign-in
// data and keys (data/access, data/connections); they stay in the one place they are in.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';

export const DAILY = 7;
export const WEEKLY = 4;
/** in every backup made here; folders without it were made by someone else and are left alone */
const MARK = 'backup.json';
const NAME = /^backup-(\d{4}-\d{2}-\d{2})$/;

export interface Backup { name: string; day: string; at: number; files: string[] }

/** the day in this computer's own time */
export function dayOf(time = Date.now()): string {
  const d = new Date(time);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The backups made here, the newest first. */
export function backups(data: string): Backup[] {
  if (!existsSync(data)) return [];
  const list: Backup[] = [];
  for (const name of readdirSync(data)) {
    const day = NAME.exec(name)?.[1];
    if (!day) continue;
    try { list.push({ name, day, ...(JSON.parse(readFileSync(join(data, name, MARK), 'utf8')) as { at: number; files: string[] }) }); } catch { /* not one of ours */ }
  }
  return list.sort((a, b) => b.day.localeCompare(a.day));
}

/** Monday of the week a day lies in, as a number of days */
const weekOf = (day: string) => { const n = Date.parse(`${day}T00:00:00Z`) / 86_400_000; return n - ((n + 3) % 7); };

/** Which days can go: kept are the newest 7, and from before those the newest of each of the last 4 weeks that have one. */
export function expired(days: string[], daily = DAILY, weekly = WEEKLY): string[] {
  const newest = [...new Set(days)].sort().reverse();
  const weeks = new Map<number, string>();
  for (const d of newest.slice(daily)) if (!weeks.has(weekOf(d))) weeks.set(weekOf(d), d);
  const kept = new Set([...newest.slice(0, daily), ...[...weeks.values()].slice(0, weekly)]);
  return newest.filter((d) => !kept.has(d));
}

const copyDb = (from: string, to: string) => new Promise<void>((done, fail) => {
  const w = new Worker(new URL('./worker.ts', import.meta.url), { workerData: { from, to } });
  w.on('error', fail);
  w.on('exit', (code) => (code ? fail(new Error(`the copy ended with code ${code}`)) : done()));
});

/** Make the backup of today; one from earlier today is replaced once the new one is whole. */
export async function makeBackup(data: string, files: { name: string; from: string }[], now = Date.now()): Promise<Backup> {
  const day = dayOf(now);
  const name = `backup-${day}`;
  const target = join(data, name);
  if (existsSync(target) && !existsSync(join(target, MARK))) throw new Error(`data/${name} exists and was not made by AtlasOS; it is left alone. Rename it to have a backup made today.`);
  const part = join(data, `part-${name}`);
  rmSync(part, { recursive: true, force: true });
  mkdirSync(part, { recursive: true });
  try {
    await copyDb(join(data, 'atlas.db'), join(part, 'atlas.db'));
    const have = ['atlas.db'];
    for (const f of files) if (existsSync(f.from)) { copyFileSync(f.from, join(part, f.name)); have.push(f.name); }
    writeFileSync(join(part, MARK), JSON.stringify({ at: now, files: have }));
    rmSync(target, { recursive: true, force: true, maxRetries: 3 });
    renameSync(part, target);
    return { name, day, at: now, files: have };
  } catch (e) {
    rmSync(part, { recursive: true, force: true });
    throw e;
  }
}

/** Remove what is past its time; returns the names. */
export function tidy(data: string): string[] {
  const gone = expired(backups(data).map((b) => b.day)).map((d) => `backup-${d}`);
  for (const n of gone) rmSync(join(data, n), { recursive: true, force: true, maxRetries: 3 });
  return gone;
}
