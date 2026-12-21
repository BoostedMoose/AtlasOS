// Collects things that need the owner and releases them as one batch after a quiet period.
export interface Pending {
  id: string;
  kind: string;
  title: string;
  detail?: string;
  thing?: string;
}

export interface Note {
  title: string;
  body?: string;
  thing?: string;
}

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: Timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as NodeJS.Timeout) };

/** Turns a batch into one notification: the item itself when alone, a summary otherwise. */
export function summarize(items: Pending[]): Note | undefined {
  if (!items.length) return undefined;
  if (items.length === 1) {
    const [a] = items;
    return { title: a.title, body: a.detail?.split('\n')[0]?.slice(0, 160), thing: a.thing };
  }
  const things = new Set(items.map((i) => i.thing ?? ''));
  const shown = items.slice(0, 3).map((i) => i.title).join(' · ');
  return {
    title: `${items.length} things need you`,
    body: items.length > 3 ? `${shown} · and ${items.length - 3} more` : shown,
    thing: things.size === 1 ? items[0].thing : undefined,
  };
}

export class Batcher {
  private items: Pending[] = [];
  private timer: unknown;
  private first = 0;
  /** notifications already sent directly, per thing, that the batch must not repeat */
  private covered = new Map<string, number>();

  private send: (n: Note) => void;
  private quietMs: number;
  private maxMs: number;
  private timers: Timers;
  private now: () => number;

  constructor(send: (n: Note) => void, quietMs = 5000, maxMs = 30000, timers: Timers = realTimers, now: () => number = Date.now) {
    this.send = send; this.quietMs = quietMs; this.maxMs = maxMs; this.timers = timers; this.now = now;
  }

  add(item: Pending) {
    if (!this.items.length) this.first = this.now();
    this.items.push(item);
    if (this.timer !== undefined) this.timers.clear(this.timer);
    const wait = Math.max(0, Math.min(this.quietMs, this.first + this.maxMs - this.now()));
    this.timer = this.timers.set(() => this.flush(), wait);
  }

  /** Someone else already sent a notification about this thing; the next permission item for it is covered. */
  markSent(thing: string | undefined) {
    if (thing) this.covered.set(thing, (this.covered.get(thing) ?? 0) + 1);
  }

  flush() {
    if (this.timer !== undefined) this.timers.clear(this.timer);
    this.timer = undefined;
    const items = this.items.filter((i) => {
      if (i.kind !== 'permission' || !i.thing) return true;
      const n = this.covered.get(i.thing) ?? 0;
      if (!n) return true;
      this.covered.set(i.thing, n - 1);
      return false;
    });
    this.items = [];
    this.covered.clear();
    const note = summarize(items);
    if (note) this.send(note);
  }

  stop() {
    if (this.timer !== undefined) this.timers.clear(this.timer);
    this.timer = undefined;
    this.items = [];
  }
}
