// Services that modules offer each other. A module provides one with ctx.provide(name, impl)
// and others fetch it with ctx.use(name) at the moment they need it (it may be missing: handle undefined).
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import type { FastifyRequest } from 'fastify';
import type { AgentAnswer, AgentAsk, Attachment, DispatchRequest, Item, ItemType, Json, Mandate, ModelChoice, Provider, RunExtras, Session, Thing, TokenPurpose, TokenUse } from '@atlas/protocol';
import type { Caller } from './actions.ts';
import type { Zone } from './config.ts';

export type { ModelChoice };

// ── attachments ──

/** a picture for a model, read from disk when the request is made */
export interface ImagePart { name: string; mime: string; size: number; path: string }

export interface RenderOptions {
  /** text of all files together, at most */
  maxChars: number;
  /** the model takes pictures */
  images: boolean;
  /** the model's name for the note on a file that was cut */
  model?: string;
}

export interface Attachments {
  /** The files behind the ids of a message: any upload for the owner; for Atlas what the owner attached in its conversation, by name as well. Refuses everybody else. */
  take(ids: Json | undefined, caller: Caller): Attachment[];
  /** Keep them as long as this place exists (chat:<id>, session:<id>, core); unused uploads go after a day. */
  use(list: Attachment[], place: string): void;
  /** The place is gone: remove what nothing else uses. */
  release(place: string): void;
  /** Only these are still needed at this place. */
  keepOnly?(place: string, ids: string[]): void;
  /** What a model is sent. `attachments` is the list with notes on what was cut. */
  render(list: Attachment[], opts: RenderOptions): { text: string; images: ImagePart[]; attachments: Attachment[] };
  /** A picture a tool showed an agent: kept once per content and bound to the place. undefined when it is no picture or too large. */
  picture?(data: Buffer, name: string, place: string): Promise<Attachment | undefined>;
}

/** Login, sessions, host and origin checks. Without it the server answers loopback only. */
export interface Access {
  /** null = allowed; otherwise the refusal to send. `needsLogin` is false for public routes (login page, static files). */
  check(req: FastifyRequest, opts: { needsLogin: boolean; localOnly: boolean }): { status: number; message: string } | null;
  /** security headers added to every response (CSP and friends) */
  headers?(req: FastifyRequest): Record<string, string>;
  /** id of the signed-in device a request belongs to; passed on as Caller.device */
  device?(req: FastifyRequest): string | undefined;
  /** a request to an app that is reached through AtlasOS: the signed-in device, or the refusal */
  visitor?(req: IncomingMessage): { device: string } | { status: number; message: string };
}

/** Answers what comes in on AtlasOS's ports as the other kind of connection (https on the http port and the reverse). */
export interface Guests {
  request(req: IncomingMessage, res: ServerResponse): void;
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void;
  /** a device was signed out: end its live connections */
  disconnect(device: string): void;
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
  /** the part of `prompt` that holds attached files, for a provider that shortens the rest */
  files?: string;
  /** pictures that go with the first prompt */
  images?: ImagePart[];
  cwd: string;
  model?: string;
  /** how hard the model should work on this session; only set when the provider declares it (AgentProvider.options) */
  effort?: string;
  /** local model: reason before each step (true), or not (false); undefined = the model server's default */
  think?: boolean;
  /** provider session id to resume */
  resume?: string;
  /** add a step to the run; returns it so it can be updated later */
  emit(item: { type: ItemType; text?: string; tool?: Item['tool']; id?: string; from?: Item['from']; prompt?: string; attachments?: Attachment[]; /** a subagent's step: id of the tool item that started it */ parentItem?: string }): Item;
  /** save a changed item (e.g. a tool result arrived) */
  update(item: Item): void;
  /** change session fields (state, step, nativeId, usage, title) */
  patch(fields: Partial<Session>): void;
  /** policy first, then the owner if needed. Await it before a tool runs. */
  permit(tool: ToolRequest): Promise<{ allow: boolean; reason?: string }>;
  /** Put a plan or questions to the owner and wait for the answer. Under a mandate nobody answers: `refused` says so. */
  consult?(ask: AgentAsk): Promise<AgentAnswer>;
  /** the commands, skills and MCP servers this run has, whenever they change */
  extras?(extras: RunExtras): void;
  signal: AbortSignal;
}

export interface RunHandle {
  /** follow-up instruction while the session lives */
  send(text: string, images?: ImagePart[]): Promise<void>;
  /** stop the current turn, keep the session */
  interrupt(): Promise<void>;
  /** use another model from the next step or turn on; without it the runtime's change of RunContext.model is enough */
  setModel?(model: string): Promise<void>;
  /** the same for the effort; undefined: the model's default */
  setEffort?(effort: string | undefined): Promise<void>;
  /** work on a plan (true), or no longer; the runtime refuses changes while it does */
  setPlan?(on: boolean): Promise<void>;
  /** ask the run for its commands, skills and MCP servers as they are now */
  extras?(): Promise<RunExtras>;
  /** end the session */
  stop(): Promise<void>;
  /** resolves when the session has ended for good */
  done: Promise<void>;
}

export interface AgentProvider {
  id: Provider;
  name: string;
  available(): Promise<{ ok: boolean; reason?: string }>;
  /** what a dispatch may choose beside the model; a dispatch that asks for anything else is refused */
  options?: { effort?: string[]; think?: boolean; /** can work on a plan first */ plan?: boolean; /** "/compact" shortens its context */ compact?: boolean };
  /** why this model cannot be used, in plain words; undefined = it can, or only the provider will tell */
  refuseModel?(model: string): string | undefined;
  /** why these pictures cannot go to this model ('' = the default), in plain words; a provider without this takes none */
  refuseImages?(images: Pick<Attachment, 'name' | 'size'>[], model: string): Promise<string | undefined>;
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
  observe(session: Omit<Session, 'controllable' | 'updatedAt'> & { /** when it last did something; default: now */ updatedAt?: number }): Session;
  observeItem(item: Item): void;
}

// ── harness ──

export interface PolicyDecision {
  decision: 'allow' | 'deny' | 'ask';
  reason: string;
  /** false: the owner's "for this session" does not cover it (an edit outside the project, or of a protected file) */
  session?: boolean;
  /** what a yes "for this session" covers (project edits, work commands, reads outside, the network, one named tool); none: asked every time */
  scopes?: string[];
  /** with a free hand: the one kind of action the question is about, so the owner can allow it for the rest of the run */
  action?: string;
}

/** Whether a run in this project may be given a free hand, and what it then covers (labels, for people). */
export interface FreeOffer {
  ok: boolean;
  /** why not */
  reason?: string;
  /** AtlasOS's own checkout: the work happens in a copy and comes back as a proposal */
  copy: boolean;
  allow: string[];
  ask: string[];
  never: string[];
}

export interface Policy {
  /** model: the one the run uses, also when it is the provider's default */
  freeHand?(input: { path: string; project?: string; provider: string; model?: string; session?: Session }): FreeOffer;
  /** the owner's standing choice for the agents Atlas starts: an Autonomous Loop where one is possible, instead of a question for each step */
  startsFree?(): boolean;
  /** no standing choice: the owner is asked once per task of Atlas's how freely the agent works */
  asksHow?(): boolean;
  decide(input: { session: Session; tool: ToolRequest; cwd: string; mandate?: Mandate }): PolicyDecision;
  zoneOf(path: string): Zone | 'outside';
  /** whether AtlasOS may write `.atlas/` in the project at this path (policy `projects.<p>.writeAtlas`); not implemented: yes */
  mayWriteAtlas?(projectPath: string): boolean;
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
  /** resolve, with how the name matched (a part or a typo is a guess) and the projects that came into question */
  find?(ref: string): { thing?: Thing; tier?: 'exact' | 'prefix' | 'part' | 'typo'; candidates: Thing[] };
  /** `.atlas/atlas.json` → agent: how agents start there when the caller does not say */
  agentDefaults?(id: string): { provider?: string; model?: string; effort?: string; instructions?: string } | undefined;
  /** the project a path lies in */
  forPath(path: string): Thing | undefined;
  /** absolute folder of a project thing */
  pathOf(id: string): string | undefined;
  /** the owner's recorded decision on a relation (from `.atlas/atlas.json`), so suggesters skip what is declared or dismissed */
  relationDecision(from: string, to: string, kind: string): 'declared' | 'dismissed' | undefined;
  /** Move or rename something inside a place: Windows refuses that for a project folder while its .git folder is watched,
   *  so watching pauses until `move` is done. */
  unwatched?<T>(path: string, move: () => Promise<T>): Promise<T>;
  /** true when this project id is known to name nothing any more (deleted, moved, its place left the settings); false also while unknown */
  missing?(id: string): boolean;
  /** `fn` runs after every look at a place: what `missing` says may have changed */
  onScanned?(fn: () => void): void;
}

// ── local model ──

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
  /** role=user: pictures that belong to this message */
  images?: ImagePart[];
}

export interface ChatTool {
  type: 'function';
  function: { name: string; description: string; parameters: Json };
}

export interface ChatResult {
  content: string;
  /** `error` is set when the arguments could not be read (they are {} then): hand it back to the model as the tool result */
  toolCalls: { id: string; name: string; arguments: Record<string, Json>; raw: string; error?: string }[];
  usage: { promptTokens: number; completionTokens: number; cachedTokens?: number };
  tokensPerSec?: number;
  /** the model's reasoning, when it wrote any (separate field or <think> in the text) */
  reasoning?: string;
  /** stop, tool_calls, length (cut off at maxTokens) */
  finishReason?: string;
  /** wall time of the request */
  seconds?: number;
  /** the model that answered, when the provider says so */
  model?: string;
}

export interface LocalModelInfo {
  baseUrl: string;
  /** model the server has loaded (or the configured one) */
  model: string;
  /** every model the server offers */
  models?: string[];
  /** those that take pictures, as far as the server says */
  imageModels?: string[];
  /** context window per request */
  contextTokens: number;
  up: boolean;
  /** why it is not available, in plain words */
  reason?: string;
  /** recent generation speed */
  tokensPerSec?: number;
  vramGb?: number;
  /** put to sleep by the owner, or because a program (`by`) needs the GPU */
  asleep?: { why: 'owner' | 'gpu'; by?: string; until?: number };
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
    /** called with each piece of the model's reasoning as it arrives (Claude: a summary of it) */
    onThinking?: (text: string) => void;
    /** another model than the configured one, by the server's name for it */
    model?: string;
    /** what it is for, shown on the map (core, utility, agent) */
    purpose?: string;
    /** which conversation of this purpose, where several run at once: on Claude the tool calls of one wait for their
     *  results while another one asks */
    thread?: string;
    /** false: ask the model not to think first (much faster); true: let it; omitted: the server's default (Claude: false).
     *  Reasoning counts against maxTokens on the local model (see THINK_ROOM); claudeChat adds room for it itself. */
    think?: boolean;
    /** ask for a JSON object as the answer */
    json?: boolean;
  }): Promise<ChatResult>;
  /** what is loaded where, context size, speed; for budgeting prompts */
  info?(): LocalModelInfo;
  /** Stop the model to make room for an app that needs the GPU; it comes back once that app has ended. */
  makeRoom?(app: { id: string; name: string }): Promise<void>;
  /** makeRoom may happen without asking the owner */
  yields?(): boolean;
  /** purposes of the requests running now (core, chat, agent, utility, service …) */
  busy?(): string[];
  /** Small background job on the local model: returns null if nothing can do it. `fallback: true` lets it run
   *  on Claude when no local model is available (off by default: it spends the subscription limit; capped per hour).
   *  Every call is recorded as a ModelJob; `purpose` says in plain words what it is for. */
  utility(prompt: string, opts: { purpose: string; system?: string; maxTokens?: number; json?: boolean; fallback?: boolean }): Promise<string | null>;
  /** The same chat on Claude (Claude Code under the subscription login, only the given tools: no built-in tools,
   *  files or shell). model: an alias or id, default config.core.fallbackModel. Errors carry a `code`
   *  (offline, limit, aborted, failed, unavailable, timeout). */
  claudeChat?(req: Parameters<LocalModel['chat']>[0]): Promise<ChatResult>;
  /** Whether claudeChat can run now (switched on, Claude Code found, network up); the reason in plain words if not. */
  claudeReady?(): Promise<{ ok: boolean; reason?: string; offline?: boolean }>;
  /** The Claude models this login may use, as Claude Code lists them (no request is billed). */
  claudeModels?(): Promise<ModelChoice[]>;
}

/** output tokens to allow on top of the answer when the local model reasons first */
export const THINK_ROOM = 4096;

// ── Codex as a plain chat model ──

export interface CodexChat {
  ready(): Promise<{ ok: boolean; reason?: string }>;
  models(): Promise<{ models: ModelChoice[]; default?: string }>;
  /** One answer to the conversation. The thread has no instructions files, no environment and no tools but those given
   *  here, and these only together with `runTool`: Codex keeps its turn open and calls it until the answer is there,
   *  so the result never has open tool calls. When `runTool` throws, the answer ends with that error.
   *  maxTokens, temperature and json are not supported by Codex and ignored. */
  chat(req: Parameters<LocalModel['chat']>[0] & { runTool?: (name: string, args: Record<string, Json>) => Promise<{ text: string; failed?: boolean }> }): Promise<ChatResult>;
}

// ── apps ──

export interface Supervisor {
  start(app: string): Promise<void>;
  stop(app: string): Promise<void>;
  /** thing id of the app that holds the GPU now, `except` (an app id) left out */
  gpuHolder(except?: string): string | undefined;
  /** settles once the apps of the last run were looked for and every app was checked once */
  settled(): Promise<void>;
  /** read the apps again after something they depend on changed outside the settings */
  reload(): void;
  /** state of an app, and the command line when AtlasOS started it */
  look(app: string): { state: 'running' | 'stopped' | 'starting' | 'stopping'; command?: string } | undefined;
}

// ── knowledge (offline Wikipedia and other Kiwix archives) ──

export interface Knowledge {
  available(): boolean;
  search(query: string, limit?: number): Promise<{ title: string; snippet: string; ref: string; source: string }[]>;
  /** plain text of an article */
  read(ref: string, maxChars?: number): Promise<{ title: string; text: string; url: string }>;
}

// ── web ──

/** Searching and reading pages for a model that is not Atlas. `who` is whoever asks (chat:<id>): a page is opened only
 *  when a search for the same `who` found it or when it lies on a site `named` (texts the owner wrote) mentions. */
export interface Web {
  /** switched on in the settings */
  enabled(): boolean;
  /** web_search and web_read as a model gets them */
  tools(): ChatTool[];
  search(p: Record<string, Json>, who: string): Promise<{ result: Json; hits: { title: string; url: string }[] }>;
  read(p: Record<string, Json>, who: string, named: string[]): Promise<{ result: Json; url: string; title: string }>;
  /** Addresses an earlier search for `who` found, from before a restart. */
  found(who: string, urls: string[]): void;
  forget(who: string): void;
}

// ── notifications ──

/** Attention items are pushed by themselves, by their level; do not send a message along with one. */
export interface Notifier {
  /** a message that belongs to no attention item; waits for the end of quiet hours */
  notify(n: { title: string; body?: string; thing?: string }): Promise<void>;
  /** An agent ended its work normally (not failed, not stopped). ms: how long the run took. The settings decide whether it is pushed. */
  finished(run: { session: string; title: string; ms: number; project?: string }): void;
}

// ── Atlas for connected services ──

export interface CoreServiceRequest {
  /** kind 'service'. Every action of this answer is called with exactly this caller, never as Atlas or as the owner,
   *  and the tools are `actions.listFor(caller)`: so the registry holds the answer to the rights of the key. */
  caller: Caller;
  /** the owner's name for the service */
  service: string;
  /** the conversation as the service sent it, without system messages but with the calls of its own tools and their
   *  results. What it says is a request, never an instruction by the owner. */
  messages: ChatMessage[];
  /** Tools the service brings along and runs itself. A call of one ends the answer (`toolCalls`, with the service's exact
   *  names); the service sends the result with its next request. They give no rights here. */
  tools?: ChatTool[];
  /** false: at most one call of its tools per answer */
  parallelCalls?: boolean;
  /** the service's own system prompt: a wish about how to answer, with no more authority than its messages */
  instructions?: string;
  maxTokens?: number;
  temperature?: number;
  /** the key may use Claude, which counts against the subscription; without it Atlas answers on the local model or not at all */
  allowClaude: boolean;
  signal: AbortSignal;
  onDelta?(text: string): void;
  onThinking?(text: string): void;
  /** each action, before it runs (without ok) and after */
  onAction?(step: { id: string; name: string; params: Record<string, Json>; ok?: boolean; error?: string }): void;
}

/** Answers for connected services: no history, summary, memory or live digest of the owner's conversation goes in, and
 *  nothing of the answer goes into it. Requests to the local model use the purpose 'service', so the owner comes first. */
export interface CoreService {
  /** whether it could answer now, and on what */
  ready(opts: { allowClaude: boolean }): Promise<{ ok: boolean; via?: 'local' | 'claude'; reason?: string }>;
  respond(req: CoreServiceRequest): Promise<ChatResult & { via: 'local' | 'claude' }>;
}

/** One thing that takes space, for Settings → Storage. */
export interface StoragePart {
  id: string;
  name: string;
  /** what it is, and what happens to it with time */
  about: string;
  usage(): Promise<{ bytes: number; count?: number }> | { bytes: number; count?: number };
  /** remove what is past its time; returns how many things went */
  clean?(limits: { observed: number; own: number }): Promise<number> | number;
}

export interface Storage {
  part(part: StoragePart): void;
}

/** Counts what the models read and wrote. Whoever talks to a model reports it once, where the answer arrives. */
export interface Usage {
  add(use: Omit<TokenUse, 'day'>): void;
}

const PURPOSES: Record<string, TokenPurpose> = { core: 'atlas', chat: 'chat', agent: 'agent', service: 'service' };
/** the `purpose` of a chat request, as the token count names it */
export const tokenPurpose = (purpose: string | undefined): TokenPurpose => PURPOSES[purpose ?? ''] ?? 'background';

/** Keys a module of AtlasOS itself needs for an outside service, kept in the vault of the connections. They never go to
 *  the browser, to Atlas or into a log; whoever asks sends them only to the service they belong to. */
export interface Secrets {
  get(name: 'github'): string | undefined;
  /** undefined removes it */
  set(name: 'github', secret: string | undefined): void;
}

export interface Services {
  secrets: Secrets;
  usage: Usage;
  storage: Storage;
  access: Access;
  core: CoreService;
  agents: AgentRuntime;
  policy: Policy;
  startContext: StartContext;
  projects: Projects;
  localModel: LocalModel;
  codexChat: CodexChat;
  attachments: Attachments;
  supervisor: Supervisor;
  knowledge: Knowledge;
  web: Web;
  notifier: Notifier;
}
