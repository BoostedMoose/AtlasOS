// What needs the owner: approvals, questions, decisions, proposals, reminders, notices. Each with its own buttons.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { AttentionItem } from '@atlas/protocol';
import { agentAskOf, isShown, levelOf, needsYou, rankAttention } from '@atlas/protocol';
import { definePanel } from '../../panels.ts';
import { useAtlas } from '../../state.ts';
import { Badge, Btn, CodeText, cx, Empty, fire, fmtDur, go, Kind, Panel, sessionName, useNow, useSlot } from '../../ui/index.tsx';
import { ApprovalCard } from '../../ui/approval.tsx';
import { AskBody } from '../../ui/ask.tsx';
import { KIND_LABEL, useLinked } from '../../ui/attention.ts';
import { openRun } from '../../ui/talk.ts';

const TEAL = new Set(['proposal', 'suggestion', 'review']);

function Item({ item, now, fresh }: { item: AttentionItem; now: number; fresh: boolean }) {
  const thing = useAtlas((s) => (item.thing ? s.things[item.thing] : undefined));
  const session = useAtlas((s) => (item.session ? s.sessions[item.session] : undefined));
  const project = useAtlas((s) => (session?.project ? s.things[session.project] : undefined));
  const where = [project?.name ?? (thing && thing.kind !== 'agent' ? thing.name : undefined), session ? sessionName(session) : thing?.kind === 'agent' ? thing.name : undefined].filter(Boolean).join(' · ');
  const agentThing = session ? `agent:${session.id}` : thing?.kind === 'agent' ? thing.id : undefined;
  const slot = useSlot();
  const box = useRef<HTMLDivElement>(null);
  const linkedAt = useLinked((s) => (s.id === item.id ? s.at : 0));
  useEffect(() => { if (linkedAt) box.current?.scrollIntoView({ block: 'center' }); }, [linkedAt]);
  const recommended = item.options.find((o) => o.style === 'primary') ?? item.options[0];
  // in the narrow rail a many-option decision shows its recommendation; the rest are one click away
  const compact = slot === 'rail' && item.options.length > 2 && !!(item.session || item.thing);
  const watch = () => { if (item.session) openRun(item.session); };
  const ask = agentAskOf(item);
  return (
    <div ref={box} className={cx('att', `k-${item.kind}`, fresh && 'new', linkedAt > 0 && 'linked')}>
      <div className="h">
        <Kind tone={TEAL.has(item.kind) ? 'teal' : 'warn'}>{KIND_LABEL[item.kind] ?? item.kind}</Kind>
        {where && (item.thing ? <button className="t2" onClick={() => go(item.thing!)} title="Show on the map">{where}</button> : <span className="t2">{where}</span>)}
        <span className="r" title={new Date(item.createdAt).toLocaleString()}>
          {item.snoozedUntil && item.snoozedUntil > now ? `back in ${fmtDur(item.snoozedUntil - now)}` : item.expiresAt && item.expiresAt > now ? `${fmtDur(item.expiresAt - now)} left` : fmtDur(now - item.createdAt)}
        </span>
      </div>
      <div className="t"><CodeText text={item.title} /></div>
      {item.detail && !ask && <div className="m"><CodeText text={item.detail} /></div>}
      {ask ? (
        <>
          <AskBody item={item} ask={ask} />
          <div className="acts"><Btn kind="ghost" onClick={watch}>Open run</Btn></div>
        </>
      ) : compact ? (
        <div className="acts">
          <Btn kind="pri" onClick={() => (item.thing && item.thing !== agentThing ? go(item.thing) : watch())}>Open {(KIND_LABEL[item.kind] ?? item.kind).toLowerCase()}</Btn>
          <Btn kind="plain" onClick={() => fire('attention.resolve', { id: item.id, option: recommended.id })}>{recommended.label}</Btn>
        </div>
      ) : (
      <div className="acts">
        {item.options.map((o, i) => (
          <Btn key={o.id} kind={o.style === 'primary' || (!o.style && i === 0 && item.options.length > 1) ? 'pri' : o.style === 'danger' ? 'danger' : 'plain'}
            onClick={() => fire('attention.resolve', { id: item.id, option: o.id })}>
            {o.label}
          </Btn>
        ))}
        {item.session && <Btn kind="ghost" onClick={watch}>Open run</Btn>}
        {!item.session && item.thing && !agentThing && <Btn kind="ghost" onClick={() => go(item.thing!)}>Show</Btn>}
      </div>
      )}
    </div>
  );
}

/** The same card as above the text field, brought into view when a notification or a toast led here. */
function Approval({ item, fresh }: { item: AttentionItem; fresh: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const linkedAt = useLinked((s) => (s.id === item.id ? s.at : 0));
  useEffect(() => { if (linkedAt) box.current?.scrollIntoView({ block: 'center' }); }, [linkedAt]);
  return <div ref={box} className={cx('att', 'k-permission', fresh && 'new', linkedAt > 0 && 'linked')}><ApprovalCard item={item} /></div>;
}

function AttentionList() {
  const attention = useAtlas((s) => s.attention);
  const now = useNow(1000);
  const linked = useLinked((s) => s.id);
  const list = useMemo(() => rankAttention(attention, now), [attention, now]);
  const urgent = list.filter((a) => levelOf(a) <= 2);
  const minor = list.filter((a) => levelOf(a) === 3);
  const later = useMemo(() => attention.filter((a) => a.state === 'open' && !isShown(a, now)).sort((a, b) => a.snoozedUntil! - b.snoozedUntil!), [attention, now]);
  const seen = useRef<Set<string> | null>(null);
  const fresh = new Set<string>();
  if (seen.current) for (const a of list) if (!seen.current.has(a.id)) fresh.add(a.id);
  useEffect(() => { seen.current = new Set(list.map((a) => a.id)); }, [list]);
  const items = (of: AttentionItem[]) => of.map((a) => a.kind === 'permission' ? <Approval key={a.id} item={a} fresh={fresh.has(a.id)} /> : <Item key={a.id} item={a} now={now} fresh={fresh.has(a.id)} />);
  return (
    <div>
      {urgent.length ? items(urgent) : <div className="pb"><Empty>Nothing needs you. Agents ask here when they need an approval or a decision.</Empty></div>}
      <Fold label={minor.every((a) => a.kind !== 'notice') ? 'Suggestions' : 'Suggestions and notes'} n={minor.length} open={minor.some((a) => a.id === linked)}>{items(minor)}</Fold>
      <Fold label="Put off" n={later.length} open={later.some((a) => a.id === linked)}>{items(later)}</Fold>
    </div>
  );
}

/** What can wait: one line until the owner opens it. */
function Fold({ label, n, open: wanted, children }: { label: string; n: number; open: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  useEffect(() => { if (wanted) setOpen(true); }, [wanted]);
  if (!n) return null;
  return (
    <>
      <button className="attfold" aria-expanded={open} onClick={() => setOpen(!open)}>{label} ({n})<span>{open ? 'Hide' : 'Show'}</span></button>
      {open && children}
    </>
  );
}

function Attention() {
  const slot = useSlot();
  const n = useAtlas((s) => s.attention.filter((a) => needsYou(a)).length);
  if (slot === 'rail') {
    return (
      <Panel title="Needs you" badge={<Badge n={n} warn={n > 0} />} right="most urgent first">
        <AttentionList />
      </Panel>
    );
  }
  return <AttentionList />;
}

export default definePanel({
  id: 'attention',
  title: 'Needs you',
  slot: 'dock',
  order: 10,
  icon: 'M12 3a6 6 0 0 0-6 6v3.5L4.5 16h15L18 12.5V9a6 6 0 0 0-6-6zM10 19a2 2 0 0 0 4 0',
  badge: () => useAtlas.getState().attention.filter((a) => needsYou(a)).length,
  component: Attention,
});
