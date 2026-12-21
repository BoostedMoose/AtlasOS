// The content index: its own SQLite file under the module's data folder, so the main database stays small.
// It only holds what can be rebuilt from the documents; deleting the file loses nothing.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, rmSync, statSync } from 'node:fs';
import { deflateSync, inflateSync } from 'node:zlib';
import { fold, nameWords } from './text.ts';

const VERSION = '1';

export interface Known { id: number; size: number; modified: number; state: string }
export interface Hit { id: number; path: string; name: string; place: string; modified: number; score: number }

export class ContentIndex {
  readonly file: string;
  private db!: DatabaseSync;

  constructor(file: string) {
    this.file = file;
    this.open();
  }

  private open() {
    this.db = new DatabaseSync(this.file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF; PRAGMA busy_timeout = 3000;');
    this.db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    const v = this.db.prepare("SELECT value FROM meta WHERE key = 'version'").get() as { value: string } | undefined;
    if (v && v.value !== VERSION) {
      this.db.close();
      this.wipeFiles();
      this.db = new DatabaseSync(this.file);
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF; PRAGMA busy_timeout = 3000;');
      this.db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS docs (
        id INTEGER PRIMARY KEY, place TEXT NOT NULL, path TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        size INTEGER NOT NULL, modified INTEGER NOT NULL, state TEXT NOT NULL, reason TEXT, chars INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS docs_place ON docs (place, state);
      CREATE TABLE IF NOT EXISTS texts (id INTEGER PRIMARY KEY, z BLOB NOT NULL);
      CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(
        name, body, content = '', contentless_delete = 1, tokenize = 'unicode61 remove_diacritics 0', prefix = '2 3 4'
      );
      INSERT OR REPLACE INTO meta (key, value) VALUES ('version', '${VERSION}');
    `);
  }

  private wipeFiles() {
    for (const suffix of ['', '-wal', '-shm']) rmSync(this.file + suffix, { force: true });
  }

  close() {
    try { this.db.close(); } catch { /* already closed */ }
  }

  /** Throw the whole index away and start empty. */
  reset() {
    this.close();
    this.wipeFiles();
    this.open();
  }

  tx<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  getMeta(key: string): string | undefined {
    return (this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined)?.value;
  }
  setMeta(key: string, value: string) {
    this.db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(key, value);
  }

  places(): string[] {
    return (this.db.prepare('SELECT DISTINCT place FROM docs').all() as { place: string }[]).map((r) => r.place);
  }

  known(place: string): Map<string, Known> {
    const out = new Map<string, Known>();
    for (const r of this.db.prepare('SELECT id, path, size, modified, state FROM docs WHERE place = ?').all(place) as unknown as (Known & { path: string })[]) out.set(r.path, r);
    return out;
  }

  one(path: string): Known | undefined {
    return this.db.prepare('SELECT id, size, modified, state FROM docs WHERE path = ?').get(path) as Known | undefined;
  }

  /** A readable document: its words go into the index. */
  /** `keep`: the text is also stored, deflated, for snippets: right for PDF and Word, which are slow to read again. */
  putText(place: string, path: string, name: string, size: number, modified: number, text: string, keep = false) {
    const id = this.upsert(place, path, name, size, modified, 'ok', null, text.length);
    if (keep) this.db.prepare('INSERT INTO texts (id, z) VALUES (?, ?)').run(id, deflateSync(text));
    this.db.prepare('INSERT INTO fts (rowid, name, body) VALUES (?, ?, ?)').run(id, nameWords(name), fold(text));
  }

  /** A file that gave no text: remembered with its reason, so it is not tried again until it changes. The name stays searchable. */
  putSkipped(place: string, path: string, name: string, size: number, modified: number, reason: string) {
    const id = this.upsert(place, path, name, size, modified, 'skip', reason, 0);
    this.db.prepare('INSERT INTO fts (rowid, name, body) VALUES (?, ?, ?)').run(id, nameWords(name), '');
  }

  private upsert(place: string, path: string, name: string, size: number, modified: number, state: string, reason: string | null, chars: number): number {
    const old = this.db.prepare('SELECT id FROM docs WHERE path = ?').get(path) as { id: number } | undefined;
    if (old) {
      this.db.prepare('DELETE FROM fts WHERE rowid = ?').run(old.id);
      this.db.prepare('DELETE FROM texts WHERE id = ?').run(old.id);
    }
    const row = this.db.prepare(
      `INSERT INTO docs (place, path, name, size, modified, state, reason, chars) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (path) DO UPDATE SET place = excluded.place, name = excluded.name, size = excluded.size, modified = excluded.modified,
         state = excluded.state, reason = excluded.reason, chars = excluded.chars
       RETURNING id`,
    ).get(place, path, name, size, modified, state, reason, chars) as { id: number };
    return row.id;
  }

  removeIds(ids: number[]) {
    this.tx(() => {
      for (const id of ids) {
        this.db.prepare('DELETE FROM fts WHERE rowid = ?').run(id);
        this.db.prepare('DELETE FROM texts WHERE id = ?').run(id);
        this.db.prepare('DELETE FROM docs WHERE id = ?').run(id);
      }
    });
  }

  dropPlace(place: string) {
    const ids = (this.db.prepare('SELECT id FROM docs WHERE place = ?').all(place) as { id: number }[]).map((r) => r.id);
    for (let i = 0; i < ids.length; i += 2000) this.removeIds(ids.slice(i, i + 2000));
    this.db.prepare('DELETE FROM meta WHERE key LIKE ?').run(`%:${place}`);
  }

  counts(place: string): { indexed: number; skipped: number; reasons: Record<string, number> } {
    const rows = this.db.prepare('SELECT state, reason, COUNT(*) AS n FROM docs WHERE place = ? GROUP BY state, reason').all(place) as { state: string; reason: string | null; n: number }[];
    const out = { indexed: 0, skipped: 0, reasons: {} as Record<string, number> };
    for (const r of rows) {
      if (r.state === 'ok') out.indexed += r.n;
      else { out.skipped += r.n; out.reasons[r.reason ?? 'other'] = (out.reasons[r.reason ?? 'other'] ?? 0) + r.n; }
    }
    return out;
  }

  /** Stored text of a document, if it was kept. */
  storedText(id: number): string | undefined {
    const r = this.db.prepare('SELECT z FROM texts WHERE id = ?').get(id) as { z: Uint8Array } | undefined;
    return r ? inflateSync(r.z).toString('utf8') : undefined;
  }

  /** Ranked matches: file-name hits weigh six times a hit in the text. */
  search(match: string, places: string[], limit: number): Hit[] {
    if (!places.length) return [];
    const marks = places.map(() => '?').join(',');
    return this.db.prepare(
      `SELECT d.id, d.path, d.name, d.place, d.modified, -bm25(fts, 6.0, 1.0) AS score
       FROM fts JOIN docs d ON d.id = fts.rowid
       WHERE fts MATCH ? AND d.place IN (${marks})
       ORDER BY bm25(fts, 6.0, 1.0) LIMIT ?`,
    ).all(match, ...places, limit) as unknown as Hit[];
  }

  bytes(): number {
    let n = 0;
    for (const suffix of ['', '-wal']) if (existsSync(this.file + suffix)) n += statSync(this.file + suffix).size;
    return n;
  }

  checkpoint() {
    try { this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* busy readers: next time */ }
  }
}
