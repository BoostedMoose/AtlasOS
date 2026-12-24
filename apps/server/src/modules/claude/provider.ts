// The Claude provider: runs sessions through the Agent SDK with the owner's own Claude Code executable and
// subscription login. Streaming input keeps a session open for follow-ups; every tool call that is not a
// plain read is routed to the permission callback and decided by run.permit() (policy first, then the owner).
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { CanUseTool, EffortLevel, HookCallback, ModelUsage, Options, Query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { Item, Json, Session } from '@atlas/protocol';
import type { ConfigStore } from '../../kernel/config.ts';
import { withNode } from '../../kernel/nodepath.ts';
import type { Log } from '../../kernel/module.ts';
import type { Attachments, ImagePart, AgentProvider, RunContext, RunHandle } from '../../kernel/services.ts';
import { imagesIn, showImages } from '../attachments/seen.ts';
import { toolFiles, toolKind, toolRequest } from './tools.ts';
import { compactText, extrasFrom, projectServers, questionsOf } from './extras.ts';
import { toMs } from './limits.ts';
import type { Limits } from './limits.ts';
import { claudeContent, claudeRefuses } from '../attachments/image.ts';
import { LiveBlocks } from './stream.ts';
import { since } from '../usage/ledger.ts';
import type { Count } from '../usage/ledger.ts';

/** a finished turn keeps the process for follow-ups this long; after that a follow-up resumes the session */
const IDLE_MS = 15 * 60 * 1000;
const OUTPUT_MAX = 4000;
const USAGE_EVERY_MS = 2 * 60 * 1000;
/** how often a working session is asked how full its context is */
const CONTEXT_EVERY_MS = 30 * 1000;

/** variables that would move billing away from the subscription login */
const BILLING_VARS = [
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_FOUNDRY_API_KEY', 'AWS_BEARER_TOKEN_BEDROCK',
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY',
];
/** variables a parent Claude Code session leaves behind; a child must not think it belongs to that session */
const INHERITED = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_AGENT_SDK_.*|CLAUDE_CODE_(SESSION_.*|CHILD_.*|MESSAGING_.*|ENTRYPOINT|EXECPATH|SSE_PORT|HOST_.*|STARTER_.*|EMIT_.*|ENABLE_SDK_.*|QUESTION_PREVIEW_FORMAT|ENABLE_TASKS|IDE_.*))$/;

export function childEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined || BILLING_VARS.includes(k.toUpperCase()) || INHERITED.test(k)) continue;
    env[k] = v;
  }
  env.CLAUDE_AGENT_SDK_CLIENT_APP = 'atlasos/0.1';
  env.CLAUDE_CODE_STARTUP_FAILURE_RESULTS = '1';
  return withNode(env);
}

/** Reasoning with a readable summary: current models send empty thinking blocks unless one is asked for, and the
 *  4.5 generation only knows a fixed budget. */
export function readableThinking(model: string | undefined): Options['thinking'] {
  return /(haiku|sonnet|opus)-4-5/.test(model ?? '') ? { type: 'enabled', budgetTokens: 4096 } : { type: 'adaptive', display: 'summarized' };
}

/** The configured executable as an absolute path (a bare name is looked up on PATH). */
export function resolveExecutable(path: string): string | undefined {
  if (!path) return undefined;
  if (isAbsolute(path) || path.includes('/') || path.includes('\\')) return existsSync(path) ? path : undefined;
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const p = join(dir, path + ext);
      if (existsSync(p)) return p;
    }
  }
  return undefined;
}

function run(file: string, args: string[], timeout: number): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { env: childEnv() as NodeJS.ProcessEnv, timeout, windowsHide: true, maxBuffer: 1024 * 1024 }, (e, out, err) => {
      const code = e ? (typeof (e as { code?: unknown }).code === 'number' ? (e as { code: number }).code : -1) : 0;
      resolve({ code, out: String(out ?? ''), err: String(err ?? (e ? e.message : '')) });
    });
  });
}

export interface TestResult { ok: boolean; version?: string; reason?: string; login?: { method?: string; subscription?: string } }

/** Is the executable there, does it start, is it signed in with a subscription? Plain words for Settings. */
export async function testClaude(path: string): Promise<TestResult> {
  const exe = resolveExecutable(path);
  if (!exe) {
    return { ok: false, reason: `Claude Code was not found${path ? ` at "${path}"` : ''}. Install Claude Code, or set its path under Settings → Models.` };
  }
  const v = await run(exe, ['--version'], 20_000);
  const version = /(\d+\.\d+\.\d+)/.exec(v.out)?.[1];
  if (v.code !== 0 || !version) {
    return { ok: false, reason: `${exe} did not start (${(v.err || v.out).trim().split('\n')[0] || `exit code ${v.code}`}). Check that this is the Claude Code executable.` };
  }
  const a = await run(exe, ['auth', 'status', '--json'], 20_000);
  let status: { loggedIn?: boolean; authMethod?: string; apiProvider?: string; subscriptionType?: string } | undefined;
  try { status = JSON.parse(a.out); } catch { /* older versions have no auth status */ }
  if (!status) return { ok: true, version, reason: `Claude Code ${version} starts, but its login could not be checked; the first run will show whether it is signed in.` };
  const login = { method: status.authMethod, subscription: status.subscriptionType };
  if (!status.loggedIn) {
    return { ok: false, version, login, reason: `Claude Code ${version} is installed but not signed in. Open a terminal, run "claude" and sign in with your Claude account (/login).` };
  }
  const subscription = !!status.subscriptionType || /claude\.ai/i.test(status.authMethod ?? '');
  if (!subscription || (status.apiProvider && status.apiProvider !== 'firstParty')) {
    return {
      ok: false, version, login,
      reason: `Claude Code is signed in with ${status.authMethod ?? 'an unknown method'}${status.apiProvider && status.apiProvider !== 'firstParty' ? ` via ${status.apiProvider}` : ''}, not a Claude subscription. AtlasOS only runs on the subscription login: run "claude auth logout", then sign in with your Claude account.`,
    };
  }
  return { ok: true, version, login };
}

/** A prompt stream that stays open until ended, so follow-ups reach the live session. */
class Input implements AsyncIterable<SDKUserMessage> {
  private queue: SDKUserMessage[] = [];
  private wake?: () => void;
  closed = false;

  push(text: string, images?: ImagePart[]) {
    if (this.closed) throw new Error('This session is closing; send the message again in a moment.');
    this.queue.push({ type: 'user', message: { role: 'user', content: claudeContent(text, images) }, parent_tool_use_id: null, origin: { kind: 'human' } } as SDKUserMessage);
    this.wake?.();
  }

  end() {
    this.closed = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    while (true) {
      while (this.queue.length) yield this.queue.shift()!;
      if (this.closed) return;
      await new Promise<void>((r) => { this.wake = r; });
      this.wake = undefined;
    }
  }
}

const ERRORS: Record<string, string> = {
  authentication_failed: 'Claude Code is not signed in or the login has expired. Run "claude" in a terminal and sign in again (/login).',
  oauth_org_not_allowed: 'This Claude account\'s organisation does not allow Claude Code.',
  account_on_hold: 'The Claude account is on hold.',
  verification_required: 'The Claude account needs verification; open claude.ai.',
  billing_error: 'Claude reports a billing problem with the account.',
  rate_limit: 'The subscription limit is reached. The session can continue after the limit resets.',
  overloaded: 'Claude is overloaded right now; try again shortly.',
  model_not_found: 'The chosen model is not available to this account. Change it under Settings → Models.',
  max_output_tokens: 'The reply hit the output limit.',
};

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((b) => (b && typeof b === 'object' && (b as { type?: string }).type === 'text' ? String((b as { text?: string }).text ?? '') : '')).filter(Boolean).join('\n');
  return '';
}
const clip = (s: string) => (s.length > OUTPUT_MAX ? s.slice(0, OUTPUT_MAX) + `\n… (${s.length - OUTPUT_MAX} more characters)` : s);

export interface ProviderDeps {
  config: ConfigStore;
  log: Log;
  limits: Limits;
  /** native ids of sessions AtlasOS runs, so observers skip them */
  own: Set<string>;
  /** where pictures tools return are kept (may be missing) */
  attachments?: () => Attachments | undefined;
  /** tokens a run has used since the last report */
  used?: (model: string, count: Count) => void;
  /** a subagent in the background, by the item that started it, has ended or goes on; its call returned long before */
  subagent?: (session: string, item: string, state: 'running' | 'done' | 'failed' | 'stopped') => void;
}

export function createProvider(deps: ProviderDeps): AgentProvider {
  const { config, log, limits, own } = deps;
  let cached: { at: number; path: string; result: TestResult } | undefined;
  let lastUsage = 0;

  async function check(): Promise<TestResult> {
    const path = config.value.providers.claude.path;
    if (cached && cached.path === path && Date.now() - cached.at < 5 * 60 * 1000) return cached.result;
    const result = await testClaude(path);
    cached = { at: Date.now(), path, result };
    return result;
  }
  config.onChange((_c, changed) => { if (changed.includes('providers')) cached = undefined; });

  async function start(run: RunContext): Promise<RunHandle> {
    const cfg = config.value.providers.claude;
    const exe = resolveExecutable(cfg.path);
    if (!exe) throw new Error(`Claude Code was not found at "${cfg.path}". Set its path under Settings → Models.`);

    const nativeId = run.resume ?? randomUUID();
    own.add(nativeId);
    if (!run.resume) run.patch({ nativeId });

    const input = new Input();
    input.push(run.prompt, run.images);
    const abort = new AbortController();
    run.signal.addEventListener('abort', () => abort.abort(), { once: true });

    const tools = new Map<string, Item>();
    /** tool call id → item id, kept after the result: a background subagent goes on after its call returned */
    const itemIds = new Map<string, string>();
    /** task id of a background subagent → the item that started it; a follow-up to it comes with another call */
    const tasks = new Map<string, string>();
    const live = new LiveBlocks(run);
    const denied = new Set<string>();
    const startTurns = run.session.usage?.turns ?? 0;
    let turns = 0;
    let stopping = false;
    let interrupting = false;
    let stderr = '';
    let idle: NodeJS.Timeout | undefined;
    let lastCost = 0, lastContext = 0;
    let skills = new Set<string>();
    /** the subscription limit stopped this turn; until: when it resets */
    let limited: { until?: number; hit?: boolean } | undefined;
    /** a plan or a question of its own goes to the owner where the owner is asked at all */
    const attended = () => !!run.session.plan || (!run.session.free && !run.session.mandate);

    const state = (next: Session['state'], step?: string) => {
      if (run.session.state !== next || (step !== undefined && run.session.step !== step)) run.patch(step !== undefined ? { state: next, step } : { state: next });
    };

    const canUseTool: CanUseTool = async (name, toolInput, opts) => {
      const req = toolRequest(name, toolInput, run.cwd);
      let verdict = await run.permit(req);
      if (verdict.allow && name === 'AskUserQuestion') {
        const questions = questionsOf(toolInput);
        const said = questions && await run.consult?.({ type: 'questions', questions });
        if (said?.answers) return { behavior: 'allow', updatedInput: { ...toolInput, answers: said.answers }, toolUseID: opts.toolUseID };
        verdict = { allow: false, reason: said?.refused ?? 'This question cannot be put to the owner.' };
      }
      if (verdict.allow && name === 'ExitPlanMode' && attended() && run.consult) {
        const said = await run.consult({ type: 'plan', plan: String(toolInput.plan ?? '').trim() || 'The agent handed over no text for its plan.' });
        if (!said.approved) {
          // what a refused tool says is no word of the owner to Claude: what they want changed goes in as their own message
          if (said.text) input.push(said.text);
          verdict = { allow: false, reason: said.refused ?? `The owner has read the plan and does not approve it yet. Keep planning.${said.text ? ' What they want changed is in their next message.' : ' Stop here and wait for their next message.'}` };
        }
      }
      // planning it began by itself is held to the same rules as planning the owner asked for
      if (verdict.allow && name === 'EnterPlanMode' && attended()) run.patch({ plan: true });
      if (verdict.allow) return { behavior: 'allow', updatedInput: toolInput, toolUseID: opts.toolUseID };
      denied.add(opts.toolUseID);
      const item = tools.get(opts.toolUseID);
      if (item?.tool) { item.tool.status = 'denied'; item.tool.output = verdict.reason; run.update(item); }
      return { behavior: 'deny', message: verdict.reason ?? 'Not allowed.', toolUseID: opts.toolUseID };
    };

    // Claude Code's own rules (allow lists in settings, read-only shell commands, reads anywhere) would let some
    // calls run without asking. Answering "ask" here sends every call to canUseTool, reads too: the policy allows
    // them inside the project at once, and decides about keys, on-request places and other folders.
    const preToolUse: HookCallback = async (hook) => {
      if (hook.hook_event_name !== 'PreToolUse') return {};
      return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'AtlasOS decides every tool call.' } };
    };

    // No settingSources: Claude Code loads the user's and the project's own settings, with their skills, commands, hooks and
    // MCP servers. Hooks and servers are programs that start without a question, so a run starts without them unless the
    // owner switched them on for its project. The hook above belongs to AtlasOS and still runs then.
    const without = !(run.session.project && config.value.agents?.withHooks.includes(run.session.project));

    const q: Query = query({
      prompt: input,
      options: {
        pathToClaudeCodeExecutable: exe,
        cwd: run.cwd,
        env: childEnv(),
        model: run.model || cfg.model || undefined,
        resume: run.resume,
        sessionId: run.resume ? undefined : nativeId,
        systemPrompt: { type: 'preset', preset: 'claude_code' },
        // while planning, too, every call comes to canUseTool; what may not happen then is refused there (agents/plan.ts)
        permissionMode: run.session.plan ? 'plan' : 'default',
        canUseTool,
        hooks: { PreToolUse: [{ hooks: [preToolUse] }] },
        thinking: readableThinking(run.model || cfg.model),
        ...(run.effort ? { effort: run.effort as EffortLevel } : {}),
        includePartialMessages: true,
        forwardSubagentText: true,
        ...(without ? { settings: { disableAllHooks: true, disabledMcpjsonServers: projectServers(run.cwd) }, settingsDelivery: 'argv' as const } : {}),
        mcpServersDelivery: 'argv',
        abortController: abort,
        stderr: (d) => { stderr = (stderr + d).slice(-4000); },
      },
    });

    async function refreshLimits() {
      if (Date.now() - lastUsage < USAGE_EVERY_MS && Date.now() - lastCost < USAGE_EVERY_MS) return;
      lastUsage = lastCost = Date.now();
      try {
        const u = await q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true });
        if (u?.rate_limits_available) limits.fromUsage(u.rate_limits as Record<string, unknown> | null);
        // a turn can go on for hours; without this its cost would be known, and its limit seen, only at the end
        const cost = u?.session?.total_cost_usd;
        if (typeof cost === 'number' && cost > (run.session.usage?.costUsd ?? 0)) run.patch({ usage: { ...run.session.usage, costUsd: cost } });
      } catch (e) {
        log.info('usage request not answered:', (e as Error).message);
      }
    }

    /** How full the context is, from the last answer's count and the window Claude Code works with (which can be smaller
     *  than the model's). */
    async function lookAtContext(force = false) {
      if (!force && Date.now() - lastContext < CONTEXT_EVERY_MS) return;
      lastContext = Date.now();
      try {
        const c = await q.getContextUsage({ detail: 'summary' });
        if (c?.maxTokens > 0) run.patch({ context: { tokens: c.totalTokens, window: c.maxTokens, ...(c.isAutoCompactEnabled && c.autoCompactThreshold ? { autoAt: c.autoCompactThreshold } : {}) } });
      } catch (e) {
        log.info('context use not answered:', (e as Error).message);
      }
    }

    const extras = async () => extrasFrom(await q.supportedCommands(), skills, await q.mcpServerStatus());

    /** The subscription limit ended the turn: when it resets, from the refusal itself or from the window that is full. */
    const resetAt = () => limited?.until ?? limits.list().filter((g) => (g.usedPct ?? 0) >= 100 && (g.resetsAt ?? 0) > Date.now()).map((g) => g.resetsAt!).sort((a, b) => b - a)[0];

    function armIdle() {
      clearTimeout(idle);
      idle = setTimeout(() => input.end(), IDLE_MS);
    }

    function usageOf(m: { modelUsage?: Record<string, ModelUsage>; total_cost_usd?: number; num_turns?: number }) {
      let inputTokens = 0, cachedTokens = 0, outputTokens = 0;
      for (const u of Object.values(m.modelUsage ?? {})) {
        inputTokens += (u.inputTokens ?? 0) + (u.cacheReadInputTokens ?? 0) + (u.cacheCreationInputTokens ?? 0);
        cachedTokens += u.cacheReadInputTokens ?? 0;
        outputTokens += u.outputTokens ?? 0;
      }
      turns += m.num_turns ?? 0;
      // the totals run on through the session, also when it is resumed; a turn that broke off may report nothing at all
      const old = run.session.usage ?? {};
      if (!inputTokens && !outputTokens) ({ inputTokens = 0, cachedTokens = 0, outputTokens = 0 } = old);
      else deps.used?.(run.session.model ?? run.model ?? '', since({ read: inputTokens, cached: cachedTokens, written: outputTokens }, { read: old.inputTokens, cached: old.cachedTokens, written: old.outputTokens }));
      return { inputTokens, cachedTokens, outputTokens, costUsd: m.total_cost_usd ?? 0, turns: startTurns + turns };
    }

    function toolItem(b: Record<string, unknown>, parentItem?: string) {
      const name = String(b.name ?? 'tool');
      const toolInput = (b.input && typeof b.input === 'object' ? b.input : {}) as Record<string, unknown>;
      const files = toolFiles(name, toolInput, run.cwd);
      const item = run.emit({ type: 'tool', tool: { name, input: toolInput as Json, status: 'running', ...(files.length ? { files } : {}) }, ...(parentItem ? { parentItem } : {}) });
      tools.set(String(b.id), item);
      itemIds.set(String(b.id), item.id);
    }

    /** A step of a subagent: recorded under the tool item that started it; state and step stay the session's own. */
    function subagent(m: Extract<SDKMessage, { type: 'assistant' }>, parentItem: string) {
      if (m.error) run.emit({ type: 'error', text: ERRORS[m.error] ?? `Claude reported an error (${m.error}).`, parentItem });
      for (const b of (m.message?.content ?? []) as unknown as Record<string, unknown>[]) {
        if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) run.emit({ type: 'assistant', text: b.text, parentItem });
        else if (b.type === 'thinking' && typeof b.thinking === 'string' && b.thinking.trim()) run.emit({ type: 'thinking', text: b.thinking, parentItem });
        else if (b.type === 'tool_use' && typeof b.id === 'string') toolItem(b, parentItem);
      }
    }

    function handle(m: SDKMessage) {
      switch (m.type) {
        case 'stream_event': {
          if (m.parent_tool_use_id) return;
          const kind = live.event(m.event);
          if (kind && run.session.state === 'running') state('running', kind === 'thinking' ? 'thinking' : 'writing');
          return;
        }
        case 'system': {
          if (m.subtype === 'init') {
            own.add(m.session_id);
            const fields: Partial<Session> = {};
            if (run.session.nativeId !== m.session_id) fields.nativeId = m.session_id;
            if (m.model && run.session.model !== m.model) fields.model = m.model;
            if (Object.keys(fields).length) run.patch(fields);
            if (m.apiKeySource && m.apiKeySource !== 'none') {
              run.emit({ type: 'system', text: `Claude Code uses an API key (${m.apiKeySource}) instead of the subscription login.` });
            }
            skills = new Set(m.skills ?? []);
            void extras().then((x) => run.extras?.(x), (e) => log.info('commands not answered:', (e as Error).message));
            void refreshLimits();
          } else if (m.subtype === 'task_started' || m.subtype === 'task_notification') {
            const item = tasks.get(m.task_id) ?? (m.tool_use_id ? itemIds.get(m.tool_use_id) : undefined);
            if (!item) return;
            if (m.subtype === 'task_notification') deps.subagent?.(run.session.id, item, m.status === 'failed' ? 'failed' : m.status === 'stopped' ? 'stopped' : 'done');
            else if (tasks.has(m.task_id)) deps.subagent?.(run.session.id, item, 'running');
            else if (m.task_type === 'local_agent') tasks.set(m.task_id, item);
          } else if (m.subtype === 'compact_boundary') {
            run.emit({ type: 'system', text: compactText(m.compact_metadata) });
            void lookAtContext(true);
          } else if (m.subtype === 'api_retry') {
            run.patch({ step: `retrying (${m.attempt}/${m.max_retries})` });
          }
          return;
        }
        case 'rate_limit_event': {
          limits.fromRateLimit(m.rate_limit_info as unknown as Record<string, unknown>);
          if (m.rate_limit_info?.status === 'rejected') limited = { ...limited, until: toMs(m.rate_limit_info.resetsAt) ?? limited?.until };
          return;
        }
        case 'assistant': {
          if (m.parent_tool_use_id) {
            const parent = itemIds.get(m.parent_tool_use_id);
            if (parent) subagent(m, parent);
            return;
          }
          if (run.session.state !== 'running' && run.session.state !== 'waiting') state('running');
          if (m.error) run.emit({ type: 'error', text: ERRORS[m.error] ?? `Claude reported an error (${m.error}).` });
          if (m.error === 'rate_limit') limited = { ...limited, hit: true };
          void lookAtContext();
          void refreshLimits();
          const blocks = (m.message?.content ?? []) as unknown as Record<string, unknown>[];
          for (const b of blocks) {
            if (b.type === 'text' && typeof b.text === 'string') live.settle('assistant', b.text);
            else if (b.type === 'thinking' && typeof b.thinking === 'string') live.settle('thinking', b.thinking);
            else if (b.type === 'tool_use' && typeof b.id === 'string') toolItem(b);
          }
          return;
        }
        case 'user': {
          // results of the session's own tools and of its subagents' tools; a subagent's prompt is in its tool item
          if (!Array.isArray(m.message?.content)) return;
          for (const b of m.message.content as unknown as Record<string, unknown>[]) {
            if (b.type !== 'tool_result' || typeof b.tool_use_id !== 'string') continue;
            const item = tools.get(b.tool_use_id);
            if (!item?.tool) continue;
            item.tool.status = denied.has(b.tool_use_id) ? 'denied' : b.is_error ? 'error' : 'ok';
            item.tool.output = clip(textOf(b.content));
            run.update(item);
            tools.delete(b.tool_use_id);
            showImages(item, imagesIn(b.content), deps.attachments?.(),`session:${run.session.id}`, (i) => run.update(i))?.catch((e) => log.warn('pictures of a tool result not kept:', (e as Error).message));
          }
          return;
        }
        case 'result': {
          live.close();
          run.patch({ usage: usageOf(m) });
          const secs = Math.round(m.duration_ms / 1000);
          const ended = m.subtype !== 'success' || m.is_error;
          const waits = !interrupting && !!limited && (ended || !!limited.hit);
          const until = waits ? resetAt() : undefined;
          limited = undefined;
          if (waits) {
            const why = m.subtype === 'success' ? m.result : (m.errors ?? []).join('\n');
            if (why) run.emit({ type: 'system', text: why });
          } else if (m.subtype === 'success' && !m.is_error) {
            run.emit({ type: 'result', text: `Task finished: ${m.num_turns} steps, ${secs}s.` });
          } else if (interrupting) {
            run.emit({ type: 'system', text: 'Interrupted.' });
          } else {
            const why = m.subtype === 'success' ? m.result : [...(m.errors ?? [])].join('\n') || m.subtype;
            run.emit({ type: 'error', text: why || 'The turn ended with an error.' });
          }
          const more = (m as { queued_turn_count?: number }).queued_turn_count ?? 0;
          if (more > 0) return;
          if (interrupting) state('idle', 'interrupted');
          // no failure: it goes on where it stopped once the limit has reset
          else if (waits) run.patch({ state: 'idle', step: 'the subscription limit is reached', paused: { why: 'subscription', at: Date.now(), ...(until ? { until } : {}) } });
          else if (m.subtype === 'success' && !m.is_error) state('finished', 'done; waiting for a follow-up');
          else state('failed', m.subtype === 'error_max_turns' ? 'stopped: too many turns' : m.subtype === 'error_max_budget_usd' ? 'stopped: budget used up' : 'ended with an error');
          interrupting = false;
          armIdle();
          void lookAtContext(true);
          void refreshLimits();
          return;
        }
        default:
          return;
      }
    }

    const done = (async () => {
      try {
        for await (const m of q) handle(m);
      } catch (e) {
        if (stopping || abort.signal.aborted) return;
        const detail = stderr.trim().split('\n').filter(Boolean).slice(-3).join(' ');
        throw new Error(`Claude Code stopped unexpectedly: ${(e as Error).message}${detail ? ` (${detail.slice(0, 400)})` : ''}`);
      } finally {
        clearTimeout(idle);
        live.close();
        for (const item of tools.values()) {
          if (item.tool?.status === 'running') { item.tool.status = 'error'; item.tool.output = 'The session ended before this finished.'; run.update(item); }
        }
      }
    })();

    return {
      async send(text, images) {
        clearTimeout(idle);
        input.push(text, images);
        state('running', 'working on a follow-up');
      },
      async interrupt() {
        interrupting = true;
        await q.interrupt();
      },
      async setModel(model) {
        await q.setModel(model || undefined);
      },
      async setEffort(effort) {
        await q.applyFlagSettings({ effortLevel: (effort as EffortLevel | undefined) ?? null });
      },
      async setPlan(on) {
        const r = await q.setPermissionMode(on ? 'plan' : 'default');
        if (r && r.mode !== (on ? 'plan' : 'default')) throw new Error(`Claude Code stays in the mode "${r.mode}".`);
      },
      extras,
      async stop() {
        stopping = true;
        clearTimeout(idle);
        input.end();
        q.close();
      },
      done,
    };
  }

  return {
    id: 'claude',
    name: 'Claude',
    options: { effort: ['low', 'medium', 'high', 'xhigh', 'max'], plan: true, compact: true },
    refuseImages: async (images) => claudeRefuses(images),
    async available() {
      if (!config.value.providers.claude.enabled) return { ok: false, reason: 'Claude is switched off (Settings → Models)' };
      const t = await check();
      return t.ok ? { ok: true } : { ok: false, reason: t.reason };
    },
    start,
  };
}
