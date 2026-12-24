// SQLite index. Holds nothing that is not on disk elsewhere or cheap to lose: deleting data/ loses no content.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR } from './config.ts';

export type Row = Record<string, unknown>;

/** SQLite says that the file is damaged (SQLITE_CORRUPT) or no database at all (SQLITE_NOTADB). */
export const damaged = (e: unknown) => [11, 26].includes(Number((e as { errcode?: number })?.errcode) & 0xff);

export class Db {
  raw: DatabaseSync;

  constructor(file = join(DATA_DIR, 'atlas.db')) {
    mkdirSync(DATA_DIR, { recursive: true });
    this.raw = new DatabaseSync(file);
    this.raw.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 3000;');
    this.raw.exec('CREATE TABLE IF NOT EXISTS _migrations (module TEXT NOT NULL, step INTEGER NOT NULL, PRIMARY KEY (module, step))');
  }

  /** Each module owns its tables. Steps run once, in order; append new steps, never edit old ones. */
  migrate(module: string, steps: string[]) {
    const done = new Set(this.all<{ step: number }>('SELECT step FROM _migrations WHERE module = ?', module).map((r) => r.step));
    steps.forEach((sql, step) => {
      if (done.has(step)) return;
      // the step and its mark together: a crash in between would run it a second time, on tables that exist
      this.tx(() => {
        this.raw.exec(sql);
        this.run('INSERT INTO _migrations (module, step) VALUES (?, ?)', module, step);
      });
    });
  }

  run(sql: string, ...params: unknown[]) {
    return this.raw.prepare(sql).run(...(params as never[]));
  }
  all<T = Row>(sql: string, ...params: unknown[]): T[] {
    return this.raw.prepare(sql).all(...(params as never[])) as T[];
  }
  get<T = Row>(sql: string, ...params: unknown[]): T | undefined {
    return this.raw.prepare(sql).get(...(params as never[])) as T | undefined;
  }
  /** Bytes in the file that hold nothing any more. */
  spare(): number {
    const of = (name: string) => Number(Object.values(this.get(`PRAGMA ${name}`) ?? {})[0] ?? 0);
    return of('freelist_count') * of('page_size');
  }

  /** Give space back to the disk once it is worth rewriting the file. Returns the bytes given back. */
  compact(worth = 2 * 1024 * 1024): number {
    const spare = this.spare();
    if (spare < worth) return 0;
    this.raw.exec('VACUUM; PRAGMA wal_checkpoint(TRUNCATE)');
    return spare - this.spare();
  }

  /** Run many writes in one transaction. */
  tx<T>(fn: () => T): T {
    this.raw.exec('BEGIN');
    try {
      const out = fn();
      this.raw.exec('COMMIT');
      return out;
    } catch (e) {
      this.raw.exec('ROLLBACK');
      throw e;
    }
  }
}
