// Codex adapter: one `codex app-server` child process (JSON-RPC over stdio) serves every Codex session AtlasOS
// starts. Approvals go through the harness (run.permit), account limits feed the limits gauge, and an observer
// shows sessions started elsewhere (VS Code, terminal) from their rollout files, view-only.
import { existsSync, statSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { Item, Json, LimitGauge, Session } from '@atlas/protocol';
import { defineModule } from '../../kernel/module.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { tokenPurpose } from '../../kernel/services.ts';
import type { ImagePart, AgentProvider, RunContext, RunHandle } from '../../kernel/services.ts';
import { actOf } from '../agents/act.ts';
import { activityOf } from '../agents/activity.ts';
import { codexInput } from '../attachments/image.ts';
import { imageType } from '../attachments/read.ts';
import { showImages } from '../attachments/seen.ts';
import { MAX_BYTES } from '../attachments/store.ts';
import { createCodexChat } from './chat.ts';
import { AppServer, resolveCodex, runCodex } from './rpc.ts';
import type { RpcId } from './rpc.ts';
import { APPROVAL_METHODS, approvalAnswer, approvalToTool, codexImages, gaugesFromRateLimits, imageViewPath, mapItem, mergeRateLimits, turnErrorText } from './map.ts';
import type { CodexItem } from './map.ts';
import { readGrowth, readThreadNames, recentRollouts, RolloutParser } from './rollout.ts';
import type { RolloutChange, TrackedFile } from './rollout.ts';
import { since } from '../usage/ledger.ts';

/** must match clientInfo.name in rpc.ts: Codex records it as the originator of threads AtlasOS starts */
const ORIGINATOR = 'atlasos';
const LIMITS_EVERY_MS = 5 * 60_000;
const IDLE_STOP_MS = 30 * 60_000;
const OBSERVE_EVERY_MS = 3000;
const OBSERVE_RECENT_MS = 24 * 3600_000;
const OBSERVE_MAX_FILES = 30;
/** an observed turn without a write for this long is no longer shown as running */
const OBSERVE_STALE_MS = 10 * 60_000;
const UPDATE_THROTTLE_MS = 300;

type Sandbox = 'workspace-write' | 'read-only';
interface AccountState { ok: boolean; reason?: string; kind?: string; plan?: string; at: number }

interface Entry {
  item?: Item;
  codex: CodexItem;
  /** streamed text or command output */
  buf: string;
  /** index of the reasoning summary part being streamed */
  part?: number;
  /** a subagent's step: the item that started the subagent */
  parentItem?: string;
  timer?: NodeJS.Timeout;
}

/** what a subagent is called: its path in the session, else the first words of its task */
function helperName(codex: CodexItem): string {
  const path = typeof codex.agentPath === 'string' ? codex.agentPath.split('/').pop()?.replace(/_/g, ' ') : '';
  const line = path || String(codex.prompt ?? '').split('\n').map((l) => l.trim()).find(Boolean) || '';
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

function signInHint(path: string) {
  const cmd = resolveCodex(path).file === path && !isAbsolute(path) ? `${path} login` : `"${path}" login`;
  return `Codex is not signed in. Open a terminal, run ${cmd} and sign in with your ChatGPT account in the browser window that opens, then press Test again.`;
}

function create(ctx: ModuleContext) {
  const { store, log } = ctx;
  const activity = activityOf(store);
  const cfg = () => ctx.config.value.providers.codex;
  const runs = new Map<string, CodexRun>(); // by thread id
  /** threads of subagents: their steps are recorded under the item that started them */
  const children = new Map<string, { run: CodexRun; parentItem?: string }>();
  let account: AccountState | undefined;
  let lastLimits: any;
  let lastUse = Date.now();
  let lastCrashNotice = 0;

  const server = new AppServer({
    path: () => cfg().path,
    version: '0.1.0',
    log: (...a) => log.warn(...a),
    events: {
      notification: (method, params) => onNotification(method, params),
      request: (method, params, id) => onRequest(method, params, id),
      exit: ({ code, signal, expected, stderr }) => {
        const live = [...runs.values()];
        if (expected) return;
        log.warn(`app-server stopped (exit ${code ?? signal})`, stderr.trim().split('\n').slice(-3).join(' | '));
        for (const r of live) r.lost(`Codex stopped unexpectedly (exit ${code ?? signal}). Send a follow-up to continue this session.`);
        if (live.length && Date.now() - lastCrashNotice > 10 * 60_000) {
          lastCrashNotice = Date.now();
          store.notice('Codex stopped unexpectedly', `The Codex app-server ended while a session was running. It starts again with the next request.\n\n${stderr.trim().split('\n').slice(-5).join('\n')}`, undefined, { level: 3, key: 'codex:crash' }); // each run that was lost has an item of its own
        }
      },
    },
  });

  // ── account, sandbox, limits ──

  async function readAccount(force = false): Promise<AccountState> {
    if (!force && account && Date.now() - account.at < 5 * 60_000) return account;
    try {
      const r = await server.request<any>('account/read', { refreshToken: false }, 30_000);
      const a = r?.account;
      if (!a) account = { ok: false, reason: signInHint(cfg().path), at: Date.now() };
      else if (a.type === 'chatgpt') account = { ok: true, kind: 'chatgpt', plan: a.planType ?? undefined, at: Date.now() };
      else if (a.type === 'apiKey') {
        account = {
          ok: false, kind: 'apiKey', at: Date.now(),
          reason: `Codex is signed in with an API key, which bills the API instead of your ChatGPT subscription. Run "${cfg().path}" logout, then "${cfg().path}" login and sign in with ChatGPT.`,
        };
      } else account = { ok: true, kind: String(a.type), at: Date.now() };
    } catch (e) {
      account = { ok: false, reason: `The Codex app-server did not start: ${(e as Error).message}`, at: Date.now() };
    }
    return account;
  }

  /** Strictest sandbox that works here. Linux and macOS have Codex's OS sandbox; on Windows it needs a one-time setup. */
  let sandboxCache: { mode: Sandbox; at: number } | undefined;
  async function sandboxMode(): Promise<Sandbox> {
    if (process.platform !== 'win32') return 'workspace-write';
    if (sandboxCache && Date.now() - sandboxCache.at < 10 * 60_000) return sandboxCache.mode;
    const r = await server.request<any>('windowsSandbox/readiness', null, 15_000).catch(() => null);
    const mode: Sandbox = r?.status === 'ready' ? 'workspace-write' : 'read-only';
    sandboxCache = { mode, at: Date.now() };
    return mode;
  }

  async function readLimits() {
    if (!server.running) return;
    try {
      const r = await server.request<any>('account/rateLimits/read', { excludeResetCreditDetails: true }, 30_000);
      lastLimits = r;
      const gauges: LimitGauge[] = gaugesFromRateLimits(r);
      store.setLimits('codex', gauges);
    } catch (e) {
      log.warn('rate limits could not be read:', (e as Error).message);
    }
  }

  const limitTimer = setInterval(() => {
    if (!server.running) return;
    readLimits();
    if (!runs.size && Date.now() - lastUse > IDLE_STOP_MS) server.stop().catch(() => {});
  }, LIMITS_EVERY_MS);

  // ── messages from the app-server ──

  function onNotification(method: string, p: any) {
    if (method === 'account/rateLimits/updated' && p?.rateLimits) {
      lastLimits = mergeRateLimits(lastLimits, p.rateLimits);
      store.setLimits('codex', gaugesFromRateLimits(lastLimits));
      return;
    }
    if (method === 'account/updated') { account = undefined; return; }
    if (method === 'warning' || method === 'configWarning' || method === 'deprecationNotice' || method === 'windows/worldWritableWarning') {
      const run = p?.threadId ? runs.get(p.threadId) : undefined;
      if (run && p?.message) run.ctx.emit({ type: 'system', text: `Codex: ${p.message}` });
      else log.info(`${method}:`, p?.message ?? p?.summary ?? JSON.stringify(p).slice(0, 200));
      return;
    }
    const threadId = p?.threadId ?? p?.thread?.id;
    const run = threadId ? runs.get(threadId) : undefined;
    if (run) { run.notify(method, p); return; }
    const child = threadId ? children.get(threadId) : undefined;
    if (child) child.run.notifyChild(threadId, child, method, p);
  }

  async function onRequest(method: string, p: any, _id: RpcId): Promise<unknown> {
    const threadId = p?.threadId ?? p?.conversationId;
    const run = threadId ? runs.get(threadId) : undefined;
    if (APPROVAL_METHODS.has(method)) {
      if (!run) return approvalAnswer(method, false, p, 'No AtlasOS session owns this thread.');
      return run.approve(method, p);
    }
    switch (method) {
      case 'item/tool/requestUserInput':
        run?.ctx.emit({ type: 'system', text: `Codex asked: ${(p?.questions ?? []).map((q: any) => q.question).join(' / ')}. AtlasOS answers such questions through follow-up messages; the question was skipped.` });
        return { answers: {} };
      case 'mcpServer/elicitation/request':
        return { action: 'decline', content: null, _meta: null };
      case 'item/tool/call':
        return { contentItems: [{ type: 'inputText', text: 'This tool is not available in AtlasOS.' }], success: false };
      default:
        throw new Error(`AtlasOS does not handle "${method}".`);
    }
  }

  // ── one session ──

  class CodexRun {
    ctx: RunContext;
    threadId = '';
    gen = 0;
    turnId?: string;
    active = false;
    stopping = false;
    ended = false;
    entries = new Map<string, Entry>();
    /** why an approval was refused, by Codex item id, shown on the declined item */
    refused = new Map<string, string>();
    done: Promise<void>;
    private settle!: { resolve: () => void; reject: (e: Error) => void };
    private turnDone?: () => void;

    constructor(run: RunContext) {
      this.ctx = run;
      this.done = new Promise<void>((resolve, reject) => { this.settle = { resolve, reject }; });
      this.done.catch(() => {});
      run.signal.addEventListener('abort', () => { this.stop().catch(() => {}); }, { once: true });
    }

    private threadParams(sandbox: Sandbox) {
      const model = this.ctx.model || cfg().model || undefined;
      return { cwd: this.ctx.cwd, approvalPolicy: 'untrusted', approvalsReviewer: 'user', sandbox, ...(model ? { model } : {}) };
    }

    async open() {
      const sandbox = await sandboxMode();
      const resp = this.ctx.resume
        ? await server.request<any>('thread/resume', { threadId: this.ctx.resume, excludeTurns: true, ...this.threadParams(sandbox) })
        : await server.request<any>('thread/start', { ...this.threadParams(sandbox), serviceName: 'AtlasOS' });
      this.threadId = resp.thread.id;
      this.gen = server.generation;
      runs.set(this.threadId, this);
      this.ctx.patch({ nativeId: this.threadId, ...(resp.model ? { model: resp.model } : {}) });
      if (sandbox !== 'workspace-write') this.ctx.emit({ type: 'system', text: `Codex runs with a ${sandbox} sandbox: the Windows sandbox is not set up, so every write asks first.` });
    }

    private async rejoin() {
      if (this.gen === server.generation && server.running) return;
      const sandbox = await sandboxMode();
      await server.request('thread/resume', { threadId: this.threadId, excludeTurns: true, ...this.threadParams(sandbox) });
      this.gen = server.generation;
    }

    async turn(text: string, images?: ImagePart[]) {
      lastUse = Date.now();
      await this.rejoin();
      const model = this.ctx.model || cfg().model || undefined;
      const resp = await server.request<any>('turn/start', { threadId: this.threadId, ...(model ? { model } : {}), input: codexInput(text, images),
        // Codex sends no reasoning unless a summary is asked for
        summary: 'auto', ...(this.ctx.effort ? { effort: this.ctx.effort } : {}),
      });
      this.turnId = resp?.turn?.id ?? this.turnId;
      this.active = true;
    }

    async send(text: string, images?: ImagePart[]) {
      if (this.ended) throw new Error('This Codex session has ended.');
      if (this.active && this.turnId) {
        try {
          await server.request('turn/steer', { threadId: this.threadId, expectedTurnId: this.turnId, input: codexInput(text, images) });
          return;
        } catch (e) {
          log.info('steer failed, starting a new turn:', (e as Error).message);
        }
      }
      await this.turn(text, images);
    }

    async interrupt() {
      if (!this.active || !this.turnId || !server.running) return;
      await server.request('turn/interrupt', { threadId: this.threadId, turnId: this.turnId }, 15_000).catch((e) => log.warn('interrupt failed:', e.message));
    }

    async stop() {
      if (this.ended) return;
      this.stopping = true;
      if (this.active) {
        const finished = new Promise<void>((r) => { this.turnDone = r; });
        await this.interrupt();
        await Promise.race([finished, new Promise((r) => setTimeout(r, 5000))]);
      }
      this.end();
    }

    /** Leave the thread; the session can be resumed later by its native id. */
    private end(error?: Error) {
      if (this.ended) return;
      this.ended = true;
      this.active = false;
      for (const [id, c] of children) if (c.run === this) children.delete(id);
      for (const e of this.entries.values()) this.flush(e);
      runs.delete(this.threadId);
      if (server.running && this.gen === server.generation) server.request('thread/unsubscribe', { threadId: this.threadId }, 10_000).catch(() => {});
      lastUse = Date.now();
      if (error) this.settle.reject(error);
      else this.settle.resolve();
    }

    /** the process died under this run */
    lost(message: string) {
      if (this.ended) return;
      for (const e of this.entries.values()) {
        if (e.item?.tool?.status === 'running') e.item.tool.status = 'error';
      }
      this.end(new Error(message));
    }

    // items

    private itemId(codexId: string) {
      return `${this.ctx.session.id}-${(this.turnId ?? 't').slice(-6)}-${codexId}`.slice(0, 120);
    }

    private show(e: Entry, final: boolean) {
      const m = mapItem(e.codex, this.ctx.cwd, e.buf);
      if (!m) return;
      let text = m.text;
      if (m.tool?.status === 'denied' && !m.tool.output) m.tool.output = this.refused.get(e.codex.id);
      if ((m.type === 'assistant' || m.type === 'thinking') && !text) text = e.buf;
      if (!e.item) {
        if ((m.type === 'assistant' || m.type === 'thinking') && !text) return; // nothing to show yet
        e.item = this.ctx.emit({ type: m.type, text, tool: m.tool, id: this.itemId(e.codex.id), ...(e.parentItem ? { parentItem: e.parentItem } : {}) });
      } else {
        e.item = { ...e.item, text, tool: m.tool };
        if (final) this.flush(e);
        else if (!e.timer) e.timer = setTimeout(() => this.flush(e), UPDATE_THROTTLE_MS);
      }
      if (final && m.tool) void this.pictures(e.codex, e.item);
    }

    /** What a finished tool showed the model: pictures in its result, or the file view_image read (the owner decided to see
     *  what the agent saw, also from outside the places). Added to the item once stored. */
    private async pictures(codex: CodexItem, item: Item) {
      try {
        let seen = codexImages(codex);
        const file = imageViewPath(codex, this.ctx.cwd);
        if (file && (await stat(file)).size <= MAX_BYTES) {
          const data = await readFile(file);
          seen = [{ mime: imageType(data) ?? 'image/png', data: data.toString('base64') }];
        }
        await showImages(item, seen, ctx.use('attachments'), `session:${this.ctx.session.id}`, (i) => this.ctx.update(i));
      } catch (e) {
        log.info('pictures of a tool item not kept:', (e as Error).message);
      }
    }

    private flush(e: Entry) {
      if (e.timer) { clearTimeout(e.timer); e.timer = undefined; }
      if (e.item) this.ctx.update(e.item);
    }

    private entry(codex: CodexItem): Entry {
      let e = this.entries.get(codex.id);
      if (!e) { e = { codex, buf: '' }; this.entries.set(codex.id, e); }
      else e.codex = { ...e.codex, ...codex };
      return e;
    }

    /** A subagent works in a thread of its own; the item that started it names that thread. */
    private adopt(codex: CodexItem, item?: Item) {
      const threads: unknown[] = codex.type === 'subAgentActivity' ? [codex.agentThreadId] : codex.type === 'collabAgentToolCall' && codex.tool === 'spawnAgent' ? codex.receiverThreadIds ?? [] : [];
      for (const t of threads) {
        if (typeof t !== 'string' || t === this.threadId || children.has(t)) continue;
        children.set(t, { run: this, parentItem: item?.id });
        // the call that starts it returns at once
        if (item) activity.start(this.ctx.session.id, item.id, { name: helperName(codex), cwd: this.ctx.cwd, background: true });
      }
    }

    /** Steps of a subagent. Only its items count: turns, state and usage of the session stay its own. */
    notifyChild(threadId: string, child: { parentItem?: string }, method: string, p: any) {
      if (this.ended || !child.parentItem) return;
      if (method === 'turn/started') activity.start(this.ctx.session.id, child.parentItem);
      if (method === 'turn/completed') activity.end(this.ctx.session.id, child.parentItem, p.turn?.status !== 'failed', p.turn?.status === 'interrupted');
      if (!method.startsWith('item/')) return;
      const own = (id: string) => `${threadId.slice(-8)}-${id}`;
      if (p.item?.id) {
        const e = this.entry({ ...p.item, id: own(p.item.id) });
        e.parentItem = child.parentItem;
        this.notify(method, { ...p, item: e.codex });
      } else if (p.itemId) this.notify(method, { ...p, itemId: own(p.itemId) });
    }

    notify(method: string, p: any) {
      switch (method) {
        case 'turn/started':
          this.turnId = p.turn?.id ?? this.turnId;
          this.active = true;
          if (this.ctx.session.state !== 'running' && this.ctx.session.state !== 'waiting') this.ctx.patch({ state: 'running' });
          return;
        case 'item/started':
        case 'item/completed': {
          if (!p.item?.id) return;
          const e = this.entry(p.item);
          this.show(e, method === 'item/completed');
          this.adopt(e.codex, e.item);
          if (method === 'item/completed') this.entries.delete(p.item.id);
          return;
        }
        case 'item/agentMessage/delta':
        case 'item/reasoning/summaryTextDelta':
        case 'item/reasoning/textDelta':
        case 'item/plan/delta':
        case 'item/commandExecution/outputDelta': {
          const e = this.entries.get(p.itemId);
          if (!e) return;
          if (method === 'item/reasoning/summaryTextDelta' && e.buf && (p.summaryIndex ?? 0) > (e.part ?? 0)) e.buf += '\n\n';
          e.part = p.summaryIndex ?? 0;
          if (e.buf.length < 200_000) e.buf += String(p.delta ?? '');
          this.show(e, false);
          return;
        }
        case 'item/fileChange/patchUpdated': {
          const e = this.entries.get(p.itemId);
          if (e && Array.isArray(p.changes)) { e.codex = { ...e.codex, changes: p.changes }; this.show(e, false); }
          return;
        }
        case 'thread/tokenUsage/updated': {
          const t = p.tokenUsage?.total;
          if (!t) return;
          const old = this.ctx.session.usage ?? {};
          const total = { read: t.inputTokens ?? 0, cached: t.cachedInputTokens ?? 0, written: t.outputTokens ?? 0 };
          ctx.use('usage')?.add({ provider: 'codex', model: this.ctx.session.model ?? '', purpose: 'agent', ...since(total, { read: old.inputTokens, cached: old.cachedTokens, written: old.outputTokens }) });
          const now = p.tokenUsage.last?.totalTokens, window = p.tokenUsage.modelContextWindow;
          this.ctx.patch({ usage: { ...old, inputTokens: total.read, cachedTokens: total.cached, outputTokens: total.written }, ...(now && window ? { context: { tokens: now, window } } : {}) });
          return;
        }
        case 'error': {
          const msg = p.error?.message ?? 'Codex reported an error.';
          this.ctx.emit({ type: p.willRetry ? 'system' : 'error', text: p.willRetry ? `${msg} (Codex retries)` : msg });
          return;
        }
        case 'turn/completed':
          return this.completed(p.turn ?? {});
        default:
          return;
      }
    }

    private completed(turn: any) {
      if (turn.id && this.turnId && turn.id !== this.turnId) return; // an older turn
      this.active = false;
      for (const e of this.entries.values()) this.flush(e);
      this.entries.clear();
      this.refused.clear();
      const u = this.ctx.session.usage ?? {};
      this.ctx.patch({ usage: { ...u, turns: (u.turns ?? 0) + 1 } });
      readLimits();
      this.turnDone?.();
      this.turnDone = undefined;
      if (this.stopping) return;
      const failed = turnErrorText(turn);
      if (failed && turn.error?.codexErrorInfo === 'usageLimitExceeded') {
        const until = gaugesFromRateLimits(lastLimits ?? {}).filter((g) => (g.usedPct ?? 0) >= 100 && (g.resetsAt ?? 0) > Date.now()).map((g) => g.resetsAt!).sort((a, b) => b - a)[0];
        this.ctx.patch({ state: 'idle', step: 'the subscription limit is reached', paused: { why: 'subscription', at: Date.now(), ...(until ? { until } : {}) } });
        this.end();
      } else if (failed) {
        this.end(new Error(failed));
      } else if (turn.status === 'interrupted') {
        this.ctx.patch({ state: 'idle', step: 'interrupted' });
        this.end();
      } else {
        this.ctx.patch({ step: 'done' });
        this.end();
      }
    }

    async approve(method: string, p: any): Promise<unknown> {
      lastUse = Date.now();
      let known = p.itemId ? this.entries.get(p.itemId)?.codex : undefined;
      if (method === 'item/fileChange/requestApproval' && !known?.changes) {
        // the request can overtake the item that lists the files
        await new Promise((r) => setTimeout(r, 300));
        known = this.entries.get(p.itemId)?.codex ?? known;
      }
      const tool = approvalToTool(method, p, this.ctx.cwd, known);
      const verdict = await this.ctx.permit(tool);
      if (!verdict.allow && p.itemId) {
        this.refused.set(p.itemId, verdict.reason ?? 'Denied.');
        const e = this.entries.get(p.itemId);
        if (e?.item?.tool) { e.item = { ...e.item, tool: { ...e.item.tool, status: 'denied', output: verdict.reason } }; this.flush(e); }
      }
      return approvalAnswer(method, verdict.allow, p, verdict.reason);
    }
  }

  // ── provider ──

  const provider: AgentProvider = {
    id: 'codex',
    name: 'Codex',
    options: { effort: ['low', 'medium', 'high', 'xhigh', 'max'] },
    // Codex keeps the last model of a thread, so "the default" has to be named
    refuseModel: (model) => (model || cfg().model ? undefined : 'Choose a Codex model by name; a running thread has no way back to "default".'),
    async refuseImages(_images, model) {
      const l = await chat.service.models().catch(() => undefined);
      const m = l?.models.find((x) => x.id === (model || l.default));
      return m && !m.images ? `${m.name} takes no pictures. Choose another model or remove the picture.` : undefined;
    },
    async available() {
      if (!cfg().enabled) return { ok: false, reason: 'Codex is switched off (Settings → Models).' };
      const r = resolveCodex(cfg().path);
      if ((isAbsolute(r.file) || r.file.includes('/') || r.file.includes('\\')) && !existsSync(r.file)) {
        return { ok: false, reason: `The Codex CLI was not found at ${cfg().path}. Set its path in Settings → Models or run "npm install" in the AtlasOS folder.` };
      }
      const a = await readAccount();
      return a.ok ? { ok: true } : { ok: false, reason: a.reason };
    },
    async start(run: RunContext): Promise<RunHandle> {
      lastUse = Date.now();
      const r = new CodexRun(run);
      await r.open();
      try {
        await r.turn(run.prompt, run.images);
      } catch (e) {
        runs.delete(r.threadId);
        throw e;
      }
      if (!lastLimits) readLimits();
      return {
        send: (text, images) => r.send(text, images),
        interrupt: () => r.interrupt(),
        stop: () => r.stop(),
        done: r.done,
      };
    },
  };

  const chat = createCodexChat({
    path: () => cfg().path, model: () => cfg().model, dataDir: () => ctx.dataDir(), ready: () => provider.available(),
    limits: (p) => onNotification('account/rateLimits/updated', p), log: (...a) => log.warn(...a),
  });

  // ── codex.test ──

  async function test(): Promise<Record<string, Json>> {
    const path = cfg().path;
    const r = resolveCodex(path);
    if ((isAbsolute(r.file) || r.file.includes('/') || r.file.includes('\\')) && !existsSync(r.file)) {
      return { ok: false, reason: `The Codex CLI was not found at ${path}. Run "npm install" in the AtlasOS folder, or set the path of a codex executable in Settings → Models.` };
    }
    const v = await runCodex(path, ['--version']);
    const version = /(\d+\.\d+\.\d+[\w.-]*)/.exec(v.out)?.[1];
    if (v.code !== 0 || !version) {
      return { ok: false, reason: `Codex did not start from ${path}: ${(v.err || v.out).trim().split('\n').slice(-2).join(' ') || 'no output'}. Check its path in Settings → Models.` };
    }
    const a = await readAccount(true);
    if (!a.ok) return { ok: false, version, reason: a.reason ?? null };
    const sandbox = await sandboxMode();
    await readLimits();
    return {
      ok: true, version, account: a.kind ?? null, plan: a.plan ?? null, sandbox,
      ...(sandbox === 'read-only'
        ? { reason: 'Signed in. The Windows sandbox is not set up, so Codex works read-only and asks before every write. Set it up once in the Codex VS Code extension (it asks for administrator rights) so approved commands run inside the workspace sandbox.' }
        : {}),
    } as Record<string, Json>;
  }

  // ── observer: sessions started elsewhere ──

  /** threads of observed subagents → the observed session they work for */
  const helpers = new Map<string, string>();
  const tracked = new Map<string, TrackedFile & { session?: string; known: Map<string, string>; mtime: number; usage?: Session['usage']; model?: string; firstUser?: string; left?: boolean }>();
  let names = new Map<string, string>();
  let namesStamp = 0;

  function codexHome() {
    return server.info.codexHome || process.env.CODEX_HOME || join(homedir(), '.codex');
  }

  const ours = (threadId: string) =>
    runs.has(threadId) || [...store.sessions.values()].some((s) => s.provider === 'codex' && s.controllable && s.nativeId === threadId);

  function refreshNames() {
    const file = join(codexHome(), 'session_index.jsonl');
    try {
      const m = statSync(file).mtimeMs;
      if (m !== namesStamp) { namesStamp = m; names = readThreadNames(file); }
    } catch { /* no index */ }
  }

  function observe() {
    const agents = ctx.use('agents');
    if (!agents) return;
    const root = join(codexHome(), 'sessions');
    if (!existsSync(root)) return;
    const now = Date.now();
    refreshNames();
    const listed = new Set<string>();
    for (const f of recentRollouts(root, now, OBSERVE_RECENT_MS, OBSERVE_MAX_FILES)) {
      listed.add(f.path);
      let t = tracked.get(f.path);
      if (!t) {
        t = { path: f.path, offset: 0, parser: new RolloutParser(), decoder: new StringDecoder('utf8'), skip: false, known: new Map(), mtime: 0 };
        tracked.set(f.path, t);
      }
      if (t.skip) continue;
      let changes: RolloutChange[] = [];
      if (f.size !== t.offset) {
        try { changes = readGrowth(t, f.size); } catch (e) { log.warn('rollout not readable:', f.path, (e as Error).message); continue; }
      }
      t.mtime = f.mtime;
      t.left = false;
      apply(t, changes, now);
    }
    // no longer among the recent ones, as after the computer slept: whatever was at work there is not any more
    for (const [path, t] of tracked) if (!listed.has(path) && !t.left && t.session && now - t.mtime >= OBSERVE_STALE_MS) { t.left = true; apply(t, [], now); }
  }

  function apply(t: NonNullable<ReturnType<typeof tracked.get>>, changes: RolloutChange[], now: number) {
    const agents = ctx.use('agents')!;
    const meta = t.parser.meta;
    if (!meta) return;
    if (meta.spawned && meta.originator !== ORIGINATOR) return helper(t, meta.id, meta.spawned, meta.cwd, changes, now);
    if (meta.subagent || meta.originator === ORIGINATOR || ours(meta.id)) { t.skip = true; return; }
    const id = `codex-${meta.id}`;
    const first = !t.session;
    if (first) {
      t.session = id;
      for (const i of store.items(id)) t.known.set(i.id, fingerprint(i));
    }
    const items: Item[] = [];
    // written in VS Code or a terminal: by the owner; run by another program: unknown
    const typed = meta.source === 'vscode' || meta.source === 'cli';
    for (const c of changes) {
      if (c.kind === 'item') {
        const item: Item = { ...c.item, session: id, ...(c.item.type === 'user' && typed ? { from: 'owner' as const } : {}) };
        if (item.type === 'user' && !t.firstUser && item.text) t.firstUser = item.text;
        const fp = fingerprint(item);
        if (t.known.get(item.id) === fp) continue;
        const news = !t.known.has(item.id);
        t.known.set(item.id, fp);
        items.push(item);
        if (item.tool) observed(id, item, meta.cwd, { past: first || !news });
      } else if (c.kind === 'usage') t.usage = { ...(t.usage ?? {}), inputTokens: c.inputTokens, outputTokens: c.outputTokens };
      else if (c.kind === 'model') t.model = c.model;
    }
    const running = t.parser.open && now - t.mtime < OBSERVE_STALE_MS;
    const last = [...items].reverse().find((i) => i.tool || i.type === 'assistant');
    const old = store.sessions.get(id);
    const title = (names.get(meta.id) ?? t.firstUser?.split('\n').find((l) => l.trim())?.trim() ?? old?.title ?? 'Codex session').slice(0, 70);
    const state: Session['state'] = running ? 'running' : 'idle';
    const project = ctx.use('projects')?.forPath(meta.cwd)?.id ?? old?.project;
    const step = last ? (last.tool ? actOf({ ...last.tool, cwd: meta.cwd }).text : 'writing') : old?.step;
    const changed = !old || old.state !== state || old.title !== title || old.project !== project || (t.model && old.model !== t.model) ||
      JSON.stringify(old.usage ?? null) !== JSON.stringify(t.usage ?? old.usage ?? null) || (running && old.step !== step);
    if (changed) {
      agents.observe({
        id, provider: 'codex', cwd: meta.cwd, title, state, project, startedAt: meta.startedAt, updatedAt: t.mtime,
        ...(typed ? { startedBy: 'owner' as const } : {}),
        ...(t.model ? { model: t.model } : old?.model ? { model: old.model } : {}),
        ...(t.usage ?? old?.usage ? { usage: t.usage ?? old?.usage } : {}),
        ...(step ? { step: running ? step : 'idle' } : {}),
      });
    }
    for (const i of items) agents.observeItem(i);
  }

  /** A step of an observed session or of its subagent, for the map. */
  function observed(session: string, item: Item, cwd: string, how: { past: boolean; parentItem?: string }) {
    activity.call(session, { ...item.tool!, id: item.id, cwd, ...how });
    activity.result(session, item.id, item.tool!.status, item.tool!.output);
  }

  /** A subagent of an observed session has a file of its own. On the map it belongs to the session; its id there is its
   *  thread, because the call that started it does not say which one it is. */
  function helper(t: NonNullable<ReturnType<typeof tracked.get>>, thread: string, about: { by: string; name: string }, cwd: string, changes: RolloutChange[], now: number) {
    if (ours(about.by)) { t.skip = true; return; }
    const session = helpers.get(about.by) ?? `codex-${about.by}`, first = !t.session;
    helpers.set(thread, session);
    t.session = session;
    if (!t.parser.open || now - t.mtime >= OBSERVE_STALE_MS) {
      if (!first) { count(true); activity.end(session, thread, true); }
      return;
    }
    activity.start(session, thread, { name: about.name, cwd });
    count(first);
    function count(past: boolean) {
      for (const c of changes) if (c.kind === 'item' && c.item.tool) observed(session, { ...c.item, session }, cwd, { past, parentItem: thread });
    }
  }

  const fingerprint = (i: Item) => `${i.type}|${i.turn}|${i.text?.length ?? 0}|${i.tool?.status ?? ''}|${i.tool?.output?.length ?? 0}|${i.tool?.files?.length ?? 0}`;

  let observeTimer: NodeJS.Timeout | undefined;
  function startObserver() {
    const tick = () => {
      try { observe(); } catch (e) { log.warn('observer failed:', (e as Error).message); }
    };
    tick();
    observeTimer = setInterval(tick, OBSERVE_EVERY_MS);
  }

  ctx.config.onChange((c, changed) => {
    if (!changed.includes('providers')) return;
    account = undefined;
    sandboxCache = undefined;
    if (!c.providers.codex.enabled || !runs.size) server.stop().catch(() => {});
    chat.reset();
  });

  ctx.onStop(async () => {
    clearInterval(limitTimer);
    if (observeTimer) clearInterval(observeTimer);
    await Promise.all([...runs.values()].map((r) => r.stop().catch(() => {})));
    await Promise.all([server.stop(), chat.stop()]);
  });

  return { provider, chat: chat.service, test, startObserver, readAccount, readLimits };
}

let instance: ReturnType<typeof create> | undefined;

export default defineModule({
  id: 'codex',
  name: 'Codex',
  description: 'Runs Codex sessions through the Codex app-server, reads the account limits and shows Codex sessions started elsewhere.',
  order: 20,
  setup(ctx) {
    const codex = create(ctx);
    instance = codex;
    ctx.provide('codexChat', {
      ...codex.chat,
      chat: async (req) => {
        const res = await codex.chat.chat(req);
        ctx.use('usage')?.add({ provider: 'codex', model: res.model ?? req.model ?? '', purpose: tokenPurpose(req.purpose), read: res.usage.promptTokens, cached: res.usage.cachedTokens ?? 0, written: res.usage.completionTokens });
        return res;
      },
    });
    ctx.action({
      name: 'codex.test',
      description: 'Check that the Codex CLI starts and is signed in with ChatGPT; says what to do if not.',
      handler: () => codex.test(),
    });
  },
  ready(ctx) {
    const codex = instance!;
    const agents = ctx.use('agents');
    if (agents) agents.registerProvider(codex.provider);
    else ctx.log.warn('the agents module is not loaded; Codex sessions cannot be started');
    codex.startObserver();
    if (ctx.config.value.providers.codex.enabled) {
      // one early read so the limits gauge is filled; the process stops again when idle
      setTimeout(() => {
        codex.readAccount().then((a) => (a.ok ? codex.readLimits() : undefined)).catch(() => {});
      }, 3000).unref();
    }
  },
});
