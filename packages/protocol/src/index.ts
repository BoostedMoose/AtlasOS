// Shared types of AtlasOS: the model (things, relations, events), agent sessions,
// attention items, actions and the wire messages between server and browser.
// Types only (erasable syntax): the server runs this file directly with Node.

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

export type SessionState = 'starting' | 'running' | 'waiting' | 'idle' | 'finished' | 'failed' | 'stopped';

export interface Session {
  id: string;
  provider: Provider;
  /** provider's own session id (for resume) */
  nativeId?: string;
  project?: string; // thing id
  cwd: string;
  title: string;
  state: SessionState;
  /** started from AtlasOS (true) or only observed (false, view-only) */
  controllable: boolean;
  model?: string;
  mandate?: string; // mandate id
  startedAt: number;
  updatedAt: number;
  usage?: { inputTokens?: number; outputTokens?: number; costUsd?: number; turns?: number };
  /** current step in a few words, for the map */
  step?: string;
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
  tool?: {
    name: string;
    input?: Json;
    output?: string;
    status: 'running' | 'ok' | 'error' | 'denied';
    /** files touched, for the map and co-change detection */
    files?: string[];
  };
}

export interface DispatchRequest {
  provider: Provider | 'auto';
  project: string; // thing id or project slug
  task: string;
  model?: string;
  mandate?: MandateGrant;
  /** resume an earlier session instead of starting fresh */
  resume?: string;
}

export interface MandateGrant {
  scope: { project: string; branch?: string; milestone?: string };
  minutes: number;
  budget: { kind: 'turns' | 'tokens' | 'local-only'; amount?: number };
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
  options: { id: string; label: string; style?: 'primary' | 'danger' | 'plain' }[];
  state: 'open' | 'resolved';
  resolution?: string;
  createdAt: number;
  data?: Record<string, Json>;
}

// ───────────────────────── actions ─────────────────────────

/** JSON-schema subset used for action parameters; also handed to Core as tool schema. */
export interface ParamSchema {
  type: 'object';
  properties: Record<string, { type: 'string' | 'number' | 'boolean' | 'object' | 'array'; description?: string; enum?: string[]; items?: Json }>;
  required?: string[];
}

export interface ActionInfo {
  /** dotted name, e.g. `app.start`, `agent.dispatch`, `map.focus`. */
  name: string;
  description: string;
  params: ParamSchema;
  /**
   * owner: only a signed-in person may call it (never Core, never an agent): approvals, mandates, harness, delete.
   * core: Core may call it as a tool.
   */
  audience: 'owner' | 'core';
  module: string;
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

export interface MachineStats {
  machine: string;
  cpuPct: number;
  ramUsedGb: number;
  ramTotalGb: number;
  gpu?: { name: string; utilPct: number; vramUsedGb: number; vramTotalGb: number; holder?: string; tokensPerSec?: number };
  ts: number;
}

// ───────────────────────── wire ─────────────────────────

export type ServerMessage =
  | { t: 'hello'; version: string; actions: ActionInfo[]; user: { signedIn: boolean } }
  | { t: 'snapshot'; things: Thing[]; relations: Relation[]; sessions: Session[]; attention: AttentionItem[]; limits: LimitGauge[]; stats: MachineStats[] }
  | { t: 'things'; upsert?: Thing[]; remove?: string[] }
  | { t: 'relations'; upsert?: Relation[]; remove?: string[] }
  | { t: 'event'; event: AtlasEvent }
  | { t: 'session'; session: Session }
  | { t: 'item'; item: Item }
  | { t: 'attention'; item: AttentionItem }
  | { t: 'limits'; limits: LimitGauge[] }
  | { t: 'stats'; stats: MachineStats }
  | { t: 'core'; message: CoreMessage }
  | { t: 'ui'; command: UiCommand }
  | { t: 'result'; id: string; ok: boolean; result?: Json; error?: string };

export type ClientMessage =
  | { t: 'action'; id: string; name: string; params?: Record<string, Json> }
  | { t: 'watch'; session: string | null }; // stream items of one session

/** What Core (or a module) asks the browser to do, so talking and clicking look the same. */
export type UiCommand =
  | { c: 'focus'; thing: string }
  | { c: 'open'; url: string }
  | { c: 'panel'; panel: string; thing?: string }
  | { c: 'toast'; text: string; level?: 'ok' | 'warn' | 'bad' };

export interface CoreMessage {
  id: string;
  role: 'owner' | 'core' | 'action';
  text: string;
  ts: number;
  /** for role=action: which action Core called and how it went */
  action?: { name: string; params?: Json; ok?: boolean };
  /** streaming: false while Core is still writing this message */
  done: boolean;
  /** role=core/action: which model answered (the local model, or Claude standing in); absent on older messages */
  via?: 'local' | 'claude';
  /** a quiet status line from Core (e.g. that it now runs on Claude), not an answer */
  notice?: boolean;
}
