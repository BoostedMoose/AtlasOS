// The shape of a chat: entries form a tree through `parent`. An edited message or a retried answer is a sibling of the
// old one, so nothing is lost; the conversation is the branch that ends in the chat's leaf.
import type { ChatEntry } from '@atlas/protocol';
import type { ChatMessage, ImagePart } from '../../kernel/services.ts';
import { IMAGE_TOKENS } from '../attachments/render.ts';
import { estimateTokens } from '../core/tools.ts';

/** The entry and everything it follows, first message first. */
export function branch(entries: ChatEntry[], leaf: string | null | undefined): ChatEntry[] {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const out: ChatEntry[] = [];
  const seen = new Set<string>();
  for (let e = leaf ? byId.get(leaf) : undefined; e && !seen.has(e.id); e = e.parent ? byId.get(e.parent) : undefined) {
    seen.add(e.id);
    out.unshift(e);
  }
  return out;
}

/** From an entry down to a leaf, always along the newest version. `entries` are in the order they were written. */
export function newestLeaf(entries: ChatEntry[], from: string): string {
  let at = from;
  for (let n = 0; n <= entries.length; n++) {
    const next = entries.findLast((e) => e.parent === at);
    if (!next) break;
    at = next.id;
  }
  return at;
}

/** The message an answer (or an error) belongs to; a message belongs to itself. */
export function messageOf(entries: ChatEntry[], id: string): ChatEntry | undefined {
  return branch(entries, id).findLast((e) => e.role === 'user');
}

/** What a model gets to see of a branch: messages and answers, no reasoning, no errors. When they do not fit in
 *  `budget` tokens the oldest are left out; `omitted` says how many. The last message always stays. */
export function toMessages(path: (ChatEntry & { images?: ImagePart[] })[], budget: number, system?: string): { messages: ChatMessage[]; omitted: number } {
  const talk = path.filter((e) => e.role !== 'error' && e.text.trim());
  let room = budget - (system ? estimateTokens(system) : 0);
  let first = talk.length;
  while (first > 0) {
    room -= estimateTokens(talk[first - 1]!.text) + (talk[first - 1]!.images?.length ?? 0) * IMAGE_TOKENS + 6;
    if (room < 0 && first < talk.length) break;
    first--;
  }
  // a conversation starts with a message, not with an answer to something the model cannot see
  if (first > 0) while (first < talk.length - 1 && talk[first]!.role !== 'user') first++;
  const messages: ChatMessage[] = [];
  const intro = [system, first > 0 ? `(The first ${first} messages of this conversation are left out: they do not fit.)` : ''].filter(Boolean).join('\n\n');
  if (intro) messages.push({ role: 'system', content: intro });
  for (const e of talk.slice(first)) {
    const role = e.role === 'user' ? 'user' as const : 'assistant' as const;
    const last = messages.at(-1);
    // two messages in a row (the first was not answered): some chat templates insist on alternating roles
    if (last?.role === role) {
      last.content += `\n\n${e.text}`;
      if (e.images?.length) last.images = [...(last.images ?? []), ...e.images];
    } else messages.push({ role, content: e.text, ...(e.images?.length ? { images: e.images } : {}) });
  }
  return { messages, omitted: first };
}
