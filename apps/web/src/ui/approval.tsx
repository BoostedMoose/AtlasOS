// An approval: what somebody wants to do and the owner's answer. Always the same height; the arrow opens the details.
// It pops up over a conversation, right above the text field, and stands in the Needs you list in the same form.
import { useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import type { AttentionItem, Session } from '@atlas/protocol';
import { isShown, needsYou } from '@atlas/protocol';
import { useAtlas } from '../state.ts';
import { Btn, Chevron, CodeText, cx, fire, fmtDur, sessionName, useNow } from './index.tsx';
import { answersOf, inputOf, obj, str, whatOf } from './approvaltext.ts';
import type { AttentionOption } from './approvaltext.ts';
import { PROVIDER_NAMES } from './marks.tsx';
import { openRun, shortModel } from './talk.ts';

export function ApprovalCard({ item, count = 1, pop = false, inRun = false }: { item: AttentionItem; count?: number; pop?: boolean; inRun?: boolean }) {
  const [open, setOpen] = useState(false);
  const session = useAtlas((s) => (item.session ? s.sessions[item.session] : undefined));
  const project = useAtlas((s) => { const id = session?.project ?? item.thing; return id ? s.things[id] : undefined; });
  const now = useNow(1000);
  const born = useRef(Date.now());
  const { yes, no, more } = answersOf(item.options);
  const command = str(item.data?.command);
  const cwd = str(item.data?.cwd);
  const input = useMemo(() => inputOf(item.data), [item.data]);
  const what = whatOf(item);
  const who = session ? `${agentName(session)}${project ? ` in ${project.name}` : ''}` : item.data?.coreRequest ? ['Atlas', str(obj(item.data.params).model) && `agent with ${shortModel(str(obj(item.data.params).model)!)}`].filter(Boolean).join(' · ') : project?.name ?? '';
  // two short answers fit between yes and no everywhere, long ones only in the wide pop-up; the rest stand in the details
  const inRow = more.length > 1 && (more[0].label.length + more[1].label.length <= 24 || (pop && window.innerWidth >= 700)) ? 2 : 1;
  const answer = (o: AttentionOption) => {
    // the next approval takes the place of the last one: a double click must not answer it unread
    if (Date.now() - born.current < 400) return;
    return fire('attention.resolve', { id: item.id, option: o.id });
  };
  const button = (o: AttentionOption, kind: 'pri' | 'plain' | 'danger', className?: string) => (
    <Btn key={o.id} sm kind={kind} className={className} title={o.label} onClick={() => answer(o)}><span className="bl">{o.label}</span></Btn>
  );
  return (
    <div className={cx('appr', open && 'open', pop && 'pop')} role={pop ? 'alertdialog' : 'group'} aria-label={`Atlas needs your approval: ${what}`}>
      <button type="button" className="ah" onClick={() => setOpen(!open)} aria-expanded={open} title={open ? 'Hide the details' : 'Show the details'}>
        <span className="dot warn" />
        <b>Atlas needs your approval:</b>
        <span className="ar">{count > 1 ? `1 of ${count} · ` : ''}{item.expiresAt && item.expiresAt > now ? `${fmtDur(item.expiresAt - now)} left` : fmtDur(now - item.createdAt)}</span>
        <Chevron dir={open ? 'down' : 'up'} />
      </button>
      <div className="aw" title={session?.title}>{who}{session && <span> · {session.title || sessionName(session)}</span>}</div>
      <div className="ac" title={what}>{what}</div>
      {open && (
        <div className="ad">
          {command && <pre>{command}</pre>}
          {item.detail && <div className="am"><CodeText text={item.detail} /></div>}
          {input && <pre>{input}</pre>}
          {cwd && <div className="am mono">in {cwd}</div>}
          {(more.length > inRow || (item.session && !inRun)) && (
            <div className="acts">
              {more.slice(inRow).map((o) => button(o, 'plain'))}
              {item.session && !inRun && <Btn sm kind="ghost" onClick={() => openRun(item.session!)}>Open run</Btn>}
            </div>
          )}
        </div>
      )}
      <div className="ab">
        {yes && button(yes, 'pri')}
        {more.slice(0, inRow).map((o) => button(o, 'plain', 'mid'))}
        {no && button(no, 'danger')}
      </div>
    </div>
  );
}

const agentName = (s: Session) => [PROVIDER_NAMES[s.provider] ?? s.provider, shortModel(s.model)].filter(Boolean).join(' ');

// ── the pop-up above a text field ──

/** approvals somebody can see in a pop-up now, by the place that shows them: these need no toast and no bar */
const useCovered = create<{ by: Record<string, string[]> }>(() => ({ by: {} }));
/** sessions whose run is on the screen: it shows its approvals itself */
const useRuns = create<{ open: string[] }>(() => ({ open: [] }));

export const isCovered = (id: string) => Object.values(useCovered.getState().by).some((l) => l.includes(id));
export function useUncovered(): AttentionItem[] {
  const attention = useAtlas((s) => s.attention);
  const by = useCovered((s) => s.by);
  return useMemo(() => { const seen = new Set(Object.values(by).flat()); return attention.filter((a) => needsYou(a) && !seen.has(a.id)); }, [attention, by]);
}

/** Approvals above a text field: those of one run, or, above Atlas's field, all that no open run shows. */
export function ApprovalPop({ session }: { session?: string }) {
  const attention = useAtlas((s) => s.attention);
  const runs = useRuns((s) => s.open);
  const place = session ?? 'atlas';
  useEffect(() => {
    if (!session) return;
    useRuns.setState((s) => ({ open: [...s.open, session] }));
    return () => useRuns.setState((s) => { const at = s.open.indexOf(session); return { open: s.open.filter((_, i) => i !== at) }; });
  }, [session]);
  // the oldest first: a new one never moves under the pointer
  const list = useMemo(() => attention
    .filter((a) => a.kind === 'permission' && isShown(a, Date.now()) && (session ? a.session === session : !a.session || !runs.includes(a.session)))
    .sort((a, b) => a.createdAt - b.createdAt), [attention, runs, session]);
  const ids = list.map((a) => a.id).join();
  useEffect(() => {
    useCovered.setState((s) => ({ by: { ...s.by, [place]: ids ? ids.split(',') : [] } }));
    return () => useCovered.setState((s) => { const by = { ...s.by }; delete by[place]; return { by }; });
  }, [ids, place]);
  if (!list.length) return null;
  return <div className="popwrap"><ApprovalCard key={list[0].id} item={list[0]} count={list.length} pop inRun={!!session} /></div>;
}
