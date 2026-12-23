// The run of one session as a workflow: what the owner asked, what the agent thought, said and did (tool calls with
// input, output and state), permissions, errors. Follow-up, interrupt and stop for sessions AtlasOS controls.
import { createContext, memo, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Item, Json, Session } from '@atlas/protocol';
import { levelOf } from '@atlas/protocol';
import { useAtlas } from '../../state.ts';
import { Btn, call, Chevron, cx, Dot, Empty, fire, fmtDur, fmtTok, Icon, Kind, Md, sessionName, useNow } from '../../ui/index.tsx';
import { Composer, CopyAction, JumpToEnd, Reasoning, StartedBy, Typing } from '../../ui/messages.tsx';
import type { ModelChoice } from '../../ui/models.tsx';
import { PROVIDER_NAMES } from '../../ui/marks.tsx';
import { useStickToEnd } from '../../ui/scroll.ts';
import { authorName, isLive, lastAsked, openRun, promptsOf, shortModel, startingHere, useTalk } from '../../ui/talk.ts';
import { Attachments, draftFiles, filesReady, takeFiles } from '../../ui/attachments.tsx';
import { ApprovalPop } from '../../ui/approval.tsx';
import { FreeHandRow } from '../../ui/freehand.tsx';
import { readFileOf, showFile, ToolFileCard } from './toolfile.tsx';
import { Where } from './where.tsx';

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

/** steps of subagents, by the tool step that started them */
type Nested = Map<string, Item[]>;

/** shows one subagent on its own (given by the run view) */
const OpenSub = createContext<((id: string) => void) | null>(null);

/** Who a subagent is and how far it got, from the tool call that started it. */
function subInfo(start: Item, steps: Item[], now: number) {
  const input = start.tool?.input;
  const i = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, Json>;
  const str = (v: Json | undefined) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const running = start.tool?.status === 'running';
  const until = running ? now : Math.max(steps.at(-1)?.ts ?? start.ts, start.ts);
  return {
    kind: str(i.subagent_type) ?? str(i.agent_type) ?? str(i.agent) ?? 'Subagent',
    desc: str(i.description) ?? str(i.prompt)?.split('\n')[0] ?? '',
    prompt: str(i.prompt),
    running,
    facts: `${running ? 'running' : start.tool?.status === 'ok' ? 'done' : start.tool?.status ?? 'done'} · ${fmtDur(until - start.ts)} · ${steps.length} ${steps.length === 1 ? 'step' : 'steps'}`,
  };
}

/** What a subagent did, folded under the step that started it. */
function Subagent({ start, steps, nested, running }: { start: Item; steps: Item[]; nested: Nested; running: boolean }) {
  const [open, setOpen] = useState(false);
  const openSub = useContext(OpenSub);
  const info = subInfo(start, steps, useNow(running ? 1000 : 60_000));
  const last = steps[steps.length - 1];
  const now = last.type === 'tool' ? `${last.tool?.name ?? ''} ${toolLine(last.tool?.name ?? '', last.tool?.input)}` : last.text ?? '';
  return (
    <div className={cx('subag', open && 'open')}>
      <div className="rhw">
        <button type="button" className="rh" onClick={() => setOpen(!open)} aria-expanded={open} title={short(now.replace(/\s+/g, ' '), 300)}>
          <Chevron dir={open ? 'down' : 'right'} />
          <span className="rn">{info.kind}</span>
          {running && <span className="dot teal" />}
          <span className="rk">{info.facts}</span>
          {!open && <span className="rl">{short((info.desc || now).replace(/\s+/g, ' '), 120)}</span>}
        </button>
        {openSub && <button type="button" className="ro" onClick={() => openSub(start.id)} title="Show this subagent on its own">open</button>}
      </div>
      {open && steps.map((it, i) => <Step key={it.id} item={it} n={i + 1} nested={nested.has(it.id) ? nested : undefined} live={running && it === last} inner />)}
    </div>
  );
}

/** Every subagent of the run: what it is for and how far it got. One opens on its own. */
function Subagents({ starts, nested, current, onOpen }: { starts: Item[]; nested: Nested; current: string | null; onOpen: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const live = starts.filter((s) => s.tool?.status === 'running').length;
  const now = useNow(live ? 1000 : 60_000);
  return (
    <div className="subs">
      <button type="button" className="rh" onClick={() => setOpen(!open)} aria-expanded={open}>
        <Chevron dir={open ? 'down' : 'right'} />
        <span className="rn">Subagents ({starts.length})</span>
        {live > 0 && <><span className="dot teal" /><span className="rl">{live} running</span></>}
      </button>
      {open && (
        <ul>
          {starts.map((s) => {
            const info = subInfo(s, nested.get(s.id) ?? [], now);
            return (
              <li key={s.id}>
                <button type="button" aria-current={current === s.id} onClick={() => onOpen(s.id)} title={info.desc}>
                  {info.running && <span className="dot teal" />}
                  <span className="sn">{info.kind}</span><span className="sd">{info.desc}</span><span className="sf">{info.facts}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** One subagent on its own: its task and its steps. */
function SubView({ start, steps, nested, back }: { start: Item; steps: Item[]; nested: Nested; back: () => void }) {
  const running = start.tool?.status === 'running';
  const info = subInfo(start, steps, useNow(running ? 1000 : 60_000));
  return (
    <>
      <div className="subhead">
        <button type="button" className="ilnk" onClick={back}>← the whole run</button>
        {running && <span className="dot teal" />}
        <b>{info.kind}</b>{info.desc && <span className="sd">{info.desc}</span>}<span className="sf">{info.facts}</span>
        {info.prompt && info.prompt !== info.desc && <FullPrompt text={info.prompt} />}
      </div>
      {steps.map((it, i) => <Step key={it.id} item={it} n={i + 1} nested={nested.has(it.id) ? nested : undefined} live={running && i === steps.length - 1} inner />)}
    </>
  );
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

const Step = memo(function Step({ item, n, nested, live = false, inner = false }: {
  item: Item; n: number; nested?: Nested; live?: boolean; inner?: boolean;
}) {
  const [open, setOpen] = useState(false);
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
      const [label, st] = TOOL_STATE[t.status] ?? [t.status.toUpperCase(), ''];
      cls = t.status === 'running' ? '' : 's-done';
      if (t.status === 'error' || t.status === 'denied') cls = 's-error';
      lane = t.status === 'running' ? 'var(--color-teal)' : 'var(--color-line-2)';
      title = <>{t.name} <span className={cx('st', st)}>{label}</span></>;
      // the file a reading tool looked at; a picture it brought back is shown instead
      const seenFile = t.status === 'ok' && !t.images?.length ? readFileOf(t.name, t.input, t.files) : undefined;
      body = (
        <>
          <div className="tl" title={toolLine(t.name, t.input)}>{toolLine(t.name, t.input)}</div>
          <div className="mt">
            {t.files?.slice(0, 3).map((f) => <button key={f} type="button" className="fchip" onClick={() => showFile(f)} title={`${f}\nShow in Files`}>{f.split(/[\\/]/).pop()}</button>)}
            {(t.input != null || t.output) && <button className="tog" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? 'hide' : 'input · output'}</button>}
          </div>
          {seenFile && <ToolFileCard path={seenFile} />}
          <Attachments list={t.images} />
          {open && (
            <>
              {t.input != null && <pre className="io">{typeof t.input === 'string' ? t.input : JSON.stringify(t.input, null, 2)}</pre>}
              {t.output && <pre className={cx('io', t.status === 'error' && 'err')}>{t.output.length > 20000 ? `${t.output.slice(0, 20000)}\n…` : t.output}</pre>}
            </>
          )}
          {!open && t.output && <div className="tl mu">{short(t.output.split('\n').filter(Boolean).pop(), 140)}</div>}
          {nested?.has(item.id) && <Subagent start={item} steps={nested.get(item.id)!} nested={nested} running={t.status === 'running'} />}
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

function Steer({ s, bare, away, jump }: { s: Session; bare: boolean; away: boolean; jump: () => void }) {
  if (!s.controllable) {
    return <div className="viewonly">You can only watch this one: it was started outside AtlasOS, in VS Code or a terminal. To write to it, go there.</div>;
  }
  const live = isLive(s);
  const think = s.provider === 'local' ? { on: !!s.think, set: (on: boolean) => fire('agent.model', { session: s.id, model: s.model ?? '', think: on }) } : undefined;
  const name = bare ? 'the agent' : sessionName(s);
  return (
    <div className="runbar">
      <ApprovalPop session={s.id} />
      {away && <JumpToEnd onClick={jump} writing={live} />}
      <Composer draft={`run:${s.id}`} label="Message to the agent" placeholder={live ? `Steer ${name}…` : `Write to ${name}; it resumes where it stopped…`}
        onSend={(text, attachments) => { jump(); return call('agent.send', { session: s.id, text, ...(attachments.length ? { attachments } : {}) }); }}
        onStop={live ? () => fire('agent.interrupt', { session: s.id }, 'Interrupted. The agent waits for you') : undefined} stopLabel="Interrupt"
        picker={{ value: { provider: s.provider, model: s.model }, stayWith: s.provider, blocked: live ? 'Interrupt or end this run first.' : undefined, think, onPick: (c) => void changeModel(s, c).catch(() => undefined) }}
        tools={live && <Btn sm kind="ghost" onClick={() => call('agent.stop', { session: s.id }, 'Run ended')} title="End the run. Writing to it resumes it">End run</Btn>} />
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
  const project = useAtlas((st) => (s?.project ? st.things[s.project] : undefined));
  const now = useNow(1000);
  const [shown, setShown] = useState(WINDOW);
  const live = !!s && isLive(s);
  const { end, away, jump } = useStickToEnd(items); // a run opens at its newest step, live or ended

  useEffect(() => {
    if (watching !== session) useAtlas.getState().watch(session);
  }, [session]); // eslint-disable-line react-hooks/exhaustive-deps
  /** a subagent shown on its own */
  const [sub, setSub] = useState<string | null>(at);
  useEffect(() => setSub(at), [session, at]);

  // approvals pop up above the text field and are no part of the conversation
  const open = useMemo(() => attention.filter((a) => a.session === session && a.state === 'open' && a.kind !== 'permission'), [attention, session]);
  const { list, nested, starts } = useMemo(() => {
    const all = items ?? NO_ITEMS;
    const ids = new Map(all.map((i) => [i.id, i]));
    const nested: Nested = new Map();
    const list: Item[] = [];
    for (const i of all) {
      const parent = i.parentItem;
      if (!parent || !ids.has(parent)) { list.push(i); continue; }
      const steps = nested.get(parent);
      if (steps) steps.push(i);
      else nested.set(parent, [i]);
    }
    // the steps that started a subagent
    const starts = [...nested.keys()].map((id) => ids.get(id)!).sort((a, b) => a.ts - b.ts);
    return { list, nested, starts };
  }, [items]);
  if (!s) return <div className="cx"><Empty>This run is not known (any more).</Empty></div>;

  // one that has just been sent has no steps yet
  const subStart = sub ? items?.find((x) => x.id === sub) : undefined;
  const prompts = promptsOf(list);
  const goal = prompts.at(-1)?.text || lastAsked(s) || s.title;
  const from = Math.max(0, list.length - shown);
  const tokens = (s.usage?.inputTokens ?? 0) + (s.usage?.outputTokens ?? 0);
  const elapsed = (live || s.state === 'idle' ? now : s.updatedAt) - s.startedAt;
  const reasons = s.provider !== 'local' || !!s.think;
  const last = list.at(-1);
  // between two steps nothing arrives, sometimes for minutes
  const quiet = live && s.state !== 'waiting' && !!last && (last.type === 'user' || last.type === 'system' || (last.type === 'tool' && last.tool?.status !== 'running'));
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
              <button className="ib sq" onClick={() => openRun(s.id)} aria-label="Open in Chats" title="Open in Chats"><Icon d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" size={14} /></button>
            </span>
          </div>
          <div className="sub mono">{[s.provider + (s.model ? ` · ${shortModel(s.model)}` : ''), project?.name, fmtDur(elapsed), tokens ? `${fmtTok(tokens)} tok` : null].filter(Boolean).join(' · ')}</div>
          <div className="sub">in <Where s={s} /></div>
          <div className="sub"><StartedBy by={s.startedBy} outside={!s.controllable} /></div>
        </>
      )}
      <Links s={s} />
      {!subStart && <div className="goal">
        <div className="cap">{prompts.length > 1 ? 'Last prompt' : 'Goal'}{s.mandate ? ' · under a mandate' : ''}</div>
        <Goal key={`${s.id}${prompts.length}`} text={goal} />
        <div className="kv" style={{ marginTop: 8 }}>
          <span>steps <b>{items?.length ?? 0}</b></span>
          {tokens > 0 && <span>tokens <b>{fmtTok(tokens)}</b></span>}
          {s.usage?.costUsd ? <span>cost <b>${s.usage.costUsd.toFixed(2)}</b></span> : null}
          {s.effort && <span>effort <b>{s.effort}</b></span>}
          <span>elapsed <b>{fmtDur(elapsed)}</b></span>
          {live && s.step && <span>now <b>{s.step}</b></span>}
        </div>
        <FreeHandRow s={s} />
      </div>}
      {starts.length > 0 && <Subagents starts={starts} nested={nested} current={subStart ? sub : null} onOpen={setSub} />}
      <div className="sec"><span className="cap">{subStart ? 'Steps of the subagent' : 'Steps'}</span><span className="r">time</span></div>
      <OpenSub.Provider value={setSub}>
      <div className="steps">
        {subStart ? <SubView start={subStart} steps={nested.get(subStart.id) ?? NO_ITEMS} nested={nested} back={() => setSub(null)} /> : <>
        {items === null && <Empty>Loading the run…</Empty>}
        {items !== null && !!s.forgotten && <Empty>{`${list.length ? 'Earlier steps' : 'The steps'} and pictures of this run were removed on ${new Date(s.forgotten).toLocaleDateString()} to save space.${s.controllable ? ' Its task report stays in the project.' : ''}`}</Empty>}
        {items !== null && !list.length && !s.forgotten && <Empty>No steps yet. They appear here as the agent works.</Empty>}
        {from > 0 && <button className="more" onClick={() => setShown(shown + WINDOW)}>Show {Math.min(WINDOW, from)} earlier steps ({from} hidden)</button>}
        {list.slice(from).map((it, i) => (
          <Step key={it.id} item={it} n={from + i + 1} live={live && from + i === list.length - 1} nested={nested.has(it.id) ? nested : undefined} />
        ))}
        {open.map((a) => (
          <div key={a.id} className="step s-wait" style={{ '--lane': 'var(--color-warn)' } as React.CSSProperties}>
            <span className="no">·</span>
            <div style={{ minWidth: 0 }}>
              <div className="ti">{a.title.replace(/`/g, '')} {levelOf(a) <= 2 && <span className="st wait">NEEDS YOU</span>}</div>
              {a.detail && <div className="tl">{a.detail}</div>}
              <div className="acts" style={{ marginTop: 6 }}>
                {a.options.map((o, i) => <Btn key={o.id} sm kind={o.style === 'primary' || (!o.style && i === 0 && a.options.length > 1) ? 'pri' : o.style === 'danger' ? 'danger' : 'plain'} onClick={() => fire('attention.resolve', { id: a.id, option: o.id })}>{o.label}</Btn>)}
              </div>
            </div>
            <span className="rt" />
          </div>
        ))}
        {quiet && <Typing key={`${last.id}${last.tool?.status ?? ''}`} label="The agent is working" since={last.type === 'tool' ? undefined : last.ts} thinking={reasons} />}
        {noReasoning && <div className="noreason">The model gave no reasoning in this run.</div>}
        </>}
        <div ref={end} />
      </div>
      </OpenSub.Provider>
      <Steer s={s} bare={bare} away={away} jump={jump} />
    </div>
  );
}
