// What waits for the owner and stands nowhere else on the screen: approvals pop up above the text field (ui/approval.tsx),
// decisions, questions and notes that block something come here, at the left edge, until they are answered or put away.
// The whole list is the panel "Needs you".
import { useEffect, useState } from 'react';
import type { AttentionItem } from '@atlas/protocol';
import { agentAskOf, rankAttention } from '@atlas/protocol';
import { useAtlas } from '../state.ts';
import { useUncovered } from '../ui/approval.tsx';
import { AskBody } from '../ui/ask.tsx';
import { KIND_LABEL, openAttention } from '../ui/attention.ts';
import { Btn, CloseIcon, CodeText, cx, fire, fmtDur, go, useNow } from '../ui/index.tsx';
import { openRun } from '../ui/talk.ts';

const SHOWN = 3;
/** put away until the page is loaded again; what comes later is shown */
let away = new Set<string>();

export function useNeeds() {
  const open = useUncovered();
  const [, redraw] = useState(0);
  const list = rankAttention(open).filter((a) => !away.has(a.id));
  return { list, putAway: () => { away = new Set([...away, ...list.map((a) => a.id)]); redraw((n) => n + 1); } };
}

function Need({ item, now }: { item: AttentionItem; now: number }) {
  const where = useAtlas((s) => { const id = (item.session && s.sessions[item.session]?.project) || item.thing; return id ? s.things[id]?.name : undefined; });
  const first = item.options.find((o) => o.style === 'primary') ?? item.options[0];
  // more than two answers want to be read: the recommended one here, all of them where the matter is
  const many = item.options.length > 2, options = many ? [first] : item.options;
  const open = () => (item.session ? openRun(item.session) : item.thing ? go(item.thing) : openAttention(item.id));
  const ask = agentAskOf(item);
  /** a plan and several questions need more room than there is here */
  const long = !!ask && (ask.type === 'plan' || ask.questions.length > 1);
  return (
    <div className={cx('need', `k-${item.kind}`)}>
      <button type="button" className="nh" onClick={() => openAttention(item.id)} title="Show it in full"><span>{KIND_LABEL[item.kind] ?? item.kind}{where ? ` · ${where}` : ''}</span><i>{fmtDur(now - item.createdAt)}</i></button>
      <div className="nt"><CodeText text={item.title} /></div>
      {ask && !long ? <AskBody item={item} ask={ask} /> : <>
      {item.detail && ask?.type !== 'plan' && <div className="nd">{item.detail.replace(/`/g, '')}</div>}
      <div className="acts">
        {long ? <Btn sm kind="pri" onClick={open}>{ask.type === 'plan' ? 'Read the plan' : 'Answer'}</Btn>
          : options.map((o) => <Btn key={o.id} sm kind={o === first && item.options.length > 1 ? 'pri' : o.style === 'danger' ? 'danger' : 'plain'} onClick={() => fire('attention.resolve', { id: item.id, option: o.id })}>{o.label}</Btn>)}
        {!long && (item.session || item.thing || many) && <Btn sm kind="ghost" onClick={open}>Open</Btn>}
      </div>
      </>}
    </div>
  );
}

export function Needs({ list, putAway, brief }: ReturnType<typeof useNeeds> & { brief: boolean }) {
  const now = useNow(10_000);
  // what is on the screen anew has not been moved aside yet: measured once it is there
  useEffect(() => { dispatchEvent(new Event('resize')); }, [list.length]);
  if (brief) return <button type="button" className="needyou" onClick={() => openAttention()}>{list.length === 1 ? 'One thing needs you' : `${list.length} things need you`}</button>;
  return (
    <aside className="needyou" data-inset="left" aria-label="Needs you">
      <div className="nhead"><span className="cap">Needs you</span><button className="ib x" onClick={putAway} aria-label="Put away" title="Put away. The bell above keeps them"><CloseIcon /></button></div>
      {list.slice(0, SHOWN).map((a) => <Need key={a.id} item={a} now={now} />)}
      {list.length > SHOWN && <button className="nmore" onClick={() => openAttention()}>{list.length - SHOWN} more</button>}
    </aside>
  );
}
