// Collects entries and releases them together after a quiet moment, so a burst becomes one notification.
export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export const realTimers: Timers = {
  set: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return t; },
  clear: (h) => clearTimeout(h as NodeJS.Timeout),
};

export class Batcher<T> {
  private entries: T[] = [];
  private timer: unknown;
  private first = 0;

  private release: (entries: T[]) => void;
  private quietMs: number;
  private maxMs: number;
  private timers: Timers;
  private now: () => number;

  constructor(release: (entries: T[]) => void, quietMs: number, maxMs: number, timers: Timers = realTimers, now: () => number = Date.now) {
    this.release = release; this.quietMs = quietMs; this.maxMs = maxMs; this.timers = timers; this.now = now;
  }

  add(entry: T) {
    if (!this.entries.length) this.first = this.now();
    this.entries.push(entry);
    if (this.timer !== undefined) this.timers.clear(this.timer);
    const wait = Math.max(0, Math.min(this.quietMs, this.first + this.maxMs - this.now()));
    this.timer = this.timers.set(() => this.flush(), wait);
  }

  flush() {
    const entries = this.entries;
    this.stop();
    if (entries.length) this.release(entries);
  }

  stop() {
    if (this.timer !== undefined) this.timers.clear(this.timer);
    this.timer = undefined;
    this.entries = [];
  }
}
