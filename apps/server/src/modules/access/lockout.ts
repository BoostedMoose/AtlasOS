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

/**
 * The key a client address is counted under. IPv4-mapped IPv6 (::ffff:1.2.3.4) counts as the IPv4 address;
 * other IPv6 addresses count by their /64 prefix, because one network hands out a whole /64 to a single
 * customer and rotating inside it would otherwise dodge the lock.
 */
export function lockoutKey(ip: string): string {
  let a = ip.trim().toLowerCase().replace(/%.*$/, '').replace(/^\[|\]$/g, '');
  if (!a.includes(':')) return a;
  // embedded dotted IPv4 in the last 32 bits → two hex groups
  const dotted = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(a);
  if (dotted) {
    const [b1, b2, b3, b4] = dotted.slice(2).map(Number);
    if ([b1, b2, b3, b4].some((n) => n > 255)) return a;
    a = `${dotted[1]}${((b1 << 8) | b2).toString(16)}:${((b3 << 8) | b4).toString(16)}`;
  }
  const halves = a.split('::');
  if (halves.length > 2) return a;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  const groups = [...head, ...Array<string>(Math.max(0, fill)).fill('0'), ...tail];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return a;
  const n = groups.map((g) => parseInt(g, 16));
  if (n.slice(0, 5).every((x) => x === 0) && n[5] === 0xffff) return `${n[6] >> 8}.${n[6] & 255}.${n[7] >> 8}.${n[7] & 255}`;
  return `${n.slice(0, 4).map((x) => x.toString(16)).join(':')}::/64`;
}

/** at most this many attempts wait in the under-attack queue; more are refused */
export const QUEUE_MAX = 50;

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

  private tail: Promise<void> = Promise.resolve();
  private waiting = 0;

  /**
   * One at a time: resolves with a release function once every earlier holder has released. Used while under
   * attack so parallel guesses queue up behind each other instead of all sleeping at once. null = queue full.
   */
  enter(): Promise<(() => void) | null> {
    if (this.waiting >= QUEUE_MAX) return Promise.resolve(null);
    this.waiting += 1;
    const before = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((r) => { release = r; });
    return before.then(() => {
      let done = false;
      return () => { if (done) return; done = true; this.waiting -= 1; release(); };
    });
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
