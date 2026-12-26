// When a run pauses: at one of its limits, because the provider's subscription limit is reached, or on the owner's word. What
// it used is counted from the owner's last message, so writing to it or "Continue" grants another portion.
import type { LimitKind, RunLimits, RunPause, RunPortion, Session } from '@atlas/protocol';
import { limitWords } from '@atlas/protocol';

/** A tool that runs when time, cost or tokens are used up may end first, so that no build or test is cut off in the middle. */
export const GRACE_MS = 10 * 60_000;
/** the reset time is a promise to the second; asked too early, the provider refuses again */
export const RESET_MARGIN_MS = 60_000;

const tokensOf = (s: Pick<Session, 'usage'>) => (s.usage?.inputTokens ?? 0) + (s.usage?.outputTokens ?? 0);

/** The start of a portion: cost and tokens of a session run on, so where they stand now is remembered. */
export const newPortion = (s: Pick<Session, 'usage'>): RunPortion => ({ steps: 0, ms: 0, costUsd: s.usage?.costUsd ?? 0, tokens: tokensOf(s) });

/** What the run used of its portion. */
export function usedOf(s: Pick<Session, 'usage' | 'portion'>): RunPortion {
  const p = s.portion ?? { steps: 0, ms: 0, costUsd: 0, tokens: 0 };
  return { steps: p.steps, ms: p.ms, costUsd: Math.max(0, (s.usage?.costUsd ?? 0) - p.costUsd), tokens: Math.max(0, tokensOf(s) - p.tokens) };
}

export const limitsOf = (s: Pick<Session, 'limits'>, defaults: RunLimits | undefined): RunLimits => ({ ...defaults, ...s.limits });

/** The limit a run has reached. A step over it is one that has been asked for but not done. */
export function reached(s: Pick<Session, 'usage' | 'portion' | 'limits'>, defaults: RunLimits | undefined): LimitKind | undefined {
  const l = limitsOf(s, defaults), u = usedOf(s);
  if (l.steps && u.steps > l.steps) return 'steps';
  if (l.minutes && u.ms >= l.minutes * 60_000) return 'minutes';
  // a provider that names a cost is not measured in tokens as well
  if (s.usage?.costUsd !== undefined) return l.costUsd && u.costUsd >= l.costUsd ? 'costUsd' : undefined;
  return l.tokens && u.tokens >= l.tokens ? 'tokens' : undefined;
}

/** Limits as they come from the owner's form; what is left out follows the settings. */
export function readLimits(raw: unknown): RunLimits | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('"limits" must be an object: { steps, minutes, costUsd, tokens }.');
  const out: RunLimits = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!['steps', 'minutes', 'costUsd', 'tokens'].includes(k)) throw new Error(`"${k}" is not a limit of a run: steps, minutes, costUsd or tokens.`);
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`The limit "${k}" must be a number from 0 (no limit).`);
    out[k as LimitKind] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

/** "14:30", with the day when it is not within the next hours. In this computer's time, like the quiet hours. */
export function clock(at: number, now = Date.now()): string {
  const d = new Date(at), hm = d.toTimeString().slice(0, 5);
  return at - now < 20 * 3_600_000 ? hm : `${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}, ${hm}`;
}

/** Why it stands still, in a sentence. */
export function pauseText(p: RunPause, limits: RunLimits, now = Date.now()): string {
  if (p.why === 'owner') return 'The owner paused it.';
  if (p.why === 'subscription') {
    if (!p.until) return 'The subscription limit is reached. It can go on once the limit has reset.';
    return p.until > now ? `The subscription limit is reached. It resets at ${clock(p.until, now)}.` : 'The subscription limit was reached and has reset.';
  }
  const n = limits[p.why];
  return `It reached its limit of ${n ? limitWords(p.why, n) : p.why === 'costUsd' ? 'cost' : p.why} since your last message.`;
}

/** the same in a few words, for the map and lists */
export function pauseStep(p: RunPause, limits: RunLimits): string {
  if (p.why === 'owner') return 'paused by you';
  if (p.why === 'subscription') return p.until ? `paused until ${clock(p.until, p.at)}: subscription limit` : 'paused: subscription limit';
  const n = limits[p.why];
  return `paused: limit of ${n ? limitWords(p.why, n) : p.why} reached`;
}

/** Whether a run stopped by the subscription limit has to be told about, or let go, now. */
export const resetDue = (p: RunPause | undefined, now: number) => p?.why === 'subscription' && !p.told && !!p.until && p.until + RESET_MARGIN_MS <= now;
