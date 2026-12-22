// Tells the owner once per window that a subscription limit is nearly used up.
import type { LimitGauge } from '@atlas/protocol';
import type { Db } from '../../kernel/db.ts';

export const LIMIT_PCT = 95;
export const LIMITS_TABLE = 'CREATE TABLE push_limits (gauge TEXT PRIMARY KEY, resets INTEGER, at INTEGER NOT NULL)';

const PROVIDER: Record<string, string> = { claude: 'Claude', codex: 'Codex' };
const WINDOW: Record<string, string> = { '5h': '5-hour', week: 'weekly', weekly: 'weekly', day: 'daily' };
/** the providers report the end of a window with a little jitter */
const SAME_WINDOW_MS = 30 * 60_000;
const DAY_MS = 24 * 3_600_000;

/** Gauges that reached the mark in a window not reported yet; they count as reported from now on. */
export function reached(db: Db, gauges: LimitGauge[], now: number): { gauge: LimitGauge; text: string }[] {
  const out: { gauge: LimitGauge; text: string }[] = [];
  for (const g of gauges) {
    if (g.usedPct == null || g.usedPct < LIMIT_PCT || (g.resetsAt && g.resetsAt <= now)) continue;
    const id = `${g.provider}:${g.window}`;
    const last = db.get<{ resets: number | null; at: number }>('SELECT resets, at FROM push_limits WHERE gauge = ?', id);
    if (last && (g.resetsAt && last.resets ? Math.abs(g.resetsAt - last.resets) < SAME_WINDOW_MS : now - last.at < DAY_MS)) continue;
    db.run('INSERT INTO push_limits (gauge, resets, at) VALUES (?, ?, ?) ON CONFLICT (gauge) DO UPDATE SET resets = excluded.resets, at = excluded.at', id, g.resetsAt ?? null, now);
    const resets = g.resetsAt ? `, resets ${g.resetsAt - now > DAY_MS ? `${new Date(g.resetsAt).toLocaleDateString('en-GB', { weekday: 'short' })} ` : 'at '}${new Date(g.resetsAt).toTimeString().slice(0, 5)}` : '';
    out.push({ gauge: g, text: `${PROVIDER[g.provider] ?? g.provider} ${WINDOW[g.window] ?? g.window} limit at ${Math.round(g.usedPct)}%${resets}` });
  }
  return out;
}
