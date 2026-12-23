// One chat: messages with their versions, edit, retry and copy; and the empty chat a new conversation starts from.
import { useEffect, useMemo, useState } from 'react';
import type { Attachment, Chat, ChatEntry } from '@atlas/protocol';
import { act, mergeById, useAtlas } from '../../state.ts';
import { Btn, call, Chevron, Confirm, cx, Empty, fire, Icon, message } from '../../ui/index.tsx';
import { PROVIDER_NAMES, ProviderMark } from '../../ui/marks.tsx';
import { Answer, Composer, CopyAction, JumpToEnd, StartedBy, Typing, wasThinking, WebSteps } from '../../ui/messages.tsx';
import { modelLabel, modelOf, ModelPicker, useModels, webOff } from '../../ui/models.tsx';
import type { ModelChoice } from '../../ui/models.tsx';
import { useStickToEnd } from '../../ui/scroll.ts';
import { Attachments, setAttached } from '../../ui/attachments.tsx';
import { authorName, useTalk } from '../../ui/talk.ts';
import { branch, versions } from './branch.ts';
import { Head } from './panes.tsx';

const NONE: ChatEntry[] = [];

/** The entries of a chat: its history once per connection, then what streams in. */
function useEntries(id: string) {
  const online = useAtlas((s) => s.connection === 'online');
  const entries = useAtlas((s) => s.chatEntries[id]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!online) return;
    let off = false;
    act<ChatEntry[]>('chat.history', { chat: id }).then((h) => {
      const list = Array.isArray(h) ? h : [];
      useAtlas.setState((s) => ({ chatEntries: { ...s.chatEntries, [id]: mergeById(list, s.chatEntries[id] ?? NONE) } }));
      if (!off) { setLoaded(true); setError(null); }
    }).catch((e) => { if (!off) setError(message(e)); });
    return () => { off = true; };
  }, [id, online]);
  return { entries: entries ?? NONE, loaded, error };
}

const pickedModel = (c: ModelChoice) => ({ provider: c.provider, model: c.model ?? '' });

function Title({ chat }: { chat: Chat }) {
  const [text, setText] = useState<string | null>(null);
  const save = () => {
    const t = text?.trim();
    setText(null);
    if (t && t !== chat.title) fire('chat.update', { chat: chat.id, title: t });
  };
  if (text === null) return <button type="button" className="tedit" onClick={() => setText(chat.title)} title="Rename">{chat.title || 'New chat'}</button>;
  return (
    <input className="inp" value={text} autoFocus aria-label="Title" onChange={(e) => setText(e.target.value)} onBlur={save}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.stopPropagation(); setText(null); } }} />
  );
}

/** A standing instruction the model gets with every message; hidden behind a small control. */
function Instruction({ value, onSave, onClose }: { value: string; onSave: (text: string) => unknown; onClose: () => void }) {
  const [text, setText] = useState(value);
  return (
    <div className="box instr">
      <span className="cap">Standing instruction</span>
      <textarea className="inp" rows={3} value={text} autoFocus onChange={(e) => setText(e.target.value)} placeholder="What the model should keep in mind in this chat, for example: answer briefly, in German." />
      <div className="acts">
        <Btn sm kind="pri" onClick={async () => { await onSave(text.trim()); onClose(); }}>Save</Btn>
        <Btn sm kind="ghost" onClick={onClose}>Cancel</Btn>
      </div>
    </div>
  );
}

const InstructionButton = ({ set, open, onClick }: { set: boolean; open: boolean; onClick: () => void }) => (
  <button type="button" className={cx('mact', set && 'on')} onClick={onClick} aria-expanded={open} title={set ? 'Standing instruction (set)' : 'Add a standing instruction'} aria-label="Standing instruction"><Icon size={14} d="M5 4h14v16H5zM8.5 9h7M8.5 13h7" /></button>
);

function Versions({ all, entry }: { all: ChatEntry[]; entry: ChatEntry }) {
  const list = versions(all, entry);
  if (list.length < 2) return null;
  const i = list.findIndex((e) => e.id === entry.id);
  const go = (n: number) => fire('chat.select', { chat: entry.chat, entry: list[n].id });
  return (
    <span className="vers">
      <button type="button" className="mact" disabled={i === 0} onClick={() => go(i - 1)} aria-label="Earlier version"><Chevron dir="left" /></button>
      {i + 1} / {list.length}
      <button type="button" className="mact" disabled={i === list.length - 1} onClick={() => go(i + 1)} aria-label="Later version"><Chevron dir="right" /></button>
    </span>
  );
}

function Mine({ e, all, chat }: { e: ChatEntry; all: ChatEntry[]; chat: Chat }) {
  const [edit, setEdit] = useState(false);
  const draft = `edit:${e.id}`;
  const start = () => { useTalk.getState().setDraft(draft, e.text); setAttached(draft, e.attachments ?? []); setEdit(true); };
  const who = authorName(e.from);
  if (edit) {
    return (
      <div className="medit">
        <Composer draft={draft} autoFocus label="Edit message" placeholder="Write a message…"
          onSend={async (text, attachments) => { await call('chat.edit', { chat: e.chat, entry: e.id, text, attachments }); setEdit(false); }}
          picker={{ value: chat, onPick: (c) => fire('chat.update', { chat: chat.id, ...pickedModel(c) }) }}
          tools={<Btn sm kind="ghost" onClick={() => setEdit(false)}>Cancel</Btn>} />
        <div className="mu" style={{ fontSize: 11 }}>The earlier version and its answers are kept.</div>
      </div>
    );
  }
  return (
    <div className="turn">
      {who && <span className="who">{who}</span>}
      <Attachments list={e.attachments} />
      {e.text && <div className={cx('msg me', e.from === 'core' && 'bycore')} title={new Date(e.ts).toLocaleString()}>{e.text}</div>}
      <div className="macts">
        <Versions all={all} entry={e} />
        {e.text && <CopyAction text={e.text} />}
        {e.from !== 'core' && e.from !== 'system' && <button type="button" className="mact" onClick={start} title="Edit" aria-label="Edit"><Icon size={14} d="M4 20l1-4L16.5 4.5l3 3L8 19zM14 7l3 3" /></button>}
      </div>
    </div>
  );
}

function Theirs({ e, all, chat, last }: { e: ChatEntry; all: ChatEntry[]; chat: Chat; last: boolean }) {
  const { list } = useModels();
  const wrote: ModelChoice = { provider: e.provider ?? chat.provider, model: e.model ?? (e.provider ? undefined : chat.model) };
  const known = !!(e.provider || e.model); // older answers do not say which model wrote them
  const name = modelLabel(list, wrote);
  const thinking = wasThinking(e.id, e.done, chat.think && modelOf(list, wrote)?.think !== false);
  const foot = e.done && (
    <>
    {!!e.omitted && <div className="mlimit">{name} did not get the {e.omitted === 1 ? 'oldest message' : `${e.omitted} oldest messages`}: this chat is longer than it can read at once.</div>}
    {e.cut && (
      <div className="mlimit">
        The answer stopped at the length limit.
        {last && chat.state !== 'answering' && <Btn sm onClick={() => fire('chat.send', { chat: e.chat, text: 'Continue exactly where you stopped.' })}>Continue</Btn>}
      </div>
    )}
    <div className="macts">
      <Versions all={all} entry={e} />
      {known && e.role === 'assistant' && <span className="via">{name === PROVIDER_NAMES[wrote.provider] ? name : `${PROVIDER_NAMES[wrote.provider] ?? wrote.provider} · ${name}`}</span>}
      {e.text && <CopyAction text={e.text} />}
      <button type="button" className="mact" onClick={() => fire('chat.retry', { chat: e.chat, entry: e.id })} title="Retry" aria-label="Retry"><Icon size={14} d="M20 11a8 8 0 1 0-2 6M20 5v6h-6" /></button>
      <ModelPicker label="Retry with another model" value={wrote} onPick={(c) => fire('chat.retry', { chat: e.chat, entry: e.id, provider: c.provider, ...(c.model ? { model: c.model } : {}) })}><Chevron /></ModelPicker>
    </div>
    </>
  );
  if (e.role === 'error') return <div className="msg failed" role="alert"><WebSteps steps={e.web} /><div>{e.text || 'No answer came.'}</div>{foot}</div>;
  return <Answer name={name} avatar={<ProviderMark provider={wrote.provider} />} text={e.text} reasoning={e.reasoning} web={e.web} thinking={thinking} since={e.ts} attachments={e.attachments} done={e.done} foot={foot} />;
}

/** The project it stands under in the list: found by its name in what was written, and changed here. */
function Category({ chat }: { chat: Chat }) {
  const things = useAtlas((s) => s.things);
  const projects = useMemo(() => Object.values(things).filter((t) => t.kind === 'project').sort((a, b) => a.name.localeCompare(b.name)), [things]);
  return (
    <select className="ccat" value={(chat.project && things[chat.project] ? chat.project : '') ?? ''} onChange={(e) => fire('chat.update', { chat: chat.id, project: e.target.value })} aria-label="Project this chat stands under" title="The project this chat stands under in the list">
      <option value="">General</option>
      {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select>
  );
}

export function ChatView({ id }: { id: string }) {
  const chat = useAtlas((s) => s.chats[id]);
  const { entries, loaded, error } = useEntries(id);
  const [instruct, setInstruct] = useState(false);
  const [remove, setRemove] = useState(false);
  const shown = useMemo(() => branch(entries, chat?.leaf), [entries, chat?.leaf]);
  const { end, away, jump } = useStickToEnd(shown);
  if (!chat) return <><Head title="Chat" /><div className="convscroll"><div className="convcol"><Empty>Loading the chat…</Empty></div></div></>;
  const answering = chat.state === 'answering';
  const web = chat.web !== false; // chats from before the switch have it
  const last = shown[shown.length - 1];
  return (
    <>
      <Head
        mark={<ProviderMark provider={chat.provider} />} title={<Title key={id} chat={chat} />} meta={<>Chat{chat.startedBy && <> · <StartedBy by={chat.startedBy} /></>} · <Category chat={chat} /></>}
        actions={
          <>
            <button type="button" className={cx('ib', chat.pinned && 'on')} aria-pressed={!!chat.pinned} onClick={() => fire('chat.update', { chat: id, pinned: !chat.pinned })} aria-label="Pin" title={chat.pinned ? 'Unpin' : 'Pin to the top of the list'}><Icon size={15} d="M9 4h6l-1 6 3 3H7l3-3zM12 13v7" /></button>
            <button type="button" className="ib" onClick={() => setRemove(!remove)} aria-label="Delete chat" title="Delete chat"><Icon size={15} d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" /></button>
          </>
        }
      />
      <div className="convscroll">
        <div className="convcol">
          {remove && <Confirm text="Delete this chat with all its versions? This cannot be undone." label="Delete" onCancel={() => setRemove(false)} onGo={async () => { await call('chat.delete', { chat: id }, 'Chat deleted'); useTalk.getState().show(null); }} />}
          <div className="msgs" aria-live="polite">
            {!shown.length && (error ? <div className="empty bad">{error}</div> : loaded ? <Empty>Nothing written yet.</Empty> : <Empty>Loading the chat…</Empty>)}
            {shown.map((e) => (e.role === 'user' ? <Mine key={e.id} e={e} all={entries} chat={chat} /> : <Theirs key={e.id} e={e} all={entries} chat={chat} last={e === last} />))}
            {answering && last?.role === 'user' && <div className="msg core"><span className="av"><ProviderMark provider={chat.provider} /></span><Typing label="The model is working" since={chat.updatedAt} thinking={chat.think} /></div>}
            <div ref={end} />
          </div>
          <div className="runbar">
            {away && <JumpToEnd onClick={jump} writing={answering} />}
            {instruct && <Instruction value={chat.system ?? ''} onClose={() => setInstruct(false)} onSave={(system) => call('chat.update', { chat: id, system })} />}
            <Composer
              draft={`chat:${id}`} autoFocus={!matchMedia('(pointer: coarse)').matches && loaded && !shown.length} label="Message" placeholder={chat.startedBy === 'core' ? 'Join in, or take over…' : 'Write a message…'}
              onSend={(text, attachments) => { jump(); return call('chat.send', { chat: id, text, ...(attachments.length ? { attachments } : {}) }); }}
              onStop={answering ? () => fire('chat.stop', { chat: id }) : undefined}
              picker={{ value: chat, onPick: (c) => { remember({ ...c, think: chat.think, web }); fire('chat.update', { chat: id, ...pickedModel(c) }); }, think: { on: chat.think, set: (think) => fire('chat.update', { chat: id, think }) }, web: { on: web, set: (on) => fire('chat.update', { chat: id, web: on }) } }}
              tools={<InstructionButton set={!!chat.system} open={instruct} onClick={() => setInstruct(!instruct)} />}
            />
          </div>
        </div>
      </div>
    </>
  );
}

// ── a new chat ──

interface Start extends ModelChoice { think: boolean; web: boolean }
const LAST = 'atlas.chats.model';
function remember(s: Start) {
  try { localStorage.setItem(LAST, JSON.stringify({ provider: s.provider, model: s.model, think: s.think, web: s.web })); } catch { /* private mode */ }
}
function lastUsed(): Start | null {
  try {
    const s = JSON.parse(localStorage.getItem(LAST) ?? 'null') as Start | null;
    return s && typeof s.provider === 'string' ? { provider: s.provider, model: typeof s.model === 'string' ? s.model : undefined, think: !!s.think, web: s.web !== false } : null;
  } catch { return null; }
}

/** An empty field and the model used last. The chat exists from the first message on. */
export function NewChat() {
  const { list } = useModels();
  const [chosen, setChosen] = useState<Start | null>(lastUsed);
  const [system, setSystem] = useState('');
  const [instruct, setInstruct] = useState(false);
  const { end } = useStickToEnd(instruct); // the field stays in view while it grows, and above the keyboard
  const start: Start = chosen ?? { provider: list?.find((p) => p.ok)?.provider ?? 'local', think: true, web: true };
  const choose = (s: Start) => { setChosen(s); remember(s); };
  const off = list?.find((p) => p.provider === start.provider && !p.ok);
  const send = async (text: string, attachments: string[], files: Attachment[]) => {
    const chat = await call<Chat>('chat.create', { provider: start.provider, ...(start.model ? { model: start.model } : {}), think: start.think, web: start.web, ...(system ? { system } : {}) });
    remember(start);
    useAtlas.setState((s) => ({ chats: { ...s.chats, [chat.id]: s.chats[chat.id] ?? { ...chat, startedBy: chat.startedBy ?? 'owner' } } }));
    if (useTalk.getState().open?.kind === 'new-chat') useTalk.getState().show({ kind: 'chat', id: chat.id });
    // the chat is there now: if the message is refused it waits in that chat's field, not in a new one's
    await call('chat.send', { chat: chat.id, text, ...(attachments.length ? { attachments } : {}) }).catch(() => {
      useTalk.getState().setDraft(`chat:${chat.id}`, text);
      setAttached(`chat:${chat.id}`, files);
    });
  };
  return (
    <>
      <Head title="New chat" />
      <div className="convscroll">
        <div className="convcol newchat">
          <div className="hello">
            <div className="ttl">What do you want to talk about?</div>
            <div className="sub">You talk with the model directly. {start.web && !webOff(list, start) ? 'It can look things up on the web, nothing else.' : 'It cannot act.'} Atlas can look into this chat when it needs to.</div>
          </div>
          <div className="runbar">
            {off && <div className="viewonly">{PROVIDER_NAMES[off.provider] ?? off.provider}: {off.reason ?? 'not available right now'}. Pick another model below.</div>}
            {instruct && <Instruction value={system} onClose={() => setInstruct(false)} onSave={setSystem} />}
            <Composer draft="new-chat" autoFocus label="Message" placeholder="Write a message…" onSend={send}
              picker={{ value: start, onPick: (c) => choose({ ...c, think: start.think, web: start.web }), think: { on: start.think, set: (think) => choose({ ...start, think }) }, web: { on: start.web, set: (web) => choose({ ...start, web }) } }}
              tools={<InstructionButton set={!!system} open={instruct} onClick={() => setInstruct(!instruct)} />} />
          </div>
          <div ref={end} />
        </div>
      </div>
    </>
  );
}
