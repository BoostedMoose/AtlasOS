// The run of one session as a workflow: what the owner asked, what the agent thought, said and did (tool calls with
// input, output and state), permissions, errors. Follow-up, interrupt and stop for sessions AtlasOS controls.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AttentionItem, Item, Json, Session } from '@atlas/protocol';
import { useAtlas } from '../../state.ts';
import { Btn, call, cx, Dot, Empty, fire, fmtDur, fmtTok, Kind, Md, sessionName, useNow } from '../../ui/index.tsx';

const WINDOW = 150;

const short = (v: unknown, n = 120) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s && s.length > n ? `${s.slice(0, n)}…` : s ?? '';
};

/** one line saying what a tool call did */
function toolLine(name: string, input: Json | undefined): string {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input == null ? '' : short(input);
  const i = input as Record<string, Json>;
  const pick = i.command ?? i.cmd ?? i.file_path ?? i.path ?? i.pattern ?? i.query ?? i.url ?? i.description ?? i.prompt;
  if (pick != null) return short(Array.isArray(pick) ? pick.join(' ') : pick, 160);
  return short(input, 160);
}

const TOOL_STATE: Record<string, [string, string]> = { running: ['RUNNING', 'run'], ok: ['DONE', 'done'], error: ['ERROR', 'bad'], denied: ['DENIED', 'bad'] };

const Step = memo(function Step({ item, n, attention, controllable }: { item: Item; n: number; attention?: AttentionItem; controllable: boolean }) {
  const [open, setOpen] = useState(false);
  const time = new Date(item.ts).toTimeString().slice(0, 8);
  let cls = '';
  let lane = 'var(--color-line-2)';
  let title: React.ReactNode = null;
  let body: React.ReactNode = null;
  let tag: React.ReactNode = null;
  switch (item.type) {
    case 'user':
      cls = 's-user'; lane = 'var(--color-teal)';
      title = n === 1 ? 'Task' : 'Owner';
      body = <div className="body user">{item.text}</div>;
      break;
    case 'assistant':
      title = 'Agent';
      body = <div className="body"><Md text={item.text ?? ''} /></div>;
      break;
    case 'thinking':
      cls = 's-think';
      title = <button className="tog" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? '▾' : '▸'} Thinking</button>;
      body = open ? <div className="body" style={{ whiteSpace: 'pre-wrap' }}>{item.text}</div> : <div className="tl">{short(item.text, 140)}</div>;
      break;
    case 'tool': {
      const t = item.tool!;
      const [label, st] = TOOL_STATE[t.status] ?? [t.status.toUpperCase(), ''];
      cls = t.status === 'running' ? '' : 's-done';
      if (t.status === 'error' || t.status === 'denied') cls = 's-error';
      lane = t.status === 'running' ? 'var(--color-teal)' : 'var(--color-line-2)';
      title = <>{t.name} <span className={cx('st', st)}>{label}</span></>;
      body = (
        <>
          <div className="tl" title={toolLine(t.name, t.input)}>{toolLine(t.name, t.input)}</div>
          <div className="mt">
            {t.files?.slice(0, 3).map((f) => <span key={f}>{f.split(/[\\/]/).pop()}</span>)}
            {(t.input != null || t.output) && <button className="tog" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? 'hide' : 'input · output'}</button>}
          </div>
          {open && (
            <>
              {t.input != null && <pre className="io">{typeof t.input === 'string' ? t.input : JSON.stringify(t.input, null, 2)}</pre>}
              {t.output && <pre className={cx('io', t.status === 'error' && 'err')}>{t.output.length > 20000 ? `${t.output.slice(0, 20000)}\n…` : t.output}</pre>}
            </>
          )}
          {!open && t.output && <div className="tl mu">{short(t.output.split('\n').filter(Boolean).pop(), 140)}</div>}
        </>
      );
      break;
    }
    case 'permission':
      cls = attention ? 's-wait' : 's-done'; lane = 'var(--color-warn)';
      title = <>Permission <span className={cx('st', attention ? 'wait' : 'done')}>{attention ? 'NEEDS YOU' : 'ANSWERED'}</span></>;
      body = (
        <>
          <div className="body">{item.text}</div>
          {attention && controllable && (
            <div className="acts" style={{ marginTop: 6 }}>
              {attention.options.map((o, i) => (
                <Btn key={o.id} sm kind={o.style === 'primary' || (!o.style && i === 0) ? 'pri' : o.style === 'danger' ? 'danger' : 'plain'} onClick={() => fire('attention.resolve', { id: attention.id, option: o.id })}>{o.label}</Btn>
              ))}
            </div>
          )}
        </>
      );
      break;
    case 'error':
      cls = 's-error'; lane = 'var(--color-bad)';
      title = <>Error <span className="st bad">ERROR</span></>;
      body = <div className="body bad">{item.text}</div>;
      break;
    case 'result':
      lane = 'var(--color-ok)';
      title = <>Result <span className="st done">DONE</span></>;
      body = <div className="body"><Md text={item.text ?? ''} /></div>;
      break;
    default:
      cls = 's-done';
      title = item.type === 'system' ? 'System' : item.type;
      body = <div className="tl">{item.text}</div>;
  }
  return (
    <div className={cx('step', cls)} style={{ '--lane': lane } as React.CSSProperties}>
      <span className="no">{n}</span>
      <div style={{ minWidth: 0 }}>
        <div className="ti">{title}{tag}</div>
        {body}
      </div>
      <span className="rt">{time}</span>
    </div>
  );
});

function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let p = el?.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

function Steer({ s }: { s: Session }) {
  const [text, setText] = useState('');
  const live = ['starting', 'running', 'waiting'].includes(s.state);
  if (!s.controllable) {
    return <div className="viewonly">View-only: this session was started outside AtlasOS (VS Code or a terminal). Atlas shows what it does but cannot steer it.</div>;
  }
  const send = async () => {
    const t = text.trim();
    if (!t) return;
    setText('');
    try { await call('agent.send', { session: s.id, text: t }); } catch { setText(t); }
  };
  return (
    <div className="runbar">
      <form className="steer" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <input className="inp" value={text} onChange={(e) => setText(e.target.value)} placeholder={live ? `Steer ${sessionName(s)}…` : `Follow up on ${sessionName(s)} (resumes it)…`} aria-label="Follow-up for the agent" enterKeyHint="send" />
        <Btn kind="pri" onClick={send} disabled={!text.trim()}>Send</Btn>
      </form>
      {live && (
        <div className="acts" style={{ marginTop: 6 }}>
          <Btn kind="plain" onClick={() => call('agent.interrupt', { session: s.id }, 'Interrupted').catch(() => undefined)}>Interrupt</Btn>
          <Btn kind="ghost" onClick={() => call('agent.stop', { session: s.id }, `Stopped ${sessionName(s)}`).catch(() => undefined)}>Stop</Btn>
        </div>
      )}
    </div>
  );
}

export function RunView({ session }: { session: string }) {
  const s = useAtlas((st) => st.sessions[session]);
  const watching = useAtlas((st) => st.watching);
  const items = useAtlas((st) => (st.watching === session ? st.items : null));
  const attention = useAtlas((st) => st.attention);
  const project = useAtlas((st) => (s?.project ? st.things[s.project] : undefined));
  const now = useNow(1000);
  const [shown, setShown] = useState(WINDOW);
  const end = useRef<HTMLDivElement>(null);
  const stick = useRef(false);

  useEffect(() => {
    if (watching !== session) useAtlas.getState().watch(session);
  }, [session]); // eslint-disable-line react-hooks/exhaustive-deps

  // keep the newest step in view while the owner is at the bottom
  useEffect(() => {
    const sp = scrollParent(end.current);
    if (!sp) return;
    const on = () => { stick.current = sp.scrollHeight - sp.scrollTop - sp.clientHeight < 80; };
    sp.addEventListener('scroll', on, { passive: true });
    return () => sp.removeEventListener('scroll', on);
  }, [items !== null]);
  useLayoutEffect(() => {
    if (stick.current && end.current) end.current.scrollIntoView({ block: 'nearest' });
  }, [items?.length]);

  const open = useMemo(() => attention.filter((a) => a.session === session && a.state === 'open'), [attention, session]);
  if (!s) return <div className="cx"><Empty>This session is not known (any more).</Empty></div>;

  const list = items ?? [];
  const goal = list.find((i) => i.type === 'user')?.text ?? s.title;
  const from = Math.max(0, list.length - shown);
  const live = ['starting', 'running', 'waiting'].includes(s.state);
  const tokens = (s.usage?.inputTokens ?? 0) + (s.usage?.outputTokens ?? 0);
  const elapsed = (live || s.state === 'idle' ? now : s.updatedAt) - s.startedAt;
  const lastPermission = [...list].reverse().find((i) => i.type === 'permission');
  const state = s.state === 'waiting' ? ['WAITING ON YOU', 'warn'] : live ? [s.state.toUpperCase(), 'teal'] : [s.state.toUpperCase(), s.state === 'failed' ? 'bad' : undefined];

  return (
    <div className="cx">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Dot tone={s.state === 'waiting' ? 'warn' : s.state === 'failed' ? 'bad' : live ? 'ok' : 'idle'} />
        <span className="ttl" style={{ minWidth: 0 }} title={s.id}>{sessionName(s)}</span>
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
          {!s.controllable && <Kind>VIEW-ONLY</Kind>}
          <Kind tone={state[1] as 'warn' | 'teal' | 'bad' | undefined}>{state[0]}</Kind>
        </span>
      </div>
      <div className="sub mono">{[s.provider + (s.model ? ` · ${s.model}` : ''), project?.name, fmtDur(elapsed), tokens ? `${fmtTok(tokens)} tok` : null].filter(Boolean).join(' · ')}</div>
      <div className="goal">
        <div className="cap">Goal{s.mandate ? ' · under a mandate' : ''}</div>
        <div className="g">{goal}</div>
        <div className="kv" style={{ marginTop: 8 }}>
          <span>steps <b>{list.length}</b></span>
          {tokens > 0 && <span>tokens <b>{fmtTok(tokens)}</b></span>}
          {s.usage?.costUsd ? <span>cost <b>${s.usage.costUsd.toFixed(2)}</b></span> : null}
          <span>elapsed <b>{fmtDur(elapsed)}</b></span>
          {s.step && <span>now <b>{s.step}</b></span>}
        </div>
      </div>
      <div className="sec"><span className="cap">Steps</span><span className="r">time</span></div>
      <div className="steps">
        {items === null && <Empty>Loading the run…</Empty>}
        {items !== null && !list.length && <Empty>No steps yet. They appear here as the agent works.</Empty>}
        {from > 0 && <button className="more" onClick={() => setShown(shown + WINDOW)}>Show {Math.min(WINDOW, from)} earlier steps ({from} hidden)</button>}
        {list.slice(from).map((it, i) => (
          <Step key={it.id} item={it} n={from + i + 1} controllable={s.controllable}
            attention={it === lastPermission ? open.find((a) => a.kind === 'permission') ?? open[0] : undefined} />
        ))}
        {open.length > 0 && !lastPermission && open.map((a) => (
          <div key={a.id} className="step s-wait" style={{ '--lane': 'var(--color-warn)' } as React.CSSProperties}>
            <span className="no">·</span>
            <div style={{ minWidth: 0 }}>
              <div className="ti">{a.title.replace(/`/g, '')} <span className="st wait">NEEDS YOU</span></div>
              {a.detail && <div className="tl">{a.detail}</div>}
              <div className="acts" style={{ marginTop: 6 }}>
                {a.options.map((o, i) => <Btn key={o.id} sm kind={o.style === 'primary' || (!o.style && i === 0) ? 'pri' : 'plain'} onClick={() => fire('attention.resolve', { id: a.id, option: o.id })}>{o.label}</Btn>)}
              </div>
            </div>
            <span className="rt" />
          </div>
        ))}
        <div ref={end} />
      </div>
      <Steer s={s} />
    </div>
  );
}
