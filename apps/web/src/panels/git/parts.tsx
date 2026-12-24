// Small parts the pages of the Git panel share.
import type { ReactNode } from 'react';
import type { CheckState, FileDiff, GitDiff, GitStatus } from '@atlas/protocol';
import { act } from '../../state.ts';
import { Btn, cx, Empty, message } from '../../ui/index.tsx';
import type { Tone } from '../../ui/index.tsx';
import { useAtlas } from '../../state.ts';
import { count } from '../../ui/diffrows.ts';
import { ask } from './store.ts';

export { count };
export const toast = (text: string, tone: 'ok' | 'warn' | 'bad' = 'ok') => useAtlas.getState().toast(text, tone);

/** What stands in place of an answer: it is on its way, or why there is none. */
export function Waiting({ error, again }: { error?: string; again?: () => unknown }) {
  if (error && /^Unknown action/.test(error)) return <Empty>This AtlasOS server does not have these functions yet. Restart AtlasOS once (Settings → Advanced).</Empty>;
  return error ? <Empty action={again && <Btn sm kind="ghost" onClick={again}>Try again</Btn>}>{error}</Empty> : <Empty>Loading…</Empty>;
}

/** Do it and say what the server said; undefined when it failed (the owner was told). */
export async function run<T = { note?: string }>(name: string, params: Record<string, unknown>, ok?: string): Promise<T | undefined> {
  try {
    const r = await act<T>(name, params);
    if (ok) toast(ok);
    return r;
  } catch (e) { toast(message(e), 'bad'); return undefined; }
}

/** What the owner should know before the files of the folder change under somebody. */
export const agentsAt = (s: GitStatus): string[] => (s.agents.length ? [`${s.agents.map((a) => a.title).join(' and ')} ${s.agents.length === 1 ? 'is' : 'are'} working in this folder now; the files would change under ${s.agents.length === 1 ? 'it' : 'them'}.`] : []);
export const privateName = (s: GitStatus): string[] => (s.identity.state === 'private' ? ['The address git uses here looks private; a commit would show it.'] : []);

/** At once when nothing speaks against it, else with what does and a yes. */
export function careful(why: string[], q: { text: string; label: string; go: (confirm: boolean) => unknown }) {
  if (why.length) ask({ text: q.text, points: why, label: q.label, go: () => q.go(true) }); else return q.go(false);
}

const WORDS: Record<CheckState, [string, Tone]> = { passed: ['passed', 'ok'], failed: ['failed', 'bad'], running: ['running', 'warn'], neutral: ['skipped', 'idle'], none: ['no checks', 'idle'] };
export const checkWord = (s: CheckState) => WORDS[s][0];
export const Check = ({ state, word = false }: { state: CheckState; word?: boolean }) => <span className="gcheck"><i className={cx('dot', WORDS[state][1])} title={WORDS[state][0]} />{word && WORDS[state][0]}</span>;

/** loads one file of a diff with more of its lines */
export const moreOf = (params: Record<string, unknown>) => async (path: string): Promise<FileDiff | undefined> => (await run<GitDiff>('git.diff', { ...params, path }))?.files.find((f) => f.path === path);

export const Note = ({ children, tone }: { children: ReactNode; tone?: 'warn' | 'bad' | 'ok' }) => <div className={cx('gnote', tone)}>{children}</div>;
