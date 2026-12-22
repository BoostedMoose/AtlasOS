// Context management for a 32k-token window. The conversation is a list of entries:
// [0] system prompt and [1] the task are pinned and never change; then groups of steps.
// When the estimate nears the limit, compaction runs once and frees a large share, so the
// model server's prompt cache stays valid for many steps afterwards:
//   1. old tool results become one-line stubs, long arguments of old calls are shortened;
//   2. if that is not enough, the oldest steps are folded into one notes entry
//      (what was done, the owner's words, the current plan, files changed).
// Recent steps are kept whole.
import type { ChatMessage } from '../../kernel/services.ts';
import { firstLine } from './trim.ts';

export interface EntryMeta {
  /** tool results: which tool, a short description of the call, and whether it worked */
  tool?: string;
  brief?: string;
  ok?: boolean;
  stubbed?: boolean;
  /** the notes entry that replaces folded steps */
  notes?: boolean;
  /** a message from the owner (kept in the notes when folded) */
  owner?: boolean;
  /** a hint from the harness (dropped without a trace when folded) */
  nudge?: boolean;
}

export interface Entry {
  msg: ChatMessage;
  meta?: EntryMeta;
}

/** Characters → tokens, calibrated against the prompt sizes the model server reports. */
export class TokenCounter {
  charsPerToken: number;
  constructor(charsPerToken = 3.2) {
    this.charsPerToken = charsPerToken;
  }
  tokens(chars: number): number {
    return Math.ceil(chars / this.charsPerToken);
  }
  /** after a request: chars sent and the prompt tokens the server counted */
  calibrate(chars: number, promptTokens: number) {
    if (!(promptTokens > 50) || !(chars > 200)) return;
    const seen = chars / promptTokens;
    if (seen < 1 || seen > 8) return;
    this.charsPerToken = this.charsPerToken * 0.4 + seen * 0.6;
  }
}

/** per-message overhead of the chat template, in characters */
const OVERHEAD = 16;

export function messageChars(m: ChatMessage): number {
  let n = OVERHEAD + (m.content?.length ?? 0);
  for (const c of m.tool_calls ?? []) n += OVERHEAD + c.function.name.length + c.function.arguments.length;
  return n;
}

export function entriesChars(entries: Entry[]): number {
  // a picture costs about as much as this many characters
  return entries.reduce((n, e) => n + messageChars(e.msg) + (e.msg.images?.length ?? 0) * 5000, 0);
}

export interface Limits {
  /** tokens the prompt may use (context minus room for the answer) */
  promptTokens: number;
  /** compact when the estimate passes this share of promptTokens */
  high: number;
  /** compact down to this share */
  low: number;
  /** recent groups that are never stubbed or folded */
  keepRecent: number;
}

export const defaultLimits = (contextTokens: number, maxOutput: number): Limits => ({
  promptTokens: Math.max(4000, contextTokens - maxOutput - 512),
  high: 0.8,
  low: 0.5,
  keepRecent: 4,
});

export interface CompactInput {
  entries: Entry[];
  /** characters of the tool schemas sent with every request */
  fixedChars: number;
  counter: TokenCounter;
  limits: Limits;
  /** the current plan (from update_plan), carried into the notes */
  plan?: string;
  /** files changed so far, carried into the notes */
  changed?: string[];
  /** compact even below the high mark (e.g. after the server refused a too-long prompt) */
  force?: boolean;
  /**
   * Do not compact below this size: the size after the last compaction plus a margin. A compaction that
   * could not free much then does not run again on every step, which would throw away the model
   * server's prompt cache each time.
   */
  floor?: number;
}

export interface CompactResult {
  entries: Entry[];
  changed: boolean;
  stubbed: number;
  folded: number;
  before: number;
  after: number;
}

const PINNED = 2;

/** Split the unpinned part into groups: one assistant message with its tool results, or one lone message. */
export function groups(entries: Entry[]): Entry[][] {
  const out: Entry[][] = [];
  for (const e of entries.slice(PINNED)) {
    if (e.meta?.notes) { out.push([e]); continue; }
    if (e.msg.role === 'tool' && out.length && out[out.length - 1][0].msg.role === 'assistant') out[out.length - 1].push(e);
    else out.push([e]);
  }
  return out;
}

const STUB_ARG = 240;

/** Shorten long string arguments of an old call (file contents of write_file, edit texts). */
export function shortenArguments(raw: string): string {
  let args: unknown;
  try { args = JSON.parse(raw); } catch { return raw.length > STUB_ARG ? JSON.stringify({ _shortened: raw.slice(0, STUB_ARG) }) : raw; }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return raw;
  let touched = false;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args as Record<string, unknown>)) {
    if (typeof v === 'string' && v.length > STUB_ARG) {
      out[k] = `${v.slice(0, 120)}… [${v.length} characters, shortened to save context]`;
      touched = true;
    } else out[k] = v;
  }
  return touched ? JSON.stringify(out) : raw;
}

function stub(e: Entry): Entry {
  const status = e.meta?.ok === false ? 'failed' : 'ok';
  const gist = firstLine(e.msg.content, 160);
  return {
    msg: { ...e.msg, content: `[Old result removed to save context. ${e.meta?.brief ?? e.meta?.tool ?? 'tool call'}: ${status}. ${gist ? 'It began: ' + gist : ''} Run the tool again if you need it.]` },
    meta: { ...e.meta, stubbed: true },
  };
}

function stubGroup(g: Entry[]): { group: Entry[]; count: number } {
  let count = 0;
  const group = g.map((e) => {
    if (e.msg.role === 'tool' && !e.meta?.stubbed && e.msg.content.length > 300) { count++; return stub(e); }
    if (e.msg.role === 'assistant' && e.msg.tool_calls?.length) {
      const calls = e.msg.tool_calls.map((c) => ({ ...c, function: { ...c.function, arguments: shortenArguments(c.function.arguments) } }));
      if (calls.some((c, i) => c.function.arguments !== e.msg.tool_calls![i].function.arguments)) {
        count++;
        return { ...e, msg: { ...e.msg, tool_calls: calls } };
      }
    }
    return e;
  });
  return { group, count };
}

/** One line per folded step for the notes. */
function noteLines(g: Entry[]): string[] {
  const lines: string[] = [];
  for (const e of g) {
    if (e.meta?.notes) continue;
    if (e.meta?.nudge) continue;
    if (e.msg.role === 'user') {
      if (e.meta?.owner) lines.push(`- The owner wrote: ${e.msg.content.slice(0, 1000)}`);
      continue;
    }
    if (e.msg.role === 'assistant') {
      const said = firstLine(e.msg.content, 200);
      if (said) lines.push(`- You noted: ${said}`);
      continue;
    }
    if (e.msg.role === 'tool') lines.push(`- ${e.meta?.brief ?? e.meta?.tool ?? 'tool'}: ${e.meta?.ok === false ? 'failed — ' + firstLine(e.msg.content.replace(/^\[Old result removed[^\]]*\]/, ''), 120) : 'ok'}`);
  }
  return lines;
}

const NOTES_HEAD = 'Context note from the harness: earlier steps of this session were removed to save space. Summary of them:';

function notesEntry(previous: Entry | undefined, folded: string[], plan?: string, changed?: string[]): Entry {
  const old = previous?.msg.content ?? '';
  const oldSteps = old.includes('\nSteps:\n') ? old.split('\nSteps:\n')[1].split('\n\n')[0].split('\n').filter(Boolean) : [];
  const steps = [...oldSteps, ...folded];
  const kept = steps.length > 40 ? ['- (older steps omitted)', ...steps.slice(-40)] : steps;
  const parts = [NOTES_HEAD, '\nSteps:\n' + kept.join('\n')];
  if (changed?.length) parts.push(`\nFiles you changed so far: ${changed.join(', ')}`);
  if (plan) parts.push(`\nYour current plan:\n${plan}`);
  parts.push('\nContinue the task from here. Re-read files you need; do not redo finished steps.');
  return { msg: { role: 'user', content: parts.join('\n') }, meta: { notes: true } };
}

/**
 * Bring the conversation under the low mark if it passed the high mark.
 * The system prompt and the task (entries 0 and 1) are never touched.
 */
export function compact(input: CompactInput): CompactResult {
  const { counter, limits, fixedChars } = input;
  const size = (es: Entry[]) => counter.tokens(entriesChars(es) + fixedChars);
  const before = size(input.entries);
  // the marks apply to the room left after what never shrinks (system prompt, task, tool schemas)
  const fixed = size(input.entries.slice(0, PINNED));
  const room = Math.max(0, limits.promptTokens - fixed);
  const high = fixed + room * limits.high;
  const low = fixed + room * limits.low;
  const none: CompactResult = { entries: input.entries, changed: false, stubbed: 0, folded: 0, before, after: before };
  const trigger = Math.min(Math.max(high, input.floor ?? 0), limits.promptTokens * 0.95);
  if (before <= trigger && !input.force) return none;

  const pinned = input.entries.slice(0, PINNED);
  const gs = groups(input.entries);
  const notesAt = gs.findIndex((g) => g[0].meta?.notes);
  let notes = notesAt >= 0 ? gs.splice(notesAt, 1)[0][0] : undefined;
  const lines: string[] = [];
  let stubbed = 0;
  let folded = 0;
  const currentNotes = () => (folded ? notesEntry(notes, lines, input.plan, input.changed) : notes);
  const assemble = () => [...pinned, ...(currentNotes() ? [currentNotes()!] : []), ...gs.flat()];

  // 1. stub results older than the protected recent steps; 2. fold the oldest steps into the notes.
  // If the recent steps alone are too big (a whole file read), protect fewer of them.
  const shrink = (keep: number) => {
    for (let i = 0; i < gs.length - keep; i++) {
      const r = stubGroup(gs[i]);
      gs[i] = r.group;
      stubbed += r.count;
    }
    while (gs.length > keep && size(assemble()) > low) {
      lines.push(...noteLines(gs.shift()!));
      folded++;
    }
    // a folded step must not leave a tool result without its call
    while (gs.length && gs[0][0].msg.role === 'tool') { lines.push(...noteLines(gs.shift()!)); folded++; }
  };
  shrink(limits.keepRecent);
  if (size(assemble()) > low) shrink(Math.min(2, limits.keepRecent));
  notes = currentNotes();
  const settle = () => [...pinned, ...(notes ? [notes] : []), ...gs.flat()];

  // 3. still too big for the window: stub recent results too, except the newest
  if (size(settle()) > limits.promptTokens * 0.9) {
    for (let i = 0; i < gs.length - 1; i++) {
      const r = stubGroup(gs[i]);
      gs[i] = r.group;
      stubbed += r.count;
    }
  }

  // 4. last resort: shorten the newest results
  let entries = settle();
  let cut = false;
  if (size(entries) > limits.promptTokens * 0.95) {
    cut = true;
    const room = Math.max(2000, (limits.promptTokens * 0.95 - size(entries.filter((e) => e.msg.role !== 'tool' || e.meta?.stubbed))) * counter.charsPerToken);
    const fresh = entries.filter((e) => e.msg.role === 'tool' && !e.meta?.stubbed);
    const each = Math.floor(room / Math.max(1, fresh.length));
    entries = entries.map((e) => (fresh.includes(e) && e.msg.content.length > each
      ? { ...e, msg: { ...e.msg, content: e.msg.content.slice(0, each) + '\n[… cut to fit the context window]' } }
      : e));
  }

  const changed = stubbed > 0 || folded > 0 || cut;
  return { entries: changed ? entries : input.entries, changed, stubbed, folded, before, after: changed ? size(entries) : before };
}
