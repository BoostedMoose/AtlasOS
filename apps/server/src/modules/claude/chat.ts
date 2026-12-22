// Claude as a plain tool-using model for AtlasOS (Atlas's fallback, utility jobs): one Claude Code process
// through the Agent SDK, with the same executable, subscription login and cleaned environment as the agent
// provider. Every built-in tool is off and nothing is read from disk (no settings, hooks, CLAUDE.md, MCP
// servers, session files); the only tools are the host's own, served by an in-process MCP server whose
// calls the host answers. So Claude can do exactly what the host offers, nothing more.
import { connect } from 'node:net';
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { McpServerConfig, McpSdkServerConfigWithInstance, Options, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { Json, ModelChoice } from '@atlas/protocol';
import type { ImagePart } from '../../kernel/services.ts';
import { claudeContent } from '../attachments/image.ts';
import { childEnv, readableThinking, resolveExecutable } from './provider.ts';

export { resolveExecutable };

/** name of the in-process tool server; Claude Code calls its tools `mcp__atlas__<tool>` */
export const HOST_SERVER = 'atlas';
export const HOST_PREFIX = `mcp__${HOST_SERVER}__`;
/** a host tool call may wait this long for its answer (an agent dispatch can take a while) */
const TOOL_TIMEOUT_MS = 15 * 60_000;

export interface HostTool { name: string; description: string; parameters: Json }
export interface HostToolResult { text: string; isError?: boolean }

export interface ToolSessionOptions {
  /** the configured Claude Code path (providers.claude.path) */
  executable: string;
  /** alias (haiku, sonnet, …) or full model id */
  model?: string;
  system: string;
  prompt: string;
  /** pictures that go with the prompt */
  images?: ImagePart[];
  tools: HostTool[];
  /** a call of one of the host tools; name without the mcp__atlas__ prefix */
  onCall(name: string, args: Record<string, Json>): Promise<HostToolResult>;
  /** working folder of the process; nothing is read from it */
  cwd: string;
  maxTurns?: number;
  /** let the model reason and send a readable summary of it; default false */
  think?: boolean;
  maxOutputTokens?: number;
  stderr?: (text: string) => void;
}

export interface ToolSession {
  messages: AsyncIterable<SDKMessage>;
  close(): void;
}

interface Transport {
  start(): Promise<void>;
  send(message: unknown): Promise<void>;
  close(): Promise<void>;
  onmessage?: (message: unknown) => void;
}

interface RpcRequest { jsonrpc?: string; id?: string | number; method?: string; params?: Record<string, unknown> }

/** A minimal MCP server living in this process: lists the host tools with their JSON Schemas as given
 *  (no conversion, no validation of the arguments) and hands every call to the host. */
function hostServer(tools: HostTool[], onCall: ToolSessionOptions['onCall']): McpServerConfig {
  const list = tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.parameters, _meta: { 'anthropic/alwaysLoad': true } }));
  async function answer(t: Transport, msg: RpcRequest) {
    if (!msg || typeof msg !== 'object' || msg.id === undefined || typeof msg.method !== 'string') return;
    const reply = (result: unknown) => t.send({ jsonrpc: '2.0', id: msg.id, result }).catch(() => undefined);
    switch (msg.method) {
      case 'initialize':
        return reply({ protocolVersion: String(msg.params?.protocolVersion ?? '2025-06-18'), capabilities: { tools: {} }, serverInfo: { name: 'atlasos', version: '0.1.0' } });
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({ tools: list });
      case 'tools/call': {
        const name = String(msg.params?.name ?? '');
        const args = (msg.params?.arguments && typeof msg.params.arguments === 'object' ? msg.params.arguments : {}) as Record<string, Json>;
        try {
          const r = await onCall(name, args);
          return reply({ content: [{ type: 'text', text: r.text }], isError: !!r.isError });
        } catch (e) {
          return reply({ content: [{ type: 'text', text: (e as Error).message || String(e) }], isError: true });
        }
      }
      default:
        return t.send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } }).catch(() => undefined);
    }
  }
  const instance = {
    async connect(t: Transport) {
      t.onmessage = (m) => { void answer(t, m as RpcRequest); };
      await t.start();
    },
    async close() { /* nothing held */ },
  };
  return { type: 'sdk', name: HOST_SERVER, timeout: TOOL_TIMEOUT_MS, instance: instance as unknown as McpSdkServerConfigWithInstance['instance'] };
}

/** Only Haiku can still be told not to reason; the newer Opus, Sonnet and Fable models refuse such a request. */
export const canStopThinking = (model: string | undefined) => /haiku/i.test(model ?? '');

/** The options for reasoning, on or as far off as the model allows. */
export function thinkingOptions(model: string | undefined, think: boolean): Pick<Options, 'thinking' | 'effort'> {
  if (think) return { thinking: readableThinking(model) };
  if (canStopThinking(model)) return { thinking: { type: 'disabled' } };
  return { thinking: { type: 'adaptive', display: 'omitted' }, effort: 'low' };
}

/** Start one Claude Code turn on the prompt. Its messages include partial stream events. */
export function openToolSession(o: ToolSessionOptions): ToolSession {
  const exe = resolveExecutable(o.executable);
  if (!exe) throw new Error(`Claude Code was not found${o.executable ? ` at "${o.executable}"` : ''}. Set its path under Settings → Models.`);
  const env = childEnv();
  if (o.maxOutputTokens) env.CLAUDE_CODE_MAX_OUTPUT_TOKENS = String(Math.max(256, Math.round(o.maxOutputTokens)));
  const abort = new AbortController();
  const hasTools = o.tools.length > 0;
  // pictures need the streaming form of a prompt; its stream stays open until the turn is over, as tool calls need it
  let finished = () => {};
  const over = new Promise<void>((r) => { finished = r; });
  const content = claudeContent(o.prompt, o.images);
  const once = (async function* (): AsyncGenerator<SDKUserMessage> {
    yield { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null } as SDKUserMessage;
    await over;
  });
  const q = query({
    prompt: typeof content === 'string' ? content : once(),
    options: {
      pathToClaudeCodeExecutable: exe,
      cwd: o.cwd,
      env,
      model: o.model || undefined,
      systemPrompt: o.system,
      tools: [],
      mcpServers: hasTools ? { [HOST_SERVER]: hostServer(o.tools, o.onCall) } : {},
      mcpServersDelivery: 'argv',
      strictMcpConfig: true,
      settingSources: [],
      // the host's tools are allowed; dontAsk denies anything else without asking
      allowedTools: hasTools ? [`mcp__${HOST_SERVER}`] : [],
      permissionMode: 'dontAsk',
      persistSession: false,
      includePartialMessages: true,
      verbatimPrompts: true,
      ...thinkingOptions(o.model, !!o.think),
      maxTurns: o.maxTurns ?? 12,
      abortController: abort,
      stderr: o.stderr,
    },
  });
  return {
    messages: (async function* () {
      try {
        for await (const m of q) { if (m.type === 'result') finished(); yield m; }
      } finally { finished(); }
    })(),
    close() {
      finished();
      try { q.close(); } catch { /* already ended */ }
      abort.abort();
    },
  };
}

/** Claude Code's model notes end with API prices; under the subscription login they do not apply and mislead. */
export const withoutPrice = (note: string) => note.replace(/\s*·\s*\$[^·]*$/, '');

/** The models Claude Code offers this login. Starts the process without sending a prompt, so nothing is billed. */
export async function listModels(executable: string, cwd: string, ms = 20_000): Promise<ModelChoice[]> {
  const exe = resolveExecutable(executable);
  if (!exe) throw new Error('Claude Code was not found.');
  const abort = new AbortController();
  // a prompt stream that never sends anything
  const silent = (async function* (): AsyncGenerator<never> { await new Promise<void>((r) => abort.signal.addEventListener('abort', () => r(), { once: true })); })();
  const q = query({
    prompt: silent,
    options: {
      pathToClaudeCodeExecutable: exe, cwd, env: childEnv(), tools: [], mcpServers: {}, strictMcpConfig: true, settingSources: [],
      permissionMode: 'dontAsk', persistSession: false, abortController: abort,
    },
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    const list = await Promise.race([
      q.supportedModels(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Claude Code did not answer in time.')), ms); }),
    ]);
    return list.filter((m) => m.value && m.value !== 'default')
      .map((m) => ({ id: m.value, name: m.displayName || m.value, ...(m.description ? { note: withoutPrice(m.description) } : {}), think: true, images: true }));
  } finally {
    clearTimeout(timer);
    try { q.close(); } catch { /* already ended */ }
    abort.abort();
  }
}

const proxied = () => ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy'].some((k) => !!process.env[k]);
let lastReach: { at: number; ok: boolean } | undefined;

/** Can this machine open a connection to Claude's API? (Behind a proxy this cannot be told; then yes.) */
export async function claudeReachable(ms = 2500): Promise<boolean> {
  if (proxied()) return true;
  if (lastReach && Date.now() - lastReach.at < (lastReach.ok ? 30_000 : 8_000)) return lastReach.ok;
  const ok = await new Promise<boolean>((resolve) => {
    const s = connect({ host: 'api.anthropic.com', port: 443 });
    const done = (v: boolean) => { clearTimeout(timer); s.destroy(); resolve(v); };
    const timer = setTimeout(() => done(false), ms);
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
  lastReach = { at: Date.now(), ok };
  return ok;
}
