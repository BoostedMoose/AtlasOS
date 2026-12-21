// The password and the signed-in devices, kept in one file in the module's data folder.
// Only the SHA-256 of a session token is stored: whoever reads the file holds no session.
// Deleting the file resets AtlasOS to first start (new setup code, everyone signed out).
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PasswordHash } from './password.ts';

export const SESSION_DAYS = 90;
export const SESSION_MS = SESSION_DAYS * 24 * 60 * 60_000;
/** last-seen is written to disk at most this often per session */
const SEEN_WRITE_MS = 10 * 60_000;
const COOKIE_REFRESH_MS = 24 * 60 * 60_000;
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export interface SessionRecord {
  created: number;
  lastSeen: number;
  ua: string;
  ip: string;
}

interface FileShape {
  version: 1;
  password: PasswordHash | null;
  /** token hash → session */
  sessions: Record<string, SessionRecord>;
}

export interface Device {
  id: string;
  label: string;
  ip: string;
  created: number;
  lastSeen: number;
  current: boolean;
}

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
/** short id shown to the owner: the start of the token hash */
export const deviceId = (hash: string) => hash.slice(0, 16);

/** "Chrome · Windows", "Safari · iPhone" */
export function deviceLabel(ua: string): string {
  if (!ua) return 'Unknown device';
  const pick = (pairs: [string, string][]) => pairs.find(([k]) => ua.includes(k))?.[1];
  const browser = pick([['Edg/', 'Edge'], ['OPR/', 'Opera'], ['Firefox/', 'Firefox'], ['Chrome/', 'Chrome'], ['Safari/', 'Safari'], ['curl/', 'curl']]) ?? 'Browser';
  const system = pick([['iPhone', 'iPhone'], ['iPad', 'iPad'], ['Android', 'Android'], ['Windows', 'Windows'], ['Mac OS X', 'Mac'], ['CrOS', 'ChromeOS'], ['Linux', 'Linux']]);
  return system ? `${browser} · ${system}` : browser;
}

export class AccessStore {
  readonly file: string;
  readonly codeFile: string;
  private data: FileShape = { version: 1, password: null, sessions: {} };
  private written = new Map<string, number>();
  private cookieAt = new Map<string, number>();
  private timer: NodeJS.Timeout | undefined;
  private now: () => number;
  /** set when the file existed but could not be read */
  problem: string | null = null;

  constructor(dir: string, now: () => number = Date.now) {
    this.file = join(dir, 'access.json');
    this.codeFile = join(dir, 'setup-code.txt');
    this.now = now;
    this.load();
  }

  private load() {
    if (!existsSync(this.file)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<FileShape>;
      this.data = { version: 1, password: parsed.password ?? null, sessions: parsed.sessions ?? {} };
      for (const [h, s] of Object.entries(this.data.sessions)) this.written.set(h, s.lastSeen);
    } catch (e) {
      const keep = `${this.file}.broken-${this.now()}`;
      try { renameSync(this.file, keep); } catch { /* left in place; it is overwritten on the next save */ }
      this.problem = `The sign-in file could not be read (${(e as Error).message}). It was set aside as ${keep}; AtlasOS starts as on first start and shows a new setup code.`;
    }
  }

  private save() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
    try { chmodSync(this.file, 0o600); } catch { /* no POSIX permissions on this file system */ }
  }

  private saveSoon() {
    this.timer ??= setTimeout(() => this.save(), 5000);
    this.timer.unref?.();
  }

  /** write pending last-seen times (on server stop) */
  flush() {
    if (this.timer) this.save();
  }

  configured(): boolean {
    return !!this.data.password;
  }

  password(): PasswordHash | null {
    return this.data.password;
  }

  /** Set the password; the setup code is used up. */
  setPassword(hash: PasswordHash) {
    this.data.password = hash;
    this.save();
    try { rmSync(this.codeFile, { force: true }); } catch { /* already gone */ }
  }

  /** The setup code while no password is set (kept across restarts); null afterwards. */
  setupCode(): string | null {
    if (this.configured()) return null;
    try {
      const code = readFileSync(this.codeFile, 'utf8').trim();
      if (/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)) return code;
    } catch { /* not written yet */ }
    const raw = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
    const code = `${raw.slice(0, 4)}-${raw.slice(4)}`;
    writeFileSync(this.codeFile, code + '\n', { mode: 0o600 });
    return code;
  }

  /** constant time; case, spaces and hyphens do not matter */
  checkSetupCode(given: unknown): boolean {
    const expected = this.setupCode();
    if (!expected || typeof given !== 'string') return false;
    const a = Buffer.from(expected.replace(/-/g, ''));
    const b = Buffer.from(given.toUpperCase().replace(/[\s-]/g, ''));
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private expired(s: SessionRecord, now = this.now()) {
    return now - s.lastSeen > SESSION_MS;
  }

  createSession(ua: string, ip: string): { token: string; id: string } {
    const now = this.now();
    for (const [h, s] of Object.entries(this.data.sessions)) if (this.expired(s, now)) delete this.data.sessions[h];
    const token = randomBytes(32).toString('base64url');
    const hash = hashToken(token);
    this.data.sessions[hash] = { created: now, lastSeen: now, ua: ua.slice(0, 200), ip: ip.slice(0, 64) };
    this.written.set(hash, now);
    this.cookieAt.set(hash, now);
    this.save();
    return { token, id: deviceId(hash) };
  }

  /** The valid session of a token, or null. */
  find(token: string | undefined): { hash: string; id: string } | null {
    if (!token || token.length > 200) return null;
    const hash = hashToken(token);
    const s = this.data.sessions[hash];
    if (!s || this.expired(s)) return null;
    return { hash, id: deviceId(hash) };
  }

  /** Sliding expiry: remember the use; written to disk only now and then. */
  touch(hash: string, ip: string) {
    const s = this.data.sessions[hash];
    if (!s) return;
    const now = this.now();
    s.lastSeen = now;
    const ipChanged = !!ip && s.ip !== ip;
    if (ipChanged) s.ip = ip.slice(0, 64);
    if (ipChanged || now - (this.written.get(hash) ?? 0) > SEEN_WRITE_MS) {
      this.written.set(hash, now);
      this.saveSoon();
    }
  }

  /** Should the cookie be sent again (new Max-Age)? At most once a day per session. */
  cookieDue(hash: string): boolean {
    const now = this.now();
    if (now - (this.cookieAt.get(hash) ?? 0) < COOKIE_REFRESH_MS) return false;
    this.cookieAt.set(hash, now);
    return true;
  }

  devices(currentId?: string): Device[] {
    const now = this.now();
    return Object.entries(this.data.sessions)
      .filter(([, s]) => !this.expired(s, now))
      .map(([h, s]) => ({
        id: deviceId(h), label: deviceLabel(s.ua), ip: s.ip, created: s.created, lastSeen: s.lastSeen,
        current: deviceId(h) === currentId,
      }))
      .sort((a, b) => Number(b.current) - Number(a.current) || b.lastSeen - a.lastSeen);
  }

  /** Sign out one device by its id. */
  revoke(id: string): boolean {
    if (typeof id !== 'string' || id.length < 16) return false;
    const hit = Object.keys(this.data.sessions).find((h) => deviceId(h) === id);
    if (!hit) return false;
    delete this.data.sessions[hit];
    this.written.delete(hit);
    this.cookieAt.delete(hit);
    this.save();
    return true;
  }

  /** Sign out every device except one; returns the ids signed out. */
  revokeAllExcept(keepId?: string): string[] {
    const gone: string[] = [];
    for (const h of Object.keys(this.data.sessions)) {
      if (deviceId(h) === keepId) continue;
      delete this.data.sessions[h];
      this.written.delete(h);
      this.cookieAt.delete(h);
      gone.push(deviceId(h));
    }
    if (gone.length) this.save();
    return gone;
  }
}
