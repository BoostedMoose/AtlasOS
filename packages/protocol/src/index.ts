// Shared types of AtlasOS: the model (things, relations, events), agent sessions,
// attention items, actions and the wire messages between server and browser.
// Types only (erasable syntax): the server runs this file directly with Node.
import type { FreeHand } from './free.ts';
import type { TextEdit } from './edits.ts';
import type { ContextFill, RunLimits, RunPause, RunPortion } from './runs.ts';

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

// ───────────────────────── model ─────────────────────────

export type ThingKind =
  | 'machine' | 'drive' | 'place' | 'project' | 'area' | 'folder' | 'file'
  | 'app' | 'agent' | 'run' | 'memory' | 'document' | 'model'
  | (string & {}); // modules may add kinds

/** How a relation, area or entry came to exist. Declared overrides the rest. */
export type Origin = 'found' | 'observed' | 'suggested' | 'declared';

export type ThingState = 'idle' | 'running' | 'starting' | 'stopping' | 'stopped' | 'waiting' | 'ok' | 'warn' | 'bad' | 'offline';

export interface Thing {
  /** Stable id, `<kind>:<slug>`; e.g. `project:vinet-arm`, `app:comfyui`, `agent:s-91c2`. */
  id: string;
  kind: ThingKind;
  name: string;
  /** Containing thing: project → place → drive → machine; area → project; agent → project. */
  parent?: string;
  state?: ThingState;
  /** One line shown under the name. */
  summary?: string;
  /** Kind-specific data; see the module that owns the kind. */
  attrs: Record<string, Json>;
  origin?: Origin;
  /** Module that delivers this thing. */
  source: string;
  updatedAt: number;
}

export type RelationKind =
  | 'depends' | 'references' | 'submodule' | 'serves' | 'uses' | 'handoff' | 'memory' | 'cochange' | 'works_on'
  | (string & {});

export interface Relation {
  id: string;
  from: string;
  to: string;
  kind: RelationKind;
  origin: Origin;
  /** Why it exists, human readable (e.g. "import in src/can.c"). */
  evidence?: string;
  /** suggested relations wait for the owner. */
  status?: 'active' | 'pending' | 'dismissed';
  attrs?: Record<string, Json>;
  source: string;
}

export interface AtlasEvent {
  id: number;
  ts: number;
  /** dotted, e.g. `app.started`, `agent.item`, `file.changed`, `attention.added`, `core.action`. */
  type: string;
  /** thing the event is about */
  thing?: string;
  /** second thing for flows drawn on the map (from → to) */
  to?: string;
  text?: string;
  data?: Record<string, Json>;
}

// ───────────────────────── agents ─────────────────────────

export type Provider = 'claude' | 'codex' | 'local' | (string & {});

/** Who started a run or chat, or wrote a message in it. Absent on older records: unknown. */
export type Author = 'owner' | 'core' | 'system';

/** A file the owner added to a message (chat, Atlas or agent). Content: GET /api/attachments/<id>. */
export interface Attachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  /** how it reaches the model: as a picture, as text (also text taken from PDFs and documents), or not readable */
  kind: 'image' | 'text' | 'unreadable';
  /** what the owner should know, e.g. "only the first 40 pages were read" */
  note?: string;
}

export type SessionState = 'starting' | 'running' | 'waiting' | 'idle' | 'finished' | 'failed' | 'stopped';

export interface Session {
  id: string;
  provider: Provider;
  /** provider's own session id (for resume) */
  nativeId?: string;
  project?: string; // thing id
  cwd: string;
  /** its name: "Agent Smith" for runs started from AtlasOS, the subject for those only observed */
  title: string;
  /** what it was asked for, in one line; runs started from AtlasOS since they carry names */
  task?: string;
  /** what it was asked last, in one line, when it has been given more since the start */
  asked?: string;
  /** the owner is done with it: it stands apart in the list, and no new work is suggested for it */
  closed?: number;
  /** the owner chose to keep it for further work */
  kept?: number;
  state: SessionState;
  /** started from AtlasOS (true) or only observed (false, view-only) */
  controllable: boolean;
  startedBy?: Author;
  /** run this one took over from (continued with another provider) */
  continues?: string;
  model?: string;
  mandate?: string; // mandate id
  /** the owner gave this run a free hand in its project */
  free?: FreeHand;
  /** chosen at dispatch; kept for follow-ups */
  effort?: string;
  think?: boolean;
  /** limits of its own, set at dispatch; the settings hold for the others */
  limits?: RunLimits;
  portion?: RunPortion;
  /** AtlasOS stopped it at a limit; it goes on where it stopped when the owner says so */
  paused?: RunPause;
  /** it works on a plan and changes nothing until the owner approves it */
  plan?: boolean;
  context?: ContextFill;
  startedAt: number;
  updatedAt: number;
  usage?: { inputTokens?: number; /** part of inputTokens */ cachedTokens?: number; outputTokens?: number; costUsd?: number; turns?: number };
  /** current step in a few words, for the map */
  step?: string;
  /** its steps and pictures were removed at this time to save space; what stays is this entry and the task report */
  forgotten?: number;
}

const REUSE_MS = 7 * 86_400_000;
/** Has nothing to do and can be given more: started from AtlasOS, its turn is over, not closed, not from a mandate's copy,
 *  and used within the last week. */
export function isFree(s: Session, now = Date.now()): boolean {
  return s.controllable && !s.closed && !s.mandate && !s.forgotten && !s.paused && (s.state === 'idle' || s.state === 'finished' || s.state === 'stopped') && now - s.updatedAt < REUSE_MS;
}

export type ItemType = 'user' | 'assistant' | 'thinking' | 'tool' | 'permission' | 'system' | 'error' | 'result';

/** One step of a run. A tool item is updated in place when its result arrives. */
export interface Item {
  id: string;
  session: string;
  turn: number;
  ts: number;
  type: ItemType;
  text?: string;
  /** type=user: who wrote it */
  from?: Author;
  attachments?: Attachment[];
  /** type=user, first of a run: the full prompt the agent received (charter, memory, briefing, task), when it differs from `text` */
  prompt?: string;
  /** step of a subagent: id of the tool item (in the same session) that started the subagent */
  parentItem?: string;
  /** type=tool, on the step that started a subagent: how far that one is. The call itself may be over long before: one in
   *  the background works on. Missing on steps recorded before this was kept. `stopped`: cut off before its end. */
  subagent?: { state: 'running' | 'done' | 'failed' | 'stopped'; endedAt?: number };
  tool?: {
    name: string;
    input?: Json;
    output?: string;
    status: 'running' | 'ok' | 'error' | 'denied';
    /** files touched, for the map and co-change detection */
    files?: string[];
    /** pictures the tool showed the agent (a screenshot, an image it read), at most 4; content: GET /api/attachments/<id> */
    images?: Attachment[];
  };
}

export interface DispatchRequest {
  provider: Provider | 'auto';
  project: string; // thing id or project slug
  task: string;
  model?: string;
  /** claude and codex: how hard the model works (see agent.providers → options.effort) */
  effort?: string;
  /** local: reason before each step (true) or not (false); omitted = the model server's default */
  think?: boolean;
  mandate?: MandateGrant;
  /** limits of this run where they differ from the settings; 0: none */
  limits?: RunLimits;
  /** claude: work out a plan first; nothing is changed until the owner approves it */
  plan?: boolean;
  /** resume an earlier session instead of starting fresh */
  resume?: string;
}

export interface MandateGrant {
  scope: { project: string; branch?: string; milestone?: string };
  minutes: number;
  budget: { kind: 'turns' | 'tokens' | 'local-only'; amount?: number };
  /** no review item at the end: whoever granted it presents the result (proposal builds) */
  quiet?: boolean;
}

export interface Mandate extends MandateGrant {
  id: string;
  session?: string;
  state: 'active' | 'done' | 'expired' | 'revoked';
  grantedAt: number;
  endsAt: number;
  parked: { ts: number; question: string }[];
  worktree?: string;
}

// ───────────────────────── attention ─────────────────────────

export type AttentionKind = 'permission' | 'question' | 'review' | 'suggestion' | 'proposal' | 'decision' | 'reminder' | 'notice';

export interface AttentionItem {
  id: string;
  kind: AttentionKind;
  title: string;
  detail?: string;
  thing?: string;
  session?: string;
  /** buttons; the chosen id is sent back with `attention.resolve` */
  options: {
    id: string; label: string; style?: 'primary' | 'danger' | 'plain';
    /** the button only leads somewhere; the item stays open */
    keep?: boolean;
    /** the button puts the item off for this long */
    snoozeMs?: number;
  }[];
  state: 'open' | 'resolved';
  resolution?: string;
  createdAt: number;
  /** `quiet: true`: no push and no toast */
  data?: Record<string, Json>;
  /** how important it is (attention.ts); absent: worked out from the kind */
  level?: 1 | 2 | 3;
  /** names the matter: asking again with the same key updates the open item instead of adding one */
  key?: string;
  /** withdrawn by itself at this time */
  expiresAt?: number;
  /** put off by the owner until then */
  snoozedUntil?: number;
}

export * from './activity.ts';
export * from './attention.ts';
export * from './edits.ts';
export * from './events.ts';
export * from './free.ts';
export * from './runs.ts';
export * from './terminal.ts';
export * from './git.ts';

// ───────────────────────── actions ─────────────────────────

/** JSON-schema subset used for action parameters; also handed to Atlas as tool schema. */
export interface ParamSchema {
  type: 'object';
  properties: Record<string, { type: 'string' | 'number' | 'boolean' | 'object' | 'array'; description?: string; enum?: string[]; items?: Json }>;
  required?: string[];
}

/** Owner-only actions where "Atlas may do it" is risky enough to ask the owner once more, with the reason. They are
 *  switched on in the settings only, never with "Always allow" on a request. */
export const HANDOVER_WARN: Record<string, string> = {
  'attention.resolve': 'Atlas can then answer agents’ approval requests itself, without asking you.',
  'mandate.grant': 'Atlas can then give agents standing permissions on its own.',
  'proposal.accept': 'Atlas can then accept module proposals itself, which installs new code in AtlasOS.',
  'file.delete': 'Atlas can then delete files without asking you.',
  'project.create': 'Atlas can then make new project folders without asking you.',
  'hooks.install': 'Atlas can then install hooks, which run commands on your computer.',
  'git.push': 'Atlas can then send commits to a remote such as GitHub, where others may see them.',
  'git.discard': 'Atlas can then throw away changes that are not committed; most cannot be brought back.',
  'git.run.revert': 'Atlas can then take back what an agent changed, also what is not committed.',
  'github.pull.merge': 'Atlas can then merge pull requests on GitHub without you.',
};

export interface ActionInfo {
  /** dotted name, e.g. `app.start`, `agent.dispatch`, `map.focus`. */
  name: string;
  description: string;
  params: ParamSchema;
  /**
   * owner: only a signed-in person may call it (never Atlas, never an agent): approvals, mandates, harness, delete.
   * core: Atlas may call it as a tool.
   */
  audience: 'owner' | 'core';
  module: string;
  /** false: the settings cannot hand it to Atlas (core.allow has no effect on it) */
  handover?: false;
  /** audience owner: when Atlas is asked for it, the owner gets "Allow once" and "Decline" instead of a refusal */
  once?: true;
  /** audience core: Atlas asks the owner before each call unless the settings say otherwise (core.allow) */
  asks?: true;
}

export interface ActionResult<T = Json> {
  ok: boolean;
  result?: T;
  error?: string;
}

// ───────────────────────── sheets & briefings ─────────────────────────

export type SheetTemplate = 'notes' | 'table' | 'timeline' | 'flowchart' | 'block' | 'structure' | 'chart' | 'decision';

/** A sheet as written by an agent to `.atlas/sheets/<id>.json` (or a briefing section as Markdown → notes). */
export interface Sheet {
  id: string;
  template: SheetTemplate;
  title: string;
  /** thing the sheet is attached to */
  thing: string;
  author?: string;
  updatedAt: number;
  /** template-specific content; schemas in `harness/sheets/*.schema.json` */
  content: Json;
  /** decision sheets: the owner's choice, recorded by `sheet.decide` (`note`: optional words sent with it) */
  decision?: { option: string; at: number; by?: string; note?: string };
}

export const BRIEFING_SECTIONS = ['state', 'todos', 'ideas', 'requirements', 'decisions', 'changes'] as const;
export type BriefingSection = (typeof BRIEFING_SECTIONS)[number];

// ───────────────────────── limits & machine ─────────────────────────

export interface LimitGauge {
  provider: Provider;
  /** e.g. "5h", "week" */
  window: string;
  usedPct: number | null;
  resetsAt?: number;
  /** when this value was observed; Claude's only refreshes while sessions run */
  seenAt: number;
  /** local model (window "local", no quota): VRAM in use and recent generation speed instead */
  vramGb?: number;
  tokensPerSec?: number;
  /** model name or a plain-words state, shown under the gauge */
  note?: string;
}

/** what a model was asked for: a run, Atlas, a chat, AtlasOS's own small jobs, a connected service */
export type TokenPurpose = 'agent' | 'atlas' | 'chat' | 'background' | 'service';

/** Tokens AtlasOS used on one day for one purpose. */
export interface TokenUse {
  /** 2026-12-23, on the server's clock */
  day: string;
  provider: Provider;
  model: string;
  purpose: TokenPurpose;
  /** everything the model was given, what it still had from before (`cached`) included */
  read: number;
  cached: number;
  written: number;
}

/** answer of usage.get */
export interface TokenReport { /** the first day anything was counted */ begun: string | null; rows: TokenUse[] }

export interface MachineStats {
  machine: string;
  cpuPct: number;
  ramUsedGb: number;
  ramTotalGb: number;
  gpu?: { name: string; utilPct: number; vramUsedGb: number; vramTotalGb: number; holder?: string; tokensPerSec?: number };
  ts: number;
}

// ───────────────────────── chats ─────────────────────────

/** A conversation with one model, beside Atlas, started by the owner or by Atlas. No tools: it talks, it does not act.
 *  The owner sees and can join every chat; Atlas can read every chat when it needs to, but writes only in the ones it started. */
export interface Chat {
  id: string;
  provider: 'local' | 'claude' | 'codex';
  /** empty: the provider's configured default */
  model?: string;
  title: string;
  startedBy: Author;
  /** let the model reason before answering, and show it */
  think: boolean;
  /** let the model search the web and read pages; absent in chats from before this existed: yes */
  web?: boolean;
  /** standing instruction for this conversation */
  system?: string;
  state: 'idle' | 'answering';
  /** last entry of the branch being shown; the conversation is this entry and its parents */
  leaf?: string;
  pinned?: boolean;
  /** the project it is about (thing id), found by its name in what was written; null: the owner said none */
  project?: string | null;
  createdAt: number;
  updatedAt: number;
}

/** One search or one page a model asked for while it wrote an answer. */
export interface WebStep {
  kind: 'search' | 'read';
  /** the search words, or the address */
  text: string;
  /** read: title of the page */
  title?: string;
  /** search: what was found */
  hits?: { title: string; url: string }[];
  /** absent while it runs */
  ok?: boolean;
  /** why it failed, in plain words */
  error?: string;
}

export interface ChatEntry {
  id: string;
  chat: string;
  /** entry this one follows; siblings are versions (an edited message, a retried answer). null: the first */
  parent: string | null;
  /** user: a message to the model, written by `from` */
  role: 'user' | 'assistant' | 'error';
  from?: Author;
  attachments?: Attachment[];
  text: string;
  /** the model's reasoning, as far as the provider shows it */
  reasoning?: string;
  /** role=assistant: what was looked up in the web for this answer, in order */
  web?: WebStep[];
  ts: number;
  /** false while the model is still writing */
  done: boolean;
  /** role=assistant: what wrote it; one chat may use several models */
  provider?: Chat['provider'];
  model?: string;
  /** role=assistant: so many of the oldest messages were left out because the conversation did not fit this model's context */
  omitted?: number;
  /** role=assistant: the answer stopped at the length limit */
  cut?: boolean;
}

/** A model the owner can pick. */
export interface ModelChoice {
  id: string;
  name: string;
  note?: string;
  /** reasoning can be switched on and off */
  think: boolean;
  /** takes pictures */
  images: boolean;
}

/** chat.models: what each provider offers now */
export interface ProviderModels {
  provider: Chat['provider'];
  ok: boolean;
  reason?: string;
  /** id of the model used when none is chosen */
  default?: string;
  models: ModelChoice[];
  /** whether a chat with it can use the web, and why not */
  web?: { ok: boolean; reason?: string };
}

/** A background call AtlasOS itself makes to a model (summaries, memory, suggestions): listed so nothing runs unseen. */
export interface ModelJob {
  id: string;
  /** what it is for, in plain words */
  purpose: string;
  provider: 'local' | 'claude';
  model?: string;
  state: 'running' | 'ok' | 'failed';
  prompt: string;
  output?: string;
  reasoning?: string;
  startedAt: number;
  endedAt?: number;
}

// ───────────────────────── connections ─────────────────────────

/** What the key of a connected service allows: only talking, also looking things up, also changing things. */
export type ServiceLevel = 'talk' | 'read' | 'act';

/** What one connected service and AtlasOS said to each other. Kept apart from the owner's conversation with Atlas. */
export interface ServiceTalk {
  id: string;
  /** id of the key, and the name it had then (the key may be gone) */
  service: string;
  name: string;
  /** chat: it asked a model. mcp: it used actions with a model of its own. */
  via: 'chat' | 'mcp';
  /** core, local, claude or codex; via=chat only */
  model?: string;
  /** what the key allowed at the last request */
  level?: ServiceLevel;
  /** an answer is being written */
  running?: boolean;
  title: string;
  createdAt: number;
  updatedAt: number;
}

export interface ServiceEntry {
  id: string;
  talk: string;
  ts: number;
  /** service: what it sent. answer: what it got. action: what ran for it in AtlasOS, or was refused. tool: a tool of its
   *  own the model asked it to run; the text is the result, once it sent one. error: why there was no answer. */
  role: 'service' | 'answer' | 'action' | 'tool' | 'error';
  text: string;
  reasoning?: string;
  /** role=answer: the model that wrote it */
  model?: string;
  /** ok: missing while it runs, and always for a tool of the service, which alone knows */
  action?: { name: string; params?: Json; ok?: boolean };
  /** role=tool: id of the call; `done` is false until the result came */
  call?: string;
  /** false while it is being written */
  done?: false;
}

// ───────────────────────── wire ─────────────────────────

export type ServerMessage =
  | { t: 'hello'; version: string; /** when this server process began; another value: it was restarted. Absent from older servers */ started?: number; actions: ActionInfo[]; user: { signedIn: boolean } }
  | { t: 'snapshot'; things: Thing[]; relations: Relation[]; sessions: Session[]; attention: AttentionItem[]; limits: LimitGauge[]; stats: MachineStats[]; /** absent from older servers */ core?: CoreState }
  | { t: 'things'; upsert?: Thing[]; remove?: string[] }
  | { t: 'relations'; upsert?: Relation[]; remove?: string[] }
  | { t: 'event'; event: AtlasEvent }
  | { t: 'session'; session: Session }
  | { t: 'session.removed'; id: string }
  | { t: 'item'; item: Item }
  | { t: 'voice'; voice: Voice }
  | { t: 'attention'; item: AttentionItem }
  | { t: 'limits'; limits: LimitGauge[] }
  | { t: 'stats'; stats: MachineStats }
  | { t: 'core'; message: CoreMessage }
  | ({ t: 'core.state' } & CoreState)
  | { t: 'chat'; chat: Chat }
  | { t: 'chat.removed'; id: string }
  | { t: 'chat.entry'; entry: ChatEntry }
  | { t: 'job'; job: ModelJob }
  | { t: 'service.talk'; talk: ServiceTalk }
  | { t: 'service.removed'; id: string }
  | { t: 'service.entry'; entry: ServiceEntry }
  | { t: 'ui'; command: UiCommand }
  | { t: 'result'; id: string; ok: boolean; result?: Json; error?: string };

/** What an agent thinks or writes right now, for the map. It passes by: sent to the browsers, never stored. */
export interface Voice {
  /** the agent's or subagent's thing */
  thing: string;
  phase: 'think' | 'write';
  /** the end of the text so far */
  text: string;
  /** how long the whole text is */
  n: number;
  ts: number;
}

export type ClientMessage =
  | { t: 'action'; id: string; name: string; params?: Record<string, Json> }
  | { t: 'watch'; session: string | null }; // stream items of one session

/** An app of AtlasOS's machine that other devices reach through AtlasOS: the path that opens it, and the ports. */
export interface AppThrough { path: string; port: number; httpsPort: number | null }

/** What Atlas (or a module) asks the browser to do, so talking and clicking look the same. */
export type UiCommand =
  | { c: 'focus'; thing: string }
  | { c: 'open'; url: string; through?: AppThrough }
  | { c: 'panel'; panel: string; thing?: string }
  | { c: 'toast'; text: string; level?: 'ok' | 'warn' | 'bad' }
  | { c: 'artifact'; artifact: Artifact };

/** What the artifact tile shows: one thing, large, over the map. */
export type Artifact =
  /** proposal: changes Atlas would make; the owner accepts or discards them there */
  | { kind: 'file'; path: string; line?: number; proposal?: Proposal }
  /** a full article of the offline encyclopedia; url: a page of this server */
  | { kind: 'article'; title: string; url: string }
  /** temporary: drawn by Atlas and saved nowhere until the owner keeps it */
  | { kind: 'sheet'; sheet: Sheet; temporary?: boolean };

export interface Proposal { id: string; edits: TextEdit[]; note?: string }

export interface CoreMessage {
  id: string;
  role: 'owner' | 'core' | 'action';
  text: string;
  attachments?: Attachment[];
  ts: number;
  /** for role=action: which action Atlas called and how it went */
  action?: { name: string; params?: Json; ok?: boolean; /** what it started or wrote to, for a direct link */ opened?: { session?: string; chat?: string } };
  /** role=core: the model's reasoning before and while writing this message, when thinking is on */
  reasoning?: string;
  /** streaming: false while Atlas is still writing this message */
  done: boolean;
  /** role=core/action: which model answered (the local model, or Claude standing in); absent on older messages */
  via?: 'local' | 'claude';
  /** a quiet status line from Atlas (e.g. that it now runs on Claude, or what is new for the owner), not an answer */
  notice?: boolean;
  /** an agent Atlas sent has ended its turn: a line from AtlasOS itself, before Atlas sums it up */
  report?: { session: string; outcome: 'done' | 'question' | 'failed' | 'stuck' };
}

/** Whether Atlas is answering: a turn runs, or messages wait for one. */
export interface CoreState {
  busy: boolean;
  /** owner messages waiting behind the one being answered */
  queued: number;
}
