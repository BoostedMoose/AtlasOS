// The keys of connected services, kept in one file in the module's data folder. A key is shown once, when it is
// made; only its SHA-256 is stored, so whoever reads the file holds no key. (A key is 32 random bytes, which
// nobody can guess from the hash, so a slow password hash would add nothing.)
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ServiceLevel } from '@atlas/protocol';
import { newId } from '../../kernel/store.ts';

const PREFIX = 'atlas-';
const KEY_RE = /^atlas-[A-Za-z0-9_-]{43}$/;
/** last use is written to disk at most this often per key */
const SEEN_WRITE_MS = 5 * 60_000;

/** What the owner decides about a key. */
export interface KeySettings {
  name: string;
  level: ServiceLevel;
  /** single actions beyond the level */
  actions: string[];
  /** project ids; empty: all */
  projects: string[];
  /** the plain local model, without Atlas and its rules; off unless the owner allows it for this key */
  local: boolean;
  /** models that count against a subscription; off unless the owner allows them for this key */
  claude: boolean;
  codex: boolean;
  /** requests per minute */
  perMinute: number;
  /** ms; absent: until revoked */
  expiresAt?: number;
}

export interface KeyRecord extends KeySettings {
  id: string;
  hash: string;
  /** last characters of the key, so the owner can tell which one a service has */
  ends: string;
  createdAt: number;
  lastUsed?: number;
  lastIp?: string;
}

export const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

export class KeyStore {
  readonly file: string;
  private keys: KeyRecord[] = [];
  private written = new Map<string, number>();
  private timer: NodeJS.Timeout | undefined;
  private now: () => number;
  /** set when the file existed but could not be read */
  problem: string | null = null;

  constructor(dir: string, now: () => number = Date.now) {
    this.file = join(dir, 'keys.json');
    this.now = now;
    if (!existsSync(this.file)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as { keys?: KeyRecord[] };
      this.keys = (parsed.keys ?? []).filter((k) => /^[0-9a-f]{64}$/.test(k.hash))
        // keys from before this permission existed do not have it
        .map((k) => ({ ...k, local: k.local === true }));
    } catch (e) {
      const keep = `${this.file}.broken-${this.now()}`;
      try { renameSync(this.file, keep); } catch { /* left in place; it is overwritten on the next save */ }
      this.problem = `The file with the service keys could not be read (${(e as Error).message}). It was set aside as ${keep}; no service has access until you make new keys.`;
    }
  }

  private save() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, keys: this.keys }, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
    try { chmodSync(this.file, 0o600); } catch { /* no POSIX permissions on this file system */ }
  }

  /** write pending last-used times (on server stop) */
  flush() {
    if (this.timer) this.save();
  }

  list(): KeyRecord[] {
    return this.keys;
  }

  get(id: string): KeyRecord | undefined {
    return this.keys.find((k) => k.id === id);
  }

  expired(k: KeyRecord): boolean {
    return k.expiresAt !== undefined && k.expiresAt <= this.now();
  }

  /** The key itself is returned here and nowhere else. */
  create(settings: KeySettings): { key: string; record: KeyRecord } {
    const key = PREFIX + randomBytes(32).toString('base64url');
    const record: KeyRecord = { ...settings, id: newId('svc'), hash: hashKey(key), ends: key.slice(-4), createdAt: this.now() };
    this.keys.push(record);
    this.save();
    return { key, record };
  }

  update(id: string, settings: KeySettings): KeyRecord | undefined {
    const at = this.keys.findIndex((k) => k.id === id);
    if (at < 0) return undefined;
    const { hash, ends, createdAt, lastUsed, lastIp } = this.keys[at];
    this.keys[at] = { ...settings, id, hash, ends, createdAt, lastUsed, lastIp };
    this.save();
    return this.keys[at];
  }

  revoke(id: string): KeyRecord | undefined {
    const k = this.get(id);
    if (!k) return undefined;
    this.keys = this.keys.filter((x) => x !== k);
    this.save();
    return k;
  }

  /** The key's record, or null. Every stored key is compared, each in constant time. An expired key is found, too. */
  find(given: string | undefined): KeyRecord | null {
    if (!given || !KEY_RE.test(given)) return null;
    const hash = Buffer.from(hashKey(given), 'hex');
    let hit: KeyRecord | null = null;
    for (const k of this.keys) if (timingSafeEqual(hash, Buffer.from(k.hash, 'hex'))) hit = k;
    return hit;
  }

  /** Remember the use; written to disk only now and then. */
  touch(k: KeyRecord, ip: string) {
    const now = this.now();
    k.lastUsed = now;
    k.lastIp = ip.slice(0, 64);
    if (now - (this.written.get(k.id) ?? 0) < SEEN_WRITE_MS) return;
    this.written.set(k.id, now);
    this.timer ??= setTimeout(() => this.save(), 2000);
    this.timer.unref?.();
  }
}
