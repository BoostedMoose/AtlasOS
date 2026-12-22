// Uploaded files on disk, under random ids: <id>.bin with the content, <id>.txt with the text taken from it.
import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, readFileSync } from 'node:fs';
import { readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Attachment, Json } from '@atlas/protocol';
import { ActionError } from '../../kernel/actions.ts';
import type { Caller } from '../../kernel/actions.ts';
import type { Db } from '../../kernel/db.ts';
import type { Attachments } from '../../kernel/services.ts';
import { imageType, look } from './read.ts';
import { render } from './render.ts';

export const MAX_BYTES = 25 * 1024 * 1024;
export const GIVE_UP_BYTES = 20 * MAX_BYTES;
export const MAX_FILES = 20;
/** an upload that was never sent is removed after this long */
export const UNSENT_MS = 24 * 3_600_000;

export class TooLarge extends ActionError {
  constructor() { super(`The file is larger than ${MAX_BYTES / 1024 / 1024} MB.`); }
}

const ID = /^at-[0-9a-f]{32}$/;

/** A file name for showing: no folders, no control characters or quotes. */
export function cleanName(name: string): string {
  const last = name.split(/[\\/]/).pop() ?? '';
  return last.replace(/[\x00-\x1f\x7f"<>\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 200) || 'file';
}

export class AttachmentStore implements Attachments {
  private db: Db;
  private dir: string;
  /** pictures being stored, by content hash: the same one arriving twice at once is stored once */
  private adding = new Map<string, Promise<Attachment>>();

  constructor(db: Db, dir: string) {
    this.db = db;
    this.dir = dir;
    db.migrate('attachments', [
      'CREATE TABLE attachments (id TEXT PRIMARY KEY, created INTEGER NOT NULL, json TEXT NOT NULL)',
      'CREATE TABLE attachment_uses (id TEXT NOT NULL, place TEXT NOT NULL, PRIMARY KEY (id, place))',
      // pictures tools showed an agent are kept once per content
      'ALTER TABLE attachments ADD COLUMN hash TEXT; CREATE INDEX attachments_hash ON attachments (hash)',
    ]);
  }

  private path(id: string, ext: 'bin' | 'txt' | 'part') {
    if (!ID.test(id)) throw new ActionError('There is no such attachment.');
    return join(this.dir, `${id}.${ext}`);
  }

  get(id: string): Attachment | undefined {
    if (!ID.test(id)) return undefined;
    const r = this.db.get<{ json: string }>('SELECT json FROM attachments WHERE id = ?', id);
    return r && (JSON.parse(r.json) as Attachment);
  }

  file(id: string) { return this.path(id, 'bin'); }

  /** Take in a file from a stream, never more than the limit, without holding it in memory. */
  async add(name: string, from: Readable): Promise<Attachment> {
    const id = `at-${randomBytes(16).toString('hex')}`;
    const part = this.path(id, 'part');
    let size = 0;
    try {
      await pipeline(from, new Transform({
        transform(chunk: Buffer, _enc, next) {
          size += chunk.length;
          // the rest of a file that is too large is read but not kept: cut off in the middle, a browser would
          // report a network error instead of the reason
          if (size > GIVE_UP_BYTES) next(new TooLarge());
          else if (size > MAX_BYTES) next();
          else next(null, chunk);
        },
        flush(done) { done(size > MAX_BYTES ? new TooLarge() : null); },
      }), createWriteStream(part, { flags: 'wx', mode: 0o600 }));
      if (!size) throw new ActionError('The file is empty.');
      const { text, ...seen } = await look(part);
      const a: Attachment = { id, name: cleanName(name), size, ...seen };
      if (text !== undefined) await writeFile(this.path(id, 'txt'), text, { mode: 0o600 });
      await rename(part, this.path(id, 'bin'));
      this.db.run('INSERT INTO attachments (id, created, json) VALUES (?, ?, ?)', id, Date.now(), JSON.stringify(a));
      return a;
    } catch (e) {
      await rm(part, { force: true });
      await rm(this.path(id, 'txt'), { force: true });
      throw e;
    }
  }

  take(ids: Json | undefined, caller: Caller): Attachment[] {
    if (ids === undefined || ids === null || (Array.isArray(ids) && !ids.length)) return [];
    const atlas = caller.kind === 'core' || caller.via === 'core';
    if (caller.kind !== 'owner' && !atlas) throw new ActionError('Only the owner can attach files to a message.');
    if (!Array.isArray(ids)) throw new ActionError('"attachments" must be a list of ids.');
    if (ids.length > MAX_FILES) throw new ActionError(`A message can carry up to ${MAX_FILES} files.`);
    const given = atlas ? this.at('core') : [];
    return [...new Set(ids.map(String))].map((id) => {
      const a = atlas ? given.find((x) => x.id === id) ?? given.find((x) => x.name === id) ?? given.find((x) => x.name.toLowerCase() === id.trim().toLowerCase()) : this.get(id);
      if (atlas && !a) {
        throw new ActionError(`The owner attached no file "${id.slice(0, 120)}" in this conversation. ${given.length ? `Attached: ${[...new Set(given.map((x) => x.name))].slice(0, 10).join(', ')}.` : 'There are no attached files.'}`);
      }
      if (!a || !existsSync(this.file(a.id))) throw new ActionError('An attached file is no longer there. Attach it again.');
      return a;
    });
  }

  /** A picture a tool showed an agent (a session watched again reads the same ones again): one file per content. */
  async picture(data: Buffer, name: string, place: string): Promise<Attachment | undefined> {
    if (!data.length || data.length > MAX_BYTES || !imageType(data.subarray(0, 16))) return undefined;
    const hash = createHash('sha256').update(data).digest('hex');
    let a = this.byHash(hash);
    if (!a) {
      const pending = this.adding.get(hash) ?? this.add(name, Readable.from([data])).then((x) => {
        this.db.run('UPDATE attachments SET hash = ? WHERE id = ?', hash, x.id);
        return x;
      }).finally(() => this.adding.delete(hash));
      this.adding.set(hash, pending);
      a = await pending;
    }
    this.use([a], place);
    return a;
  }

  private byHash(hash: string): Attachment | undefined {
    const r = this.db.get<{ json: string; id: string }>('SELECT id, json FROM attachments WHERE hash = ?', hash);
    return r && existsSync(this.file(r.id)) ? (JSON.parse(r.json) as Attachment) : undefined;
  }

  use(list: Attachment[], place: string) {
    for (const a of list) this.db.run('INSERT OR IGNORE INTO attachment_uses (id, place) VALUES (?, ?)', a.id, place);
  }

  /** what is used at a place, newest first */
  private at(place: string): Attachment[] {
    return this.db.all<{ json: string }>('SELECT a.json FROM attachments a JOIN attachment_uses u ON u.id = a.id WHERE u.place = ? ORDER BY a.created DESC, a.rowid DESC', place)
      .map((r) => JSON.parse(r.json) as Attachment);
  }

  keepOnly(place: string, ids: string[]) {
    const keep = new Set(ids);
    for (const { id } of this.at(place)) {
      if (keep.has(id)) continue;
      this.db.run('DELETE FROM attachment_uses WHERE place = ? AND id = ?', place, id);
      if (!this.db.get('SELECT id FROM attachment_uses WHERE id = ?', id)) void this.remove(id);
    }
  }

  release(place: string) {
    const ids = this.db.all<{ id: string }>('SELECT id FROM attachment_uses WHERE place = ?', place).map((r) => r.id);
    this.db.run('DELETE FROM attachment_uses WHERE place = ?', place);
    for (const id of ids) if (!this.db.get('SELECT id FROM attachment_uses WHERE id = ?', id)) void this.remove(id);
  }

  private async remove(id: string) {
    this.db.run('DELETE FROM attachments WHERE id = ?', id);
    for (const ext of ['bin', 'txt'] as const) await rm(this.path(id, ext), { force: true }).catch(() => {});
  }

  /** Remove uploads that were never sent, and files left over from uploads that broke off. */
  async sweep(now = Date.now()) {
    const old = this.db.all<{ id: string }>('SELECT id FROM attachments WHERE created < ? AND id NOT IN (SELECT id FROM attachment_uses)', now - UNSENT_MS);
    for (const { id } of old) await this.remove(id);
    return old.length;
  }

  /** At the start no upload is running: files without a record are leftovers. */
  async tidy() {
    for (const f of await readdir(this.dir).catch(() => [])) {
      const id = f.replace(/\.(bin|txt|part)$/, '');
      if (ID.test(id) && (f.endsWith('.part') || !this.get(id))) await rm(join(this.dir, f), { force: true }).catch(() => {});
    }
  }

  // from the file's own record: a note about an earlier model does not stay
  render: Attachments['render'] = (list, opts) => render(list.map((a) => this.get(a.id) ?? a), opts, {
    text: (id) => { try { return readFileSync(this.path(id, 'txt'), 'utf8'); } catch { return undefined; } },
    image: (a) => (existsSync(this.file(a.id)) ? { name: a.name, mime: a.mime, size: a.size, path: this.file(a.id) } : undefined),
  });
}
