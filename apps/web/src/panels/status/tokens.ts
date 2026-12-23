// Adding up what usage.get says, for the token part of the Usage panel.
import type { TokenPurpose, TokenUse } from '@atlas/protocol';

export interface Sum { key: string; read: number; cached: number; written: number; /** read for the first time, and written: what a model has to work for */ fresh: number; /** of all, 0..100 */ pct: number; models: string[] }

export const PURPOSE_NAMES: Record<TokenPurpose, string> = { agent: 'Agents', atlas: 'Atlas', chat: 'Chats', background: 'Background', service: 'Services' };

/** Rows of one kind added up, the largest first. */
export function sums(rows: TokenUse[], by: 'provider' | 'purpose'): Sum[] {
  const out = new Map<string, Sum>();
  for (const r of rows) {
    const key = r[by];
    const s = out.get(key) ?? { key, read: 0, cached: 0, written: 0, fresh: 0, pct: 0, models: [] };
    s.read += r.read; s.cached += r.cached; s.written += r.written; s.fresh += r.read - r.cached + r.written;
    if (r.model && !s.models.includes(r.model)) s.models.push(r.model);
    out.set(key, s);
  }
  const all = [...out.values()].sort((a, b) => b.fresh - a.fresh || a.key.localeCompare(b.key));
  const total = all.reduce((n, s) => n + s.fresh, 0);
  for (const s of all) s.pct = total ? (s.fresh / total) * 100 : 0;
  return all;
}
