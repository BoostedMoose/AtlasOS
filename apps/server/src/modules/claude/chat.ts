// Claude as a plain tool-using model for AtlasOS (Core's fallback, utility jobs): one Claude Code process
// through the Agent SDK, with the same executable, subscription login and cleaned environment as the agent
// provider. Every built-in tool is off and nothing is read from disk (no settings, hooks, CLAUDE.md, MCP
// servers, session files); the only tools are the host's own, served by an in-process MCP server whose
// calls the host answers. So Claude can do exactly what the host offers, nothing more.
import { connect } from 'node:net';
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { McpServerConfig, McpSdkServerConfigWithInstance, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { Json } from '@atlas/protocol';
import { childEnv, resolveExecutable } from './provider.ts';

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
  tools: HostTool[];
  /** a call of one of the host tools; name without the mcp__atlas__ prefix */
  onCall(name: string, args: Record<string, Json>): Promise<HostToolResult>;
  /** working folder of the process; nothing is read from it */
  cwd: string;
  maxTurns?: number;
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

/** Start one Claude Code turn on the prompt. Its messages include partial stream events. */
export function openToolSession(o: ToolSessionOptions): ToolSession {
  const exe = resolveExecutable(o.executable);
  if (!exe) throw new Error(`Claude Code was not found${o.executable ? ` at "${o.executable}"` : ''}. Set its path under Settings → Providers → Claude.`);
  const env = childEnv();
  if (o.maxOutputTokens) env.CLAUDE_CODE_MAX_OUTPUT_TOKENS = String(Math.max(256, Math.round(o.maxOutputTokens)));
  const abort = new AbortController();
  const hasTools = o.tools.length > 0;
  const q = query({
    prompt: o.prompt,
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
      thinking: { type: 'disabled' },
      maxTurns: o.maxTurns ?? 12,
      abortController: abort,
      stderr: o.stderr,
    },
  });
  return {
    messages: q,
    close() {
      try { q.close(); } catch { /* already ended */ }
      abort.abort();
    },
  };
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
