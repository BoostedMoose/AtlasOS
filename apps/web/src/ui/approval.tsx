// An approval: what somebody wants to do and the owner's answer. Always the same height; the arrow opens the details.
// It pops up over a conversation, right above the text field, and stands in the Needs you list in the same form.
// On the phone the answers are as wide as the thumb needs them, a swipe leads to the next one, and it folds to one line.
import { useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import type { ReactNode } from 'react';
import type { AttentionItem, Session } from '@atlas/protocol';
import { isShown, needsYou } from '@atlas/protocol';
import { useAtlas } from '../state.ts';
import { Btn, Chevron, CodeText, cx, fire, fmtDur, sessionName, useNow, usePhone } from './index.tsx';
import { answersOf, inputOf, obj, str, whatOf } from './approvaltext.ts';
import type { AttentionOption } from './approvaltext.ts';
import { PROVIDER_NAMES } from './marks.tsx';
import { lastAsked, openRun, shortModel } from './talk.ts';
import './approval.css';

export function ApprovalCard({ item, nav, pop = false, inRun = false }: { item: AttentionItem; nav?: ReactNode; pop?: boolean; inRun?: boolean }) {
  const [open, setOpen] = useState(false);
  const phone = usePhone();
  const session = useAtlas((s) => (item.session ? s.sessions[item.session] : undefined));
  const project = useAtlas((s) => { const id = session?.project ?? item.thing; return id ? s.things[id] : undefined; });
  const now = useNow(1000);
  const born = useRef(Date.now());
  const { yes, no, more } = answersOf(item.options);
  const command = str(item.data?.command);
  const cwd = str(item.data?.cwd);
  const input = useMemo(() => inputOf(item.data), [item.data]);
  const what = whatOf(item);
  const who = whoOf(item, session, project?.name);
  // two short answers fit between yes and no everywhere, long ones only in the wide pop-up; the rest stand in the details
  const inRow = more.length > 1 && (more[0].label.length + more[1].label.length <= 24 || (pop && window.innerWidth >= 700)) ? 2 : 1;
  const answer = (o: AttentionOption) => {
    // the next approval takes the place of the last one: a double click must not answer it unread
    if (Date.now() - born.current < 400) return;
    return fire('attention.resolve', { id: item.id, option: o.id });
  };
  const button = (o: AttentionOption, kind: 'pri' | 'plain' | 'danger', className?: string) => (
    <Btn key={o.id} sm kind={kind} className={cx(className, o.label.length > 10 && 'long')} title={o.label} onClick={() => answer(o)}><span className="bl">{o.label}</span></Btn>
  );
  return (
    <div className={cx('appr', open && 'open', pop && 'pop', phone && 'big')} role={pop ? 'alertdialog' : 'group'} aria-label={`Atlas needs your approval: ${what}`}>
      <div className="ahr">
      <button type="button" className="ah" onClick={() => setOpen(!open)} aria-expanded={open} title={open ? 'Hide the details' : 'Show the details'}>
        <span className="dot warn" />
        <b>{phone ? who || 'Atlas' : 'Atlas needs your approval:'}</b>
        <span className="ar">{item.expiresAt && item.expiresAt > now ? `${fmtDur(item.expiresAt - now)} left` : fmtDur(now - item.createdAt)}</span>
        <Chevron dir={open ? 'down' : 'up'} />
      </button>
      {nav}
      </div>
      {phone ? <div className="aw">{item.detail?.replace(/[`\s]+/g, ' ').trim() || lastAsked(session) || session?.title || 'Needs your approval'}</div>
        : <div className="aw" title={lastAsked(session) ?? session?.title}>{who}{session && <span> · {session.title || sessionName(session)}</span>}</div>}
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
        {!open && more.length > inRow && <Btn sm kind="ghost" className="few" onClick={() => setOpen(true)} title={more.slice(inRow).map((o) => o.label).join('\n')} aria-label={`${more.length - inRow} more answers`}>+{more.length - inRow}</Btn>}
        {no && button(no, 'danger')}
      </div>
    </div>
  );
}

/** who asks, and in which project */
function whoOf(item: AttentionItem, session: Session | undefined, project: string | undefined): string {
  if (session) return `${agentName(session)}${project ? ` in ${project}` : ''}`;
  if (!item.data?.coreRequest) return project ?? '';
  const model = str(obj(item.data.params).model);
  return ['Atlas', model && `agent with ${shortModel(model)}`].filter(Boolean).join(' · ');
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

/** Where the phone has no room for more than a line: the keyboard is up, or something else is open that is no conversation. */
export const useTight = create<{ typing: boolean; busy: boolean }>(() => ({ typing: false, busy: false }));

function Folded({ item, count, open }: { item: AttentionItem; count: number; open: () => void }) {
  const session = useAtlas((s) => (item.session ? s.sessions[item.session] : undefined));
  return (
    <button type="button" className="appr-line" onPointerDown={(e) => e.preventDefault()} onClick={open} aria-label="Show the approval">
      <span className="dot warn" /><b>{whoOf(item, session, undefined) || 'Atlas'}</b><span className="ac">{whatOf(item)}</span>{count > 1 && <span className="n">{count}</span>}<Chevron dir="up" />
    </button>
  );
}

/** The card goes along with the finger: sideways to the next one, down to fold it. */
function Swipe({ turn, back, on, fold, children }: { turn: (by: number) => void; back: boolean; on: boolean; fold: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const s = useRef<{ id: number; x: number; y: number; axis: 'x' | 'y' | null; dx: number; dy: number } | null>(null);
  const moved = useRef(false);
  const settle = (from: string) => box.current?.animate([{ transform: from, opacity: 0.4 }, { transform: 'none', opacity: 1 }], { duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 200, easing: 'cubic-bezier(.2,.8,.2,1)' });
  const end = (cancelled: boolean) => {
    const p = s.current, el = box.current;
    s.current = null;
    if (!p?.axis || !el) return;
    setTimeout(() => { moved.current = false; }, 60);
    el.style.transform = '';
    if (!cancelled && p.axis === 'x' && Math.abs(p.dx) > 56 && (p.dx < 0 ? on : back)) { turn(p.dx < 0 ? 1 : -1); settle(`translateX(${p.dx < 0 ? 60 : -60}px)`); return; }
    if (!cancelled && p.axis === 'y' && p.dy > 40) { fold(); return; }
    settle(p.axis === 'x' ? `translateX(${p.dx * 0.5}px)` : `translateY(${p.dy}px)`);
  };
  return (
    <div
      ref={box} className="appr-swipe"
      onPointerDown={(e) => { if (e.isPrimary && e.pointerType !== 'mouse' && !(e.target as HTMLElement).closest('.ad')) s.current = { id: e.pointerId, x: e.clientX, y: e.clientY, axis: null, dx: 0, dy: 0 }; }}
      onPointerMove={(e) => {
        const p = s.current;
        if (!p || p.id !== e.pointerId || !box.current) return;
        p.dx = e.clientX - p.x;
        p.dy = Math.max(0, e.clientY - p.y);
        if (!p.axis) {
          if (Math.hypot(p.dx, e.clientY - p.y) < 8) return;
          p.axis = Math.abs(p.dx) > Math.abs(e.clientY - p.y) ? 'x' : 'y';
          moved.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
        }
        // where there is no next one it gives way only a little
        const x = (p.dx < 0 ? on : back) ? p.dx : p.dx * 0.25;
        box.current.style.transform = p.axis === 'x' ? `translateX(${x}px)` : `translateY(${p.dy}px)`;
      }}
      onPointerUp={() => end(false)} onPointerCancel={() => end(true)}
      onClickCapture={(e) => { if (moved.current) { e.stopPropagation(); e.preventDefault(); } }}
    >{children}</div>
  );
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
  const phone = usePhone();
  const tight = useTight((s) => s.typing || (s.busy && !session));
  const selected = useAtlas((s) => s.selected);
  const [chosen, choose] = useState<string | null>(null);
  /** null: folded where there is no room */
  const [folded, fold] = useState<boolean | null>(null);
  useEffect(() => fold(null), [ids, tight]);
  const at = Math.max(0, list.findIndex((a) => (chosen ? a.id === chosen : phone && selected === `agent:${a.session}`))), item = list[at];
  if (!item) return null;
  const turn = (by: number) => { const next = list[at + by]; if (next) choose(next.id); };
  const nav = list.length > 1 && (
    <span className="an" role="group" aria-label="Approvals">
      <button type="button" disabled={at === 0} onClick={() => turn(-1)} aria-label="Previous approval"><Chevron dir="left" /></button>
      <span>{at + 1} of {list.length}</span>
      <button type="button" disabled={at === list.length - 1} onClick={() => turn(1)} aria-label="Next approval"><Chevron dir="right" /></button>
    </span>
  );
  if (!phone) return <div className="popwrap"><ApprovalCard key={item.id} item={item} nav={nav} pop inRun={!!session} /></div>;
  return (
    <div className="popwrap">
      {folded ?? tight ? <Folded item={item} count={list.length} open={() => fold(false)} />
        : <Swipe turn={turn} back={at > 0} on={at < list.length - 1} fold={() => fold(true)}><ApprovalCard key={item.id} item={item} nav={nav} pop inRun={!!session} /></Swipe>}
    </div>
  );
}
