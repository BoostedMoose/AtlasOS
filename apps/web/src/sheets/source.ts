// Where sheets and briefings come from. Normally the server actions (briefing.get, sheet.list, …) and
// live events; the development page swaps in canned data with setSheetSource().
import { create } from 'zustand';
import type { AtlasEvent, Sheet } from '@atlas/protocol';
import { act, onEvent } from '../state.ts';

export interface BriefingEntry { text: string; author?: string; updatedAt?: number }
export type Briefing = Record<string, BriefingEntry>;

export interface SheetSource {
  briefing(project: string): Promise<Briefing>;
  setBriefing(project: string, section: string, text: string): Promise<void>;
  list(thing: string): Promise<Sheet[]>;
  get(id: string): Promise<Sheet>;
  decide(id: string, option: string, note?: string): Promise<void>;
  /** hand a task to an agent in the project (Ask agent to update, New sheet) */
  dispatch(project: string, task: string): Promise<void>;
  /** live events: briefing.updated, sheet.published, sheet.decided */
  subscribe(fn: (e: AtlasEvent) => void): () => void;
}

export const liveSource: SheetSource = {
  async briefing(project) {
    const r = await act<{ sections?: Briefing }>('briefing.get', { project });
    return r?.sections ?? {};
  },
  async setBriefing(project, section, text) { await act('briefing.set', { project, section, text, author: 'owner' }); },
  async list(thing) { return (await act<Sheet[]>('sheet.list', { thing })) ?? []; },
  async get(id) { return act<Sheet>('sheet.get', { id }); },
  async decide(id, option, note) { await act('sheet.decide', note ? { id, option, note } : { id, option }); },
  async dispatch(project, task) { await act('agent.dispatch', { project, provider: 'auto', task }); },
  subscribe: (fn) => onEvent(fn),
};

const useSource = create<{ source: SheetSource }>(() => ({ source: liveSource }));

/** Replace the data source (development page, tests). */
export function setSheetSource(source: SheetSource) { useSource.setState({ source }); }
export const getSheetSource = () => useSource.getState().source;
export const useSheetSource = () => useSource((s) => s.source);

/** True when the server simply does not have the action yet (another module still being built). */
export function isMissingAction(e: unknown) {
  const m = e instanceof Error ? e.message : String(e);
  return /unknown action|not found|404/i.test(m);
}

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Events that change what a sheet list or briefing of `project` shows. */
export function concerns(e: AtlasEvent, ids: string[]) {
  if (!['briefing.updated', 'sheet.published', 'sheet.decided', 'sheet.removed'].includes(e.type)) return false;
  const d = e.data ?? {};
  const touched = [e.thing, e.to, d.project, d.thing, d.id, d.sheet].filter((x): x is string => typeof x === 'string');
  return touched.some((t) => ids.includes(t));
}
