// What an agent thinks or writes right now, for the map: the end of the text of a step that is being written. It is
// sent to the open browsers like the step itself and kept nowhere else: no event, no thing.
import type { Item, Voice } from '@atlas/protocol';
import { subagentId } from './activity.ts';

/** as much of the end as the map can show */
export const TAIL = 280;

export function voiceOf(item: Item, now = Date.now()): Voice | undefined {
  if ((item.type !== 'assistant' && item.type !== 'thinking') || !item.text?.trim()) return undefined;
  return {
    thing: item.parentItem ? subagentId(item.session, item.parentItem) : `agent:${item.session}`,
    phase: item.type === 'thinking' ? 'think' : 'write', text: item.text.slice(-TAIL), n: item.text.length, ts: now,
  };
}
