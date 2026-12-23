// What the relation lines need to know about the relations: what kind of line each one is, what it says in words, and
// which of them deserve to be seen right now. No canvas, no geometry.
import type { Relation, Thing } from '@atlas/protocol';
import { str } from './theme.ts';

/**
 * agent: between agents and Atlas, or from one to where it works, in their colours · work: work went from one project to another ·
 * data: something uses or needs something · tie: two things belong together, neither way
 */
export type Look = 'agent' | 'work' | 'data' | 'tie';

const VERB: Record<string, string> = {
  dispatched: 'sent', continues: 'goes on from', handoff: 'handed over to', works_on: 'works on',
  uses: 'uses', depends: 'depends on', serves: 'serves', references: 'references', submodule: 'has the submodule', tests: 'tests',
  memory: 'shares memory with', cochange: 'changes together with', session: 'was worked on together with',
  hardware: 'shares hardware with', protocol: 'shares a protocol with', related: 'is related to', clone: 'is the same repository as',
};
const TIES = new Set(['memory', 'cochange', 'session', 'hardware', 'protocol', 'related', 'clone']);
const AT_WORK = new Set(['works_on', 'handoff', 'dispatched']);
export const AGENTISH = new Set(['agent', 'subagent', 'core']);

export const verbFor = (kind: string) => VERB[kind] ?? kind.replace(/_/g, ' ');

export interface Rel {
  id: string;
  rel: Relation;
  /** the way work flows: from the agent that was continued to the one that goes on with it, otherwise as the relation says */
  a: string;
  b: string;
  look: Look;
  /** waits for the owner's word */
  open: boolean;
  /** each end and everything it lies in, by thing */
  upA: Set<string>;
  upB: Set<string>;
  /** weight among its equals, 0..1 */
  weight: number;
}

export function ups(id: string, things: Map<string, Thing>): Set<string> {
  const out = new Set<string>();
  let cur: string | undefined = id;
  while (cur && !out.has(cur) && out.size < 40) { out.add(cur); cur = things.get(cur)?.parent; }
  return out;
}

export const isOpen = (r: Relation) => r.status === 'pending' || (r.origin === 'suggested' && r.status !== 'active');

/** the relations that make a line; an agent and the project it sits in need none, the map shows that already */
export function readRels(relations: Relation[], things: Map<string, Thing>): Rel[] {
  const out: Rel[] = [], seen = new Map<string, Set<string>>();
  const up = (id: string) => { let u = seen.get(id); if (!u) seen.set(id, (u = ups(id, things))); return u; };
  for (const rel of relations) {
    if (rel.status === 'dismissed' || rel.from === rel.to) continue;
    const from = things.get(rel.from), to = things.get(rel.to);
    if (!from || !to) continue;
    const upF = up(rel.from), upT = up(rel.to);
    if (upF.has(rel.to) || upT.has(rel.from)) continue;
    const fromAgent = AGENTISH.has(from.kind), toAgent = AGENTISH.has(to.kind);
    const look: Look = (fromAgent && toAgent) || (fromAgent && AT_WORK.has(rel.kind)) ? 'agent' : rel.kind === 'handoff' || rel.kind === 'works_on' ? 'work' : TIES.has(rel.kind) ? 'tie' : 'data';
    const back = rel.kind === 'continues', open = isOpen(rel);
    const weight = (rel.origin === 'declared' ? 0.9 : open ? 0.3 : 0.6) + (look === 'work' ? 0.1 : look === 'tie' ? -0.2 : 0);
    out.push({ id: rel.id, rel, a: back ? rel.to : rel.from, b: back ? rel.from : rel.to, look, open, upA: back ? upT : upF, upB: back ? upF : upT, weight });
  }
  return out;
}

const short = (id: string) => id.replace(/^[a-z_]+:/, '').split('/').pop()!;
export const nameOf = (id: string, things: Map<string, Thing>) => things.get(id)?.name ?? short(id);

export interface Words { from: string; verb: string; to: string; /** what it is about and why it is believed */ note: string }
export function wordsFor(rel: Relation, things: Map<string, Thing>): Words {
  const label = str(rel.attrs?.label), why = rel.evidence;
  const verb = verbFor(rel.kind);
  // a label that only repeats the kind says nothing new
  const parts = [label && label.toLowerCase() !== rel.kind && !label.toLowerCase().includes(verb) ? label : '', why ?? ''].filter(Boolean);
  return { from: nameOf(rel.from, things), verb, to: nameOf(rel.to, things), note: [...new Set(parts)].join(' · ') };
}

/** Where a click on a line leads: to the end the owner is not at already, else to the one further away from the pointer. */
export function farEnd(r: Rel, selected: string | null, nearerA: boolean): string {
  if (selected) {
    const inA = r.upA.has(selected), inB = r.upB.has(selected);
    if (inA !== inB) return inA ? r.b : r.a;
  }
  return nearerA ? r.b : r.a;
}

/** what the owner looks at is an end of it, or holds an end: 1 for an end itself, less for what lies inside */
export function touch(r: Rel, id: string | null): number {
  if (!id) return 0;
  if (r.a === id || r.b === id) return 1;
  return r.upA.has(id) || r.upB.has(id) ? 0.7 : 0;
}

/** where machines, drives and pins are marked, everything on them is meant, so nothing is meant in particular */
export const WIDE = new Set(['machine', 'drive', 'pin', 'place']);
