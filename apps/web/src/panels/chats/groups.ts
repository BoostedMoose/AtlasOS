// How the list of conversations is divided: under the project each belongs to, or by the day it was last used.
export interface Sortable { group: string; project?: string; closed?: boolean; pinned: boolean; at: number; since?: number }
export interface Group<R> { id: string; title: string; rows: R[]; warn?: boolean; /** folded until the owner opens it */ aside?: boolean }

const DAYS = ['Working now', 'Today', 'Yesterday', 'Last 7 days', 'Older'];
const when = (r: Sortable) => r.since ?? r.at;

/** What needs the owner stands first and what they pinned next; what is closed stands last, out of the way. */
export function groupsOf<R extends Sortable>(rows: R[], by: 'project' | 'day', nameOf: (project: string) => string | undefined): Group<R>[] {
  const needs: R[] = [], pinned: R[] = [], closed: R[] = [];
  const rest = new Map<string, R[]>();
  for (const r of rows) {
    if (r.group === 'Needs you') needs.push(r);
    else if (r.closed) closed.push(r);
    else if (r.pinned) pinned.push(r);
    else {
      // a project that is gone, or a folder outside every project
      const key = by === 'day' ? r.group : r.project && nameOf(r.project) ? r.project : '';
      const list = rest.get(key);
      if (list) list.push(r); else rest.set(key, [r]);
    }
  }
  const live = (r: R) => Number(r.group === 'Working now');
  // what is running keeps its place while it writes
  for (const l of [needs, pinned, closed, ...rest.values()]) l.sort((a, b) => live(b) - live(a) || when(b) - when(a));
  const newest = (l: R[]) => Math.max(...l.map((r) => r.at));
  const middle = [...rest].map(([key, l]): Group<R> => ({ id: `${by}:${key}`, title: by === 'day' ? key : key ? nameOf(key)! : 'General', rows: l }));
  if (by === 'day') middle.sort((a, b) => DAYS.indexOf(a.title) - DAYS.indexOf(b.title));
  else middle.sort((a, b) => Number(a.id === 'project:') - Number(b.id === 'project:') || newest(b.rows) - newest(a.rows));
  return [
    { id: 'needs', title: 'Needs you', rows: needs, warn: true }, { id: 'pinned', title: 'Pinned', rows: pinned }, ...middle,
    { id: 'closed', title: 'Closed', rows: closed, aside: true },
  ].filter((g) => g.rows.length);
}
