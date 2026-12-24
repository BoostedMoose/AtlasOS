// What Atlas can do, in a few groups, and how far it may go in each (settings: core.allow).
import type { ActionInfo } from '@atlas/protocol';

export type OwnLevel = 'yes' | 'ask' | 'no';
export type Allow = Record<string, OwnLevel>;
type Ability = Pick<ActionInfo, 'name' | 'asks'>;

export interface Group { id: string; title: string; hint: string; areas: string[] }

/** by the part of the action's name before the dot; what no group names falls into the last one */
export const GROUPS: Group[] = [
  { id: 'agents', title: 'Agents and chats', hint: 'Start, instruct and stop agents, ask other models', areas: ['agent', 'chat', 'claude', 'codex', 'mandate', 'limits', 'usage', 'hooks', 'attention'] },
  { id: 'apps', title: 'Apps and this computer', hint: 'Start and stop apps, the local model, downloads, CPU and GPU', areas: ['app', 'machine', 'model', 'resources'] },
  { id: 'projects', title: 'Projects and files', hint: 'Read and search files, write briefings and sheets', areas: ['project', 'file', 'briefing', 'sheet', 'task', 'documents', 'harness', 'git', 'github'] },
  { id: 'web', title: 'Web and knowledge', hint: 'Search the internet and the offline encyclopedia', areas: ['web', 'knowledge'] },
  { id: 'rest', title: 'Todos, memory and AtlasOS', hint: 'Todos, reminders, the map, ideas for AtlasOS', areas: [] },
];

export const groupOf = (name: string) => GROUPS.find((g) => g.areas.includes(name.split('.')[0])) ?? GROUPS[GROUPS.length - 1];

/** how far an ability goes when nothing is set */
export const usual = (a: Ability): OwnLevel => (a.asks ? 'ask' : 'yes');
export const levelOf = (a: Ability, allow: Allow): OwnLevel => allow[a.name] ?? usual(a);

/** A group as a whole. "ask": it asks before it sets something going, looking things up stays free. undefined: mixed. */
export function groupLevel(list: Ability[], allow: Allow): OwnLevel | undefined {
  if (list.every((a) => levelOf(a, allow) === 'no')) return 'no';
  if (list.every((a) => levelOf(a, allow) === 'yes')) return 'yes';
  return list.every((a) => levelOf(a, allow) === usual(a)) ? 'ask' : undefined;
}

/** The entries for abilities set to a level; what is as usual needs no entry. For "ask" in a group looking up stays free. */
export function withLevel(list: Ability[], level: OwnLevel, allow: Allow, single = false): Allow {
  const next = { ...allow };
  for (const a of list) {
    const want = level === 'ask' && !single ? usual(a) : level;
    if (want === usual(a)) delete next[a.name]; else next[a.name] = want;
  }
  return next;
}
