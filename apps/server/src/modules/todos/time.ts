// Reading the time of a reminder. Times are local time: an ISO string without an offset is read as
// local, one with an offset or Z as that instant. Also accepted: a date alone (09:00 that day), a time
// alone (the next time it comes round), and "in 20 minutes" / "in 2 Stunden" style offsets.

const UNITS: Record<string, number> = {
  s: 1000, sec: 1000, secs: 1000, second: 1000, seconds: 1000, sekunde: 1000, sekunden: 1000,
  m: 60_000, min: 60_000, mins: 60_000, minute: 60_000, minutes: 60_000, minuten: 60_000,
  h: 3_600_000, hr: 3_600_000, hrs: 3_600_000, hour: 3_600_000, hours: 3_600_000, std: 3_600_000, stunde: 3_600_000, stunden: 3_600_000,
  d: 86_400_000, day: 86_400_000, days: 86_400_000, tag: 86_400_000, tage: 86_400_000, tagen: 86_400_000,
};

/** Epoch ms of a reminder time, or an error in plain words. */
export function parseWhen(input: string, now = Date.now()): { ok: true; at: number } | { ok: false; error: string } {
  const s = String(input ?? '').trim();
  const fail = { ok: false as const, error: `"${s}" is not a time I can read. Use local ISO time like 2026-12-22T09:00, or "in 20 minutes".` };
  if (!s) return fail;

  const rel = /^(?:in\s+)?\+?(\d+(?:[.,]\d+)?)\s*([a-zA-Zä]+)$/i.exec(s);
  if (rel) {
    const unit = UNITS[rel[2].toLowerCase()];
    if (!unit) return fail;
    return { ok: true, at: now + Math.round(parseFloat(rel[1].replace(',', '.')) * unit) };
  }

  const timeOnly = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (timeOnly) {
    const d = new Date(now);
    d.setHours(Number(timeOnly[1]), Number(timeOnly[2]), Number(timeOnly[3] ?? 0), 0);
    if (d.getTime() <= now) d.setDate(d.getDate() + 1);
    return { ok: true, at: d.getTime() };
  }

  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (dateOnly) {
    const d = new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]), 9, 0, 0, 0);
    return { ok: true, at: d.getTime() };
  }

  const iso = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(s);
  if (iso) {
    const [, y, mo, da, h, mi, se, zone] = iso;
    if (!zone) {
      const d = new Date(Number(y), Number(mo) - 1, Number(da), Number(h), Number(mi), Number(se ?? 0), 0);
      return isNaN(d.getTime()) ? fail : { ok: true, at: d.getTime() };
    }
    const t = Date.parse(`${y}-${mo}-${da}T${h.padStart(2, '0')}:${mi}:${se ?? '00'}${zone.toUpperCase() === 'Z' ? 'Z' : zone.length === 5 ? zone.slice(0, 3) + ':' + zone.slice(3) : zone}`);
    return isNaN(t) ? fail : { ok: true, at: t };
  }
  return fail;
}

/** Local ISO time without offset, minutes precision: 2026-12-22T09:00 */
export function localIso(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** "in 2 h 5 min" / "5 min ago" */
export function relative(ms: number, now = Date.now()): string {
  const diff = ms - now;
  const abs = Math.abs(diff);
  const mins = Math.round(abs / 60_000);
  const text = mins < 1 ? 'less than a minute' : mins < 60 ? `${mins} min` : mins < 48 * 60
    ? `${Math.floor(mins / 60)} h${mins % 60 ? ` ${mins % 60} min` : ''}` : `${Math.round(mins / 1440)} days`;
  return diff >= 0 ? `in ${text}` : `${text} ago`;
}

export interface Due { id: string; due: number }

/** Reminders that are due at `now`, and how long to wait until the next one (capped so clock jumps are caught). */
export function schedule(pending: Due[], now: number, maxWaitMs = 60_000): { due: string[]; waitMs: number } {
  const due = pending.filter((r) => r.due <= now).map((r) => r.id);
  const next = pending.filter((r) => r.due > now).reduce((m, r) => Math.min(m, r.due), Infinity);
  return { due, waitMs: Math.max(250, Math.min(maxWaitMs, next - now)) };
}
