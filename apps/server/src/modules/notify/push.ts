// Web Push: VAPID keys, stored subscriptions, sending, clean-up of gone endpoints.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as webpush from 'web-push';
import type { Db } from '../../kernel/db.ts';
import { HELD_TABLE } from './announce.ts';
import type { Note } from './announce.ts';
import { LIMITS_TABLE } from './limits.ts';

export interface Subscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface Vapid {
  publicKey: string;
  privateKey: string;
}

/** ttl: seconds the push service keeps the message for a device that is offline */
export type SendFn = (sub: Subscription, payload: string, ttl: number) => Promise<unknown>;

export const MIGRATIONS = [
  `CREATE TABLE push_subs (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, label TEXT, created INTEGER NOT NULL)`,
  // the device (see access.devices) a subscription belongs to; it is dropped when that device is signed out
  `ALTER TABLE push_subs ADD COLUMN device TEXT`,
  HELD_TABLE,
  LIMITS_TABLE,
];

export function loadVapid(dir: string): Vapid {
  const file = join(dir, 'vapid.json');
  if (existsSync(file)) {
    try {
      const v = JSON.parse(readFileSync(file, 'utf8')) as Vapid;
      if (v.publicKey && v.privateKey) return v;
    } catch { /* regenerate below */ }
  }
  mkdirSync(dir, { recursive: true });
  const v = webpush.generateVAPIDKeys();
  writeFileSync(file, JSON.stringify(v, null, 2), { mode: 0o600 });
  return v;
}

export function validSubscription(s: unknown): s is Subscription {
  const x = s as Partial<Subscription> | null;
  return !!x && typeof x.endpoint === 'string' && /^https:\/\//.test(x.endpoint)
    && typeof x.keys?.p256dh === 'string' && typeof x.keys?.auth === 'string';
}

export class Pusher {
  private db: Db;
  private sendOne: SendFn;
  private log: (msg: string) => void;

  constructor(db: Db, sendOne: SendFn, log: (msg: string) => void = () => {}) {
    this.db = db; this.sendOne = sendOne; this.log = log;
  }

  subscribe(sub: Subscription, label?: string, device?: string) {
    this.db.run(
      `INSERT INTO push_subs (endpoint, p256dh, auth, label, created, device) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, label = coalesce(excluded.label, label), device = excluded.device`,
      sub.endpoint, sub.keys.p256dh, sub.keys.auth, label ?? null, Date.now(), device ?? null);
  }

  unsubscribe(endpoint: string) {
    return this.db.run('DELETE FROM push_subs WHERE endpoint = ?', endpoint).changes > 0;
  }

  /** Drop every subscription of a signed-out device. Returns how many. */
  removeDevice(device: string): number {
    if (!device) return 0;
    return Number(this.db.run('DELETE FROM push_subs WHERE device = ?', device).changes);
  }

  list(): Subscription[] {
    return this.db.all<{ endpoint: string; p256dh: string; auth: string }>('SELECT endpoint, p256dh, auth FROM push_subs')
      .map((r) => ({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } }));
  }

  /** Sends to every device; endpoints the push service reports gone (404, 410) are removed. Never throws. */
  async send(n: Note): Promise<{ sent: number; removed: number; failed: number }> {
    const subs = this.list();
    const out = { sent: 0, removed: 0, failed: 0 };
    if (!subs.length) return out;
    const payload = JSON.stringify({ title: n.title, body: n.body ?? '', url: n.url ?? '/', tag: n.tag ?? 'atlas', ...(n.answer ? { answer: n.answer } : {}) });
    await Promise.all(subs.map(async (sub) => {
      try {
        await this.sendOne(sub, payload, n.ttl ?? 3600);
        out.sent++;
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) {
          this.unsubscribe(sub.endpoint);
          out.removed++;
        } else {
          out.failed++;
          this.log(`push to a device failed: ${(e as Error).message}`);
        }
      }
    }));
    return out;
  }
}
