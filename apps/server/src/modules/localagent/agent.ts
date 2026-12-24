// One local agent session: the loop of model call → tool calls → results, with steering
// (send, interrupt, stop), context management and persistence for resume after a restart.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Json } from '@atlas/protocol';
import type { ImagePart, ChatResult, LocalModel, RunContext, RunHandle } from '../../kernel/services.ts';
import type { Log } from '../../kernel/module.ts';
import { TokenCounter, compact, defaultLimits, entriesChars } from './context.ts';
import type { Entry } from './context.ts';
import { lineDiff } from './diff.ts';
import { normalise } from './edit.ts';
import { LiveItem } from '../agents/live.ts';
import { LoopGuard } from './guard.ts';
import { NUDGE, systemPrompt, taskMessage } from './prompt.ts';
import { chatTools, resolvePath, runTool, show, validate } from './tools.ts';
import type { ToolEnv, ToolOutcome } from './tools.ts';
import type { ShellInfo } from './shell.ts';
import { firstLine, trimMiddle } from './trim.ts';

export interface AgentDeps {
  model(): LocalModel | undefined;
  /** folder for saved conversations */
  dir: string;
  contextTokens: number;
  shell: ShellInfo;
  env: NodeJS.ProcessEnv;
  rg?: string;
  log: Log;
  /** model calls per owner message before the agent pauses */
  maxSteps?: number;
  /** answer tokens per model call */
  maxOutput?: number;
  temperature?: number;
  /** how long to wait for an unavailable model before pausing */
  modelWaitMs?: number;
}

interface Saved {
  v: 1;
  id: string;
  cwd: string;
  entries: Entry[];
  plan?: string;
  changed: string[];
  /** content of changed files before the session first changed them ('' = did not exist) */
  originals?: [string, string][];
  charsPerToken: number;
  steps: number;
  inputTokens: number;
  outputTokens: number;
  savedAt: number;
}

const CUT_OFF = (max: number) =>
  `Not run: your answer was cut off at the output limit (about ${max} tokens per answer, thinking included) before this call was complete, so nothing was done. ` +
  'Write less per answer: think briefly, and write a long file in parts (write_file with the first ~150 lines, then write_file with append: true for each further part).';

/** changes to these need no review or test run before finishing */
const DOCS = /\.(md|markdown|txt|rst|adoc)$/i;

const TOOLS = chatTools();
const TOOLS_CHARS = JSON.stringify(TOOLS).length;

/** Thinking may arrive as a separate field or inline in <think> tags. */
export function splitThinking(result: Pick<ChatResult, 'content'> & { reasoning?: string }): { text: string; thinking: string } {
  let text = result.content ?? '';
  let thinking = result.reasoning ?? '';
  const m = text.match(/^\s*<think>([\s\S]*?)(<\/think>|$)/);
  if (m) {
    thinking = [thinking, m[1].trim()].filter(Boolean).join('\n');
    text = text.slice(m[0].length);
  }
  return { text: text.trim(), thinking: thinking.trim() };
}

/** Make sure stored tool-call arguments are a JSON object (the chat template reads them as one). */
function safeArguments(raw: string, parsed: Record<string, Json> | undefined): string {
  try {
    const v = JSON.parse(raw);
    if (v && typeof v === 'object' && !Array.isArray(v)) return raw;
  } catch { /* not JSON */ }
  if (parsed && Object.keys(parsed).length) return JSON.stringify(parsed);
  return JSON.stringify({ _invalid: raw.slice(0, 400) });
}

/** A session saved while a tool ran has calls without results; the chat template needs every call answered. */
export function answerOpenCalls(entries: Entry[]): Entry[] {
  const out: Entry[] = [];
  for (let i = 0; i < entries.length; i++) {
    out.push(entries[i]);
    const calls = entries[i].msg.tool_calls;
    if (!calls?.length) continue;
    const answered = new Set<string>();
    while (i + 1 < entries.length && entries[i + 1].msg.role === 'tool') {
      answered.add(entries[i + 1].msg.tool_call_id ?? '');
      out.push(entries[++i]);
    }
    for (const c of calls) {
      if (!answered.has(c.id)) out.push({ msg: { role: 'tool', tool_call_id: c.id, content: 'Not run: the session was stopped before this call finished.' }, meta: { tool: c.function.name, brief: c.function.name, ok: false } });
    }
  }
  return out;
}

const isAbort = (e: unknown) => (e as { code?: string })?.code === 'aborted' || (e as Error)?.name === 'AbortError' || /abort/i.test(String((e as Error)?.message ?? ''));
const isContext = (e: unknown) => (e as { code?: string })?.code === 'context' || /context|too long|exceed|n_ctx/i.test(String((e as Error)?.message ?? ''));

export class LocalSession {
  private run: RunContext;
  private deps: AgentDeps;
  private entries: Entry[] = [];
  private queue: { text: string; images?: ImagePart[] }[] = [];
  private plan?: string;
  private changed = new Set<string>();
  private counter = new TokenCounter();
  private guard = new LoopGuard();
  private turnAbort?: AbortController;
  private ended = false;
  private wake?: () => void;
  private steps = 0;
  private inputTokens = 0;
  private outputTokens = 0;
  private editedSinceCheck = false;
  /** code was changed during the current owner message; its first finish gets a review of the diff */
  private codeChangedThisTurn = false;
  private reviewed = false;
  private originals = new Map<string, string>();
  private interrupted = false;
  /** reasoning and text of the answer being written */
  private live?: { thinking: LiveItem; text: LiveItem };
  /** see CompactInput.floor */
  private compactFloor = 0;
  private resolveDone!: () => void;
  private rejectDone!: (e: Error) => void;
  readonly done: Promise<void>;
  private readonly maxSteps: number;
  private readonly maxOutput: number;

  constructor(run: RunContext, deps: AgentDeps) {
    this.run = run;
    this.deps = deps;
    this.maxSteps = deps.maxSteps ?? 60;
    this.maxOutput = deps.maxOutput ?? 4096;
    this.done = new Promise((res, rej) => { this.resolveDone = res; this.rejectDone = rej; });
    run.signal.addEventListener('abort', () => this.end('stopped'), { once: true });
  }

  private get file() {
    return join(this.deps.dir, `${this.run.session.id}.json`);
  }

  private get limits() {
    return defaultLimits(this.deps.contextTokens, this.maxOutput);
  }

  handle(): RunHandle {
    return {
      send: async (text, images) => {
        if (this.ended) throw new Error('This session has ended.');
        this.queue.push({ text, images });
        this.wake?.();
      },
      interrupt: async () => {
        if (!this.turnAbort) return;
        this.interrupted = true;
        this.turnAbort.abort();
      },
      stop: async () => this.end('stopped'),
      done: this.done,
    };
  }

  /** Build or restore the conversation and start the loop. */
  begin() {
    const system = systemPrompt({ cwd: this.run.cwd, shell: this.deps.shell, contextTokens: this.deps.contextTokens, maxOutput: this.maxOutput });
    const pictures = this.run.images?.length ? { images: this.run.images } : {};
    const files = this.run.files && this.run.prompt.endsWith(this.run.files) ? this.run.files : undefined;
    const restored = this.run.resume ? this.restore(this.run.resume) : undefined;
    if (restored) {
      this.entries = answerOpenCalls([{ msg: { role: 'system', content: system } }, ...restored.entries.slice(1)]);
      this.plan = restored.plan;
      this.changed = new Set(restored.changed);
      this.originals = new Map(restored.originals ?? []);
      this.counter = new TokenCounter(restored.charsPerToken);
      this.steps = restored.steps;
      this.inputTokens = restored.inputTokens;
      this.outputTokens = restored.outputTokens;
      this.entries.push({ msg: { role: 'user', content: this.run.prompt, ...pictures }, meta: { owner: true } });
    } else {
      if (this.run.resume) this.run.emit({ type: 'system', text: 'The earlier conversation of this session could not be restored; starting from this message.' });
      const maxTaskChars = Math.floor(this.limits.promptTokens * 0.25 * this.counter.charsPerToken);
      this.entries = [
        { msg: { role: 'system', content: system } },
        // attached files were already cut to this model; only the start context is shortened here
        { msg: { role: 'user', content: files ? `${taskMessage(this.run.prompt.slice(0, -files.length).trimEnd(), this.run.task, maxTaskChars)}\n\n${files}` : taskMessage(this.run.prompt, this.run.task, maxTaskChars), ...pictures } },
      ];
    }
    const loaded = this.deps.model()?.info?.().model;
    const model = this.run.session.model || (loaded ? loaded.split(/[\\/]/).pop()!.replace(/(-\d{5}-of-\d{5})?\.gguf$/i, '') : undefined);
    this.run.patch({ nativeId: this.run.session.id, model });
    void this.main();
  }

  private restore(id: string): Saved | undefined {
    const file = join(this.deps.dir, `${id}.json`);
    if (!existsSync(file)) return undefined;
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8')) as Saved;
      return saved.v === 1 && Array.isArray(saved.entries) && saved.entries.length >= 2 ? saved : undefined;
    } catch (e) {
      this.deps.log.warn(`saved session ${id} unreadable:`, (e as Error).message);
      return undefined;
    }
  }

  private persist() {
    const saved: Saved = {
      v: 1, id: this.run.session.id, cwd: this.run.cwd, entries: this.entries, plan: this.plan, changed: [...this.changed], originals: [...this.originals],
      charsPerToken: this.counter.charsPerToken, steps: this.steps, inputTokens: this.inputTokens, outputTokens: this.outputTokens, savedAt: Date.now(),
    };
    try {
      mkdirSync(this.deps.dir, { recursive: true });
      const tmp = this.file + '.tmp';
      writeFileSync(tmp, JSON.stringify(saved));
      renameSync(tmp, this.file);
    } catch (e) {
      this.deps.log.warn('could not save session:', (e as Error).message);
    }
  }

  private end(state: 'stopped' | 'finished') {
    if (this.ended) return;
    this.ended = true;
    this.turnAbort?.abort();
    this.wake?.();
    this.persist();
    // The runtime marks a session finished when done resolves, unless it is no longer live: say stopped first.
    if (state === 'stopped' && this.run.session.state !== 'finished' && this.run.session.state !== 'failed') this.run.patch({ state: 'stopped' });
    this.resolveDone();
  }

  private async main() {
    try {
      let first = true;
      while (!this.ended) {
        if (!first && !this.queue.length) {
          if (!this.ended) this.run.patch({ state: 'idle', step: 'waiting for the owner' });
          await new Promise<void>((res) => { this.wake = res; if (this.queue.length || this.ended) res(); });
          this.wake = undefined;
          continue;
        }
        first = false;
        await this.turn();
      }
    } catch (e) {
      this.deps.log.error('local agent failed:', e);
      this.ended = true;
      this.persist();
      this.rejectDone(e instanceof Error ? e : new Error(String(e)));
    }
  }

  private takeQueue() {
    for (const m of this.queue.splice(0)) this.entries.push({ msg: { role: 'user', content: m.text, ...(m.images?.length ? { images: m.images } : {}) }, meta: { owner: true } });
  }

  private compactIfNeeded(force = false) {
    const r = compact({
      entries: this.entries, fixedChars: TOOLS_CHARS, counter: this.counter, limits: this.limits,
      plan: this.plan, changed: [...this.changed].map((f) => show(this.run.cwd, f)), force, floor: this.compactFloor,
    });
    if (!r.changed) return;
    this.entries = r.entries;
    this.compactFloor = r.after + this.limits.promptTokens * 0.15;
    this.run.emit({ type: 'system', text: `Context compacted: about ${r.before} → ${r.after} tokens (${r.stubbed} old results shortened, ${r.folded} old steps summarised).` });
  }

  /** One owner message worth of work: model and tools until finish, a question, the step limit or an interrupt. */
  private async turn() {
    let nudged = false;
    let retried = false;
    let downSince: number | undefined;
    this.interrupted = false;
    this.codeChangedThisTurn = false;
    this.reviewed = false;
    this.run.patch({ state: 'running', step: 'thinking' });
    for (let step = 0; step < this.maxSteps && !this.ended; step++) {
      this.takeQueue();
      this.compactIfNeeded();
      this.turnAbort = new AbortController();
      const model = await this.waitForModel(this.turnAbort.signal);
      if (this.ended) return;
      if (!model) {
        if (this.interrupted) {
          this.run.emit({ type: 'system', text: 'Interrupted. Send a message to continue.' });
          return;
        }
        const why = this.deps.model()?.info?.().reason ?? 'the local model module is not loaded';
        this.run.emit({ type: 'error', text: `The local model is not available: ${why} Send a message to continue once it is back.` });
        return;
      }

      const result = await this.call(model, this.turnAbort.signal).catch((e: Error) => e);
      if (this.ended) return;
      if (result instanceof Error) {
        if (this.interrupted || isAbort(result)) {
          this.run.emit({ type: 'system', text: 'Interrupted. Send a message to continue.' });
          return;
        }
        if (!retried && isContext(result)) {
          retried = true;
          this.compactIfNeeded(true);
          step--;
          continue;
        }
        if ((result as { code?: string }).code === 'down' && Date.now() - (downSince ??= Date.now()) < (this.deps.modelWaitMs ?? 180_000)) {
          // the model server is restarting: wait for it like waitForModel does
          this.run.patch({ step: 'waiting for the local model' });
          await new Promise((r) => setTimeout(r, 5000));
          step--;
          continue;
        }
        if (!retried) {
          retried = true;
          await new Promise((r) => setTimeout(r, 3000));
          step--;
          continue;
        }
        this.run.emit({ type: 'error', text: `The local model failed: ${result.message}. Send a message to try again.` });
        return;
      }
      retried = false;
      downSince = undefined;

      const outcome = await this.handleResult(result, nudged);
      this.persist();
      if (outcome === 'nudged') nudged = true;
      if (outcome === 'stop' || this.ended) return;
      if (this.interrupted) {
        this.run.emit({ type: 'system', text: 'Interrupted. Send a message to continue.' });
        return;
      }
    }
    if (!this.ended) {
      this.run.emit({ type: 'system', text: `Paused after ${this.maxSteps} steps. Send "continue" to let it go on, or a new instruction.` });
      this.entries.push({ msg: { role: 'user', content: `You have used ${this.maxSteps} steps on this instruction. Before continuing, check whether your approach works.` }, meta: { nudge: true } });
      this.persist();
    }
  }

  /** The model, waiting up to modelWaitMs for it to come back (a restart of the model server, the GPU briefly taken). */
  private async waitForModel(signal: AbortSignal): Promise<LocalModel | undefined> {
    const wait = this.deps.modelWaitMs ?? 180_000;
    const until = Date.now() + wait;
    const poll = Math.min(5000, Math.max(20, wait / 5));
    let told = false;
    for (;;) {
      const model = this.deps.model();
      if (model?.available()) {
        if (told) this.run.patch({ step: 'thinking' });
        return model;
      }
      if (signal.aborted || this.ended || Date.now() > until) return undefined;
      if (!told) { told = true; this.run.patch({ step: 'waiting for the local model' }); }
      await new Promise<void>((res) => {
        const t = setTimeout(res, poll);
        signal.addEventListener('abort', () => { clearTimeout(t); res(); }, { once: true });
      });
    }
  }

  private async call(model: LocalModel, signal: AbortSignal): Promise<ChatResult> {
    const messages = this.entries.map((e) => e.msg);
    const chars = entriesChars(this.entries) + TOOLS_CHARS;
    // Thinking and text grow in the run while the model writes; the map shows which of the two it is.
    let phase = '';
    const enter = (next: string) => { if (phase !== next) { phase = next; this.run.patch({ step: next }); } };
    const live = this.live = { thinking: new LiveItem(this.run, 'thinking'), text: new LiveItem(this.run, 'assistant') };
    let result: ChatResult;
    try {
      result = await model.chat({
        messages, tools: TOOLS, maxTokens: this.maxOutput, temperature: this.deps.temperature ?? 0.6, signal, purpose: 'agent',
        ...(this.run.model ? { model: this.run.model } : {}), ...(this.run.think !== undefined ? { think: this.run.think } : {}),
        onThinking: (d) => { enter('thinking'); live.thinking.push(d); },
        onDelta: (d) => { if (d.trim()) enter('writing'); live.text.push(d); },
      });
    } catch (e) {
      // keep what was written before it broke off
      live.thinking.finish();
      live.text.finish();
      throw e;
    }
    this.steps += 1;
    this.inputTokens += result.usage.promptTokens;
    this.outputTokens += result.usage.completionTokens;
    this.counter.calibrate(chars, result.usage.promptTokens);
    this.run.patch({
      usage: { inputTokens: this.inputTokens, outputTokens: this.outputTokens, turns: this.steps },
      context: { tokens: result.usage.promptTokens + result.usage.completionTokens, window: this.deps.contextTokens },
    });
    return result;
  }

  /** Record the answer, run its tool calls. */
  private async handleResult(result: ChatResult, nudged: boolean): Promise<'continue' | 'nudged' | 'stop'> {
    const { text, thinking } = splitThinking(result);
    const live = this.live ?? { thinking: new LiveItem(this.run, 'thinking'), text: new LiveItem(this.run, 'assistant') };
    this.live = undefined;
    live.thinking.finish(thinking);
    live.text.finish(text);
    const cutOff = result.finishReason ? result.finishReason === 'length' : result.usage.completionTokens >= this.maxOutput - 8;

    if (!result.toolCalls.length) {
      this.entries.push({ msg: { role: 'assistant', content: text } });
      if (cutOff) {
        this.entries.push({ msg: { role: 'user', content: CUT_OFF(this.maxOutput).replace(/^Not run: your answer/, 'Your answer').replace(' before this call was complete, so nothing was done', '') }, meta: { nudge: true } });
        return 'continue';
      }
      if (this.queue.length) return 'continue';
      const asks = /\?\s*$/.test(text) || /\?[^\n]*$/.test(text.split('\n').filter(Boolean).pop() ?? '');
      if (nudged || asks) return 'stop';
      this.entries.push({ msg: { role: 'user', content: NUDGE }, meta: { nudge: true } });
      this.run.emit({ type: 'system', text: 'Reminded the agent to use a tool or finish.' });
      return 'nudged';
    }

    // An answer cut off at the output limit ends inside its last call: that call is incomplete even if
    // its JSON could be repaired, so it must not run (a write would leave a truncated file).
    const calls = result.toolCalls.map((c, i, all) => {
      const truncated = cutOff && i === all.length - 1;
      return {
        ...c,
        id: c.id || `call_${this.steps}_${i}`,
        error: truncated ? CUT_OFF(this.maxOutput) : c.error,
        safe: truncated ? JSON.stringify({ _cut_off: (c.raw ?? '').slice(0, 200) }) : safeArguments(c.raw ?? JSON.stringify(c.arguments ?? {}), c.arguments),
      };
    });
    this.entries.push({
      msg: { role: 'assistant', content: text, tool_calls: calls.map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: c.safe } })) },
    });

    let finished: string | undefined;
    for (const c of calls) {
      if (this.ended) return 'stop';
      if (this.interrupted) {
        this.entries.push({ msg: { role: 'tool', tool_call_id: c.id, content: 'Not run: the owner interrupted.' }, meta: { tool: c.name, brief: c.name, ok: false } });
        continue;
      }
      const out = await this.execute(c);
      if (out.finish !== undefined) finished = out.finish;
    }
    if (finished !== undefined) {
      this.run.emit({ type: 'result', text: finished || 'Finished without a summary.' });
      this.run.patch({ step: 'finished' });
      this.end('finished');
      return 'stop';
    }
    return 'continue';
  }

  private async execute(c: { id: string; name: string; arguments: Record<string, Json>; raw: string; error?: string }): Promise<ToolOutcome> {
    const checked = c.error
      ? { error: c.error.startsWith('Not run:') ? c.error : `The call could not be read: ${c.error} Received: ${c.raw.slice(0, 200)}. Call the tool again with a valid JSON object.` }
      : validate(c.name, c.arguments ?? {}, c.raw);
    const files = 'args' in checked && typeof checked.args.path === 'string' ? [resolvePath(this.run.cwd, checked.args.path)] : undefined;
    const item = this.run.emit({ type: 'tool', tool: { name: c.name, input: ('args' in checked ? checked.args : { raw: c.raw.slice(0, 2000) }) as Json, status: 'running', files } });

    let outcome: ToolOutcome;
    let hint: string | undefined;
    if ('error' in checked) {
      outcome = { ok: false, brief: `${c.name} (bad arguments)`, output: checked.error };
    } else {
      const verdict = this.guard.check(c.name, checked.args);
      if (verdict.block) {
        outcome = { ok: false, brief: `${c.name} (blocked repeat)`, output: verdict.block };
      } else {
        this.run.patch({ step: firstLine(`${c.name} ${String(checked.args.path ?? checked.args.command ?? checked.args.pattern ?? '')}`, 60) });
        if (files && (c.name === 'edit_file' || c.name === 'write_file')) this.remember(files[0]);
        outcome = await runTool(c.name, checked.args, this.toolEnv());
        if (!outcome.denied) hint = this.guard.record(c.name, checked.args, outcome.ok, outcome.output, outcome.mutated);
        if (outcome.mutated) {
          if ((outcome.files ?? []).some((f) => !DOCS.test(f))) { this.editedSinceCheck = true; this.codeChangedThisTurn = true; }
          for (const f of outcome.files ?? []) this.changed.add(f);
        }
        if (c.name === 'run_command') this.editedSinceCheck = false;
        if (outcome.plan) this.plan = outcome.plan;
        if (outcome.finish !== undefined && this.codeChangedThisTurn && !this.reviewed) {
          this.reviewed = true;
          outcome = { ok: false, brief: 'finish (review first)', output: this.reviewRequest() };
        }
      }
    }

    const status: 'ok' | 'error' | 'denied' = outcome.denied ? 'denied' : outcome.ok ? 'ok' : 'error';
    item.tool = { ...item.tool!, status, output: trimMiddle(outcome.output, 20_000), files: outcome.files ?? files };
    this.run.update(item);
    const content = (outcome.ok || outcome.denied ? outcome.output : `Error: ${outcome.output}`) + (hint ? `\n\n${hint}` : '');
    this.entries.push({ msg: { role: 'tool', tool_call_id: c.id, content }, meta: { tool: c.name, brief: outcome.brief, ok: outcome.ok } });
    return outcome;
  }

  /** Keep a file's content from before the session first changed it, for the review diff. */
  private remember(file: string) {
    if (this.originals.has(file)) return;
    try {
      if (!existsSync(file)) { this.originals.set(file, ''); return; }
      if (statSync(file).size > 512 * 1024) return;
      this.originals.set(file, normalise(readFileSync(file, 'utf8')).text);
    } catch { /* unreadable: no diff for it */ }
  }

  /** The first finish after code changes: show the whole diff and ask for a review. */
  private reviewRequest(): string {
    const parts: string[] = [];
    for (const [file, before] of this.originals) {
      let after = '';
      try { after = existsSync(file) ? normalise(readFileSync(file, 'utf8')).text : ''; } catch { continue; }
      const d = lineDiff(before, after);
      if (d) parts.push(`--- ${show(this.run.cwd, file)}${before === '' ? ' (new file)' : ''}\n${trimMiddle(d, 4000, 0.5)}`);
    }
    const check = this.editedSinceCheck ? 'You changed code but ran no check since (tests, type check or build): run the relevant check. ' : '';
    return 'Not finished yet. ' + check +
      'Review your complete diff below. For every removed or changed line: is it intended and part of the task? Look for code lost in rewritten blocks, changed behaviour the task did not ask for, and leftovers. ' +
      'Fix what is wrong. If everything is right, call finish again.\n\n' + trimMiddle(parts.join('\n\n') || '(no differences)', 9000, 0.5);
  }

  private toolEnv(): ToolEnv {
    return {
      cwd: this.run.cwd, signal: this.turnAbort!.signal, shell: this.deps.shell, env: this.deps.env, rg: this.deps.rg,
      permit: (req) => this.run.permit(req),
    };
  }
}
