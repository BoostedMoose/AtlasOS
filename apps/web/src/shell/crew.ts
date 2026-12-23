// The agents at work, for the views that list them: the desktop's crew strip and the phone. The map, the strip and the
// phone give an agent the same colour (map/theme.ts).
import { useMemo, useRef } from 'react';
import type { AttentionItem, Relation, Thing } from '@atlas/protocol';
import { levelOf, needsYou } from '@atlas/protocol';
import { base } from '../map/paths.ts';
import { agentIds, palette } from '../map/theme.ts';
import { useAtlas } from '../state.ts';

export interface Mate {
  /** thing id */
  id: string;
  name: string;
  provider: string;
  session: string;
  /** name of its project, or of the folder it works in */
  project: string;
  /** waiting: for the owner */
  state: 'starting' | 'running' | 'waiting';
  /** what it is doing now */
  action: string;
  /** "r,g,b" */
  rgb: string;
  startedAt: number;
  /** thing id of whoever sent it: another agent or Atlas */
  parent?: string;
  /** subagents at work for it */
  subs: number;
}

const LIVE = new Set(['starting', 'running', 'waiting']);

/** Agents that wait for the owner first, then the one that did something last. */
export function crewOf(things: Record<string, Thing>, relations: Record<string, Relation>, attention: AttentionItem[], now = Date.now()): Mate[] {
  const all = Object.values(things);
  palette.assign(agentIds(all));
  // an agent that ended its turn with a question is at rest, but goes on only when the owner answers
  const asked = new Set(attention.filter((a) => a.kind !== 'notice' && a.session && levelOf(a) === 1 && needsYou(a, now)).map((a) => a.session));
  const sentBy = new Map(Object.values(relations).filter((r) => r.kind === 'dispatched').map((r) => [r.to, r.from]));
  const subs = new Map<string, number>();
  for (const t of all) if (t.kind === 'subagent' && t.parent && LIVE.has(t.state ?? '')) subs.set(t.parent, (subs.get(t.parent) ?? 0) + 1);
  const at = (m: Mate) => things[m.id].updatedAt;
  return all.flatMap((t): Mate[] => {
    if (t.kind !== 'agent') return [];
    const { session, provider, cwd, startedAt } = t.attrs;
    const waits = t.state === 'waiting' || asked.has(String(session));
    if (!waits && !LIVE.has(t.state ?? '')) return [];
    const parent = sentBy.get(t.id);
    return [{
      id: t.id, name: t.name, provider: String(provider ?? ''), session: String(session ?? t.id.replace(/^agent:/, '')),
      project: (t.parent && things[t.parent]?.name) || (typeof cwd === 'string' ? base(cwd) : ''),
      state: waits ? 'waiting' : (t.state as Mate['state']), action: t.summary ?? '', rgb: palette.rgb(t.id),
      startedAt: typeof startedAt === 'number' ? startedAt : t.updatedAt, ...(parent && things[parent] ? { parent } : {}), subs: subs.get(t.id) ?? 0,
    }];
  }).sort((a, b) => Number(b.state === 'waiting') - Number(a.state === 'waiting') || at(b) - at(a) || (a.id < b.id ? -1 : 1));
}

/** The order of before as long as the same agents are there and the same ones wait: nothing moves away under the pointer. */
export function steady(next: Mate[], before: readonly Mate[]): Mate[] {
  const key = (l: readonly Mate[]) => l.map((m) => `${m.id} ${m.state === 'waiting'}`).sort().join('\n');
  if (key(next) !== key(before)) return next;
  const place = new Map(before.map((m, i) => [m.id, i]));
  return [...next].sort((a, b) => place.get(a.id)! - place.get(b.id)!);
}

export function useCrew(): Mate[] {
  const things = useAtlas((s) => s.things);
  const relations = useAtlas((s) => s.relations);
  const attention = useAtlas((s) => s.attention);
  const last = useRef<Mate[]>([]);
  return useMemo(() => (last.current = steady(crewOf(things, relations, attention), last.current)), [things, relations, attention]);
}
