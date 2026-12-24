// The terminals this browser knows, and the wait for news of the one on the screen: `terminal.read` answers as soon as
// something was printed. After a lost connection it goes on from the last position, so nothing is missed or shown twice.
import type { TerminalInfo, TerminalList, TerminalRead, TerminalRun, ShellId } from '@atlas/protocol';
import { create } from 'zustand';
import { act, useAtlas } from '../../state.ts';
import { message, openPanel } from '../../ui/index.tsx';
import { EMPTY, join, nextOf } from './feed.ts';
import type { Feed } from './feed.ts';

const WAIT_MS = 25_000;
/** a phone that slept may hold a connection that is dead without knowing it */
const LOST_MS = WAIT_MS + 10_000;
const AGAIN_MS = 1500;

interface State {
  list?: TerminalList;
  /** why the list could not be loaded */
  problem?: string;
  current: string | null;
  feeds: Record<string, Feed>;
  /** what is typed but not sent, by terminal */
  drafts: Record<string, string>;
}

export const useTerminals = create<State>(() => ({ current: null, feeds: {}, drafts: {} }));
const set = useTerminals.setState, get = useTerminals.getState;
const toast = (e: unknown) => useAtlas.getState().toast(message(e), 'bad');

export const show = (id: string | null) => set({ current: id });
export const setDraft = (id: string, text: string) => set((s) => ({ drafts: { ...s.drafts, [id]: text } }));

export async function loadList(): Promise<void> {
  try {
    const list = await act<TerminalList>('terminal.list');
    set((s) => {
      const here = new Set(list.terminals.map((t) => t.id));
      const only = <T,>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).filter(([k]) => here.has(k)));
      return { list, problem: undefined, feeds: only(s.feeds), drafts: only(s.drafts), current: s.current && here.has(s.current) ? s.current : list.terminals[list.terminals.length - 1]?.id ?? null };
    });
  } catch (e) {
    set({ problem: message(e) });
  }
}

const known = (info: TerminalInfo) => set((s) => (s.list ? { list: { ...s.list, terminals: s.list.terminals.some((t) => t.id === info.id) ? s.list.terminals.map((t) => (t.id === info.id ? info : t)) : [...s.list.terminals, info] } } : {}));

/** Open a terminal and show it; undefined when it did not work (the owner was told). */
export async function open(where: { cwd?: string; project?: string; shell?: ShellId }): Promise<TerminalInfo | undefined> {
  try {
    const info = await act<TerminalInfo>('terminal.open', { ...where });
    known(info);
    set({ current: info.id });
    return info;
  } catch (e) { toast(e); return undefined; }
}

/** From a project: its idle terminal when there is one, else a new one. */
export async function openInProject(project: string, path: string | undefined): Promise<void> {
  openPanel('terminal');
  await loadList();
  const idle = get().list?.terminals.find((t) => !t.running && path && t.cwd.replaceAll('\\', '/') === path.replaceAll('\\', '/').replace(/\/+$/, ''));
  if (idle) set({ current: idle.id });
  else if (get().list?.enabled) await open({ project });
}

export async function run(id: string, command: string, confirm = false): Promise<TerminalRun | undefined> {
  try { return await act<TerminalRun>('terminal.run', { id, command, ...(confirm ? { confirm: true } : {}) }); } catch (e) { toast(e); return undefined; }
}

export async function close(id: string): Promise<void> {
  try { await act('terminal.close', { id }); } catch (e) { toast(e); }
  await loadList();
}

/** Fetch also what was printed before the part that is here. */
export async function loadEarlier(id: string): Promise<void> {
  const want = get().feeds[id];
  if (!want) return;
  try {
    let first = -1, text = '';
    for (let at = want.kept; at < want.from;) {
      const r = await act<TerminalRead>('terminal.read', { id, from: at });
      if (r.gone || !r.text) return;
      if (first < 0) first = r.from;
      text += r.text.slice(0, want.from - r.from);
      at = r.next;
    }
    set((s) => {
      const now = s.feeds[id];
      // trimmed or begun anew meanwhile: what was fetched no longer fits
      return first < 0 || now?.from !== want.from ? {} : { feeds: { ...s.feeds, [id]: { ...now, from: first, text: text + now.text } } };
    });
  } catch (e) { toast(e); }
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const inTime = <T,>(p: Promise<T>, ms: number) => {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('No answer')), ms); })]).finally(() => clearTimeout(timer));
};

/** Keep a terminal up to date until the returned function is called. */
export function follow(id: string): () => void {
  let on = true;
  void (async () => {
    while (on) {
      const f = get().feeds[id];
      try {
        // rev 0: there is more to fetch. A feed without anything takes the last part.
        const r = await inTime(act<TerminalRead>('terminal.read', { id, ...(f ? { from: nextOf(f) } : {}), ...(f && f.rev > 0 ? { rev: f.rev, wait: WAIT_MS } : {}) }), LOST_MS);
        if (!on) return;
        if (r.gone) { await loadList(); return; }
        // changed meanwhile (loadEarlier): ask again
        if (get().feeds[id] !== f) continue;
        set((s) => ({ feeds: { ...s.feeds, [id]: join(f ?? EMPTY, r) } }));
        if (r.info) known(r.info);
      } catch {
        if (on) await pause(AGAIN_MS);
      }
    }
  })();
  return () => { on = false; };
}
