// A chat is a tree: an edited message or a retried answer stands beside the earlier one, nothing is overwritten.
// What is shown is one branch of it, from the first entry to the chat's leaf.
import type { ChatEntry } from '@atlas/protocol';

/** Parents of old records may be missing or unknown; such an entry counts as a first one. */
const parentOf = (e: ChatEntry, byId: Map<string, ChatEntry>) => (e.parent && byId.has(e.parent) ? e.parent : null);
const index = (entries: ChatEntry[]) => new Map(entries.map((e) => [e.id, e]));

/** The branch that ends in `leaf` (without one: in the newest entry), first entry first. */
export function branch(entries: ChatEntry[], leaf: string | undefined): ChatEntry[] {
  if (!entries.length) return [];
  const byId = index(entries);
  const newest = (list: ChatEntry[]) => list.reduce<ChatEntry | undefined>((a, b) => (!a || b.ts >= a.ts ? b : a), undefined);
  let end = (leaf ? byId.get(leaf) : undefined) ?? newest(entries)!;
  // an answer may arrive a moment before the chat names it as its leaf
  for (const seen = new Set<string>([end.id]); ;) {
    const next = newest(entries.filter((e) => parentOf(e, byId) === end.id));
    if (!next || seen.has(next.id)) break;
    seen.add(next.id);
    end = next;
  }
  const out: ChatEntry[] = [];
  const seen = new Set<string>();
  for (let e: ChatEntry | undefined = end; e && !seen.has(e.id);) {
    seen.add(e.id);
    out.unshift(e);
    const p = parentOf(e, byId);
    e = p ? byId.get(p) : undefined;
  }
  return out;
}

/** All versions of an entry, oldest first, itself included. An error stands in for an answer. */
export function versions(entries: ChatEntry[], entry: ChatEntry): ChatEntry[] {
  const byId = index(entries);
  const parent = parentOf(entry, byId);
  return entries.filter((e) => parentOf(e, byId) === parent && (e.role === 'user') === (entry.role === 'user')).sort((a, b) => a.ts - b.ts);
}
