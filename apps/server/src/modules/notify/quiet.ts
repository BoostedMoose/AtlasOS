// Quiet hours in the local time of this computer; they may span midnight.
export interface QuietHours { enabled: boolean; from: string; to: string }

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** When the quiet hours that are running now end; null outside them. Equal times mean no quiet hours. */
export function quietUntil(now: number, q: QuietHours): number | null {
  if (!q.enabled || q.from === q.to) return null;
  const d = new Date(now);
  const at = d.getHours() * 60 + d.getMinutes();
  const from = minutes(q.from);
  const to = minutes(q.to);
  if (!(from < to ? at >= from && at < to : at >= from || at < to)) return null;
  const end = new Date(now);
  end.setHours(Math.floor(to / 60), to % 60, 0, 0);
  if (end.getTime() <= now) end.setDate(end.getDate() + 1);
  return end.getTime();
}
