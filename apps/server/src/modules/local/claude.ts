// Claude with the same chat() shape as the local model: messages and tools in, streamed text and tool calls
// out, the caller runs the tools and calls again with the results. Underneath, one Claude Code turn runs per
// owner request: its tool calls reach AtlasOS through the in-process tool server and wait there until the
// caller's next chat() brings their results; then the same turn goes on. A request that does not continue
// the running turn starts a new one with the conversation rendered into the prompt.
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { Json, ModelChoice } from '@atlas/protocol';
import type { ConfigStore } from '../../kernel/config.ts';
import type { Log } from '../../kernel/module.ts';
import type { ChatMessage, ChatResult, LocalModel } from '../../kernel/services.ts';
import { canStopThinking, claudeReachable, HOST_PREFIX, listModels, openToolSession, resolveExecutable } from '../claude/chat.ts';
import type { HostToolResult, ToolSession } from '../claude/chat.ts';
import { continuation, renderPrompt, StepAssembler } from './claudemap.ts';

export type ClaudeChatRequest = Parameters<LocalModel['chat']>[0];

export class ClaudeChatError extends Error {
  /** offline: no network; limit: subscription limit reached; unavailable: switched off or not installed */
  code: 'offline' | 'limit' | 'aborted' | 'failed' | 'unavailable' | 'timeout';
  constructor(code: ClaudeChatError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

/** the default small model: Atlas's work on Claude is routing, not coding */
export const DEFAULT_FALLBACK_MODEL = 'haiku';
/** a step may wait this long for Claude's first event, and this long between two events */
const FIRST_EVENT_MS = 120_000;
const EVENT_GAP_MS = 90_000;
/** newer models send the summary of their reasoning only when they have finished it: a long silence is normal then */
const THINKING_GAP_MS = 5 * 60_000;
/** output tokens allowed on top of the answer when the model reasons, so the answer is not cut off */
const THINKING_TOKENS = 16_000;
/** a turn with open tool calls waits this long for their results before it is closed */
const CONTINUE_MS = 5 * 60_000;
const MAX_TURNS = 12;

const ERRORS: Record<string, string> = {
  authentication_failed: 'Claude Code is not signed in or the login has expired. Run "claude" in a terminal and sign in again (/login).',
  oauth_org_not_allowed: 'This Claude account\'s organisation does not allow Claude Code.',
  account_on_hold: 'The Claude account is on hold.',
  verification_required: 'The Claude account needs verification; open claude.ai.',
  billing_error: 'Claude reports a billing problem with the account.',
  rate_limit: 'The Claude subscription limit is reached.',
  overloaded: 'Claude is overloaded right now; try again shortly.',
  max_output_tokens: 'The reply hit the output limit.',
};
const LIMIT_TEXT = /^(You've hit your|You've reached your|You're out of|Your org is out of usage)/;

interface Pending { id: string; name: string; args: Record<string, Json>; claimed: boolean; answer?: HostToolResult; deliver?: (r: HostToolResult) => void }
interface Waiter { name: string; args: Record<string, Json>; resolve: (r: HostToolResult) => void }
interface Step { asm: StepAssembler; started: number; resolve: (r: ChatResult) => void; reject: (e: Error) => void }

interface Live {
  n: number;
  /** purpose and conversation: only a request of the same one continues or replaces this turn */
  key: string;
  purpose: string;
  session: ToolSession;
  model: string;
  /** the full id Claude Code resolved the model to */
  modelId?: string;
  /** the model may reason in this turn (asked for, or it cannot be switched off) */
  thinks: boolean;
  known: ChatMessage[];
  pending: Pending[];
  waiters: Waiter[];
  step?: Step;
  closed: boolean;
  watchdog?: NodeJS.Timeout;
  idle?: NodeJS.Timeout;
  steps: number;
  errorText?: string;
  stderr: string;
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (b && typeof b === 'object' && (b as { type?: string }).type === 'text' ? String((b as { text?: string }).text ?? '') : '')).join('\n').trim();
}

export interface ClaudeChatDeps {
  config: ConfigStore;
  log: Log;
  /** working folder for the Claude Code process (nothing is read from it) */
  cwd: () => string;
  /** a step was answered: what it read and wrote */
  used?: (model: string, purpose: string, usage: ChatResult['usage']) => void;
}

export function createClaudeChat(deps: ClaudeChatDeps) {
  const { config, log } = deps;
  /** open turns; at most one per conversation waits for tool results */
  const lives = new Set<Live>();
  let count = 0;

  const keyOf = (req: ClaudeChatRequest) => `${req.purpose ?? 'other'}/${req.thread ?? ''}`;
  const modelOf = (req: ClaudeChatRequest) => req.model || config.value.core.fallbackModel || DEFAULT_FALLBACK_MODEL;

  function match(L: Live) {
    for (const w of [...L.waiters]) {
      const free = L.pending.filter((p) => !p.claimed && p.name === w.name);
      const p = free.find((x) => JSON.stringify(x.args) === JSON.stringify(w.args)) ?? free[0];
      if (!p) continue;
      p.claimed = true;
      p.deliver = w.resolve;
      L.waiters.splice(L.waiters.indexOf(w), 1);
      if (p.answer) w.resolve(p.answer);
    }
  }

  function arm(L: Live, ms: number) {
    clearTimeout(L.watchdog);
    if (!L.step) return;
    L.watchdog = setTimeout(() => fail(L, new ClaudeChatError('timeout', 'Claude did not answer in time.')), ms);
  }

  function close(L: Live) {
    if (L.closed) return;
    L.closed = true;
    clearTimeout(L.watchdog);
    clearTimeout(L.idle);
    for (const w of L.waiters) w.resolve({ text: 'The turn was closed before this call ran.', isError: true });
    for (const p of L.pending) if (p.deliver && !p.answer) p.deliver({ text: 'The turn was closed before this call ran.', isError: true });
    L.waiters = [];
    L.session.close();
    lives.delete(L);
  }

  function fail(L: Live, err: Error) {
    const step = L.step;
    L.step = undefined;
    close(L);
    step?.reject(err);
  }

  function finishStep(L: Live, fallbackText?: string) {
    const step = L.step;
    if (!step) return;
    L.step = undefined;
    clearTimeout(L.watchdog);
    L.steps++;
    const r = step.asm.result();
    if (!r.content && fallbackText) r.content = fallbackText;
    L.pending = r.toolCalls.map((c) => ({ id: c.id, name: c.name, args: c.arguments, claimed: false }));
    match(L);
    const seconds = Math.round((Date.now() - step.started) / 100) / 10;
    const writing = step.asm.firstTokenAt ? (Date.now() - step.asm.firstTokenAt) / 1000 : 0;
    const tokensPerSec = writing > 0.2 && r.usage.completionTokens > 1 ? Math.round((r.usage.completionTokens / writing) * 10) / 10 : undefined;
    if (r.toolCalls.length) {
      clearTimeout(L.idle);
      L.idle = setTimeout(() => close(L), CONTINUE_MS);
    }
    deps.used?.(L.modelId ?? L.model, L.purpose, r.usage);
    step.resolve({ ...r, seconds, tokensPerSec, model: L.modelId ?? L.model });
  }

  function handle(L: Live, m: SDKMessage) {
    if (L.step) arm(L, L.thinks ? THINKING_GAP_MS : EVENT_GAP_MS);
    switch (m.type) {
      case 'stream_event':
        if (m.parent_tool_use_id || !L.step) return;
        if (L.step.asm.push(m.event)) finishStep(L);
        return;
      case 'assistant':
        if (m.parent_tool_use_id) return;
        if (m.error) {
          L.errorText = m.error === 'model_not_found' ? `The Claude model "${L.model}" is not available to this account.` : ERRORS[m.error] ?? (textOf(m.message?.content) || `Claude reported an error (${m.error}).`);
          if (m.error === 'rate_limit') fail(L, new ClaudeChatError('limit', L.errorText));
        }
        return;
      case 'rate_limit_event': {
        const info = m.rate_limit_info;
        if (info.status === 'rejected') {
          const when = info.resetsAt ? ` It resets ${new Date(info.resetsAt * (info.resetsAt < 1e12 ? 1000 : 1)).toLocaleString()}.` : '';
          fail(L, new ClaudeChatError('limit', `${ERRORS.rate_limit}${when}`));
        } else if (info.status === 'allowed_warning') {
          log.warn(`Claude subscription limit warning (${info.rateLimitType ?? 'limit'}${info.utilization !== undefined ? `, ${Math.round(info.utilization * (info.utilization <= 1 ? 100 : 1))}% used` : ''})`);
        }
        return;
      }
      case 'system':
        if (m.subtype === 'init') {
          L.modelId = m.model || undefined;
          const foreign = (m.tools ?? []).filter((t) => !t.startsWith(HOST_PREFIX));
          if (foreign.length) log.warn(`Claude Code offers more than the AtlasOS tools: ${foreign.join(', ')}`);
          if (m.apiKeySource && m.apiKeySource !== 'none') log.warn(`Claude Code uses an API key (${m.apiKeySource}) instead of the subscription login.`);
        } else if (m.subtype === 'api_retry') {
          if (m.error === 'rate_limit') fail(L, new ClaudeChatError('limit', ERRORS.rate_limit!));
          else if (m.error === 'authentication_failed') fail(L, new ClaudeChatError('failed', ERRORS.authentication_failed!));
          else if (m.error_status === null && m.attempt >= 2) fail(L, new ClaudeChatError('offline', 'Claude cannot be reached: no network connection.'));
        }
        return;
      case 'result': {
        let input = 0, cached = 0, output = 0;
        for (const u of Object.values(m.modelUsage ?? {})) {
          input += (u.inputTokens ?? 0) + (u.cacheReadInputTokens ?? 0) + (u.cacheCreationInputTokens ?? 0);
          cached += u.cacheReadInputTokens ?? 0;
          output += u.outputTokens ?? 0;
        }
        log.info(`Claude turn ${L.n} (${L.model}): ${m.num_turns} model calls, ${(m.duration_ms / 1000).toFixed(1)} s, ${input} tokens read (${cached} cached), ${output} written, about $${(m.total_cost_usd ?? 0).toFixed(4)} at API prices`);
        if (!L.step) return;
        const text = m.subtype === 'success' ? m.result : '';
        if (m.subtype === 'success' && !m.is_error) { finishStep(L, text); return; }
        const why = L.errorText ?? (m.subtype === 'success' ? m.result : (m.errors ?? []).join(' ')) ?? m.subtype;
        fail(L, new ClaudeChatError(LIMIT_TEXT.test(why) ? 'limit' : 'failed', why || 'Claude ended the turn with an error.'));
        return;
      }
      default:
        return;
    }
  }

  async function pump(L: Live) {
    try {
      for await (const m of L.session.messages) {
        if (L.closed) break;
        handle(L, m);
      }
      if (L.step) fail(L, new ClaudeChatError('failed', L.errorText ?? 'Claude Code ended without an answer.'));
    } catch (e) {
      if (L.closed) return;
      const detail = L.stderr.trim().split('\n').filter(Boolean).slice(-2).join(' ');
      fail(L, new ClaudeChatError('failed', `Claude Code stopped unexpectedly: ${(e as Error).message}${detail ? ` (${detail.slice(0, 300)})` : ''}`));
    } finally {
      close(L);
    }
  }

  function open(req: ClaudeChatRequest): Live {
    const { system, prompt, images } = renderPrompt(req.messages, req.purpose === 'chat' ? 'Assistant' : 'Atlas', req.purpose === 'service' ? 'Service' : 'Owner');
    const model = modelOf(req);
    const thinks = !!req.think || !canStopThinking(model);
    const L = {} as Live;
    Object.assign(L, { n: ++count, key: keyOf(req), purpose: req.purpose ?? 'other', model, thinks, known: req.messages, pending: [], waiters: [], closed: false, steps: 0, stderr: '' });
    L.session = openToolSession({
      executable: config.value.providers.claude.path,
      model,
      system,
      prompt,
      images,
      tools: (req.tools ?? []).map((t) => ({ name: t.function.name, description: t.function.description, parameters: t.function.parameters })),
      onCall: (name, args) => new Promise<HostToolResult>((resolve) => {
        if (L.closed) { resolve({ text: 'The turn is closed.', isError: true }); return; }
        L.waiters.push({ name, args, resolve });
        match(L);
      }),
      cwd: deps.cwd(),
      maxTurns: MAX_TURNS,
      think: !!req.think,
      maxOutputTokens: req.maxTokens && thinks ? req.maxTokens + THINKING_TOKENS : req.maxTokens,
      stderr: (d) => { L.stderr = (L.stderr + d).slice(-4000); },
    });
    lives.add(L);
    return L;
  }

  async function chat(req: ClaudeChatRequest): Promise<ChatResult> {
    if (req.signal?.aborted) throw new ClaudeChatError('aborted', 'Stopped.');
    const key = keyOf(req);
    const waiting = [...lives].filter((x) => x.key === key && !x.closed && !x.step && x.pending.length);
    let current: Live | undefined;
    let cont: ReturnType<typeof continuation> = undefined;
    for (const x of waiting) {
      cont = continuation(x.known, x.pending.map((p) => p.id), req.messages);
      if (cont) { current = x; break; }
    }
    let L: Live;
    if (current && cont) {
      L = current;
      clearTimeout(L.idle);
      L.known = req.messages;
      const last = L.pending[L.pending.length - 1];
      for (const p of L.pending) {
        let text = cont.results.get(p.id) ?? JSON.stringify({ error: 'This call was not run.' });
        if (cont.note && p === last) text += `\n\n${cont.note}`;
        p.answer = { text, isError: text.startsWith('{"error"') };
        p.deliver?.(p.answer);
      }
    } else {
      for (const x of waiting) close(x);
      if (!config.value.providers.claude.enabled) throw new ClaudeChatError('unavailable', 'Claude is switched off in the settings (Settings → Models).');
      try {
        L = open(req);
      } catch (e) {
        throw new ClaudeChatError('unavailable', (e as Error).message);
      }
    }
    const fresh = !cont;
    return new Promise<ChatResult>((resolve, reject) => {
      // a turn that has given its answer only reports its usage and ends by itself
      const onAbort = () => { if (L.step || L.pending.length) fail(L, new ClaudeChatError('aborted', 'Stopped.')); };
      req.signal?.addEventListener('abort', onAbort, { once: true });
      const done = () => req.signal?.removeEventListener('abort', onAbort);
      L.step = {
        asm: new StepAssembler(req.onDelta, HOST_PREFIX, req.onThinking),
        started: Date.now(),
        // while its tool calls run, a stop still has to end the turn
        resolve: (r) => { if (!r.toolCalls.length) done(); resolve(r); },
        reject: (e) => { done(); reject(e); },
      };
      arm(L, FIRST_EVENT_MS);
      if (fresh) void pump(L);
    });
  }

  /** Whether Claude can stand in now, and why not in plain words. */
  async function ready(): Promise<{ ok: boolean; reason?: string; offline?: boolean }> {
    const c = config.value.providers.claude;
    if (!c.enabled) return { ok: false, reason: 'Claude is switched off in the settings (Settings → Models).' };
    if (!resolveExecutable(c.path)) return { ok: false, reason: `Claude Code was not found${c.path ? ` at "${c.path}"` : ''}.` };
    if (!(await claudeReachable())) return { ok: false, offline: true, reason: 'There is no network connection, so Claude cannot be reached.' };
    return { ok: true };
  }

  let known: { at: number; path: string; models: ModelChoice[] } | undefined;
  /** Models for a picker: what Claude Code offers this login, or the usual aliases when it does not say. */
  async function models(): Promise<ModelChoice[]> {
    const path = config.value.providers.claude.path;
    if (known && known.path === path && Date.now() - known.at < 3_600_000) return known.models;
    try {
      const list = await listModels(path, deps.cwd());
      if (list.length) { known = { at: Date.now(), path, models: list }; return list; }
    } catch (e) {
      log.warn('the Claude models could not be listed:', (e as Error).message);
    }
    return ['Haiku', 'Sonnet', 'Opus'].map((name) => ({ id: name.toLowerCase(), name, think: true, images: true }));
  }

  return {
    chat,
    ready,
    models,
    model: () => config.value.core.fallbackModel || DEFAULT_FALLBACK_MODEL,
    stop: () => { for (const x of [...lives]) close(x); },
  };
}
