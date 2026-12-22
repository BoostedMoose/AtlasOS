// Streaming chat completions (OpenAI-compatible SSE) assembled into one result: text deltas, reasoning
// (in its own field or as <think> in the text), tool calls built from deltas (or written as <tool_call>
// blocks in the text by servers that do not parse them), usage and the server's timings.
import type { Json } from '@atlas/protocol';
import { parseArgs } from './json.ts';

export interface ToolCallOut {
  id: string;
  name: string;
  arguments: Record<string, Json>;
  raw: string;
  /** set when the arguments could not be read; hand it back to the model as the tool result */
  error?: string;
}

export interface Assembled {
  content: string;
  reasoning: string;
  toolCalls: ToolCallOut[];
  finishReason: string | null;
  usage: { promptTokens: number; completionTokens: number; cachedTokens?: number };
  timings?: { promptPerSec?: number; predictedPerSec?: number; promptMs?: number; predictedMs?: number; cacheN?: number };
}

/** Yields the data payload of each server-sent event until [DONE]. */
export async function* sseData(body: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buf = '';
  let data: string[] = [];
  for await (const chunk of body) {
    buf += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).replace(/\r$/, '');
      buf = buf.slice(nl + 1);
      if (line === '') {
        if (data.length) {
          const payload = data.join('\n');
          data = [];
          if (payload.trim() === '[DONE]') return;
          yield payload;
        }
        continue;
      }
      if (line.startsWith(':')) continue;
      if (line.startsWith('data:')) data.push(line.slice(line[5] === ' ' ? 6 : 5));
    }
  }
  buf += decoder.decode();
  if (buf.startsWith('data:')) data.push(buf.slice(buf[5] === ' ' ? 6 : 5).replace(/\r?\n$/, ''));
  if (data.length) {
    const payload = data.join('\n');
    if (payload.trim() !== '[DONE]') yield payload;
  }
}

const TAGS = { think: ['<think>', '</think>'], tool: ['<tool_call>', '</tool_call>'] } as const;
type Mode = 'text' | 'think' | 'tool';

/** Splits streamed text into visible text, reasoning and tool-call blocks; holds back partial tags. */
export class TagFilter {
  visible = '';
  reasoning = '';
  toolBlocks: string[] = [];
  private mode: Mode = 'text';
  private pending = '';
  private block = '';
  private onText?: (t: string) => void;
  private onThinking?: (t: string) => void;

  constructor(onText?: (t: string) => void, onThinking?: (t: string) => void) {
    this.onText = onText;
    this.onThinking = onThinking;
  }

  private emit(t: string) {
    if (!t) return;
    this.visible += t;
    this.onText?.(t);
  }

  push(text: string) {
    this.pending += text;
    for (;;) {
      if (this.mode === 'text') {
        const lt = this.pending.indexOf('<');
        if (lt < 0) { this.emit(this.pending); this.pending = ''; return; }
        this.emit(this.pending.slice(0, lt));
        this.pending = this.pending.slice(lt);
        const open = [TAGS.think[0], TAGS.tool[0], TAGS.think[1]].find((t) => this.pending.startsWith(t));
        if (open === TAGS.think[0]) { this.mode = 'think'; this.pending = this.pending.slice(open.length); continue; }
        if (open === TAGS.tool[0]) { this.mode = 'tool'; this.block = ''; this.pending = this.pending.slice(open.length); continue; }
        if (open === TAGS.think[1]) {
          // reasoning written without an opening tag: what came before was thinking
          this.reasoning += this.visible;
          if (this.visible) this.onThinking?.(this.visible);
          this.visible = '';
          this.pending = this.pending.slice(open.length);
          continue;
        }
        if ([TAGS.think[0], TAGS.tool[0], TAGS.think[1]].some((t) => t.startsWith(this.pending))) return;
        this.emit('<');
        this.pending = this.pending.slice(1);
        continue;
      }
      const close = this.mode === 'think' ? TAGS.think[1] : TAGS.tool[1];
      const at = this.pending.indexOf(close);
      if (at >= 0) {
        this.take(this.pending.slice(0, at));
        this.pending = this.pending.slice(at + close.length);
        if (this.mode === 'tool') this.toolBlocks.push(this.block);
        this.mode = 'text';
        continue;
      }
      let keep = 0;
      for (let k = Math.min(close.length - 1, this.pending.length); k > 0; k--) {
        if (close.startsWith(this.pending.slice(-k))) { keep = k; break; }
      }
      this.take(this.pending.slice(0, this.pending.length - keep));
      this.pending = this.pending.slice(this.pending.length - keep);
      return;
    }
  }

  private take(t: string) {
    if (this.mode === 'think') { this.reasoning += t; if (t) this.onThinking?.(t); }
    else this.block += t;
  }

  finish() {
    if (this.mode === 'text') this.emit(this.pending);
    else this.take(this.pending);
    if (this.mode === 'tool' && this.block.trim()) this.toolBlocks.push(this.block);
    this.pending = '';
    this.mode = 'text';
  }
}

interface Pending { id?: string; name: string; args: string }

/** Feed it the parsed chunks of a streamed chat completion; read the result at the end. */
export class ChatAssembler {
  private filter: TagFilter;
  private reasoningField = '';
  private calls: Pending[] = [];
  private byIndex = new Map<number, Pending>();
  private finish: string | null = null;
  private usage: Assembled['usage'] = { promptTokens: 0, completionTokens: 0 };
  private timings?: Assembled['timings'];
  /** set after the first generated token, for a tokens/s estimate when the server sends no timings */
  firstTokenAt?: number;
  private onThinking?: (text: string) => void;

  constructor(onDelta?: (text: string) => void, onThinking?: (text: string) => void) {
    this.filter = new TagFilter(onDelta, onThinking);
    this.onThinking = onThinking;
  }

  push(chunk: unknown) {
    if (!chunk || typeof chunk !== 'object') return;
    const c = chunk as Record<string, any>;
    if (c.error) throw new Error(typeof c.error === 'string' ? c.error : c.error.message ?? JSON.stringify(c.error));
    if (c.usage) {
      this.usage = {
        promptTokens: Number(c.usage.prompt_tokens ?? this.usage.promptTokens) || 0,
        completionTokens: Number(c.usage.completion_tokens ?? this.usage.completionTokens) || 0,
        cachedTokens: c.usage.prompt_tokens_details?.cached_tokens ?? undefined,
      };
    }
    if (c.timings) {
      const t = c.timings;
      this.timings = { promptPerSec: t.prompt_per_second, predictedPerSec: t.predicted_per_second, promptMs: t.prompt_ms, predictedMs: t.predicted_ms, cacheN: t.cache_n };
    }
    const choice = Array.isArray(c.choices) ? c.choices[0] : undefined;
    if (!choice) return;
    if (choice.finish_reason) this.finish = choice.finish_reason;
    const d = choice.delta ?? choice.message ?? {};
    const reasoning = d.reasoning_content ?? d.reasoning ?? d.thinking;
    if (typeof reasoning === 'string' && reasoning) { this.firstTokenAt ??= Date.now(); this.reasoningField += reasoning; this.onThinking?.(reasoning); }
    if (typeof d.content === 'string' && d.content) { this.firstTokenAt ??= Date.now(); this.filter.push(d.content); }
    if (Array.isArray(d.tool_calls)) {
      this.firstTokenAt ??= Date.now();
      for (const [n, tc] of d.tool_calls.entries()) {
        const index: number = typeof tc.index === 'number' ? tc.index : n;
        let call = this.byIndex.get(index);
        if (!call || (tc.id && call.id && tc.id !== call.id)) {
          call = { id: tc.id, name: '', args: '' };
          this.byIndex.set(index, call);
          this.calls.push(call);
        }
        if (tc.id && !call.id) call.id = tc.id;
        if (tc.function?.name) call.name += tc.function.name;
        const a = tc.function?.arguments;
        if (typeof a === 'string') call.args += a;
        else if (a && typeof a === 'object') call.args += JSON.stringify(a);
      }
    }
  }

  result(): Assembled {
    this.filter.finish();
    const toolCalls: ToolCallOut[] = [];
    let n = 0;
    const add = (name: string, raw: string, id?: string) => {
      const parsed = parseArgs(raw);
      const out: ToolCallOut = { id: id || `call_${Date.now().toString(36)}_${n}`, name: name.trim(), arguments: parsed.ok ? parsed.value : {}, raw };
      if (!parsed.ok) out.error = parsed.error;
      if (!out.name) out.error = 'The tool call has no function name.';
      n++;
      toolCalls.push(out);
    };
    for (const c of this.calls) add(c.name, c.args, c.id);
    for (const block of this.filter.toolBlocks) {
      const parsed = parseArgs(block);
      if (parsed.ok && typeof parsed.value.name === 'string') {
        const a = parsed.value.arguments ?? parsed.value.parameters ?? {};
        add(parsed.value.name, typeof a === 'string' ? a : JSON.stringify(a));
      } else {
        add('', block);
        toolCalls[toolCalls.length - 1].error = `A tool call written as text could not be read: ${parsed.ok ? 'no "name"' : parsed.error}`;
      }
    }
    return {
      content: this.filter.visible.trim(),
      reasoning: (this.reasoningField + this.filter.reasoning).trim(),
      toolCalls,
      finishReason: this.finish,
      usage: this.usage,
      timings: this.timings,
    };
  }
}
