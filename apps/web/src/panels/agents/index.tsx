// All agent sessions, live first; and the run of one session as a step-by-step workflow.
import { useMemo } from 'react';
import type { Session } from '@atlas/protocol';
import { definePanel } from '../../panels.ts';
import { useAtlas } from '../../state.ts';
import { Btn, Chevron, Dot, Empty, fmtDur, go, sessionName, useNow } from '../../ui/index.tsx';
import { DispatchForm } from '../../ui/dispatch.tsx';
import { RunView } from './run.tsx';

export const LIVE = new Set(['starting', 'running', 'waiting']);
const RANK: Record<string, number> = { waiting: 0, running: 1, starting: 2, idle: 3, failed: 4, stopped: 5, finished: 6 };

export function sessionTone(s: Session) {
  return s.state === 'waiting' ? 'warn' : s.state === 'failed' ? 'bad' : LIVE.has(s.state) ? 'ok' : 'idle';
}

export function SessionRow({ s, now, onOpen }: { s: Session; now: number; onOpen: () => void }) {
  const project = useAtlas((st) => (s.project ? st.things[s.project] : undefined));
  const end = LIVE.has(s.state) || s.state === 'idle' ? now : s.updatedAt;
  return (
    <button className="row" onClick={onOpen}>
      <Dot tone={sessionTone(s)} />
      <span style={{ minWidth: 0 }}>
        <div className="n">{sessionName(s)}<small>{s.provider}{project ? ` · ${project.name}` : ''}{s.controllable ? '' : ' · view-only'}</small></div>
        <div className="d">{s.state === 'waiting' ? <><span className="warn">waiting on you</span>{s.step ? ` · ${s.step}` : ''}</> : s.step ?? (sessionName(s) !== s.title && s.title ? s.title : s.state)}</div>
      </span>
      <span className="e">{LIVE.has(s.state) ? fmtDur(end - s.startedAt) : s.state}</span>
    </button>
  );
}

export function useSortedSessions() {
  const sessions = useAtlas((s) => s.sessions);
  return useMemo(() => Object.values(sessions).sort((a, b) => (RANK[a.state] ?? 9) - (RANK[b.state] ?? 9) || b.updatedAt - a.updatedAt), [sessions]);
}

function SessionList({ head }: { head?: React.ReactNode }) {
  const list = useSortedSessions();
  const now = useNow(1000);
  const live = list.filter((s) => LIVE.has(s.state));
  const ended = list.filter((s) => !LIVE.has(s.state));
  const open = (s: Session) => useAtlas.getState().watch(s.id);
  return (
    <div className="cx">
      {head}
      <DispatchForm compact />
      <div className="sec"><span className="cap">Live</span><span className="r">{live.length}</span></div>
      {live.map((s) => <SessionRow key={s.id} s={s} now={now} onOpen={() => open(s)} />)}
      {!live.length && <Empty>No agent is running. Dispatch one above, from a project, or ask Core.</Empty>}
      {ended.length > 0 && (
        <>
          <div className="sec"><span className="cap">Earlier</span><span className="r">{ended.length}</span></div>
          {ended.slice(0, 60).map((s) => <SessionRow key={s.id} s={s} now={now} onOpen={() => open(s)} />)}
        </>
      )}
    </div>
  );
}

function Agents({ thing }: { thing?: string }) {
  const watching = useAtlas((s) => s.watching);
  const selectedSession = useAtlas((s) => (thing && s.things[thing]?.kind === 'agent' ? String(s.things[thing].attrs.session ?? '') : null));
  const session = watching ?? null;
  if (session) {
    return (
      <div>
        <div style={{ padding: '8px 10px 0', display: 'flex', gap: 6 }}>
          <Btn sm kind="ghost" onClick={() => useAtlas.getState().watch(null)}><Chevron dir="left" />All sessions</Btn>
          {useAtlas.getState().things[`agent:${session}`] && <Btn sm kind="ghost" onClick={() => go(`agent:${session}`)}>Show on map</Btn>}
        </div>
        <RunView session={session} />
      </div>
    );
  }
  if (selectedSession) {
    return (
      <SessionList head={<div style={{ marginBottom: 8 }}><Btn sm kind="ghost" onClick={() => useAtlas.getState().watch(selectedSession)}>Open the run of the selected agent</Btn></div>} />
    );
  }
  return <SessionList />;
}

export default definePanel({
  id: 'agents',
  title: 'Agents',
  slot: 'dock',
  order: 20,
  icon: 'M12 3l2.5 4.5L19 9l-3.5 3.5.8 5L12 15.5 7.7 17.5l.8-5L5 9l4.5-1.5z',
  badge: () => Object.values(useAtlas.getState().sessions).filter((s) => LIVE.has(s.state)).length,
  component: Agents,
});

