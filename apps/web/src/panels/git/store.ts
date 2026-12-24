// What the Git panel shows, kept outside it: a run can hand over its changes, and closing the panel loses nothing.
import { useCallback, useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { act, onBack, onEvent, useAtlas } from '../../state.ts';
import { message, openPanel } from '../../ui/index.tsx';

export type Tab = 'changes' | 'history' | 'branches' | 'github';
/** opened on top of a tab; the way back leads through all of them */
export type View =
  | { kind: 'run'; session: string }
  | { kind: 'file'; path: string; staged: boolean }
  | { kind: 'all'; staged: boolean }
  | { kind: 'commit'; commit: string }
  | { kind: 'push'; branch?: string }
  | { kind: 'pull'; number: number }
  | { kind: 'new-pull' };

export interface Question { text: string; /** more of it, line by line */ points?: string[]; label: string; go: () => unknown }

interface GitUi {
  project: string | null;
  tab: Tab;
  views: View[];
  /** a question to the owner, shown at the foot of the panel until answered */
  asking: Question | null;
  /** commit messages that were typed but not used, by project */
  drafts: Record<string, string>;
}

export const useGitUi = create<GitUi>(() => ({ project: null, tab: 'changes', views: [], asking: null, drafts: {} }));
const set = useGitUi.setState;

export const choose = (project: string) => set((s) => (s.project === project ? {} : { project, views: [], asking: null }));
export const toTab = (tab: Tab) => set({ tab, views: [], asking: null });
export const show = (view: View) => set((s) => ({ views: [...s.views, view], asking: null }));
export const back = () => set((s) => ({ views: s.views.slice(0, -1), asking: null }));
export const ask = (asking: Question | null) => set({ asking });
export const setMessage = (project: string, text: string) => set((s) => ({ drafts: { ...s.drafts, [project]: text } }));

/** From a run: what it changed. */
export function showRunChanges(session: string) {
  const project = useAtlas.getState().sessions[session]?.project;
  set((s) => ({ project: project ?? s.project, tab: 'changes', views: [{ kind: 'run', session }], asking: null }));
  openPanel('git');
}

/** From a project. */
export function openGit(project: string) {
  set({ project, tab: 'changes', views: [], asking: null });
  openPanel('git');
}

/** What an action answers, asked again when the repository changed. The last answer stays on screen meanwhile. */
export function useAsked<T>(name: string, params: Record<string, unknown> | null, everyMs = 0) {
  const key = params ? `${name} ${JSON.stringify(params)}` : '';
  const [state, setState] = useState<{ key: string; data?: T; error?: string }>({ key: '' });
  const [busy, setBusy] = useState(false);
  const last = useRef(0);
  const project = params?.project as string | undefined;
  const load = useCallback(async () => {
    if (!key) return;
    const mine = ++last.current;
    setBusy(true);
    try {
      const data = await act<T>(name, params!);
      if (mine === last.current) setState({ key, data });
    } catch (e) {
      if (mine === last.current) setState({ key, error: message(e) });
    }
    if (mine === last.current) setBusy(false);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  // the scan of the project noticed something: another branch, another commit, other files
  const seen = useAtlas((s) => { const a = project ? s.things[project]?.attrs : undefined; return a ? `${a.branch} ${a.lastCommit} ${a.dirty}` : ''; });
  useEffect(() => { void load(); return () => { last.current++; }; }, [load, seen]);
  useEffect(() => {
    const again = () => { if (!document.hidden) void load(); };
    const offs = [
      onEvent((e) => { if ((e.type === 'git.changed' && (!project || e.thing === project)) || e.type === 'agent.finished') again(); }), onBack(again),
    ];
    document.addEventListener('visibilitychange', again);
    const timer = everyMs ? setInterval(again, everyMs) : undefined;
    return () => { for (const off of offs) off(); document.removeEventListener('visibilitychange', again); clearInterval(timer); };
  }, [load, project, everyMs]);
  const fits = state.key === key;
  return { data: fits ? state.data : undefined, error: fits ? state.error : undefined, busy, reload: load };
}
