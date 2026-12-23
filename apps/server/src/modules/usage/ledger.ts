// How many tokens went through AtlasOS: one row per day, provider, model and purpose, added up as answers arrive.
import type { TokenUse } from '@atlas/protocol';
import type { Db } from '../../kernel/db.ts';

export interface Count { read: number; cached: number; written: number }

const DAY = 86_400_000;
/** older days go by themselves */
const KEEP_DAYS = 400;

/** the day on the owner's clock, as 2026-12-23 */
export function dayOf(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The first of the last `days` days, today being one of them. */
export function firstDay(days: number, now: number): string {
  const d = new Date(now);
  d.setDate(d.getDate() - (days - 1)); // by the calendar: a day may have 23 or 25 hours
  return dayOf(d.getTime());
}

/** Agents report the total of their session, which goes on when the session is resumed: what was added since `was`.
 *  A total below the last one began anew. Without a known cached part of `was` it is shared out in proportion. */
export function since(now: Count, was: Partial<Count> = {}): Count {
  const anew = now.read < (was.read ?? 0) || now.written < (was.written ?? 0);
  const read = anew ? now.read : now.read - (was.read ?? 0), written = anew ? now.written : now.written - (was.written ?? 0);
  const cached = anew ? now.cached : was.cached === undefined && was.read ? Math.round(read * (now.read ? now.cached / now.read : 0)) : now.cached - (was.cached ?? 0);
  return { read, cached: Math.min(read, Math.max(0, cached)), written };
}

export class Ledger {
  private db: Db;
  constructor(db: Db) {
    this.db = db;
    db.migrate('usage', [
      `CREATE TABLE token_use (day TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, purpose TEXT NOT NULL,
         read INTEGER NOT NULL, cached INTEGER NOT NULL, written INTEGER NOT NULL, PRIMARY KEY (day, provider, model, purpose))`,
    ]);
  }

  add(u: Omit<TokenUse, 'day'>, now = Date.now()) {
    const n = (v: number) => (Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
    const read = n(u.read), cached = Math.min(read, n(u.cached)), written = n(u.written);
    if (!read && !written) return;
    this.db.run(
      `INSERT INTO token_use (day, provider, model, purpose, read, cached, written) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (day, provider, model, purpose) DO UPDATE SET read = read + excluded.read, cached = cached + excluded.cached, written = written + excluded.written`,
      dayOf(now), u.provider, u.model, u.purpose, read, cached, written);
  }

  list(days: number, now = Date.now()): TokenUse[] {
    return this.db.all<TokenUse & Record<string, unknown>>('SELECT * FROM token_use WHERE day >= ? ORDER BY day, provider, model, purpose', firstDay(days, now)).map((r) => ({ ...r }));
  }

  /** the first day anything was counted */
  begun(): string | null {
    return this.db.get<{ d: string | null }>('SELECT min(day) d FROM token_use')?.d ?? null;
  }

  prune(now = Date.now()) {
    this.db.run('DELETE FROM token_use WHERE day < ?', dayOf(now - KEEP_DAYS * DAY));
  }
}
