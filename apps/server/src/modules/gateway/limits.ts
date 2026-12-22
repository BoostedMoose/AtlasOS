// How much a service may ask, and when: requests per minute, wrong keys, and the turn on the local model, where the
// owner goes first.
import { createHash } from 'node:crypto';
import { Lockout, lockoutKey } from '../access/lockout.ts';

/** Requests per minute, per key (sliding window). */
export class RateLimit {
  private times = new Map<string, number[]>();
  private now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** 0: go ahead (and it is counted); otherwise milliseconds until the next request fits. */
  take(id: string, perMinute: number): number {
    const now = this.now();
    const list = (this.times.get(id) ?? []).filter((t) => now - t < 60_000);
    this.times.set(id, list);
    if (list.length >= perMinute) return Math.max(1, list[list.length - perMinute] + 60_000 - now);
    list.push(now);
    return 0;
  }
}

/** Wrong keys, counted per address like wrong passwords. A service that keeps sending the same wrong key (its key was
 *  revoked, say) counts once, so it does not lock out others behind the same address; a guesser sends new ones. */
export class WrongKeys {
  private lockout: Lockout;
  private seen = new Map<string, Set<string>>();

  constructor(now: () => number = Date.now) {
    this.lockout = new Lockout(now);
  }

  lockedFor(ip: string): number {
    return this.lockout.lockedFor(lockoutKey(ip));
  }

  /** Returns the length of a lock that starts now, otherwise 0. */
  fail(ip: string, given: string): number {
    const key = lockoutKey(ip);
    const print = createHash('sha256').update(given).digest('hex').slice(0, 16);
    let known = this.seen.get(key);
    if (!known) {
      if (this.seen.size > 1000) this.seen.clear();
      this.seen.set(key, (known = new Set()));
    }
    if (known.has(print)) return 0;
    if (known.size >= 50) known.clear();
    known.add(print);
    return this.lockout.fail(key);
  }
}

export class BusyError extends Error {}

interface Waiting { key: string }

/** One service at a time on the local model, and only while the owner does not use it. A request that has shown and
 *  done nothing yet is taken back when the owner comes, and starts again afterwards. */
export class Lane {
  private queue: Waiting[] = [];
  private ownerBusy: () => boolean;
  private pollMs: number;
  private maxWaitMs: number;
  static readonly PER_KEY = 2;
  static readonly TOTAL = 8;
  static readonly RESTARTS = 3;

  constructor(ownerBusy: () => boolean, opts: { pollMs?: number; maxWaitMs?: number } = {}) {
    this.ownerBusy = ownerBusy;
    this.pollMs = opts.pollMs ?? 200;
    this.maxWaitMs = opts.maxWaitMs ?? 5 * 60_000;
  }

  /** `begun()` is called by the job once something of it is visible outside: from then on it is not restarted. */
  async run<T>(key: string, signal: AbortSignal, job: (signal: AbortSignal, begun: () => void) => Promise<T>): Promise<T> {
    if (this.queue.filter((w) => w.key === key).length >= Lane.PER_KEY) throw new BusyError('Two requests of this key are already waiting for the local model.');
    if (this.queue.length >= Lane.TOTAL) throw new BusyError('Too many requests are waiting for the local model.');
    const me: Waiting = { key };
    this.queue.push(me);
    try {
      for (let restarts = 0; ; restarts++) {
        const until = Date.now() + this.maxWaitMs;
        while (this.queue[0] !== me || this.ownerBusy()) {
          signal.throwIfAborted();
          if (Date.now() > until) throw new BusyError('The local model stayed busy with other work.');
          await new Promise((r) => setTimeout(r, this.pollMs));
        }
        signal.throwIfAborted();
        const turn = new AbortController();
        let begun = false;
        let yielded = false;
        const watch = restarts < Lane.RESTARTS
          ? setInterval(() => { if (!begun && !yielded && this.ownerBusy()) { yielded = true; turn.abort(); } }, this.pollMs) : undefined;
        try {
          return await job(AbortSignal.any([signal, turn.signal]), () => { begun = true; });
        } catch (e) {
          if (!yielded || begun || signal.aborted) throw e;
        } finally {
          clearInterval(watch);
        }
      }
    } finally {
      this.queue.splice(this.queue.indexOf(me), 1);
    }
  }
}
