// Core: the standing conversation and the command input that is always at hand. Owner messages, Core's streamed
// answers (Markdown), and the actions Core took as compact rows. Enter sends; Stop while Core answers.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CoreMessage, Json } from '@atlas/protocol';
import { definePanel } from '../../panels.ts';
import { act, useAtlas } from '../../state.ts';
import { useHandoff } from '../../ui/bus.ts';
import { call, Chevron, CloseIcon, CoreMark, cx, FileIcon, fileKind, fire, fmtAgo, go, Md, message, openPanel, useSlot } from '../../ui/index.tsx';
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

/** Core is writing: a message of Core's not done yet, or the owner's last message still unanswered. */
function useAnswering(sentAt: number | null) {
  const core = useAtlas((s) => s.core);
  const last = core[core.length - 1];
  if (core.some((m) => m.role === 'core' && !m.done)) return true;
  if (sentAt && Date.now() - sentAt < 90_000 && (!last || last.role === 'owner' || last.ts < sentAt || (last.role === 'action'))) return true;
  return false;
}

const summarise = (p: Json | undefined) => {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return '';
  return Object.values(p).filter((v) => typeof v === 'string' || typeof v === 'number').map(String).join(' · ').slice(0, 80);
};

function ActionRow({ m }: { m: CoreMessage }) {
  const things = useAtlas((s) => s.things);
  const p = m.action?.params as Record<string, Json> | undefined;
  const target = p && typeof p === 'object' ? (['app', 'thing', 'project', 'session'].map((k) => p[k]).find((v) => typeof v === 'string') as string | undefined) : undefined;
  const id = target && (things[target] ? target : things[`app:${target}`] ? `app:${target}` : things[`project:${target}`] ? `project:${target}` : things[`agent:${target}`] ? `agent:${target}` : undefined);
  const failed = m.action?.ok === false;
  return (
    <div className="msg act" title={m.text}>
      <span className={cx('ic', failed && 'bad')}>{m.action?.ok === undefined ? '…' : failed ? '✕' : '✓'}</span>
      <span className="tx"><b>{m.action?.name ?? 'action'}</b>{(m.action?.name && m.text.startsWith(m.action.name) ? m.text.slice(m.action.name.length).replace(/^\s*·\s*/, '').trim() : m.text) || summarise(m.action?.params)}</span>
      {id && <button onClick={() => go(id)}>show</button>}
    </div>
  );
}

function Message({ m }: { m: CoreMessage }) {
  if (m.role === 'owner') return <div className="msg me" title={new Date(m.ts).toLocaleString()}>{m.text}</div>;
  if (m.role === 'action') return <ActionRow m={m} />;
  if (m.notice) return <div className="msg note" role="status">{m.text}</div>;
  return (
    <div className="msg core">
      <span className="av"><svg width="10" height="10" aria-hidden="true"><circle cx="5" cy="5" r="2" fill="currentColor" /></svg></span>
      <div className="body">
        {m.text ? <Md text={m.text} /> : <div className="typing" aria-label="Core is writing"><span /><span /><span /></div>}
        {m.via === 'claude' && m.text && <span className="via" title="The local model was not available, so Claude answered">via Claude</span>}
      </div>
    </div>
  );
}

function Thread({ answering, waitingDots }: { answering: boolean; waitingDots: boolean }) {
  const core = useAtlas((s) => s.core);
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useLayoutEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [core, answering]);
  return (
    <div className="msgs" ref={box} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }} aria-live="polite">
      {!core.length && <div className="empty">Ask Core to start an app, dispatch an agent, or find out what needs you. It acts through the same buttons you have, and the map shows what it did.</div>}
      {core.map((m) => <Message key={m.id} m={m} />)}
      {waitingDots && (
        <div className="msg core"><span className="av"><svg width="10" height="10"><circle cx="5" cy="5" r="2" fill="currentColor" /></svg></span><div className="typing"><span /><span /><span /></div></div>
      )}
    </div>
  );
}

function useChips() {
  const things = useAtlas((s) => s.things);
  const selected = useAtlas((s) => s.selected);
  const attention = useAtlas((s) => s.attention.length);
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

function Form({ onSent, answering, onStop, autoFocus }: { onSent: () => void; answering: boolean; onStop: () => void; autoFocus?: boolean }) {
  const [text, setText] = useState('');
  const [sel, setSel] = useState(-1);
  const hits = useFileHits(text);
  const input = useRef<HTMLInputElement>(null);
  const things = useAtlas((s) => s.things);
  const showFile = (h: FileHit) => {
    useHandoff.getState().showFile(h.path);
    openPanel('files');
    setText('');
  };
  const send = async () => {
    const t = text.trim();
    if (!t) return;
    if (sel >= 0 && hits[sel]) return showFile(hits[sel]);
    setText('');
    onSent();
    try {
      await call('core.say', { text: t });
    } catch {
      setText(t);
    }
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.key === '/' && !el.closest('input, textarea, select, [contenteditable]')) { e.preventDefault(); input.current?.focus(); }
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, []);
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
      <form className="coreform" autoComplete="off" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <span className="corebadge"><CoreMark />Core</span>
        <input
          ref={input}
          aria-label="Talk to Core"
          placeholder={'Talk to Core, or type a file name: “motion”'}
          value={text}
          autoFocus={autoFocus}
          enterKeyHint="send"
          onChange={(e) => { setText(e.target.value); setSel(-1); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && hits.length) { e.preventDefault(); setSel((s) => Math.min(hits.length - 1, s + 1)); }
            if (e.key === 'ArrowUp' && hits.length) { e.preventDefault(); setSel((s) => Math.max(-1, s - 1)); }
            if (e.key === 'Escape') { if (text) setText(''); else (e.target as HTMLInputElement).blur(); e.stopPropagation(); }
          }}
        />
        {answering ? (
          <button type="button" className="ib stop" onClick={onStop} aria-label="Stop Core"><svg width="12" height="12" viewBox="0 0 12 12"><rect x="2.5" y="2.5" width="7" height="7" rx="1.5" fill="currentColor" /></svg></button>
        ) : (
          <button className="ib go" type="submit" aria-label="Send to Core" disabled={!text.trim()}><svg width="14" height="14" viewBox="0 0 14 14"><path d="M2 7h9M7.5 3.5 11 7l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg></button>
        )}
      </form>
    </>
  );
}

/** state shared by the phone's input row and its thread tab */
let sharedSentAt: number | null = null;
const sentListeners = new Set<() => void>();
function useSentAt() {
  const [sentAt, setSentAt] = useState<number | null>(sharedSentAt);
  useEffect(() => {
    const on = () => setSentAt(sharedSentAt);
    sentListeners.add(on);
    return () => { sentListeners.delete(on); };
  }, []);
  const mark = (v: number | null) => { sharedSentAt = v; for (const fn of sentListeners) fn(); };
  return [sentAt, mark] as const;
}

function useCore() {
  useHistory();
  const [sentAt, setSentAt] = useSentAt();
  const answering = useAnswering(sentAt);
  const core = useAtlas((s) => s.core);
  const last = core[core.length - 1];
  const waitingDots = answering && !!sentAt && (!last || last.role === 'owner' || last.role === 'action' || last.ts < sentAt);
  useEffect(() => {
    if (sentAt && !answering) setSentAt(null);
  }, [answering]); // eslint-disable-line react-hooks/exhaustive-deps
  const stop = () => {
    setSentAt(null);
    fire('core.stop');
  };
  return { sentAt, setSentAt, answering, waitingDots, stop };
}

function Dock() {
  const c = useCore();
  const chips = useChips();
  const [open, setOpen] = useState(false);
  const count = useAtlas((s) => s.core.length);
  const prev = useRef(count);
  const mounted = useRef(Date.now());
  useEffect(() => {
    const last = useAtlas.getState().core[count - 1];
    const live = count === prev.current + 1 && last && last.role !== 'owner' && last.ts >= mounted.current - 5000;
    if (live) setOpen(true);
    prev.current = count;
  }, [count]);
  const say = (text: string) => {
    setOpen(true);
    c.setSentAt(Date.now());
    call('core.say', { text }).catch(() => c.setSentAt(null));
  };
  const clear = () => {
    act('core.reset').then(() => useAtlas.setState({ core: [] })).catch((e) => useAtlas.getState().toast(message(e), 'bad'));
  };
  return (
    <section className={cx('coredock', open && 'open')} aria-label="Core conversation" data-inset="bottom">
      {open && (
        <div className="thread">
          <div className="th">
            <span className="corebadge"><CoreMark />Core</span>
            <span className="mu" style={{ fontSize: 12 }}>talks to the map: apps, projects, agents</span>
            <span className="r">
              <button onClick={() => setOpen(false)} aria-label="Collapse conversation" title="Collapse"><Chevron /></button>
              <button onClick={clear} aria-label="Clear conversation" title="Clear the conversation"><CloseIcon /></button>
            </span>
          </div>
          <Thread answering={c.answering} waitingDots={c.waitingDots} />
        </div>
      )}
      {!open && (
        <div className="chips">
          {count > 0 && <button onClick={() => setOpen(true)}>show conversation</button>}
          {chips.slice(0, count > 0 ? 3 : 4).map((t) => <button key={t} onClick={() => say(t)}>{t}</button>)}
        </div>
      )}
      <Form onSent={() => { setOpen(true); c.setSentAt(Date.now()); }} answering={c.answering} onStop={c.stop} />
    </section>
  );
}

function PhoneInput() {
  const c = useCore();
  return <Form onSent={() => { c.setSentAt(Date.now()); openPanel('core'); }} answering={c.answering} onStop={c.stop} />;
}

function PhoneThread() {
  const c = useCore();
  const chips = useChips();
  const count = useAtlas((s) => s.core.length);
  return (
    <div className="corethread-tab">
      <Thread answering={c.answering} waitingDots={c.waitingDots} />
      {!count && (
        <div className="acts" style={{ padding: '0 12px 12px' }}>
          {chips.map((t) => <button key={t} className="btn ghost sm" onClick={() => { c.setSentAt(Date.now()); fire('core.say', { text: t }); }}>{t}</button>)}
        </div>
      )}
    </div>
  );
}

function Core() {
  const slot = useSlot();
  if (slot === 'sheet-input') return <PhoneInput />;
  if (slot === 'sheet' || slot === 'side') return <PhoneThread />;
  return <Dock />;
}

export default definePanel({
  id: 'core',
  title: 'Core',
  slot: 'overlay',
  order: 5,
  icon: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
  component: Core,
});
