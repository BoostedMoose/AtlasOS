// Failed sign-ins, counted per address. Every FAILS_PER_LOCK failures lock the address; each further lock
// lasts twice as long as the one before (1 min, 2, 4 … at most 1 h). Many failures across all addresses
// in a short time slow down every attempt, so spreading a guessing run over many addresses does not help.

export const FAILS_PER_LOCK = 5;
export const LOCK_BASE_MS = 60_000;
export const LOCK_MAX_MS = 60 * 60_000;
const GLOBAL_WINDOW_MS = 10 * 60_000;
const GLOBAL_LIMIT = 30;
/** an address that stayed quiet this long starts from zero again */
const FORGET_MS = 24 * 60 * 60_000;

interface Entry { fails: number; until: number; locks: number; last: number }

export class Lockout {
  private entries = new Map<string, Entry>();
  private recent: number[] = [];
  private now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** milliseconds this key is still locked (0 = free) */
  lockedFor(key: string): number {
    const e = this.entries.get(key);
    if (!e) return 0;
    return Math.max(0, e.until - this.now());
  }

  /** Count a failure. Returns the length of a lock that starts now, otherwise 0. */
  fail(key: string): number {
    const now = this.now();
    this.recent.push(now);
    while (this.recent.length && now - this.recent[0] > GLOBAL_WINDOW_MS) this.recent.shift();
    let e = this.entries.get(key);
    if (e && now - e.last > FORGET_MS && e.until < now) e = undefined;
    if (!e) {
      e = { fails: 0, until: 0, locks: 0, last: now };
      this.entries.set(key, e);
    }
    e.last = now;
    e.fails += 1;
    if (e.fails < FAILS_PER_LOCK) return 0;
    e.fails = 0;
    e.locks += 1;
    const ms = Math.min(LOCK_MAX_MS, LOCK_BASE_MS * 2 ** (e.locks - 1));
    e.until = now + ms;
    this.prune(now);
    return ms;
  }

  /** after a successful sign-in */
  clear(key: string) {
    this.entries.delete(key);
  }

  /** many failures in total recently: every attempt is answered more slowly */
  underAttack(): boolean {
    const now = this.now();
    return this.recent.filter((t) => now - t <= GLOBAL_WINDOW_MS).length >= GLOBAL_LIMIT;
  }

  private prune(now: number) {
    if (this.entries.size <= 1000) return;
    for (const [k, e] of this.entries) if (e.until < now && now - e.last > GLOBAL_WINDOW_MS) this.entries.delete(k);
  }
}

/** "3 minutes", "45 seconds" */
export function waitText(ms: number): string {
  const s = Math.ceil(ms / 1000);
  if (s < 90) return `${s} second${s === 1 ? '' : 's'}`;
  const m = Math.ceil(s / 60);
  return `${m} minute${m === 1 ? '' : 's'}`;
}
