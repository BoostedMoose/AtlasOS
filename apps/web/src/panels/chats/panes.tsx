// The head every conversation has, and the panes for agent runs and background work.
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { ModelJob } from '@atlas/protocol';
import { useAtlas } from '../../state.ts';
import { call, Chevron, Confirm, cx, Dot, Empty, fire, fmtDate, fmtDur, go, Icon, Kind, Md, sessionName, useNow } from '../../ui/index.tsx';
import type { Tone } from '../../ui/index.tsx';
import { PROVIDER_NAMES, ProviderMark } from '../../ui/marks.tsx';
import { CopyAction, JumpToEnd, Reasoning, StartedBy, Typing } from '../../ui/messages.tsx';
import { useStickToEnd } from '../../ui/scroll.ts';
import { isLive, shortModel, useTalk } from '../../ui/talk.ts';
import { RunView } from '../agents/run.tsx';
import { Where } from '../agents/where.tsx';

/** `title` may be an editor (chats are renamed in place); `where` is a second line under `meta` (a run's folder). */
export function Head({ title, meta, where, mark, actions }: { title: ReactNode; meta?: ReactNode; where?: ReactNode; mark?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="chead">
      <button type="button" className="ib tolist" onClick={() => useTalk.getState().show(null)} aria-label="All conversations" title="All conversations"><Chevron dir="left" /></button>
      {mark && <span className="cmark">{mark}</span>}
      <div className="ctitle">
        <div className="t">{title}</div>
        {meta && <div className="m">{meta}</div>}
        {where && <div className="m">{where}</div>}
      </div>
      {actions && <div className="cacts">{actions}</div>}
    </header>
  );
}

export function RunPane({ id }: { id: string }) {
  const s = useAtlas((st) => st.sessions[id]);
  const project = useAtlas((st) => (s?.project ? st.things[s.project] : undefined));
  const onMap = useAtlas((st) => !!st.things[`agent:${id}`]);
  const [remove, setRemove] = useState(false);
  useEffect(() => setRemove(false), [id]);
  if (!s) return <><Head title="Agent" /><div className="convscroll"><div className="convcol"><Empty>This run is not known (any more).</Empty></div></div></>;
  const [word, tone]: [string, 'warn' | 'teal' | 'bad' | undefined] = s.closed ? ['closed', undefined] : s.state === 'waiting' ? ['needs you', 'warn'] : isLive(s) ? ['working', 'teal'] : [s.state, s.state === 'failed' ? 'bad' : undefined];
  return (
    <>
      <Head
        mark={<ProviderMark provider={s.provider} />}
        title={s.title || s.id}
        meta={<>Agent{project ? ` in ${project.name}` : ''} · <StartedBy by={s.startedBy} outside={!s.controllable} />{s.startedBy || !s.controllable ? ' · ' : ''}{PROVIDER_NAMES[s.provider] ?? s.provider}{s.model ? ` ${shortModel(s.model)}` : ''}</>}
        where={<>in <Where s={s} /></>}
        actions={<><Kind tone={tone}>{word}</Kind>{onMap && <button type="button" className="ib" onClick={() => go(`agent:${id}`)} aria-label="Show on the map" title="Show on the map"><Icon size={15} d="M12 21s-6-5.5-6-11a6 6 0 0 1 12 0c0 5.5-6 11-6 11zM12 8a2 2 0 1 0 0 4 2 2 0 0 0 0-4z" /></button>}
          {!isLive(s) && <button type="button" className={cx('ib', !!s.closed && 'on')} aria-pressed={!!s.closed} onClick={() => fire('agent.close', { session: id, on: !s.closed }, s.closed ? `${sessionName(s)} is open again` : `${sessionName(s)} is closed. It stands under Closed`)} aria-label="Close agent" title={s.closed ? 'Open again' : 'Close agent: done with it, nothing is deleted'}><Icon size={15} d="M4 5h16v4H4zM6 9v10h12V9M10 13h4" /></button>}
          {!isLive(s) && <button type="button" className="ib" onClick={() => setRemove(!remove)} aria-label="Delete run" title="Delete run"><Icon size={15} d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" /></button>}</>}
      />
      {remove && !isLive(s) && (
        <div style={{ flex: 'none', padding: '10px 16px 0' }}>
          <Confirm label="Delete" onCancel={() => setRemove(false)}
            text={`Delete this run with its steps and pictures? This cannot be undone. ${s.controllable ? 'Its task report and what it changed in the project stay.' : 'Only the copy in AtlasOS goes; the original stays with ' + (PROVIDER_NAMES[s.provider] ?? s.provider) + '.'}`}
            onGo={async () => { await call('agent.delete', { session: id }, 'Run deleted'); useTalk.getState().show(null); }} />
        </div>
      )}
      <div className="convscroll"><RunView session={id} bare /></div>
    </>
  );
}

export const jobTone = (j: ModelJob): Tone => (j.state === 'running' ? 'teal' : j.state === 'failed' ? 'bad' : 'idle');

export function JobView({ id }: { id: string }) {
  const j = useAtlas((s) => s.jobs[id]);
  const now = useNow(1000);
  const { end, away, jump } = useStickToEnd(`${j?.state}:${j?.reasoning?.length ?? 0}:${j?.output?.length ?? 0}`);
  if (!j) return <><Head title="Background work" /><div className="convscroll"><div className="convcol"><Empty>This is no longer kept.</Empty></div></div></>;
  const running = j.state === 'running';
  return (
    <>
      <Head
        mark={<Dot tone={jobTone(j)} />} title={j.purpose}
        meta={`Background work by AtlasOS · ${PROVIDER_NAMES[j.provider] ?? j.provider}${j.model ? ` ${shortModel(j.model)}` : ''} · ${fmtDate(j.startedAt)} · ${fmtDur((j.endedAt ?? now) - j.startedAt)}`}
        actions={<Kind tone={running ? 'teal' : j.state === 'failed' ? 'bad' : undefined}>{running ? 'working' : j.state === 'failed' ? 'failed' : 'done'}</Kind>}
      />
      <div className="convscroll">
        <div className="convcol">
          <div className="sec"><span className="cap">What AtlasOS asked</span></div>
          <pre className="jobtext">{j.prompt}</pre>
          <div className="macts"><CopyAction text={j.prompt} /></div>
          <div className="sec"><span className="cap">What the model answered</span></div>
          {j.reasoning && <Reasoning text={j.reasoning} live={running && !j.output} />}
          {j.output ? <><Md text={j.output} /><div className="macts"><CopyAction text={j.output} /></div></> : running ? <Typing label="The model is writing" /> : <Empty>{j.state === 'failed' ? 'It failed without an answer.' : 'No answer was kept.'}</Empty>}
          <div ref={end} />
          {away && <div className="jumpbox"><JumpToEnd onClick={jump} writing={running} /></div>}
        </div>
      </div>
    </>
  );
}
