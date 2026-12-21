// Services that modules offer each other. A module provides one with ctx.provide(name, impl)
// and others fetch it with ctx.use(name) at the moment they need it (it may be missing: handle undefined).
import type { FastifyRequest } from 'fastify';
import type { DispatchRequest, Item, ItemType, Json, Mandate, Provider, Session, Thing } from '@atlas/protocol';
import type { Zone } from './config.ts';

/** Login, sessions, host and origin checks. Without it the server answers loopback only. */
export interface Access {
  /** null = allowed; otherwise the refusal to send. `needsLogin` is false for public routes (login page, static files). */
  check(req: FastifyRequest, opts: { needsLogin: boolean; localOnly: boolean }): { status: number; message: string } | null;
}

// ── agents ──

export interface ToolRequest {
  /** provider's tool name, e.g. Bash, Edit, Write, Read, shell, apply_patch */
  name: string;
  input: Json;
  /** normalised kind so the policy does not need to know every provider's tool names */
  kind: 'read' | 'edit' | 'shell' | 'network' | 'other';
  /** absolute paths the call touches, as far as known */
  files?: string[];
  /** the command line for kind=shell */
  command?: string;
}

export interface RunContext {
  session: Session;
  /** the owner's task */
  task: string;
  /** charter + memory + briefing + task, assembled by the start-context service; send this as the first prompt */
  prompt: string;
  cwd: string;
  model?: string;
  /** provider session id to resume */
  resume?: string;
  /** add a step to the run; returns it so it can be updated later */
  emit(item: { type: ItemType; text?: string; tool?: Item['tool']; id?: string }): Item;
  /** save a changed item (e.g. a tool result arrived) */
  update(item: Item): void;
  /** change session fields (state, step, nativeId, usage, title) */
  patch(fields: Partial<Session>): void;
  /** policy first, then the owner if needed. Await it before a tool runs. */
  permit(tool: ToolRequest): Promise<{ allow: boolean; reason?: string }>;
  signal: AbortSignal;
}

export interface RunHandle {
  /** follow-up instruction while the session lives */
  send(text: string): Promise<void>;
  /** stop the current turn, keep the session */
  interrupt(): Promise<void>;
  /** end the session */
  stop(): Promise<void>;
  /** resolves when the session has ended for good */
  done: Promise<void>;
}

export interface AgentProvider {
  id: Provider;
  name: string;
  available(): Promise<{ ok: boolean; reason?: string }>;
  start(run: RunContext): Promise<RunHandle>;
}

export interface AgentRuntime {
  registerProvider(provider: AgentProvider): void;
  providers(): AgentProvider[];
  dispatch(req: DispatchRequest, by: 'owner' | 'core' | 'system'): Promise<Session>;
  send(session: string, text: string): Promise<void>;
  interrupt(session: string): Promise<void>;
  stop(session: string): Promise<void>;
  /** For observers: record a session that was started elsewhere (view-only). */
  observe(session: Omit<Session, 'controllable' | 'updatedAt'>): Session;
  observeItem(item: Item): void;
}

// ── harness ──

export interface PolicyDecision {
  decision: 'allow' | 'deny' | 'ask';
  reason: string;
}

export interface Policy {
  decide(input: { session: Session; tool: ToolRequest; cwd: string; mandate?: Mandate }): PolicyDecision;
  zoneOf(path: string): Zone | 'outside';
  /** active mandate of a session */
  mandateOf(session: string): Mandate | undefined;
  /** inside a mandate a question is parked instead of asked */
  park(session: string, question: string): void;
}

export interface StartContext {
  build(input: { project?: Thing; task: string; provider: Provider; session: Session }): Promise<string>;
}

// ── projects & files ──

export interface Projects {
  /** by thing id, slug or name */
  resolve(ref: string): Thing | undefined;
  /** the project a path lies in */
  forPath(path: string): Thing | undefined;
  /** absolute folder of a project thing */
  pathOf(id: string): string | undefined;
}

// ── local model ──

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}

export interface ChatTool {
  type: 'function';
  function: { name: string; description: string; parameters: Json };
}

export interface ChatResult {
  content: string;
  toolCalls: { id: string; name: string; arguments: Record<string, Json>; raw: string }[];
  usage: { promptTokens: number; completionTokens: number };
  tokensPerSec?: number;
}

export interface LocalModel {
  /** the model server answers and no other app holds the GPU */
  available(): boolean;
  chat(req: {
    messages: ChatMessage[];
    tools?: ChatTool[];
    maxTokens?: number;
    temperature?: number;
    signal?: AbortSignal;
    /** called with each piece of text as it is written */
    onDelta?: (text: string) => void;
    /** what it is for, shown on the map (core, utility, agent) */
    purpose?: string;
  }): Promise<ChatResult>;
  /** Small background job with a fallback when no local model is loaded: returns null if nothing can do it. */
  utility(prompt: string, opts?: { system?: string; maxTokens?: number; json?: boolean }): Promise<string | null>;
}

// ── apps ──

export interface Supervisor {
  start(app: string): Promise<void>;
  stop(app: string): Promise<void>;
  /** thing id of the app that holds the GPU now */
  gpuHolder(): string | undefined;
}

// ── knowledge (offline Wikipedia and other Kiwix archives) ──

export interface Knowledge {
  available(): boolean;
  search(query: string, limit?: number): Promise<{ title: string; snippet: string; ref: string; source: string }[]>;
  /** plain text of an article */
  read(ref: string, maxChars?: number): Promise<{ title: string; text: string; url: string }>;
}

// ── notifications ──

export interface Notifier {
  notify(n: { title: string; body?: string; thing?: string }): Promise<void>;
}

export interface Services {
  access: Access;
  agents: AgentRuntime;
  policy: Policy;
  startContext: StartContext;
  projects: Projects;
  localModel: LocalModel;
  supervisor: Supervisor;
  knowledge: Knowledge;
  notifier: Notifier;
}
