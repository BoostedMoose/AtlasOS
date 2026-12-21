// Loop-break detection. A smaller model sometimes repeats a call that cannot work (the same edit
// with the same wrong old_text, the same failing command with nothing changed in between).
// The guard notices, adds a hint to the result, and finally refuses to run the identical call again.

export interface GuardVerdict {
  /** refuse to run the call; this text is the tool result */
  block?: string;
}

interface Record_ {
  key: string;
  ok: boolean;
  fingerprint: string;
  /** count of successful file changes before this call */
  epoch: number;
}

/** Stable JSON: key order does not matter, so {a,b} and {b,a} are the same call. */
export function stableKey(name: string, args: unknown): string {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, norm((v as Record<string, unknown>)[k])]));
    return v;
  };
  return name + ' ' + JSON.stringify(norm(args));
}

function fingerprint(output: string): string {
  // durations and timestamps change between identical runs
  return output.replace(/\d+(\.\d+)?\s?(ms|s)\b/g, '').replace(/\s+/g, ' ').slice(0, 600);
}

export class LoopGuard {
  private history: Record_[] = [];
  private epoch = 0;
  private failStreak = 0;
  /** how many identical failures (same call, same error, nothing changed) before the call is refused */
  readonly maxIdenticalFailures: number;

  constructor(maxIdenticalFailures = 2) {
    this.maxIdenticalFailures = maxIdenticalFailures;
  }

  private identical(key: string, ok: boolean) {
    return this.history.filter((h) => h.key === key && h.ok === ok && h.epoch === this.epoch);
  }

  /** Before a call runs. */
  check(name: string, args: unknown): GuardVerdict {
    const key = stableKey(name, args);
    const failed = this.identical(key, false);
    if (failed.length >= this.maxIdenticalFailures && failed.every((f) => f.fingerprint === failed[0].fingerprint)) {
      return {
        block: `Not run: this exact ${name} call has already failed ${failed.length} times with the same error, and nothing has changed since. ` +
          'It will fail again. Change your approach: re-read the relevant file or error message, use different arguments, or try another way. ' +
          'If you are stuck, call finish and explain what blocks you.',
      };
    }
    return {};
  }

  /** After a call ran. Returns a hint to add to the result, if any. */
  record(name: string, args: unknown, ok: boolean, output: string, mutated = false): string | undefined {
    const key = stableKey(name, args);
    const fp = fingerprint(output);
    const before = this.identical(key, ok).filter((h) => h.fingerprint === fp);
    this.history.push({ key, ok, fingerprint: fp, epoch: this.epoch });
    if (this.history.length > 60) this.history.shift();
    if (ok && mutated) this.epoch += 1;
    this.failStreak = ok ? 0 : this.failStreak + 1;

    if (!ok && before.length >= 1) {
      return 'Hint: you made exactly this call before and it failed the same way. Do not repeat it unchanged; change the arguments or the approach.';
    }
    if (!ok && this.failStreak >= 4) {
      return `Hint: ${this.failStreak} calls in a row have failed. Stop and rethink: re-read the error and the file you are working on, then take a different approach.`;
    }
    if (ok && !mutated && before.length >= 2) {
      return 'Hint: you already made this exact call several times with the same result. Nothing has changed; use the result you have and move on.';
    }
    return undefined;
  }
}
