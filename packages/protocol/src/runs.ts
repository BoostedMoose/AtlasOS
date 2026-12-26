// What a run may use before it pauses, why it paused, what it asks its owner, how full its context is, and which
// commands and connections it has. Shared by the server and the web app.
import type { AttentionItem, Json } from './index.ts';

/** The most a run does on its own before it pauses; 0: no limit. It counts from the last time the owner wrote to it. */
export interface RunLimits {
  /** tool calls, those of its subagents too */
  steps?: number;
  /** working time; waiting for the owner does not count */
  minutes?: number;
  /** what the provider says it would cost, where it says so (Claude) */
  costUsd?: number;
  /** read and written, where the provider names no cost (Codex, the local model) */
  tokens?: number;
}
export type LimitKind = keyof RunLimits;
export const LIMIT_KINDS: LimitKind[] = ['steps', 'minutes', 'costUsd', 'tokens'];

/** The portion a run works on: steps and time used so far, and where cost and tokens stood when it began. */
export interface RunPortion { steps: number; ms: number; costUsd: number; tokens: number }

/** The run was stopped before it was done; it goes on where it stopped. */
export interface RunPause {
  /** the limit it reached; subscription: the provider's own limit for the account; owner: the owner paused it */
  why: LimitKind | 'subscription' | 'owner';
  at: number;
  /** subscription: when that limit resets, where the provider said so */
  until?: number;
  /** subscription: goes on by itself then */
  auto?: boolean;
  /** subscription: the owner was told that the limit has reset */
  told?: boolean;
}

/** A limit in words: "1000 steps", "240 minutes", "$50", "100M tokens". */
export function limitWords(kind: LimitKind, n: number): string {
  if (kind === 'costUsd') return `$${n % 1 ? n.toFixed(2) : n}`;
  if (kind === 'tokens') return `${n >= 1e6 ? `${Math.round(n / 1e5) / 10}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : n} tokens`;
  return `${n} ${n === 1 ? kind.replace(/s$/, '') : kind}`;
}

/** How full the model's context window is. */
export interface ContextFill {
  tokens: number;
  window: number;
  /** compacted by itself at this many tokens */
  autoAt?: number;
}

export interface AgentQuestion {
  question: string;
  /** one or two words for it */
  header?: string;
  options: { label: string; description?: string }[];
  multiSelect?: boolean;
}

/** What an agent puts to its owner while it waits: a plan to approve, or questions. */
export type AgentAsk = { type: 'plan'; plan: string } | { type: 'questions'; questions: AgentQuestion[] };

/** What the owner said. refused: why nobody answers, for the agent. */
export interface AgentAnswer {
  approved?: boolean;
  /** what the owner wants changed in the plan */
  text?: string;
  /** by the text of the question */
  answers?: Record<string, string>;
  refused?: string;
}

/** The plan or the questions behind an attention item. */
export function agentAskOf(a: Pick<AttentionItem, 'data'>): AgentAsk | undefined {
  const ask = a.data?.ask as unknown as AgentAsk | undefined;
  return ask && typeof ask === 'object' && (ask.type === 'plan' || ask.type === 'questions') ? ask : undefined;
}
/** the same as attention data */
export const askData = (ask: AgentAsk): Record<string, Json> => ({ ask: ask as unknown as Json });

/** A command or skill the owner can send with a "/" in front. */
export interface RunCommand {
  name: string;
  description?: string;
  /** what may follow it */
  hint?: string;
  kind: 'command' | 'skill';
  /** comes with the agent program; otherwise from the owner's or the project's own folder, or a plugin */
  builtin?: boolean;
}

/** An MCP server of a run. Its address and arguments stay on the server: they can hold keys. */
export interface RunServer {
  name: string;
  status: 'connected' | 'failed' | 'needs-auth' | 'pending' | 'disabled';
  /** where it was set up: user, project, local, the account … */
  scope?: string;
  error?: string;
  tools?: string[];
}

export interface RunExtras { commands: RunCommand[]; servers: RunServer[]; at: number }
