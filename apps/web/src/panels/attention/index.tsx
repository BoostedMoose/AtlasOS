// What needs the owner: approvals, questions, decisions, proposals, reminders, notices. Each with its own buttons.
import { useEffect, useMemo, useRef } from 'react';
import type { AttentionItem } from '@atlas/protocol';
import { definePanel } from '../../panels.ts';
import { useAtlas } from '../../state.ts';
import { Badge, Btn, CodeText, cx, Empty, fire, fmtDur, go, Kind, openPanel, Panel, sessionName, useNow, useSlot } from '../../ui/index.tsx';

const KIND_LABEL: Record<string, string> = {
  permission: 'Approval', question: 'Question', review: 'Review', suggestion: 'Suggestion', proposal: 'Proposal', decision: 'Decision', reminder: 'Reminder', notice: 'Notice',
};
const TEAL = new Set(['proposal', 'suggestion', 'review']);

function Item({ item, now, fresh }: { item: AttentionItem; now: number; fresh: boolean }) {
  const thing = useAtlas((s) => (item.thing ? s.things[item.thing] : undefined));
  const session = useAtlas((s) => (item.session ? s.sessions[item.session] : undefined));
  const project = useAtlas((s) => (session?.project ? s.things[session.project] : undefined));
  const command = typeof item.data?.command === 'string' ? item.data.command : null;
  const where = [project?.name ?? (thing && thing.kind !== 'agent' ? thing.name : undefined), session ? sessionName(session) : thing?.kind === 'agent' ? thing.name : undefined].filter(Boolean).join(' · ');
  const agentThing = session ? `agent:${session.id}` : thing?.kind === 'agent' ? thing.id : undefined;
  const slot = useSlot();
  const recommended = item.options.find((o) => o.style === 'primary') ?? item.options[0];
  // in the narrow rail a many-option decision shows its recommendation; the rest are one click away
  const compact = slot === 'rail' && item.options.length > 2 && !!(item.session || item.thing);
  const watch = () => {
    if (item.session) {
      useAtlas.getState().watch(item.session);
      const id = `agent:${item.session}`;
      if (useAtlas.getState().things[id]) go(id);
      else openPanel('agents');
    }
  };
  return (
    <div className={cx('att', `k-${item.kind}`, fresh && 'new')}>
      <div className="h">
        <Kind tone={TEAL.has(item.kind) ? 'teal' : 'warn'}>{KIND_LABEL[item.kind] ?? item.kind}</Kind>
        {where && (item.thing ? <button className="t2" onClick={() => go(item.thing!)} title="Show on the map">{where}</button> : <span className="t2">{where}</span>)}
        <span className="r" title={new Date(item.createdAt).toLocaleString()}>{fmtDur(now - item.createdAt)}</span>
      </div>
      <div className="t"><CodeText text={item.title} /></div>
      {item.detail && <div className="m"><CodeText text={item.detail} /></div>}
      {command && !item.title.includes(command) && <pre>{command}</pre>}
      {typeof item.data?.cwd === 'string' && <div className="m mono" style={{ fontSize: 11 }}>in {item.data.cwd}</div>}
      {compact ? (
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
        {item.session && <Btn kind="ghost" onClick={watch}>Workflow</Btn>}
        {!item.session && item.thing && !agentThing && <Btn kind="ghost" onClick={() => go(item.thing!)}>Show</Btn>}
      </div>
      )}
    </div>
  );
}

function AttentionList() {
  const attention = useAtlas((s) => s.attention);
  const now = useNow(1000);
  const list = useMemo(() => [...attention].sort((a, b) => b.createdAt - a.createdAt), [attention]);
  const seen = useRef<Set<string> | null>(null);
  const fresh = new Set<string>();
  if (seen.current) for (const a of list) if (!seen.current.has(a.id)) fresh.add(a.id);
  useEffect(() => { seen.current = new Set(list.map((a) => a.id)); }, [list]);
  if (!list.length) {
    return <div className="pb"><Empty>Nothing needs you. Agents ask here when they need an approval or a decision.</Empty></div>;
  }
  return <div>{list.map((a) => <Item key={a.id} item={a} now={now} fresh={fresh.has(a.id)} />)}</div>;
}

function Attention() {
  const slot = useSlot();
  const n = useAtlas((s) => s.attention.length);
  if (slot === 'rail') {
    return (
      <Panel title="Needs you" badge={<Badge n={n} warn={n > 0} />} right="newest first">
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
  badge: () => useAtlas.getState().attention.length,
  component: Attention,
});
