// How a turn of an agent ended, as far as the owner has to know: it failed, it asks something, it cannot go on
// by itself, or it is simply done.
import type { Item, Session } from '@atlas/protocol';

export type TurnEnd =
  | { outcome: 'failed' | 'stuck'; reason: string }
  | { outcome: 'question'; text: string }
  | { outcome: 'done' };

const LIST_LINE = /^\s*([-*•]|\d+[.)]|[A-Za-z][.)])\s+/;
/** what may follow a question mark at the end of a text: closing quotes, brackets, emphasis */
const ASKS = /[?？]["'”’»)\]*_`]*$/;
const MAX_TEXT = 700;

/** The question a text ends with, together with the paragraph it stands in; undefined when it does not end with one.
 *  Options listed below the question belong to it. */
export function closingQuestion(text: string | undefined): string | undefined {
  const lines = (text ?? '').trimEnd().split(/\r?\n/);
  let end = lines.length - 1;
  while (end >= 0 && (LIST_LINE.test(lines[end]) || !lines[end].trim())) end--;
  // a text that is only a list may still end with a question
  const last = ASKS.test(lines[lines.length - 1]?.trim() ?? '') ? lines.length - 1 : end;
  if (last < 0 || !ASKS.test(lines[last].trim())) return undefined;
  let from = last;
  while (from > 0 && lines[from - 1].trim()) from--;
  const out = lines.slice(from).join('\n').trim();
  if (out.length <= MAX_TEXT) return out;
  const rest = lines.slice(last).join('\n').trim();
  return rest.length <= MAX_TEXT ? rest : `…${rest.slice(-MAX_TEXT)}`;
}

/** Claude's own line at the end of a turn, not something the agent said */
// "Turn finished": what runs recorded before the line was renamed
const COUNTER = /^(Task|Turn) finished: \d+ steps/;

/** undefined: nothing to tell (the owner stopped or interrupted it). Steps of subagents do not speak for the session. */
export function turnEnd(session: Pick<Session, 'state' | 'step'>, items: Item[]): TurnEnd | undefined {
  if (session.state === 'stopped') return undefined;
  const own = items.filter((i) => !i.parentItem && i.type !== 'thinking' && !(i.type === 'result' && COUNTER.test(i.text ?? '')));
  const last = own.at(-1);
  const error = own.findLast((i) => i.type === 'error')?.text?.trim();
  if (session.state === 'failed') return { outcome: 'failed', reason: error || session.step || 'It ended with an error.' };
  if (last?.type === 'system' && /^Interrupted/.test(last.text ?? '')) return undefined;
  if (session.state === 'idle') {
    if (session.step === 'interrupted') return undefined;
    if (last?.type === 'error' || (last?.type === 'system' && /^Paused/.test(last.text ?? ''))) return { outcome: 'stuck', reason: last.text ?? '' };
  }
  const said = own.findLast((i) => i.type === 'assistant' || i.type === 'result');
  const question = closingQuestion(said?.text);
  return question ? { outcome: 'question', text: question } : { outcome: 'done' };
}
