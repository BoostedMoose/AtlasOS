// Mapping between the OpenAI-style chat AtlasOS speaks (messages with tool calls and tool results) and a
// Claude Code turn: the conversation becomes a system prompt plus one prompt, Claude's streamed message
// becomes a ChatResult, and the next request of the same run is recognised as the answer to its tool calls.
import type { Json } from '@atlas/protocol';
import type { ChatMessage, ChatResult, ImagePart } from '../../kernel/services.ts';

const HISTORY_RESULT_CHARS = 400;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}… (${s.length - n} more characters)` : s);

function calls(msg: ChatMessage, indent: string, results: Map<string, string>, resultChars: number, name: string): string[] {
  return (msg.tool_calls ?? []).flatMap((c) => {
    const out = [`${indent}${name} called ${c.function.name} ${c.function.arguments || '{}'}`];
    const r = results.get(c.id);
    if (r !== undefined) out.push(`${indent}  result: ${clip(r, resultChars)}`);
    return out;
  });
}

function transcript(msgs: ChatMessage[], resultChars: number, name: string, asker: string): string {
  const results = new Map(msgs.filter((m) => m.role === 'tool' && m.tool_call_id).map((m) => [m.tool_call_id!, m.content]));
  const lines: string[] = [];
  for (const m of msgs) {
    if (m.role === 'user') lines.push(`${asker}: ${m.content}`);
    else if (m.role === 'assistant') {
      if (m.content.trim()) lines.push(`${name}: ${m.content.trim()}`);
      lines.push(...calls(m, '  ', results, resultChars, name));
    }
  }
  return lines.join('\n');
}

/** The system prompt and the one prompt a fresh Claude Code turn gets for these messages.
 *  Earlier turns become a transcript; the last owner message is the prompt; what was already done for it
 *  in this run (tool calls and results after it) is listed so Claude continues instead of repeating.
 *  `name`: what the assistant is called in the transcript; `asker`: who writes to it. */
export function renderPrompt(messages: ChatMessage[], name = 'Atlas', asker = 'Owner'): { system: string; prompt: string; images: ImagePart[] } {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const rest = messages.filter((m) => m.role !== 'system');
  let last = -1;
  for (let i = rest.length - 1; i >= 0; i--) if (rest[i]!.role === 'user') { last = i; break; }
  const before = last >= 0 ? rest.slice(0, last) : rest;
  const after = last >= 0 ? rest.slice(last + 1) : [];
  const parts: string[] = [];
  if (before.length) parts.push(`<earlier_conversation>\n${transcript(before, HISTORY_RESULT_CHARS, name, asker)}\n</earlier_conversation>`);
  if (last >= 0) parts.push(rest[last]!.content);
  if (after.length) {
    parts.push(`<already_done_for_this_message>\n${transcript(after, 6000, name, asker)}\n</already_done_for_this_message>\nContinue from there; do not repeat calls that already ran.`);
  } else if (last < 0) {
    parts.push('Continue.');
  }
  // the text names each picture where it belongs; the pictures themselves go beside the prompt
  return { system, prompt: parts.join('\n\n'), images: rest.flatMap((m) => m.images ?? []) };
}

/** Streamed Messages API events of one Claude message → the parts of a ChatResult. */
export class StepAssembler {
  private text: string[] = [];
  private reasoning: string[] = [];
  private blocks = new Map<number, { kind: 'text' | 'tool' | 'thinking' | 'other'; id?: string; name?: string; json: string; input?: unknown }>();
  private order: number[] = [];
  private stopReason: string | null = null;
  private inputTokens = 0;
  private cacheRead = 0;
  private cacheWrite = 0;
  private outputTokens = 0;
  private textBlocks = new Set<number>();
  private thinkingBlocks = new Set<number>();
  private onDelta?: (text: string) => void;
  private onThinking?: (text: string) => void;
  private prefix: string;
  firstTokenAt?: number;
  finished = false;

  constructor(onDelta?: (text: string) => void, prefix = '', onThinking?: (text: string) => void) {
    this.onDelta = onDelta;
    this.onThinking = onThinking;
    this.prefix = prefix;
  }

  /** true once the message is complete */
  push(ev: any): boolean {
    if (!ev || typeof ev !== 'object') return false;
    switch (ev.type) {
      case 'message_start': {
        const u = ev.message?.usage ?? {};
        this.inputTokens = Number(u.input_tokens) || 0;
        this.cacheRead = Number(u.cache_read_input_tokens) || 0;
        this.cacheWrite = Number(u.cache_creation_input_tokens) || 0;
        this.outputTokens = Number(u.output_tokens) || 0;
        return false;
      }
      case 'content_block_start': {
        const b = ev.content_block ?? {};
        const kind = b.type === 'text' ? 'text' : b.type === 'tool_use' ? 'tool' : b.type === 'thinking' ? 'thinking' : 'other';
        this.blocks.set(ev.index, { kind, id: b.id, name: b.name, json: '', input: b.input });
        this.order.push(ev.index);
        if (kind === 'text' && typeof b.text === 'string' && b.text) this.write(ev.index, b.text);
        if (kind === 'thinking' && typeof b.thinking === 'string' && b.thinking) this.think(ev.index, b.thinking);
        return false;
      }
      case 'content_block_delta': {
        const b = this.blocks.get(ev.index);
        const d = ev.delta ?? {};
        if (!b) return false;
        if (d.type === 'text_delta' && typeof d.text === 'string') this.write(ev.index, d.text);
        else if (d.type === 'thinking_delta' && typeof d.thinking === 'string' && d.thinking) this.think(ev.index, d.thinking);
        else if (d.type === 'input_json_delta' && typeof d.partial_json === 'string') b.json += d.partial_json;
        return false;
      }
      case 'message_delta': {
        if (ev.delta?.stop_reason) this.stopReason = ev.delta.stop_reason;
        const u = ev.usage ?? {};
        if (u.output_tokens !== undefined) this.outputTokens = Number(u.output_tokens) || this.outputTokens;
        if (u.input_tokens) this.inputTokens = Number(u.input_tokens);
        if (u.cache_read_input_tokens) this.cacheRead = Number(u.cache_read_input_tokens);
        if (u.cache_creation_input_tokens) this.cacheWrite = Number(u.cache_creation_input_tokens);
        return false;
      }
      case 'message_stop':
        this.finished = true;
        return true;
      default:
        return false;
    }
  }

  private write(index: number, t: string) {
    this.firstTokenAt ??= Date.now();
    let piece = t;
    if (!this.textBlocks.has(index)) {
      this.textBlocks.add(index);
      if (this.text.join('').trim()) piece = `\n\n${t}`;
    }
    this.text.push(piece);
    this.onDelta?.(piece);
  }

  /** Reasoning blocks are separated by a blank line, like text blocks. */
  private think(index: number, t: string) {
    this.firstTokenAt ??= Date.now();
    const piece = !this.thinkingBlocks.has(index) && this.reasoning.length ? `\n\n${t}` : t;
    this.thinkingBlocks.add(index);
    this.reasoning.push(piece);
    this.onThinking?.(piece);
  }

  get toolCallCount() {
    return [...this.blocks.values()].filter((b) => b.kind === 'tool').length;
  }

  result(): Pick<ChatResult, 'content' | 'toolCalls' | 'usage' | 'finishReason' | 'reasoning'> {
    const toolCalls: ChatResult['toolCalls'] = [];
    for (const i of this.order) {
      const b = this.blocks.get(i)!;
      if (b.kind !== 'tool' || !b.id) continue;
      const name = b.name && this.prefix && b.name.startsWith(this.prefix) ? b.name.slice(this.prefix.length) : b.name ?? '';
      let args: Record<string, Json> = {};
      let error: string | undefined;
      const raw = b.json || (b.input && typeof b.input === 'object' ? JSON.stringify(b.input) : '');
      if (raw.trim()) {
        try {
          const v = JSON.parse(raw);
          if (v && typeof v === 'object' && !Array.isArray(v)) args = v;
          else error = 'The arguments must be a JSON object.';
        } catch {
          error = `The arguments could not be read as JSON: ${raw.slice(0, 200)}`;
        }
      }
      toolCalls.push({ id: b.id, name, arguments: args, raw, ...(error ? { error } : {}) });
    }
    const finishReason = this.stopReason === 'tool_use' ? 'tool_calls' : this.stopReason === 'max_tokens' ? 'length' : this.stopReason === 'end_turn' || this.stopReason === 'stop_sequence' ? 'stop' : this.stopReason ?? undefined;
    const reasoning = this.reasoning.join('').trim();
    return {
      content: this.text.join('').trim(),
      ...(reasoning ? { reasoning } : {}),
      toolCalls,
      usage: { promptTokens: this.inputTokens + this.cacheRead + this.cacheWrite, completionTokens: this.outputTokens, cachedTokens: this.cacheRead },
      finishReason,
    };
  }
}

const same = (a: ChatMessage, b: ChatMessage) => JSON.stringify(a) === JSON.stringify(b);

/** Is `next` the request that follows `known` in the same run, answering the tool calls `pending`?
 *  Then the results by call id (a call without a result gets an error), plus any text the caller added
 *  after the results (e.g. "no more tools"), which goes with the last result. Otherwise undefined. */
export function continuation(known: ChatMessage[], pending: string[], next: ChatMessage[]): { results: Map<string, string>; note?: string } | undefined {
  if (!pending.length || next.length <= known.length) return undefined;
  for (let i = 0; i < known.length; i++) if (!same(known[i]!, next[i]!)) return undefined;
  const tail = next.slice(known.length);
  const head = tail[0]!;
  if (head.role !== 'assistant' || !head.tool_calls?.length) return undefined;
  const ids = head.tool_calls.map((c) => c.id);
  if (ids.length !== pending.length || !pending.every((id) => ids.includes(id))) return undefined;
  const results = new Map<string, string>();
  const notes: string[] = [];
  for (const m of tail.slice(1)) {
    if (m.role === 'tool' && m.tool_call_id && ids.includes(m.tool_call_id)) results.set(m.tool_call_id, m.content);
    else if (m.role === 'user') notes.push(m.content);
    else return undefined;
  }
  for (const id of ids) if (!results.has(id)) results.set(id, JSON.stringify({ error: 'This call was not run.' }));
  return notes.length ? { results, note: notes.join('\n') } : { results };
}

/** The JSON object in a model answer that may wrap it in a code fence or a sentence. */
export function extractJson(text: string): string | null {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { JSON.parse(t); return t; } catch { /* look inside */ }
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  const inner = t.slice(a, b + 1);
  try { JSON.parse(inner); return inner; } catch { return null; }
}
