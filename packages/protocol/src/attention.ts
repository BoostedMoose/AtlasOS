// How important an attention item is, in what order the owner sees it, and what a button does. One rule for the
// server (push, Atlas, lists) and the web app (panel, badges, phone bar). Items from before these fields existed
// carry none of them: everything here works from their kind then.
import type { AttentionItem } from './index.ts';

/** 1: work is blocked or something is failing now. 2: wants a decision soon. 3: good to know, nobody waits. */
export type AttentionLevel = 1 | 2 | 3;

export const SNOOZE_MS = 3 * 3_600_000;

type Ranked = Pick<AttentionItem, 'kind' | 'createdAt'> & Partial<AttentionItem>;

export function levelOf(a: Pick<AttentionItem, 'kind'> & Partial<AttentionItem>): AttentionLevel {
  if (a.level === 1 || a.level === 2 || a.level === 3) return a.level;
  if (a.kind === 'permission' || a.kind === 'question' || a.kind === 'reminder') return 1;
  if (a.kind === 'suggestion' || (a.kind === 'proposal' && a.data?.batch)) return 3;
  return 2;
}

/** Open and not put off for later. */
export const isShown = (a: Pick<AttentionItem, 'state'> & Partial<AttentionItem>, now = Date.now()) =>
  a.state === 'open' && !(a.snoozedUntil !== undefined && a.snoozedUntil > now);

/** Counts for badges and for "needs you": the owner's part is required. Level 3 never counts. */
export const needsYou = (a: AttentionItem, now = Date.now()) => isShown(a, now) && levelOf(a) <= 2;

/** Most urgent first. What blocks work: the one that runs out first, then the one waiting longest. The rest: newest first. */
export function compareAttention(a: Ranked, b: Ranked): number {
  const level = levelOf(a) - levelOf(b);
  if (level) return level;
  const ea = a.expiresAt ?? Infinity;
  const eb = b.expiresAt ?? Infinity;
  if (ea !== eb) return ea < eb ? -1 : 1;
  return levelOf(a) === 1 ? a.createdAt - b.createdAt : b.createdAt - a.createdAt;
}

/** The items the owner should see, in order. */
export const rankAttention = (items: Iterable<AttentionItem>, now = Date.now()): AttentionItem[] =>
  [...items].filter((a) => isShown(a, now)).sort(compareAttention);

/** `data.quiet`: the owner knows already, or an event of its own announces it: no push and no toast. */
export const isQuiet = (a: Partial<AttentionItem>) => a.data?.quiet === true;

/** now: sent at once. batched: collected for a moment, held back in quiet hours. never: only in the list. */
export function pushOf(a: Pick<AttentionItem, 'kind'> & Partial<AttentionItem>): 'now' | 'batched' | 'never' {
  if (isQuiet(a)) return 'never';
  const level = levelOf(a);
  return level === 1 ? 'now' : level === 2 ? 'batched' : 'never';
}

/** What pressing a button does: close the item, leave it open (the button only leads somewhere), or put it off. */
export function effectOf(a: Pick<AttentionItem, 'kind'> & Partial<AttentionItem>, option: string): 'close' | 'keep' | { snoozeMs: number } {
  const o = a.options?.find((x) => x.id === option);
  if (!o) return 'close';
  if (o.keep) return 'keep';
  if (o.snoozeMs) return { snoozeMs: o.snoozeMs };
  // buttons stored before they said what they do
  if (a.kind === 'review' || a.kind === 'proposal') {
    if (option === 'later') return { snoozeMs: SNOOZE_MS };
    if (option === 'open' && a.kind === 'proposal' && !a.data?.batch) return 'keep';
  }
  return 'close';
}
