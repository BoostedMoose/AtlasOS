// Codex as a plain chat model: its own app-server process, and for every answer a fresh ephemeral thread that is
// isolated from everything Codex normally brings along (`isolatedDynamicTools`, no environments): no shell, no file
// access, no MCP servers, no AGENTS.md, nothing saved. The conversation goes in as a transcript, so it does not
// matter which model wrote the earlier answers. The only tools it can get are the caller's own (`dynamicTools`), which
// run here, not in Codex. Codex's own web search does not exist in such a thread, whatever web_search says; without the
// isolation it comes with a shell. A read-only sandbox in an empty folder, refused requests and a stop at the first
// step with any other tool guard against a Codex version that ignores the isolation.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Json } from '@atlas/protocol';
import type { ChatResult, ChatTool, CodexChat, ModelChoice } from '../../kernel/services.ts';
import { codexInput } from '../attachments/image.ts';
import { renderPrompt } from '../local/claudemap.ts';
import { AppServer } from './rpc.ts';
import { APPROVAL_METHODS, approvalAnswer, turnErrorText } from './map.ts';

const IDLE_STOP_MS = 10 * 60_000;
/** nothing heard from Codex for this long: give up (models reason silently for minutes) */
const SILENCE_MS = 5 * 60_000;
/** thread items that are talk; anything else would be a tool */
const TALK = new Set(['userMessage', 'agentMessage', 'reasoning', 'contextCompaction', 'hookPrompt']);

export class CodexChatError extends Error {
  code: 'aborted' | 'failed' | 'timeout';
  constructor(code: CodexChatError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

/** Notifications of one turn → text, reasoning and how it ended. */
export class CodexAnswer {
  private text: string[] = [];
  private reasoning: string[] = [];
  private streamed = new Set<string>();
  private lastText?: string;
  private lastThought?: string;
  private onDelta?: (t: string) => void;
  private onThinking?: (t: string) => void;
  private tools: Set<string>;
  usage = { promptTokens: 0, completionTokens: 0, cachedTokens: 0 };
  turnId?: string;

  /** `tools`: names of those the thread was given */
  constructor(onDelta?: (t: string) => void, onThinking?: (t: string) => void, tools: string[] = []) {
    this.onDelta = onDelta;
    this.onThinking = onThinking;
    this.tools = new Set(tools);
  }

  private write(id: string, t: string) {
    if (!t) return;
    const piece = this.lastText !== undefined && this.lastText !== id ? `\n\n${t}` : t;
    this.lastText = id;
    this.text.push(piece);
    this.onDelta?.(piece);
  }

  private think(part: string, t: string) {
    if (!t) return;
    const piece = this.lastThought !== undefined && this.lastThought !== part ? `\n\n${t}` : t;
    this.lastThought = part;
    this.reasoning.push(piece);
    this.onThinking?.(piece);
  }

  /** Returns `done` when the turn is over, `error` when it failed or tried to use a tool. */
  push(method: string, p: any): { done?: boolean; error?: string } | undefined {
    switch (method) {
      case 'turn/started':
        this.turnId = p.turn?.id ?? this.turnId;
        return undefined;
      case 'item/started':
        if (!p.item?.type || TALK.has(p.item.type) || (p.item.type === 'dynamicToolCall' && this.tools.has(p.item.tool))) return undefined;
        return { error: `Codex tried to use a tool this chat does not have (${p.item.type}), so the answer was stopped.` };
      case 'item/agentMessage/delta':
        this.streamed.add(p.itemId);
        this.write(p.itemId, String(p.delta ?? ''));
        return undefined;
      case 'item/reasoning/summaryTextDelta':
        this.streamed.add(p.itemId);
        this.think(`${p.itemId}/${p.summaryIndex ?? 0}`, String(p.delta ?? ''));
        return undefined;
      case 'item/completed': {
        const i = p.item;
        if (!i?.id || this.streamed.has(i.id)) return undefined;
        if (i.type === 'agentMessage') this.write(i.id, String(i.text ?? ''));
        else if (i.type === 'reasoning' && Array.isArray(i.summary)) i.summary.forEach((s: unknown, n: number) => this.think(`${i.id}/${n}`, String(s ?? '')));
        return undefined;
      }
      case 'thread/tokenUsage/updated': {
        const t = p.tokenUsage?.total;
        if (t) this.usage = { promptTokens: t.inputTokens ?? 0, completionTokens: t.outputTokens ?? 0, cachedTokens: t.cachedInputTokens ?? 0 };
        return undefined;
      }
      case 'turn/completed': {
        const failed = turnErrorText(p.turn ?? {});
        return failed ? { error: failed } : { done: true };
      }
      default:
        return undefined;
    }
  }

  result(): Pick<ChatResult, 'content' | 'reasoning' | 'toolCalls' | 'usage'> {
    const reasoning = this.reasoning.join('').trim();
    return { content: this.text.join('').trim(), ...(reasoning ? { reasoning } : {}), toolCalls: [], usage: this.usage };
  }
}

export interface CodexChatDeps {
  path: () => string;
  /** configured model; '' = Codex's own default */
  model: () => string;
  dataDir: () => string;
  ready: CodexChat['ready'];
  /** account limits reported during a chat */
  limits: (params: unknown) => void;
  log: (...a: unknown[]) => void;
}

/** The parameters that leave a thread without any tool but the given ones; checked on the wire against codex-cli 0.179. */
export function isolatedThread(cwd: string, system: string, model?: string, tools: ChatTool[] = []) {
  return {
    cwd, ephemeral: true, isolatedDynamicTools: true, environments: [],
    dynamicTools: tools.map((t) => ({ type: 'function', name: t.function.name, description: t.function.description, inputSchema: t.function.parameters })),
    sandbox: 'read-only', approvalPolicy: 'untrusted', approvalsReviewer: 'user', config: { web_search: 'disabled' },
    baseInstructions: system || 'You are a helpful assistant in a conversation.',
    developerInstructions: `${tools.length ? `This is a conversation. Your only tools are ${tools.map((t) => t.function.name).join(' and ')}; there are no files and no shell.` : 'This is a conversation without tools: answer in text.'} Earlier messages, if any, are given as a transcript.`,
    ...(model ? { model } : {}),
  };
}

export function createCodexChat(deps: CodexChatDeps) {
  interface Live { asm: CodexAnswer; settle: (e?: Error) => void; arm: () => void; run?: Parameters<CodexChat['chat']>[0]['runTool'] }
  const live = new Map<string, Live>();
  let known: { at: number; models: ModelChoice[]; standard?: string } | undefined;
  let idle: NodeJS.Timeout | undefined;

  const folder = () => { const d = join(deps.dataDir(), 'chat-empty'); mkdirSync(d, { recursive: true }); return d; };

  const server = new AppServer({
    path: deps.path, version: '0.1.0', log: deps.log, experimental: true, cwd: folder,
    events: {
      notification(method, p) {
        if (method === 'account/rateLimits/updated') { deps.limits(p); return; }
        const l = live.get(p?.threadId);
        if (!l) return;
        l.arm();
        const r = l.asm.push(method, p);
        if (r?.error) l.settle(new CodexChatError('failed', r.error));
        else if (r?.done) l.settle();
      },
      async request(method, p) {
        if (APPROVAL_METHODS.has(method)) return approvalAnswer(method, false, p, 'A chat has no such tool.');
        const l = method === 'item/tool/call' ? live.get(p?.threadId) : undefined;
        if (!l?.run) throw new Error('A chat has no such tool.');
        try {
          const r = await l.run(String(p.tool), p.arguments && typeof p.arguments === 'object' && !Array.isArray(p.arguments) ? p.arguments as Record<string, Json> : {});
          if (live.get(p.threadId) === l) l.arm();
          return { contentItems: [{ type: 'inputText', text: r.text }], success: !r.failed };
        } catch (e) {
          l.settle(e as Error);
          throw e;
        }
      },
      exit({ code, signal, expected }) {
        for (const l of [...live.values()]) l.settle(new CodexChatError('failed', expected ? 'Stopped.' : `Codex stopped unexpectedly (exit ${code ?? signal}).`));
      },
    },
  });

  function rest() {
    clearTimeout(idle);
    idle = setTimeout(() => { if (!live.size) server.stop().catch(() => {}); }, IDLE_STOP_MS);
    idle.unref();
  }

  async function list() {
    if (known && Date.now() - known.at < 3_600_000) return known;
    const r = await server.request<any>('model/list', {}, 30_000);
    rest();
    const rows: any[] = (r?.data ?? []).filter((m: any) => m?.model && !m.hidden);
    known = {
      at: Date.now(),
      models: rows.map((m) => ({ id: String(m.model), name: String(m.displayName || m.model), ...(m.description ? { note: String(m.description) } : {}), think: true, images: (m.inputModalities ?? ['text', 'image']).includes('image') })),
      standard: rows.find((m) => m.isDefault)?.model,
    };
    return known;
  }

  const service: CodexChat = {
    ready: deps.ready,
    async models() {
      const l = await list();
      return { models: l.models, default: deps.model() || l.standard };
    },
    async chat(req) {
      if (req.signal?.aborted) throw new CodexChatError('aborted', 'Stopped.');
      const { system, prompt, images } = renderPrompt(req.messages, 'Assistant');
      const started = Date.now();
      const tools = req.runTool ? req.tools ?? [] : [];
      const thread = await server.request<any>('thread/start', isolatedThread(folder(), system, req.model || deps.model() || undefined, tools));
      const threadId: string = thread.thread.id;
      const asm = new CodexAnswer(req.onDelta, req.onThinking, tools.map((t) => t.function.name));
      let timer: NodeJS.Timeout | undefined;
      let onAbort = () => {};
      try {
        await new Promise<void>((resolve, reject) => {
          const settle = (e?: Error) => (e ? reject(e) : resolve());
          const arm = () => { clearTimeout(timer); timer = setTimeout(() => settle(new CodexChatError('timeout', 'Codex did not answer in time.')), SILENCE_MS); };
          live.set(threadId, { asm, settle, arm, ...(tools.length ? { run: req.runTool } : {}) });
          onAbort = () => settle(new CodexChatError('aborted', 'Stopped.'));
          req.signal?.addEventListener('abort', onAbort, { once: true });
          if (req.signal?.aborted) { onAbort(); return; }
          arm();
          server.request<any>('turn/start', {
            threadId, input: codexInput(prompt, images),
            // these models always reason; without `think` as little as possible, and not shown
            ...(req.think ? { summary: 'auto' } : { summary: 'none', effort: 'low' }),
          }).then((r) => { asm.turnId ??= r?.turn?.id; }, settle);
        });
      } catch (e) {
        if (asm.turnId && server.running) server.request('turn/interrupt', { threadId, turnId: asm.turnId }, 10_000).catch(() => {});
        throw e;
      } finally {
        clearTimeout(timer);
        req.signal?.removeEventListener('abort', onAbort);
        live.delete(threadId);
        if (server.running) server.request('thread/unsubscribe', { threadId }, 10_000).catch(() => {});
        rest();
      }
      return { ...asm.result(), finishReason: 'stop', seconds: Math.round((Date.now() - started) / 100) / 10, model: thread.model ?? req.model };
    },
  };

  return {
    service,
    /** the settings changed: the next answer starts Codex again */
    reset() { known = undefined; if (!live.size) server.stop().catch(() => {}); },
    async stop() { clearTimeout(idle); await server.stop(); },
  };
}
