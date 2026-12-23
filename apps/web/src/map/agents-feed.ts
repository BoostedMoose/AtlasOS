// What the agents did lately, one after the other: the chronicle the map shows beside an agent. Kept in the page only.
import type { Verb } from '@atlas/protocol';

/** what somebody is doing: a kind of tool call, thinking, writing a reply, or how it ended */
export type Doing = Verb | 'think' | 'write' | 'done' | 'fail';

export interface Entry {
  /** ms of the server's clock */
  ts: number;
  what: Doing;
  text: string;
  add: number;
  del: number;
  /** thinking or writing that may still go on: its words are replaced as they come */
  open?: boolean;
}

/** entries kept per agent */
export const MOST = 40;

const NAMES: Record<Doing, string> = { read: 'read', edit: 'edited', run: 'ran a command', search: 'searched', web: 'on the web', delegate: 'handed work on', other: 'worked', think: 'thinking', write: 'writing', done: 'done', fail: 'failed' };

/** an entry in a few words; a tool's bare name says little */
export const told = (e: Entry) => (e.text && (e.what === 'think' || e.what === 'write' || !/^\w*$/.test(e.text)) ? e.text : NAMES[e.what]);

/** the last line of a text that says something, on one line */
export function lastLine(text: string, max = 90): string {
  const lines = text.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => /[\p{L}\p{N}]/u.test(l));
  // the first line of a tail may begin in the middle of a word; the last one may be only a few letters yet
  const l = lines.length > 1 && lines[lines.length - 1].length < 12 ? `${lines[lines.length - 2]} ${lines[lines.length - 1]}` : lines[lines.length - 1] ?? '';
  return l.length > max ? `…${l.slice(l.length - max + 1).replace(/^\S*\s/, '')}` : l;
}

/** how long ago, short: "now", "12 s", "4 min", "2 h" */
export function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 3 ? 'now' : s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min` : s < 86400 ? `${Math.floor(s / 3600)} h` : `${Math.floor(s / 86400)} d`;
}

export class Feed {
  private by = new Map<string, Entry[]>();

  /** oldest first */
  of(id: string): readonly Entry[] { return this.by.get(id) ?? NONE; }

  /** Something was done. Events of before arrive after the live ones: it finds its place by its time; twice the same is one. */
  add(id: string, e: Entry) {
    let l = this.by.get(id);
    if (!l) this.by.set(id, (l = []));
    let i = l.length;
    while (i > 0 && l[i - 1].ts > e.ts) i--;
    const before = l[i - 1];
    if (before && before.ts === e.ts && before.what === e.what && before.text === e.text) return;
    // whatever it thought or wrote before is said and done
    for (let k = 0; k < i; k++) if (l[k].open) l[k].open = false;
    l.splice(i, 0, e);
    if (l.length > MOST) l.splice(0, l.length - MOST);
  }

  /** It thinks or writes: one entry for as long as it does, with its latest words. */
  say(id: string, what: 'think' | 'write', text: string, ts: number) {
    const l = this.by.get(id), last = l?.[l.length - 1];
    if (last?.open && last.what === what) { if (text) last.text = text; return; }
    if (last && last.ts > ts) return;
    this.add(id, { ts, what, text, add: 0, del: 0, open: true });
  }

  /** forgets everybody who is not among these */
  keep(ids: { has(id: string): boolean }) {
    for (const id of [...this.by.keys()]) if (!ids.has(id)) this.by.delete(id);
  }
}
const NONE: readonly Entry[] = [];
