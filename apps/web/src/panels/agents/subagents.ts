// The subagents of a run, read from its steps: which step started which one, how far it is, what it was told, what it
// did and what it answered. Pure, so it can be tested; run.tsx draws it.
import type { Item, Json } from '@atlas/protocol';

/** `ended`: it worked in the background and how it ended was not recorded (older runs) */
export type SubState = 'running' | 'done' | 'failed' | 'stopped' | 'refused' | 'ended';

export interface Sub {
  id: string;
  /** the step that started it */
  start: Item;
  /** what it did, in order; the steps of a subagent of its own are not among them */
  steps: Item[];
  state: SubState;
  /** what it is for, in a few words */
  name: string;
  kind: string;
  prompt?: string;
  /** what it handed back, unless that is its last message anyway */
  answer?: string;
  /** when it ended, or was last heard of */
  until: number;
  /** the subagent that started it */
  parent?: string;
}

/** dot (ui.css) and word of each state; the same colours as for runs and background work */
export const SUB_STATES: Record<SubState, { word: string; tone: 'teal' | 'idle' | 'bad' | 'warn' }> = {
  running: { word: 'running', tone: 'teal' },
  done: { word: 'finished', tone: 'idle' },
  ended: { word: 'ended', tone: 'idle' },
  failed: { word: 'failed', tone: 'bad' },
  refused: { word: 'refused', tone: 'bad' },
  stopped: { word: 'stopped', tone: 'warn' },
};

const SPAWN = /^(Agent|Task)$/;
/** what Claude Code answers at once when the subagent works in the background */
const LAUNCHED = /^(Async|Remote) agent launched/i;
/** what Claude Code adds to the answer for the main agent, not for a reader */
const FOOTER = /\n+(?:agentId: |<usage>)[\s\S]*$/;

const str = (v: Json | undefined) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const flat = (s: string) => s.replace(/\s+/g, ' ').trim();

function stateOf(start: Item, works: boolean): SubState {
  const t = start.tool!;
  if (t.status === 'denied') return 'refused';
  const known = start.subagent?.state;
  if (known === 'running' || (!known && t.status === 'running')) return works ? 'running' : 'stopped';
  if (known) return known;
  return t.status === 'error' ? 'failed' : LAUNCHED.test(t.output ?? '') ? 'ended' : 'done';
}

function answerOf(start: Item, steps: Item[]): string | undefined {
  const out = (start.tool?.output ?? '').replace(FOOTER, '').trim();
  if (!out || start.tool?.status === 'running' || LAUNCHED.test(out)) return undefined;
  const said = steps.findLast((i) => i.type === 'assistant')?.text;
  // the answer is cut after some length, so its beginning decides
  return said && flat(said).startsWith(flat(out).slice(0, 200)) ? undefined : out;
}

function read(start: Item, steps: Item[], works: boolean, parent: string | undefined): Sub {
  const raw = start.tool?.input;
  const i = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, Json>;
  const prompt = str(i.prompt) ?? str(i.message);
  // Codex names a subagent by its path in the session: /root/read_datasheet
  const path = str(i.agent)?.split('/').pop()?.replace(/_/g, ' ');
  const kind = str(i.subagent_type) ?? str(i.agent_type) ?? 'Subagent';
  return {
    id: start.id, start, steps, kind, prompt, answer: answerOf(start, steps), state: stateOf(start, works),
    name: str(i.description) ?? path ?? prompt?.split('\n')[0] ?? kind,
    until: start.subagent?.endedAt ?? Math.max(start.ts, steps.at(-1)?.ts ?? 0),
    ...(parent ? { parent } : {}),
  };
}

/**
 * The conversation of the main agent, and its subagents by the step that started them. `works`: the run or one of its
 * subagents is at work; else a subagent that never reported its end was cut off.
 */
export function splitRun(items: Item[], works: boolean): { main: Item[]; subs: Map<string, Sub> } {
  const ids = new Map(items.map((i) => [i.id, i]));
  const steps = new Map<string, Item[]>();
  const main: Item[] = [];
  for (const i of items) {
    if (!i.parentItem) { main.push(i); continue; }
    const list = steps.get(i.parentItem);
    if (list) list.push(i); else steps.set(i.parentItem, [i]);
  }
  const subs = new Map<string, Sub>();
  for (const i of items) {
    if (!i.tool || !(steps.has(i.id) || i.subagent || (SPAWN.test(i.tool.name) && i.tool.status !== 'denied'))) continue;
    const parent = i.parentItem && ids.has(i.parentItem) ? i.parentItem : undefined;
    subs.set(i.id, read(i, steps.get(i.id) ?? [], works, parent));
  }
  // steps whose start is not here (while a run loads): never the main agent's own words
  for (const [id, list] of steps) {
    if (subs.has(id)) continue;
    const start: Item = { id, session: list[0].session, turn: list[0].turn, ts: list[0].ts, type: 'tool', tool: { name: 'Agent', status: works ? 'running' : 'ok' } };
    subs.set(id, read(start, list, works, undefined));
  }
  return { main, subs };
}

/** The step that is still running, the oldest of several: a command, a tool, a subagent it waits for. One left over from
 *  an earlier turn was cut off. */
export const atWork = (steps: Item[]): Item | undefined => {
  const turn = steps.at(-1)?.turn;
  return steps.find((i) => i.turn === turn && i.type === 'tool' && i.tool?.status === 'running');
};

/** The line below a run at work, for as long as it works: there is no gap in which it says nothing. After a text the agent
 *  is already writing its next call, which can take a while and arrives only when it is whole. `reasons`: the model thinks
 *  before it goes on. */
export function pulse(steps: Item[], reasons: boolean): { key: string; since?: number; thinking: boolean } | undefined {
  const doing = atWork(steps), last = steps.at(-1);
  if (doing) return { key: doing.id, since: doing.ts, thinking: false };
  if (!last) return undefined;
  // a step that ended says when it began, not when it ended: counted from when the line comes up
  return { key: `${last.id}${last.tool?.status ?? ''}`, since: last.type === 'tool' ? undefined : last.ts, thinking: last.type === 'thinking' || (reasons && last.type !== 'assistant') };
}

/** For the overview: who works first, then the newest. */
export const inOrder = (subs: Iterable<Sub>): Sub[] =>
  [...subs].sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running') || b.start.ts - a.start.ts);
