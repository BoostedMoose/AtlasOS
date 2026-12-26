// The run of one session as a workflow: what the owner asked, what the agent thought, said and did (tool calls with
// input, output and state), permissions, errors. Follow-up, interrupt and stop for sessions AtlasOS controls.
import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Item, Json, Session } from '@atlas/protocol';
import { agentAskOf, levelOf } from '@atlas/protocol';
import { useAtlas } from '../../state.ts';
import { Btn, call, Chevron, CodeText, cx, Dot, Empty, fire, fmtDur, fmtTok, Icon, Kind, Md, sessionName, useNow } from '../../ui/index.tsx';
import { Composer, CopyAction, JumpToEnd, Reasoning, StartedBy, Typing } from '../../ui/messages.tsx';
import type { ModelChoice } from '../../ui/models.tsx';
import { PROVIDER_NAMES } from '../../ui/marks.tsx';
import { useStickToEnd } from '../../ui/scroll.ts';
import { authorName, isLive, lastAsked, onLeaveTranscript, openRun, promptsOf, shortModel, startingHere, useTalk } from '../../ui/talk.ts';
import { Attachments, draftFiles, filesReady, takeFiles } from '../../ui/attachments.tsx';
import { ApprovalPop } from '../../ui/approval.tsx';
import { AskBody } from '../../ui/ask.tsx';
import { useProviders } from '../../ui/dispatch.tsx';
import { FreeHandRow } from '../../ui/freehand.tsx';
import { EditDiff } from '../../ui/diff.tsx';
import { showRunChanges } from '../git/store.ts';
import { readFileOf, showFile, ToolFileCard } from './toolfile.tsx';
import { ContextRow, PauseBar, PauseButton, PlanChip, SlashButton } from './runtools.tsx';
import { Where } from './where.tsx';
import { atWork, inOrder, splitRun, SUB_STATES } from './subagents.ts';
import type { Sub } from './subagents.ts';

const WINDOW = 150;

const short = (v: unknown, n = 120) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s && s.length > n ? `${s.slice(0, n)}…` : s ?? '';
};

/** what a tool call was about: the command, the file, the address; else all it was given */
function toolText(input: Json | undefined): string {
  if (input == null || typeof input === 'string') return input ?? '';
  const i = (typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, Json>;
  const pick = i.command ?? i.cmd ?? i.file_path ?? i.path ?? i.pattern ?? i.query ?? i.url ?? i.description ?? i.prompt ?? i.plan ?? input;
  return typeof pick === 'string' ? pick : Array.isArray(pick) && pick !== input ? pick.join(' ') : JSON.stringify(pick);
}
/** the same in one line */
const toolLine = (input: Json | undefined) => short(toolText(input), 160);

/** A plan the agent put to its owner. In a run that asks nobody this step is the only place it stands in. */
const planOf = (name: string, input: Json | undefined) => { const p = name === 'ExitPlanMode' && input && typeof input === 'object' && !Array.isArray(input) ? input.plan : undefined; return typeof p === 'string' && p.trim() ? p : undefined; };

/** One line that is cut where it does not fit, with a button that copies all of it. */
const CopyLine = ({ text, line, label, dim }: { text: string; line: string; label: string; dim?: boolean }) => (
  <div className="cprow"><div className={cx('tl', dim && 'mu')} title={dim ? undefined : line}>{line}</div><CopyAction text={text} label={label} /></div>
);
const CopyBlock = ({ text, shown = text, label, bad }: { text: string; shown?: string; label: string; bad?: boolean }) => (
  <div className="iobox"><pre className={cx('io', bad && 'err')}>{shown}</pre><CopyAction text={text} label={label} /></div>
);
const outputLabel = (out: string) => (/\n… \(\d+ more (lines?|characters)\)/.test(out) ? 'Copy what is kept of the output' : 'Copy output');

const TOOL_STATE: Record<string, [string, string]> = { running: ['RUNNING', 'run'], ok: ['DONE', 'done'], error: ['ERROR', 'bad'], denied: ['DENIED', 'bad'] };

/** the subagents of a run, by the tool step that started them */
type Subs = Map<string, Sub>;

/** opens the transcript of a subagent (given by the run view); `back`: it was open before, further up */
type Show = (id: string | null, back?: boolean) => void;
const ShowSub = createContext<Show>(() => undefined);

const SubDot = ({ s }: { s: Sub }) => <span className={cx('dot', SUB_STATES[s.state].tone, s.state === 'running' && 'live')} aria-hidden="true" />;

/** State in a word, how long it took and how much it did. */
function subFacts(s: Sub, now: number) {
  return `${SUB_STATES[s.state].word} · ${fmtDur((s.state === 'running' ? now : s.until) - s.start.ts)} · ${s.steps.length} ${s.steps.length === 1 ? 'step' : 'steps'}`;
}

/** What a subagent did, folded under the step that started it. */
function Subagent({ s, subs }: { s: Sub; subs: Subs }) {
  const [open, setOpen] = useState(false);
  const running = s.state === 'running';
  const now = useNow(running ? 1000 : 60_000);
  const last = s.steps.at(-1);
  if (!last) return null;
  const doing = last.type === 'tool' ? `${last.tool?.name ?? ''} ${toolLine(last.tool?.input)}` : last.text ?? '';
  return (
    <div className={cx('subag', open && 'open')}>
      <button type="button" className="rh" onClick={() => setOpen(!open)} aria-expanded={open} title={short(doing.replace(/\s+/g, ' '), 300)}>
        <Chevron dir={open ? 'down' : 'right'} />
        <SubDot s={s} />
        <span className="rn">{s.kind}</span>
        <span className="rk">{subFacts(s, now)}</span>
        {!open && <span className="rl">{short((s.name !== s.kind ? s.name : doing).replace(/\s+/g, ' '), 120)}</span>}
      </button>
      {open && s.steps.map((it, i) => <Step key={it.id} item={it} n={i + 1} subs={subs.has(it.id) ? subs : undefined} live={running && it === last} inner />)}
    </div>
  );
}

/** Every subagent of the run in one line that stays in view; a tap opens its transcript, and from there the way back. */
function SubStrip({ subs, current, show }: { subs: Subs; current: string | null; show: Show }) {
  const list = useMemo(() => inOrder(subs.values()), [subs]);
  return (
    <nav className="substrip" aria-label="Subagents of this run">
      {current && <button type="button" className="sback" onClick={() => show(null)}><Chevron dir="left" />Main chat</button>}
      <div className="sline">
        {!current && <span className="scap">Subagents {list.length}</span>}
        {list.map((s) => {
          const { word } = SUB_STATES[s.state];
          return (
            <button key={s.id} type="button" className="schip" aria-current={current === s.id || undefined} onClick={() => show(s.id)}
              title={`${s.name}\n${s.kind !== s.name ? `${s.kind}, ` : ''}${word}`} aria-label={`Transcript of the subagent ${s.name}, ${word}`}>
              <SubDot s={s} /><span className="n">{s.name}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}

/** The transcript of one subagent: its task, its steps and its answer. */
function SubView({ s, subs, show }: { s: Sub; subs: Subs; show: Show }) {
  const running = s.state === 'running';
  const now = useNow(running ? 1000 : 60_000);
  const [shown, setShown] = useState(WINDOW);
  const from = Math.max(0, s.steps.length - shown);
  const last = s.steps.at(-1);
  const doing = running ? atWork(s.steps) : undefined;
  const parent = s.parent ? subs.get(s.parent) : undefined;
  return (
    <>
      <div className="subhead">
        {parent && <button type="button" className="ilnk" onClick={() => show(parent.id, true)}>← {parent.name}</button>}
        <SubDot s={s} /><b>{s.name}</b>{s.kind !== s.name && <span className="sd">{s.kind}</span>}<span className="sf">{subFacts(s, now)}</span>
      </div>
      <div className="goal subtask">
        <div className="cap">Task</div>
        {s.prompt ? <Goal text={s.prompt} /> : <div className="tl mu">The text of its task was not recorded.</div>}
      </div>
      <div className="sec"><span className="cap">Transcript</span><span className="r">time</span></div>
      {!s.steps.length && <Empty>{running ? 'No steps yet. They appear here as the subagent works.' : 'No steps of this subagent were recorded.'}</Empty>}
      {from > 0 && <button className="more" onClick={() => setShown(shown + WINDOW)}>Show {Math.min(WINDOW, from)} earlier steps ({from} hidden)</button>}
      {s.steps.slice(from).map((it, i) => <Step key={it.id} item={it} n={from + i + 1} subs={subs.has(it.id) ? subs : undefined} live={running && it === last} inner />)}
      {s.answer && <Answer s={s} n={s.steps.length + 1} />}
      {running && !!last && <Typing key={doing?.id ?? `${last.id}${last.tool?.status ?? ''}`} label="The subagent is working" since={doing?.ts ?? (last.type === 'tool' ? undefined : last.ts)} />}
    </>
  );
}

/** What it handed back to the agent that started it. */
function Answer({ s, n }: { s: Sub; n: number }) {
  const bad = s.state === 'failed';
  const item = useMemo<Item>(() => ({ id: `${s.id}:answer`, session: s.start.session, turn: s.start.turn, ts: s.until, type: bad ? 'error' : 'result', text: s.answer }), [s.id, s.until, s.answer, bad]); // eslint-disable-line react-hooks/exhaustive-deps
  return <Step item={item} n={n} inner />;
}

/** What the run is for. A long text is cut after some lines and opens on request. */
function Goal({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el || open) return;
    const look = () => setLong(el.scrollHeight > el.clientHeight + 2);
    const ro = new ResizeObserver(look);
    ro.observe(el);
    look();
    return () => ro.disconnect();
  }, [text, open]);
  return (
    <>
      <div ref={box} className={cx('g', open && 'open', long && !open && 'cut')}>{text}</div>
      {(long || open) && <button type="button" className="gmore" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? 'Show less' : 'Show all'}<Chevron dir={open ? 'up' : 'down'} /></button>}
    </>
  );
}

/** The whole text the agent was given: charter, memory, briefing and task. */
function FullPrompt({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt" style={{ display: 'block' }}>
      <button className="tog" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? 'hide the full prompt' : `full prompt the agent received · ${fmtTok(text.length)} characters`}</button>
      {open && <pre className="io tall">{text}</pre>}
    </div>
  );
}

const Step = memo(function Step({ item, n, subs, live = false, inner = false }: {
  item: Item; n: number; /** given when the step started a subagent */ subs?: Subs; live?: boolean; inner?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const show = useContext(ShowSub);
  const sub = subs?.get(item.id);
  const time = new Date(item.ts).toTimeString().slice(0, 8);
  let cls = '';
  let lane = 'var(--color-line-2)';
  let title: React.ReactNode = null;
  let body: React.ReactNode = null;
  switch (item.type) {
    case 'user': {
      cls = 's-user'; lane = 'var(--color-teal)';
      const who = authorName(item.from);
      title = n === 1 ? (who ? `Task from ${item.from === 'owner' ? 'you' : who}` : 'Task') : who ?? 'Message';
      body = <>{item.text && <div className="body user">{item.text}</div>}<Attachments list={item.attachments} />{item.prompt && item.prompt !== item.text && <FullPrompt text={item.prompt} />}{item.text && <div className="macts"><CopyAction text={item.text} /></div>}</>;
      break;
    }
    case 'assistant':
      title = inner ? 'Subagent' : 'Agent';
      body = <><div className="body"><Md text={item.text ?? ''} /></div>{item.text && <div className="macts"><CopyAction text={item.text} /></div>}</>;
      break;
    case 'thinking':
      cls = 's-think';
      body = <Reasoning text={item.text ?? ''} live={live} />;
      break;
    case 'tool': {
      const t = item.tool!;
      // the call of one in the background returned at once
      const [label, st] = TOOL_STATE[sub?.state === 'running' ? 'running' : t.status] ?? [t.status.toUpperCase(), ''];
      cls = t.status === 'running' ? '' : 's-done';
      if (t.status === 'error' || t.status === 'denied') cls = 's-error';
      lane = t.status === 'running' ? 'var(--color-teal)' : 'var(--color-line-2)';
      title = <>{t.name} <span className={cx('st', st)}>{label}</span></>;
      // the file a reading tool looked at; a picture it brought back is shown instead
      const seenFile = t.status === 'ok' && !t.images?.length ? readFileOf(t.name, t.input, t.files) : undefined;
      const plan = t.status === 'running' ? undefined : planOf(t.name, t.input); // while it waits, the plan stands on the card that asks
      body = (
        <>
          {plan ? <><div className="body"><Md text={plan} /></div><div className="macts"><CopyAction text={plan} label="Copy the plan" /></div></>
            : t.input != null && !open && <CopyLine text={toolText(t.input)} line={toolLine(t.input)} label="Copy" />}
          <div className="mt">
            {t.files?.slice(0, 3).map((f) => <button key={f} type="button" className="fchip" onClick={() => showFile(f)} title={`${f}\nShow in Files`}>{f.split(/[\\/]/).pop()}</button>)}
            {(t.input != null || t.output) && <button className="tog" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? 'hide' : 'input · output'}</button>}
            {sub && <button type="button" className="tog tscript" onClick={() => show(sub.id)} aria-label={`Transcript of the subagent ${sub.name}, ${SUB_STATES[sub.state].word}`}>Transcript</button>}
          </div>
          <EditDiff input={t.input} />
          {seenFile && <ToolFileCard path={seenFile} />}
          <Attachments list={t.images} />
          {open && (
            <>
              {t.input != null && <CopyBlock text={toolText(t.input)} shown={typeof t.input === 'string' ? t.input : JSON.stringify(t.input, null, 2)} label="Copy" />}
              {t.output && <CopyBlock text={t.output} shown={t.output.length > 20000 ? `${t.output.slice(0, 20000)}\n…` : undefined} label={outputLabel(t.output)} bad={t.status === 'error'} />}
            </>
          )}
          {!open && t.output && <CopyLine text={t.output} line={short(t.output.split('\n').filter(Boolean).pop(), 140)} label={outputLabel(t.output)} dim />}
          {sub && <Subagent s={sub} subs={subs!} />}
        </>
      );
      break;
    }
    case 'permission':
      cls = 's-done'; lane = 'var(--color-warn)';
      title = 'Permission';
      body = <div className="body">{item.text}</div>;
      break;
    case 'error':
      cls = 's-error'; lane = 'var(--color-bad)';
      title = <>Error <span className="st bad">ERROR</span></>;
      body = <><div className="body bad">{item.text}</div>{item.text && <div className="macts"><CopyAction text={item.text} /></div>}</>;
      break;
    case 'result':
      lane = 'var(--color-ok)';
      title = <>Result <span className="st done">DONE</span></>;
      body = <div className="body"><Md text={(item.text ?? '').replace(/^Turn finished:/, 'Task finished:')} /></div>;
      // "Task finished: 12 steps" is nothing to go on with
      if (item.text && !/^(Task|Turn) finished: \d+ steps/.test(item.text)) body = <>{body}<div className="macts"><CopyAction text={item.text} /></div></>;
      {
        // the agent ended its turn while subagents it started before go on in the background
        const going = /^(Task|Turn) finished: \d+ steps/.test(item.text ?? '') && subs ? [...subs.values()].filter((x) => x.state === 'running' && x.start.ts <= item.ts) : [];
        if (going.length) body = <>{body}<div className="tl mu" role="status">{going.length === 1 ? `1 subagent is still working: ${going[0].name}.` : `${going.length} subagents are still working.`} The agent goes on when {going.length === 1 ? 'it reports' : 'they report'} back.</div></>;
      }
      break;
    default:
      cls = 's-done';
      title = item.type === 'system' ? 'System' : item.type;
      body = <div className="tl whole">{item.text}</div>;
  }
  return (
    <div className={cx('step', cls)} style={{ '--lane': lane } as React.CSSProperties}>
      <span className="no">{n}</span>
      <div style={{ minWidth: 0 }}>
        {title && <div className="ti">{title}</div>}
        {body}
      </div>
      <span className="rt">{time}</span>
    </div>
  );
});

/** Another model of the same provider answers from the next step on; another provider takes over in a new run. */
async function changeModel(s: Session, c: ModelChoice) {
  if (c.provider === s.provider) return void (await call('agent.model', { session: s.id, model: c.model ?? '' }));
  // what is typed but not sent is meant for whoever takes over
  const draft = `run:${s.id}`;
  if (!filesReady(draftFiles(draft))) return useAtlas.getState().toast('A file is still uploading, or failed. Wait or remove it first.', 'warn');
  const text = (useTalk.getState().drafts[draft] ?? '').trim();
  const files = takeFiles(draft);
  const next = call<{ session: string } | null>('agent.continue', { session: s.id, provider: c.provider, ...(c.model ? { model: c.model } : {}), ...(text ? { text } : {}), ...(files.ids.length ? { attachments: files.ids } : {}) });
  startingHere(next.then((x) => x?.session ?? null, () => null));
  const r = await next.catch((e) => { files.keep(); throw e; });
  files.drop();
  useTalk.getState().setDraft(draft, '');
  if (r?.session) openRun(r.session); // asked for, so it is shown whatever the preference says
}

/** The runs this one took over from and was handed to. */
function Links({ s }: { s: Session }) {
  const before = useAtlas((st) => (s.continues ? st.sessions[s.continues] : undefined));
  const sessions = useAtlas((st) => st.sessions);
  const after = useMemo(() => Object.values(sessions).filter((x) => x.continues === s.id), [sessions, s.id]);
  if (!before && !after.length) return null;
  const link = (x: Session) => <button key={x.id} type="button" className="ilnk" onClick={() => openRun(x.id)}>{x.title || sessionName(x)} ({PROVIDER_NAMES[x.provider] ?? x.provider})</button>;
  return (
    <div className="links">
      {before && <div>Continues {link(before)}</div>}
      {after.map((x) => <div key={x.id}>Continued in {link(x)}</div>)}
    </div>
  );
}

/** `reading`: a subagent's transcript is open; nobody can write to it, but what waits for the owner still shows. */
function Steer({ s, bare, away, jump, reading }: { s: Session; bare: boolean; away: boolean; jump: () => void; reading?: () => void }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const options = useProviders().list?.find((p) => p.id === s.provider)?.options;
  /** what the owner chose for the next message; undefined: as the run is */
  const [wants, setWants] = useState<boolean>();
  useEffect(() => setWants(undefined), [s.id, s.plan]);
  if (reading) {
    return (
      <div className="runbar">
        {s.controllable && <ApprovalPop session={s.id} />}
        {away && <JumpToEnd onClick={jump} writing={isLive(s)} />}
        <div className="viewonly">You can only read this: a subagent answers to the main agent. <button type="button" className="ilnk" onClick={reading}>To the main chat</button></div>
      </div>
    );
  }
  if (!s.controllable) {
    return <div className="viewonly">You can only watch this one: it was started outside AtlasOS, in VS Code or a terminal. To write to it, go there.</div>;
  }
  const live = isLive(s);
  const think = s.provider === 'local' ? { on: !!s.think, set: (on: boolean) => fire('agent.model', { session: s.id, model: s.model ?? '', think: on }) } : undefined;
  const name = bare ? 'the agent' : sessionName(s);
  const draft = `run:${s.id}`;
  const effort = options?.effort?.length ? { value: s.effort, levels: options.effort, set: (e: string) => fire('agent.model', { session: s.id, effort: e }) } : undefined;
  const planning = wants ?? !!s.plan;
  const plan = options?.plan && !s.mandate ? { on: planning, set: setWants } : undefined;
  const send = async (text: string, attachments: string[]) => {
    jump();
    await call('agent.send', { session: s.id, text, ...(attachments.length ? { attachments } : {}), ...(plan && planning !== !!s.plan ? { plan: planning } : {}) });
    setWants(undefined);
  };
  return (
    <div className="runbar">
      <ApprovalPop session={s.id} />
      {away && <JumpToEnd onClick={jump} writing={live} />}
      <PauseBar s={s} />
      <Composer draft={draft} field={field} label="Message to the agent" placeholder={plan?.on ? `What should ${name} plan?` : live ? `Steer ${name}…` : `Write to ${name}; it resumes where it stopped…`}
        onSend={send} lead={plan?.on && <PlanChip off={() => setWants(false)} />}
        onStop={live ? () => fire('agent.interrupt', { session: s.id }, 'Interrupted. The agent waits for you') : undefined} stopLabel="Interrupt"
        picker={{ value: { provider: s.provider, model: s.model }, stayWith: s.provider, blocked: live ? 'Interrupt or end this run first.' : undefined, think, effort, onPick: (c) => void changeModel(s, c).catch(() => undefined) }}
        tools={<>
          {s.provider === 'claude' && <SlashButton s={s} draft={draft} field={field} plan={plan} />}
          {live ? <>
            <PauseButton s={s} />
            <Btn sm kind="ghost" onClick={() => call('agent.stop', { session: s.id }, 'Run ended')} title="End the run. Writing to it resumes it">End run</Btn>
          </> : !s.closed && <Btn sm kind="ghost" onClick={() => fire('agent.close', { session: s.id }, `${sessionName(s)} is closed. It stands under Closed`)} title="Done with this agent: it leaves the map and stands under Closed. Nothing is deleted">Close</Btn>}
        </>} />
    </div>
  );
}

const NO_ITEMS: Item[] = [];

/** `bare`: inside the Chats workspace, whose head already names the run and its state. */
/** at: the step that started a subagent; the run opens with that subagent on its own. */
export function RunView({ session, bare = false, at = null }: { session: string; bare?: boolean; at?: string | null }) {
  const s = useAtlas((st) => st.sessions[session]);
  const watching = useAtlas((st) => st.watching);
  const items = useAtlas((st) => (st.watching === session ? st.items : null));
  const attention = useAtlas((st) => st.attention);
  const canCompare = useAtlas((st) => st.actions.some((a) => a.name === 'git.run.changes'));
  const project = useAtlas((st) => (s?.project ? st.things[s.project] : undefined));
  const canCompact = !!useProviders().list?.find((p) => p.id === s?.provider)?.options?.compact;
  const now = useNow(1000);
  const [shown, setShown] = useState(WINDOW);
  const live = !!s && isLive(s);
  const { end, away, jump, to, place } = useStickToEnd(items); // a run opens at its newest step, live or ended

  useEffect(() => {
    if (watching !== session) useAtlas.getState().watch(session);
  }, [session]); // eslint-disable-line react-hooks/exhaustive-deps
  /** a subagent shown on its own */
  const [sub, setSub] = useState<string | null>(at);
  /** where the reader left the main chat (key '') and the transcripts they came through; undefined: at the end */
  const left = useRef(new Map<string, number | undefined>());
  const next = useRef<{ top?: number } | null>(null);
  useEffect(() => { setSub(at); left.current.clear(); }, [session, at]);
  const here = useRef(sub);
  here.current = sub;
  const show = useCallback<Show>((id, back = !id) => {
    if (here.current === id) return;
    left.current.set(here.current ?? '', place());
    next.current = { top: back ? left.current.get(id ?? '') : undefined };
    setSub(id);
  }, [place]);
  useLayoutEffect(() => {
    const n = next.current;
    next.current = null;
    if (!n) return;
    if (n.top === undefined) jump(); else to(n.top);
  }, [sub, jump, to]);

  // approvals pop up above the text field and are no part of the conversation
  const open = useMemo(() => attention.filter((a) => a.session === session && a.state === 'open' && a.kind !== 'permission'), [attention, session]);
  // its agent is at work on the map while a subagent works in the background, also when its own turn is over
  const works = useAtlas((st) => live || st.things[`agent:${session}`]?.state === 'running');
  const { main: list, subs } = useMemo(() => splitRun(items ?? NO_ITEMS, works), [items, works]);
  const opened = sub ? subs.get(sub) : undefined;
  const parent = opened?.parent;
  // opened from here, not from the map: the phone's back gesture leads back
  useEffect(() => (opened && sub !== at ? onLeaveTranscript(() => show(parent ?? null, true)) : undefined), [!!opened, sub, at, parent, show]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!s) return <div className="cx"><Empty>This run is not known (any more).</Empty></div>;

  // one that has just been sent has no steps yet
  const prompts = promptsOf(list);
  const goal = prompts.at(-1)?.text || lastAsked(s) || s.title;
  const from = Math.max(0, list.length - shown);
  const tokens = (s.usage?.inputTokens ?? 0) + (s.usage?.outputTokens ?? 0);
  const elapsed = (live || s.state === 'idle' ? now : s.updatedAt) - s.startedAt;
  const reasons = s.provider !== 'local' || !!s.think;
  const last = list.at(-1);
  // a command may run for minutes, and between two steps nothing arrives either: say so, and for how long
  const doing = live && s.state !== 'waiting' ? atWork(list) : undefined;
  const quiet = live && s.state !== 'waiting' && !!last && (!!doing || last.type === 'user' || last.type === 'system' || last.type === 'tool');
  const noReasoning = !live && reasons && list.some((i) => i.type === 'assistant') && !list.some((i) => i.type === 'thinking');
  const state = s.state === 'waiting' ? ['WAITING ON YOU', 'warn'] : live ? [s.state.toUpperCase(), 'teal'] : [s.state.toUpperCase(), s.state === 'failed' ? 'bad' : undefined];

  return (
    <div className={cx('cx', bare && 'convcol')}>
      {!bare && (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Dot tone={s.state === 'waiting' ? 'warn' : s.state === 'failed' ? 'bad' : live ? 'ok' : 'idle'} />
            <span className="ttl" style={{ minWidth: 0 }} title={s.id}>{sessionName(s)}</span>
            <span style={{ marginLeft: 'auto', display: 'flex', gap: 6, alignItems: 'center' }}>
              {!s.controllable && <Kind>VIEW-ONLY</Kind>}
              <Kind tone={state[1] as 'warn' | 'teal' | 'bad' | undefined}>{state[0]}</Kind>
              <button className="ib sq" onClick={() => openRun(s.id)} aria-label="Open in History" title="Open in History"><Icon d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" size={14} /></button>
            </span>
          </div>
          <div className="sub mono">{[s.provider + (s.model ? ` · ${shortModel(s.model)}` : ''), project?.name, fmtDur(elapsed), tokens ? `${fmtTok(tokens)} tok` : null].filter(Boolean).join(' · ')}</div>
          <div className="sub">in <Where s={s} /></div>
          <div className="sub"><StartedBy by={s.startedBy} outside={!s.controllable} /></div>
        </>
      )}
      {subs.size > 0 && <SubStrip subs={subs} current={opened ? sub : null} show={show} />}
      {!opened && <Links s={s} />}
      {!opened && <div className="goal">
        <div className="cap">{prompts.length > 1 ? 'Last prompt' : 'Goal'}{s.mandate ? ' · under a mandate' : ''}</div>
        <Goal key={`${s.id}${prompts.length}`} text={goal} />
        <div className="kv" style={{ marginTop: 8 }}>
          <span>steps <b>{items?.length ?? 0}</b></span>
          {tokens > 0 && <span>tokens <b>{fmtTok(tokens)}</b></span>}
          {s.usage?.costUsd ? <span>cost <b>${s.usage.costUsd.toFixed(2)}</b></span> : null}
          {s.effort && <span>effort <b>{s.effort}</b></span>}
          {s.plan && <span>mode <b>planning, changes nothing</b></span>}
          <span>elapsed <b>{fmtDur(elapsed)}</b></span>
          {live && s.step && <span>now <b>{s.step}</b></span>}
        </div>
        <ContextRow s={s} compact={canCompact} />
        <FreeHandRow s={s} />
        {s.project && canCompare && <div className="acts" style={{ marginTop: 8 }}><Btn sm onClick={() => showRunChanges(s.id)} title="What this run changed, with a way to take it back">Changes</Btn></div>}
      </div>}
      {!opened && <div className="sec"><span className="cap">Steps</span><span className="r">time</span></div>}
      <ShowSub.Provider value={show}>
      <div className="steps">
        {opened ? <SubView key={opened.id} s={opened} subs={subs} show={show} /> : <>
        {items === null && <Empty>Loading the run…</Empty>}
        {items !== null && !!s.forgotten && <Empty>{`${list.length ? 'Earlier steps' : 'The steps'} and pictures of this run were removed on ${new Date(s.forgotten).toLocaleDateString()} to save space.${s.controllable ? ' Its task report stays in the project.' : ''}`}</Empty>}
        {items !== null && !list.length && !s.forgotten && <Empty>No steps yet. They appear here as the agent works.</Empty>}
        {from > 0 && <button className="more" onClick={() => setShown(shown + WINDOW)}>Show {Math.min(WINDOW, from)} earlier steps ({from} hidden)</button>}
        {list.slice(from).map((it, i) => (
          <Step key={it.id} item={it} n={from + i + 1} live={live && from + i === list.length - 1} subs={subs.has(it.id) || it.type === 'result' ? subs : undefined} />
        ))}
        {open.map((a) => { const ask = agentAskOf(a); return (
          <div key={a.id} className="step s-wait" style={{ '--lane': 'var(--color-warn)' } as React.CSSProperties}>
            <span className="no">·</span>
            <div style={{ minWidth: 0 }}>
              <div className="ti">{a.title.replace(/`/g, '')} {levelOf(a) <= 2 && <span className="st wait">NEEDS YOU</span>}</div>
              {ask ? <AskBody item={a} ask={ask} /> : <>
              {a.detail && <div className="body lines"><CodeText text={a.detail} /></div>}
              <div className="acts" style={{ marginTop: 6 }}>
                {a.options.map((o, i) => <Btn key={o.id} sm kind={o.style === 'primary' || (!o.style && i === 0 && a.options.length > 1) ? 'pri' : o.style === 'danger' ? 'danger' : 'plain'} onClick={() => fire('attention.resolve', { id: a.id, option: o.id })}>{o.label}</Btn>)}
              </div>
              </>}
            </div>
            <span className="rt" />
          </div>
        ); })}
        {quiet && <Typing key={doing?.id ?? `${last.id}${last.tool?.status ?? ''}`} label="The agent is working" since={doing?.ts ?? (last.type === 'tool' ? undefined : last.ts)} thinking={!doing && reasons} />}
        {noReasoning && <div className="noreason">The model gave no reasoning in this run.</div>}
        </>}
        <div ref={end} />
      </div>
      </ShowSub.Provider>
      <Steer s={s} bare={bare} away={away} jump={jump} reading={opened && (() => show(null))} />
    </div>
  );
}
