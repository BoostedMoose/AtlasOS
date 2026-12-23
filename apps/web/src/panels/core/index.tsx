// Atlas: the standing conversation and the command input that is always at hand. Owner messages, Atlas's streamed
// answers (Markdown), and the actions Atlas took as compact rows. Enter sends; Stop while Atlas answers.
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { CoreMessage, Json } from '@atlas/protocol';
import { needsYou } from '@atlas/protocol';
import { definePanel } from '../../panels.ts';
import { byId } from '../../shell/registry.ts';
import { act, useAtlas } from '../../state.ts';
import { useHandoff } from '../../ui/bus.ts';
import { Btn, call, Chevron, CoreMark, cx, FileIcon, fileKind, Icon, fire, fmtAgo, go, message, openPanel, useSlot } from '../../ui/index.tsx';
import { Answer, Composer, CopyAction, JumpToEnd, ReasoningToggle, Typing, wasThinking } from '../../ui/messages.tsx';
import { jumpToEnd, useStickToEnd } from '../../ui/scroll.ts';
import { actionTarget, isLive, openConversation, useTalk } from '../../ui/talk.ts';
import { useCoreSetup } from './setup.ts';
import { Attachments, DropZone } from '../../ui/attachments.tsx';
import { ApprovalPop } from '../../ui/approval.tsx';
import { SheetActions } from '../../shell/Sheet.tsx';
import { NapButton, NapLine } from '../../ui/nap.tsx';
import { artifactOf, openArtifact, tileView, useTile } from '../../artifact/store.ts';
import './core.css';

let historyFor: string | null = null;
function useHistory() {
  const connection = useAtlas((s) => s.connection);
  useEffect(() => {
    if (connection !== 'online' || historyFor === connection) return;
    historyFor = connection;
    act<CoreMessage[]>('core.history').then((h) => {
      if (!Array.isArray(h)) return;
      const live = useAtlas.getState().core;
      const ids = new Set(h.map((m) => m.id));
      useAtlas.setState({ core: [...h, ...live.filter((m) => !ids.has(m.id))].slice(-200) });
    }).catch(() => { historyFor = null; });
    return () => { if (useAtlas.getState().connection !== 'online') historyFor = null; };
  }, [connection]);
}

/** the last message of the conversation: a notice is a status line, not an answer */
const lastSaid = (core: CoreMessage[]) => core.findLast((m) => !m.notice);
const writing = (core: CoreMessage[]) => core.some((m) => m.role === 'core' && !m.done);

/** Atlas is writing: the server says it is busy, or the owner's message is still on its way there. */
function useAnswering(sentAt: number | null) {
  const core = useAtlas((s) => s.core);
  const state = useAtlas((s) => s.coreState);
  if (writing(core)) return true;
  if (state) return state.busy || !!sentAt;
  // an older server does not say: guessed from the last message
  const last = lastSaid(core);
  return !!sentAt && Date.now() - sentAt < 90_000 && (!last || last.role === 'owner' || last.ts < sentAt || last.role === 'action');
}

const summarise = (p: Json | undefined) => {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return '';
  return Object.values(p).filter((v) => typeof v === 'string' || typeof v === 'number').map(String).join(' · ').slice(0, 80);
};

export function ActionRow({ m }: { m: CoreMessage }) {
  const things = useAtlas((s) => s.things);
  const sessions = useAtlas((s) => s.sessions);
  const chats = useAtlas((s) => s.chats);
  const conversation = actionTarget(m, sessions, chats);
  const p = m.action?.params as Record<string, Json> | undefined;
  const target = p && typeof p === 'object' ? (['app', 'thing', 'project', 'session'].map((k) => p[k]).find((v) => typeof v === 'string') as string | undefined) : undefined;
  const id = target && (things[target] ? target : things[`app:${target}`] ? `app:${target}` : things[`project:${target}`] ? `project:${target}` : things[`agent:${target}`] ? `agent:${target}` : undefined);
  const failed = m.action?.ok === false;
  const large = m.action?.ok ? artifactOf(m.action.name, m.action.params, m.id, m.ts) : undefined;
  // a file or folder the action was about (file.peek, file.list, file.open, …): shown in Files
  const path = p && typeof p === 'object' ? (['path', 'file', 'to'].map((k) => p[k]).find((v) => typeof v === 'string' && /^([A-Za-z]:[\\/]|\\\\|\/)/.test(v)) as string | undefined) : undefined;
  return (
    <div className="msg act" title={m.text}>
      <span className={cx('ic', failed && 'bad')}>{m.action?.ok === undefined ? '…' : failed ? '✕' : '✓'}</span>
      <span className="tx"><b>{m.action?.name ?? 'action'}</b>{(m.action?.name && m.text.startsWith(m.action.name) ? m.text.slice(m.action.name.length).replace(/^\s*·\s*/, '').trim() : m.text) || summarise(m.action?.params)}</span>
      {large ? <button onClick={() => openArtifact(large)} title="Show it in the artifact tile">show</button>
        : conversation ? <button onClick={() => openConversation(conversation)} title={conversation.kind === 'chat' ? 'Open this chat' : 'Open what this agent does'}>open</button>
        : id ? <button onClick={() => go(id)}>show</button>
        : path && <button onClick={() => { useHandoff.getState().showFile(path); openPanel('files'); }} title={`${path}\nShow in Files`}>show</button>}
    </div>
  );
}

/** An agent Atlas sent has ended its turn. The line is AtlasOS's own; Atlas's summary follows it. */
function ReportRow({ m }: { m: CoreMessage }) {
  const { session, outcome } = m.report!;
  const known = useAtlas((s) => !!s.sessions[session]);
  const bad = outcome === 'failed' || outcome === 'stuck';
  return (
    <div className="msg act report" role="status" title={new Date(m.ts).toLocaleString()}>
      <span className={cx('ic', bad && 'bad')}>{bad ? '✕' : outcome === 'question' ? '?' : '✓'}</span>
      <span className="tx">{m.text}</span>
      {known && <button onClick={() => openConversation({ kind: 'run', id: session })} title="Open what this agent did">open</button>}
    </div>
  );
}

/** Under Atlas's words about an agent that is done: is it still needed? */
function AfterReport({ m }: { m: CoreMessage }) {
  const { session, outcome } = m.report!;
  const s = useAtlas((st) => st.sessions[session]);
  if (!s || !s.controllable || s.mandate || isLive(s) || outcome === 'question') return null;
  const set = (on: boolean) => fire('agent.close', { session, on });
  if (s.closed) return <div className="aftr">{s.title} is closed. <button type="button" className="lnk" onClick={() => set(false)}>Open again</button></div>;
  if ((s.kept ?? 0) >= m.ts) return <div className="aftr">{s.title} is kept for further work.</div>;
  return (
    <div className="aftr" role="group" aria-label={`Is ${s.title} still needed?`}>
      <Btn sm onClick={() => set(true)} title="Done with it: it ends and stands under Closed. Nothing is deleted">Close {s.title}</Btn>
      <Btn sm kind="ghost" onClick={() => set(false)} title="It keeps what it knows and can take the next task">Keep it</Btn>
    </div>
  );
}

/** The last report about each agent, by the message it stands under: Atlas's words, or the line itself while there are none. */
function reportsUnder(core: CoreMessage[]): Map<string, CoreMessage> {
  const at = new Map<string, { under: string; m: CoreMessage }>();
  core.forEach((m, i) => {
    if (!m.report) return;
    const next = core.slice(i + 1).find((x) => !x.notice);
    const words = next?.role === 'core' && !next.report ? next : undefined;
    at.delete(m.report.session);
    if (!words || words.done) at.set(m.report.session, { under: (words ?? m).id, m });
  });
  return new Map([...at.values()].map((x) => [x.under, x.m]));
}

const AVATAR = <svg width="10" height="10" aria-hidden="true"><circle cx="5" cy="5" r="2" fill="currentColor" /></svg>;

function Message({ m, think }: { m: CoreMessage; think: boolean }) {
  if (m.role === 'owner') return <div className="turn"><Attachments list={m.attachments} />{m.text && <><div className="msg me" title={new Date(m.ts).toLocaleString()}>{m.text}</div><div className="macts"><CopyAction text={m.text} /></div></>}</div>;
  if (m.role === 'action') return <ActionRow m={m} />;
  if (m.report) return <ReportRow m={m} />;
  if (m.notice) return <div className="msg note" role="status">{m.text}</div>;
  return (
    <Answer name="Atlas" avatar={AVATAR} text={m.text} reasoning={m.reasoning} done={m.done} since={m.ts} thinking={wasThinking(m.id, m.done, think)}
      foot={m.done && m.text ? <div className="macts">{m.via && <span className="via">{m.via === 'claude' ? 'Claude' : 'Local model'}</span>}<CopyAction text={m.text} /></div> : null} />
  );
}

function Thread({ waitingDots }: { waitingDots: boolean }) {
  const core = useAtlas((s) => s.core);
  const think = !!useCoreSetup().setup?.think;
  const after = useMemo(() => reportsUnder(core), [core]);
  const { end, away, jump } = useStickToEnd(waitingDots ? core.length + 0.5 : core, true, 'core'); // 'core': the field below jumps here
  return (
    <div className="msgs" aria-live="polite">
      {!core.length && <div className="empty">Ask Atlas to start an app, dispatch an agent, or find out what needs you. It acts through the same buttons you have, and the map shows what it did.</div>}
      {core.map((m) => <Fragment key={m.id}><Message m={m} think={think} />{after.has(m.id) && !(waitingDots && m.report) && <AfterReport m={after.get(m.id)!} />}</Fragment>)}
      {waitingDots && (
        <div className="msg core"><span className="av">{AVATAR}</span><Typing label="Atlas is working" since={lastSaid(core)?.ts} thinking={think} /></div>
      )}
      <div ref={end} />
      {away && <div className="jumpbox"><JumpToEnd onClick={jump} writing={core.some((m) => !m.done)} /></div>}
    </div>
  );
}

function useChips() {
  const things = useAtlas((s) => s.things);
  const selected = useAtlas((s) => s.selected);
  const attention = useAtlas((s) => s.attention.some((a) => needsYou(a)));
  return useMemo(() => {
    const out: string[] = [];
    if (attention) out.push('what needs me?');
    const stopped = Object.values(things).find((t) => t.kind === 'app' && t.state !== 'running' && t.attrs.startable !== false);
    if (stopped) out.push(`fire up ${stopped.name.toLowerCase()}`);
    const sel = selected ? things[selected] : undefined;
    if (sel?.kind === 'project') out.push(`state of ${sel.name}`, `explain ${sel.name} as a block diagram`);
    else out.push('what do I need to decide?');
    out.push('how are my limits?');
    return out.slice(0, 4);
  }, [things, selected, attention]);
}

interface FileHit { name: string; path: string; place?: string; size?: number; modified?: number }

function useFileHits(text: string) {
  const [hits, setHits] = useState<FileHit[]>([]);
  useEffect(() => {
    const q = text.trim();
    if (q.length < 3 || /\s/.test(q)) { setHits([]); return; }
    const t = setTimeout(() => {
      act<FileHit[]>('file.search', { query: q, limit: 6 }).then((r) => setHits(Array.isArray(r) ? r.slice(0, 6) : [])).catch(() => setHits([]));
    }, 220);
    return () => clearTimeout(t);
  }, [text]);
  return hits;
}

function Form({ onSent, answering, onStop, onBadge, fresh }: { onSent: () => void; answering: boolean; onStop: () => void; onBadge?: () => void; fresh?: boolean }) {
  const text = useTalk((s) => s.drafts.core ?? '');
  const [sel, setSel] = useState(-1);
  const hits = useFileHits(text);
  const input = useRef<HTMLTextAreaElement>(null);
  const things = useAtlas((s) => s.things);
  const { setup, setModel, setThink } = useCoreSetup();
  useEffect(() => setSel(-1), [text]);
  const showFile = (h: FileHit) => {
    useHandoff.getState().showFile(h.path);
    openPanel('files');
    useTalk.getState().setDraft('core', '');
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.key === '/' && !el.closest('input, textarea, select, [contenteditable]')) { e.preventDefault(); input.current?.focus(); }
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, []);
  const badge = <><CoreMark />Atlas{fresh && <span className="dot teal" aria-label="new answer" />}</>;
  return (
    <>
      {hits.length > 0 && (
        <div className="sres" role="listbox" aria-label="File matches">
          <div className="sh"><span className="cap">Files</span><span className="r">↵ opens · Esc closes</span></div>
          {hits.map((h, i) => (
            <button key={h.path} className={cx('sr', i === sel && 'sel')} onClick={() => showFile(h)} role="option" aria-selected={i === sel}>
              <FileIcon kind={fileKind(h.name)} />
              <span className="nm">{h.name}</span>
              <span className="pt">{(h.place && things[h.place]?.name) || ''} {h.path}</span>
              <span className="md2">{h.modified ? fmtAgo(h.modified) : ''}</span>
            </button>
          ))}
        </div>
      )}
      <Composer
        className="inrow" draft="core" field={input} label="Talk to Atlas" placeholder={onBadge ? 'Talk to Atlas, or name a file' : 'Talk to Atlas'}
        lead={onBadge ? <button type="button" className="corebadge" onClick={onBadge} title={fresh ? 'Atlas has answered. Show the conversation' : 'Show or hide the conversation with Atlas'}>{badge}</button> : <span className="corebadge">{badge}</span>}
        picker={setup ? { label: "Atlas's model", providers: ['local', 'claude'], loadedOnly: ['local'], value: setup.model, onPick: setModel, think: { on: setup.think, set: setThink } } : undefined}
        onSend={(t, attachments) => { onSent(); jumpToEnd('core'); return sent(call('core.say', { text: t, ...tileView(), ...(attachments.length ? { attachments } : {}) })); }}
        onStop={answering ? onStop : undefined} stopLabel="Stop Atlas"
        onKey={(e) => {
          if (e.key === 'ArrowDown' && hits.length) { e.preventDefault(); setSel((n) => Math.min(hits.length - 1, n + 1)); return true; }
          if (e.key === 'ArrowUp' && hits.length) { e.preventDefault(); setSel((n) => Math.max(-1, n - 1)); return true; }
          if (e.key === 'Enter' && !e.shiftKey && hits[sel]) { e.preventDefault(); showFile(hits[sel]); return true; }
          if (e.key === 'Escape' && text && !text.includes('\n') && hits.length) { e.stopPropagation(); useTalk.getState().setDraft('core', ''); return true; }
          return false;
        }}
      />
    </>
  );
}

/** state shared by the phone's input row and its thread tab */
let sharedSentAt: number | null = null;
const sentListeners = new Set<() => void>();
const markSent = (v: number | null) => { sharedSentAt = v; for (const fn of sentListeners) fn(); };
function useSentAt() {
  const [sentAt, setSentAt] = useState<number | null>(sharedSentAt);
  useEffect(() => {
    const on = () => setSentAt(sharedSentAt);
    sentListeners.add(on);
    return () => { sentListeners.delete(on); };
  }, []);
  return [sentAt, markSent] as const;
}

/** The owner's message reached the server, which has said by then whether Atlas is busy; or it failed. */
function sent<T>(p: Promise<T>): Promise<T> {
  return p.then((r) => { if (useAtlas.getState().coreState) markSent(null); return r; }, (e) => { markSent(null); throw e; });
}

function useCore() {
  useHistory();
  const [sentAt, setSentAt] = useSentAt();
  const answering = useAnswering(sentAt);
  const core = useAtlas((s) => s.core);
  const state = useAtlas((s) => s.coreState);
  const last = lastSaid(core);
  const waitingDots = state
    ? answering && !writing(core) && (!!sentAt || state.queued > 0 || last?.role !== 'core' || !!last.report)
    : answering && !!sentAt && (!last || last.role === 'owner' || last.role === 'action' || last.ts < sentAt);
  useEffect(() => {
    if (sentAt && !answering) setSentAt(null);
  }, [answering]); // eslint-disable-line react-hooks/exhaustive-deps
  const stop = () => {
    setSentAt(null);
    fire('core.stop');
  };
  return { sentAt, setSentAt, answering, waitingDots, stop };
}

export function CoreThinkToggle() {
  const { setup, setThink } = useCoreSetup();
  if (!setup) return null;
  const { think } = setup;
  return <ReasoningToggle on={think} onChange={setThink} title={think ? 'Atlas reasons before it answers (slower). Click to turn off.' : 'Atlas answers right away. Click to let it reason first.'} />;
}

export function ClearCore() {
  const empty = useAtlas((s) => !s.core.length);
  const [ask, setAsk] = useState(false);
  const clear = () => {
    setAsk(false);
    act('core.reset').then(() => useAtlas.setState({ core: [] })).catch((e) => useAtlas.getState().toast(message(e), 'bad'));
  };
  if (empty) return null;
  if (ask) return <span className="clearask" role="alertdialog" aria-label="Delete the conversation with Atlas?">Delete all?<Btn kind="ghost" sm onClick={() => setAsk(false)}>Cancel</Btn><Btn kind="warn" sm onClick={clear}>Delete</Btn></span>;
  return <button className="ib" onClick={() => setAsk(true)} aria-label="Delete conversation" title="Delete this conversation and start a new one"><Icon size={15} d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" /></button>;
}

/**
 * The conversation lies over the map and fades out towards the top. Scrolling up shows all of it (`reading`), until the
 * reader is back at the end and has moved away with the mouse.
 */
function useReading() {
  const [reading, setReading] = useState(false);
  const inside = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  const atEnd = () => {
    const el = box.current?.querySelector('.msgs');
    return !el || el.scrollHeight - el.scrollTop - el.clientHeight <= 48;
  };
  return {
    reading,
    on: {
      ref: box,
      onPointerEnter: () => { inside.current = true; },
      onPointerLeave: (e: React.PointerEvent) => { inside.current = false; if (e.pointerType !== 'touch' && atEnd()) setReading(false); },
      onWheel: (e: React.WheelEvent) => { if (e.deltaY < 0) setReading(true); },
      onTouchMove: () => setReading(true),
      onScrollCapture: (e: React.UIEvent) => {
        if (!(e.target as HTMLElement).classList.contains('msgs')) return; // a code block inside
        if (!atEnd()) setReading(true);
        else if (!inside.current) setReading(false);
      },
    },
  };
}

function Dock() {
  const c = useCore();
  const chips = useChips();
  // over the map: shown whenever there is something to show, until the owner folds it (a reload shows it again)
  const [overMap, setOverMap] = useState<boolean | null>(null);
  const [overPanel, setOverPanel] = useState(false);
  const { reading, on } = useReading();
  const [fresh, setFresh] = useState(false);
  const count = useAtlas((s) => s.core.length);
  // the workspace covers the map: the thread then opens only when asked for, and not at all where Atlas is shown there already
  // the artifact tile lies over everything, the workspace included
  const tile = useTile((s) => !!s.current);
  const workspace = useAtlas((s) => s.panel === 'chats') && !tile;
  const covered = useAtlas((s) => !!byId(s.panel)?.wide);
  const wide = (useTalk((s) => s.wide) && covered) || tile;
  const shown = useTalk((s) => s.open?.kind === 'core' || (s.wide && !s.open)) && workspace;
  const open = wide ? overPanel : overMap ?? (count > 0 || c.answering);
  const setOpen = wide ? setOverPanel : setOverMap;
  const thread = open && !shown;
  useEffect(() => { if (wide) setOverPanel(false); }, [wide]);
  // what Atlas has put into the tile is to be seen: its answer folds away after a moment, unless the owner is at it
  const put = useTile((s) => s.byAtlas);
  const putSeen = useRef(put);
  const room = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!tile || c.answering || put === putSeen.current) return;
    const t = setTimeout(() => { putSeen.current = put; if (!room.current?.querySelector('.thread:hover, .thread.reading') && !useTalk.getState().drafts.core) setOverPanel(false); }, 5000);
    return () => clearTimeout(t);
  }, [tile, put, c.answering]);
  useEffect(() => { if (thread || shown) setFresh(false); }, [thread, shown, count]);
  const reveal = () => { if (shown) useTalk.getState().show({ kind: 'core' }); else setOpen(true); };
  const prev = useRef(count);
  const mounted = useRef(Date.now());
  useEffect(() => {
    const last = useAtlas.getState().core[count - 1];
    // a notice (what came up for the owner, a model switch) does not open the thread: the toast tells already
    const live = count === prev.current + 1 && last && last.role !== 'owner' && !last.notice && last.ts >= mounted.current - 5000;
    if (live && wide) setFresh(true);
    else if (live) setOpen(true);
    prev.current = count;
  }, [count]); // eslint-disable-line react-hooks/exhaustive-deps
  const say = (text: string) => {
    reveal();
    c.setSentAt(Date.now());
    sent(call('core.say', { text, ...tileView() })).catch(() => {});
  };
  // another conversation fills the workspace and has its own text field: a second one invites writing into the wrong one
  if (wide && workspace && !shown) return null;
  return (
    <section ref={room} className={cx('coredock', thread && 'open')} aria-label="Atlas conversation">
      {/* what the map leaves free: the text field and one row, however much of the conversation shows */}
      <div className="coreroom" data-inset="bottom" aria-hidden="true" />
      <DropZone draft="core" className="coredrop">
      {thread && (
        <div className={cx('thread', reading && 'reading')} {...on}>
          <Thread waitingDots={c.waitingDots} />
        </div>
      )}
      {!thread && !workspace && !wide && (
        <div className="chips">
          {count > 0 && <button onClick={() => setOpen(true)}>show conversation</button>}
          {chips.slice(0, count > 0 ? 3 : 4).map((t) => <button key={t} onClick={() => say(t)}>{t}</button>)}
        </div>
      )}
      <div className="corefield">
        <ApprovalPop />
        {thread && (
          <div className="corebar">
            <NapLine />
            <div className="th">
              <span className="r">
                <NapButton />
                <CoreThinkToggle />
                <button onClick={() => { if (wide) setOpen(false); openConversation({ kind: 'core' }); }} aria-label="Open in History" title="Open in History"><Icon d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" size={13} /></button>
                <button onClick={() => setOpen(false)} aria-label="Collapse conversation" title="Collapse"><Chevron /></button>
                <ClearCore />
              </span>
            </div>
          </div>
        )}
        <Form onSent={() => { reveal(); c.setSentAt(Date.now()); }} answering={c.answering} onStop={c.stop} fresh={fresh} onBadge={() => (shown ? reveal() : setOpen(!thread))} />
      </div>
      </DropZone>
    </section>
  );
}

function PhoneInput() {
  const c = useCore();
  const inChats = useAtlas((s) => s.panel === 'chats');
  return <><ApprovalPop /><Form onSent={() => { c.setSentAt(Date.now()); if (inChats) openConversation({ kind: 'core' }); else openPanel('core'); }} answering={c.answering} onStop={c.stop} /></>;
}

/** Atlas's conversation without its text field: that one stays at the bottom of the screen, whatever is open. */
export function CoreThread({ head = true }: { head?: boolean }) {
  const c = useCore();
  const chips = useChips();
  const count = useAtlas((s) => s.core.length);
  return (
    <div className="corethread-tab">
      {head && <SheetActions else={(c) => <div className="corehead">{c}</div>}><NapButton /><CoreThinkToggle /><ClearCore /></SheetActions>}
      <NapLine />
      <Thread waitingDots={c.waitingDots} />
      {!count && (
        <div className="acts" style={{ padding: '0 12px 12px' }}>
          {chips.map((t) => <button key={t} className="btn ghost sm" onClick={() => { c.setSentAt(Date.now()); void sent(fire('core.say', { text: t })); }}>{t}</button>)}
        </div>
      )}
    </div>
  );
}

function Atlas() {
  const slot = useSlot();
  if (slot === 'sheet-input') return <PhoneInput />;
  if (slot === 'sheet' || slot === 'side') return <CoreThread />;
  return <Dock />;
}

export default definePanel({
  id: 'core',
  title: 'Atlas',
  slot: 'overlay',
  order: 5,
  icon: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
  component: Atlas,
});
