// The addresses notifications point to: /?attention=<item id or "all">, /?run=<session>, /?focus=<thing>.

export type Link = { to: 'attention'; id: string | null } | { to: 'run'; id: string } | { to: 'thing'; id: string };

const KEYS = ['attention', 'run', 'focus'];

export function parseLink(url: string): Link | null {
  let q: URLSearchParams;
  try { q = new URL(url, 'http://atlas').searchParams; } catch { return null; }
  const attention = q.get('attention');
  if (attention) return { to: 'attention', id: attention === 'all' ? null : attention };
  const run = q.get('run');
  if (run) return { to: 'run', id: run };
  const focus = q.get('focus');
  return focus ? { to: 'thing', id: focus } : null;
}

/** The address without the link, so a reload does not follow it again. */
export function withoutLink(url: string): string {
  const u = new URL(url, 'http://atlas');
  for (const k of KEYS) u.searchParams.delete(k);
  return u.pathname + u.search + u.hash;
}
