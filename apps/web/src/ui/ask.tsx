// What an agent asks while it waits: a plan to approve or send back with a text, or questions to answer by tapping an
// option or in one's own words. The same card stands in the run, in the Needs you list and at the edge of the map.
import { useState } from 'react';
import type { AgentAsk, AgentQuestion, AttentionItem } from '@atlas/protocol';
import { Btn, call, cx, fire, Md } from './index.tsx';
import './ask.css';

export function AskBody({ item, ask }: { item: AttentionItem; ask: AgentAsk }) {
  return ask.type === 'plan' ? <Plan item={item} plan={ask.plan} /> : <Questions item={item} questions={ask.questions} />;
}

function Plan({ item, plan }: { item: AttentionItem; plan: string }) {
  /** what the owner wants changed; null: not writing */
  const [text, setText] = useState<string | null>(null);
  const keep = () => call('agent.answer', { id: item.id, option: 'keep', text: text!.trim() });
  return (
    <div className="ask">
      <div className="askplan"><Md text={plan} /></div>
      {text === null ? (
        <div className="acts">
          <Btn kind="pri" onClick={() => fire('agent.answer', { id: item.id, option: 'approve' })}>Approve and start</Btn>
          <Btn onClick={() => setText('')}>Keep planning…</Btn>
        </div>
      ) : (
        <>
          <textarea className="inp" rows={3} autoFocus value={text} onChange={(e) => setText(e.target.value)} aria-label="What should be different in the plan?" placeholder="What should be different?"
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && text.trim()) void keep().catch(() => undefined); }} />
          <div className="acts">
            <Btn kind="pri" disabled={!text.trim()} onClick={keep}>Keep planning</Btn>
            <Btn kind="ghost" onClick={() => setText(null)}>Back</Btn>
          </div>
        </>
      )}
      <div className="askwhy">Until you approve it, the agent changes nothing. Then it works by the rules this run has.</div>
    </div>
  );
}

function Questions({ item, questions }: { item: AttentionItem; questions: AgentQuestion[] }) {
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [own, setOwn] = useState<Record<string, string>>({});
  /** one question with one answer: a tap on an option is the answer */
  const direct = questions.length === 1 && !questions[0].multiSelect;
  const answerOf = (q: AgentQuestion) => [...(picked[q.question] ?? []), own[q.question]?.trim()].filter(Boolean).join(', ');
  const send = (answers: Record<string, string>) => fire('agent.answer', { id: item.id, answers });
  const all = () => send(Object.fromEntries(questions.map((q) => [q.question, answerOf(q)])));
  const pick = (q: AgentQuestion, label: string) => {
    if (direct) return void send({ [q.question]: label });
    const was = picked[q.question] ?? [], on = was.includes(label);
    setPicked({ ...picked, [q.question]: on ? was.filter((x) => x !== label) : q.multiSelect ? [...was, label] : [label] });
    // one answer only: an option takes the place of what was typed
    if (!q.multiSelect && !on) setOwn({ ...own, [q.question]: '' });
  };
  const ready = questions.every((q) => answerOf(q));
  const typed = questions.some((q) => own[q.question]?.trim());
  return (
    <div className="ask">
      {questions.map((q) => (
        <fieldset key={q.question} className="askq">
          <legend>{q.question}{q.multiSelect && <small>more than one is fine</small>}</legend>
          {q.options.map((o) => {
            const on = !!picked[q.question]?.includes(o.label);
            return <button key={o.label} type="button" className={cx('askopt', on && 'on')} aria-pressed={direct ? undefined : on} onClick={() => pick(q, o.label)}><b>{o.label}</b>{o.description && <span>{o.description}</span>}</button>;
          })}
          <input className="inp" value={own[q.question] ?? ''} aria-label={`Your own answer to: ${q.question}`} placeholder="Or your own answer"
            onChange={(e) => { setOwn({ ...own, [q.question]: e.target.value }); if (!q.multiSelect && e.target.value) setPicked({ ...picked, [q.question]: [] }); }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && ready) { e.preventDefault(); void all(); } }} />
        </fieldset>
      ))}
      <div className="acts">
        {(!direct || typed) && <Btn kind="pri" disabled={!ready} onClick={all}>{questions.length > 1 ? 'Send answers' : 'Send answer'}</Btn>}
        <Btn kind="ghost" onClick={() => fire('attention.resolve', { id: item.id, option: 'none' })} title="The agent is told that you chose not to answer">Do not answer</Btn>
      </div>
    </div>
  );
}
