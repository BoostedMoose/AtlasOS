// Parts of a conversation shared by Atlas, chats and agent runs: reasoning, a model's answer, and the text field.
import './messages.css';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Attachment, Author, WebStep } from '@atlas/protocol';
import { AttachButton, Attachments, DraftFiles, filesReady, pasteFiles, takeFiles, useDraftFiles } from './attachments.tsx';
import { DictateButton, DictationLine } from './dictation.tsx';
import { ImageHint, ModelPicker } from './models.tsx';
import type { PickerProps } from './models.tsx';
import { touchOnly, usePrefs } from '../prefs.ts';
import { scrollParent } from './scroll.ts';
import { Chevron, copyText, cx, Icon, Md, useNow } from './index.tsx';
import { authorName, openConversation, useTalk } from './talk.ts';

const plain = (s: string) => s.replace(/[*_`#>]+/g, '').replace(/\s+/g, ' ').trim();

/** What a model thought. One line that keeps up while it thinks; unfolds to the whole text. */
export function Reasoning({ text, live = false }: { text: string; live?: boolean }) {
  const byDefault = usePrefs((p) => p.reasoningOpen);
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? byDefault;
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useLayoutEffect(() => {
    if (live && stick.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [text, open, live]);
  return (
    <div className={cx('reason', open && 'open', live && 'live')}>
      <button type="button" className="rh" onClick={() => setChosen(!open)} aria-expanded={open}>
        <Chevron dir={open ? 'down' : 'right'} />
        <span className="rn">Reasoning</span>
        {live && <span className="dot teal" />}
        {!open && <span className="rl">{live ? plain(text.slice(-200)).slice(-110) : plain(text.slice(0, 400))}</span>}
      </button>
      {open && (
        <div className="rb" ref={box} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}>
          <Md text={text} />
        </div>
      )}
    </div>
  );
}

const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } };

/** One search or page of an answer, in the look of Atlas's action rows. A search unfolds to what it found. */
function WebRow({ s }: { s: WebStep }) {
  const [open, setOpen] = useState(false);
  const hits = s.hits ?? [];
  const failed = s.ok === false;
  const what = s.kind === 'search' ? s.text && `“${s.text}”` : s.title || s.text;
  return (
    <div className="webstep">
      <div className="msg act" title={failed ? s.error : s.text}>
        <span className={cx('ic', failed && 'bad')}>{s.ok === undefined ? '…' : failed ? '✕' : '✓'}</span>
        <span className="tx">
          <b>{s.kind === 'search' ? 'Web search' : s.ok === undefined ? 'Reading' : 'Read'}</b>
          {s.kind === 'read' && s.ok ? <a href={s.text} target="_blank" rel="noopener noreferrer">{what}</a> : what}
          {s.kind === 'read' && s.title && <span className="mu"> {hostOf(s.text)}</span>}
        </span>
        {s.kind === 'search' && s.ok && (hits.length ? <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}>{hits.length} {hits.length === 1 ? 'hit' : 'hits'}</button> : <span className="mu">nothing found</span>)}
      </div>
      {failed && s.error && <div className="why">{s.error}</div>}
      {open && <ul className="hits">{hits.map((h) => <li key={h.url}><a href={h.url} target="_blank" rel="noopener noreferrer" title={h.url}>{h.title || h.url}</a> <span className="mu">{hostOf(h.url)}</span></li>)}</ul>}
    </div>
  );
}

/** What a model looked up on the web for its answer. */
export const WebSteps = ({ steps }: { steps?: WebStep[] }) => (steps?.length ? <div className="websteps">{steps.map((s, i) => <WebRow key={i} s={s} />)}</div> : null);

/** Nothing has arrived yet: dots, and after a moment for how long. Reasoning can come late or only as a whole. */
export function Typing({ label, since, thinking = false }: { label: string; since?: number; thinking?: boolean }) {
  const now = useNow(1000);
  const [mounted] = useState(() => Date.now());
  const s = Math.floor((now - Math.min(since ?? mounted, mounted)) / 1000);
  return (
    <div className="typing">
      <span className="dots" role="status" aria-label={label}><span /><span /><span /></span>
      {s >= 2 && <span className="since" aria-hidden="true">{thinking ? 'thinking' : 'working'}, {Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}</span>}
    </div>
  );
}

/** Answers seen while they were being written, and whether reasoning was on then. The switch may have moved since. */
const asked = new Map<string, boolean>();
export function wasThinking(id: string, done: boolean, on: boolean): boolean {
  if (!done && !asked.has(id)) asked.set(id, on);
  return asked.get(id) ?? false;
}

/** A model's message: reasoning first, then the answer; dots while there is neither yet. */
export function Answer({ name, avatar, text, reasoning, web, thinking = false, since, attachments, done, foot }: {
  name: string; avatar: ReactNode; text: string; attachments?: Attachment[]; reasoning?: string; web?: WebStep[]; done: boolean; foot?: ReactNode;
  /** reasoning was asked for: say so if none came */
  thinking?: boolean;
  /** when it was asked, for the time shown while nothing has arrived */
  since?: number;
}) {
  // between two steps the model works without a sign of it
  const waiting = web?.length ? web.at(-1)!.ok !== undefined : !reasoning;
  return (
    <div className="msg core">
      <span className="av">{avatar}</span>
      <div className="body">
        {reasoning ? <Reasoning text={reasoning} live={!done && !text} /> : thinking && done && text && <div className="noreason">The model gave no reasoning.</div>}
        <WebSteps steps={web} />
        {text ? <Md text={text} /> : !done && waiting ? <Typing label={`${name} is writing`} since={since} thinking={thinking} /> : null}
        <Attachments list={attachments} />
        {foot}
      </div>
    </div>
  );
}

/** "started by Atlas", with the way back to Atlas's conversation. Observed runs were started outside; older ones do not say. */
export function StartedBy({ by, outside }: { by?: Author; outside?: boolean }) {
  if (outside) return <>started outside AtlasOS</>;
  if (by === 'core') return <>started by <button type="button" className="ilnk" onClick={() => openConversation({ kind: 'core' })} title="Go to the conversation with Atlas">Atlas</button></>;
  const name = authorName(by);
  return name ? <>started by {by === 'owner' ? 'you' : name}</> : null;
}

/** On/off switch for reasoning in the head of a conversation. */
export function ReasoningToggle({ on, onChange, title }: { on: boolean; onChange: (on: boolean) => void; title?: string }) {
  return (
    <button type="button" className={cx('rtog', on && 'on')} role="switch" aria-checked={on} onClick={() => onChange(!on)} title={title ?? (on ? 'The model reasons before it answers. Click to turn off.' : 'The model answers right away. Click to let it reason first.')}>
      <i />Reasoning
    </button>
  );
}

/** The field sizes itself to its text (field-sizing); elsewhere it is measured on every change. */
const selfSizing = typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content');

/**
 * The text field under a conversation: grows with the text. With a keyboard Enter sends and Shift+Enter starts a new
 * line; on a touch screen Enter starts a new line and the button sends (preference "enterSends"). Ctrl/Cmd+Enter
 * always sends. What is typed is kept per `draft` key until it was sent, and comes back if sending failed. While the
 * model writes (`onStop` given) the button is Stop; with text in the field, Send stands beside it.
 */
export function Composer({ draft, placeholder, label, onSend, onStop, stopLabel = 'Stop', autoFocus, lead, picker, tools, onKey, field, className }: {
  draft: string; placeholder: string; label: string; onSend: (text: string, attachments: string[], files: Attachment[]) => Promise<unknown>; onStop?: () => unknown; stopLabel?: string; autoFocus?: boolean;
  /** before the text */
  lead?: ReactNode;
  /** who answers here */
  picker?: PickerProps;
  /** what else this conversation offers, in the row below the text */
  tools?: ReactNode;
  /** sees a key first; true: handled */
  onKey?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => boolean;
  field?: React.RefObject<HTMLTextAreaElement | null>;
  className?: string;
}) {
  const text = useTalk((s) => s.drafts[draft] ?? '');
  const setDraft = useTalk((s) => s.setDraft);
  const files = useDraftFiles(draft);
  const pictures = files.some((f) => f.image || f.file?.kind === 'image');
  const ready = (text.trim() !== '' || files.length > 0) && filesReady(files);
  const own = useRef<HTMLTextAreaElement>(null);
  const ref = field ?? own;
  const sends = usePrefs((p) => p.enterSends) ?? !touchOnly();
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || selfSizing) return;
    // measuring folds the field for a moment: the conversation around it must not jump with it
    const box = scrollParent(el), top = box?.scrollTop ?? 0;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
    if (box) box.scrollTop = top;
  }, [text, ref]);
  useEffect(() => {
    const el = autoFocus ? ref.current : null;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, [draft, autoFocus, ref]);
  const send = async () => {
    const t = text.trim();
    if (!ready) return;
    const taken = takeFiles(draft);
    setDraft(draft, '');
    try {
      await onSend(t, taken.ids, taken.list);
      taken.drop();
    } catch {
      taken.keep();
      if (!useTalk.getState().drafts[draft]) setDraft(draft, t);
    }
  };
  return (
    <form data-talk={draft} className={cx('composer', className, text.length > 30 && 'long')} autoComplete="off" onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <DraftFiles draft={draft} />
      <DictationLine draft={draft} />
      {picker && pictures && <ImageHint {...picker} />}
      <div className="cf">
        {lead}
        <textarea
          ref={ref} rows={1} value={text} placeholder={placeholder} aria-label={label} enterKeyHint={sends ? 'send' : 'enter'}
          onChange={(e) => setDraft(draft, e.target.value)}
          onPaste={(e) => pasteFiles(draft, e)}
          onKeyDown={(e) => {
            if (onKey?.(e)) return;
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && (e.ctrlKey || e.metaKey || (sends && !e.shiftKey))) { e.preventDefault(); void send(); }
            if (e.key === 'Escape') { e.stopPropagation(); e.currentTarget.blur(); }
          }}
        />
      </div>
      <div className="ct">
        <AttachButton draft={draft} />
        <DictateButton draft={draft} field={ref} />
        {picker && <ModelPicker {...picker} needsImages={pictures} />}
        {tools}
        <span className="r">
          {onStop && <button type="button" className="ib stop" onClick={() => void onStop()} aria-label={stopLabel} title={stopLabel}><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><rect x="2.5" y="2.5" width="7" height="7" rx="1.5" fill="currentColor" /></svg></button>}
          {(!onStop || text.trim() || files.length > 0) && <button className="ib go" type="submit" aria-label="Send" title={ready || !files.length ? 'Send' : files.some((f) => f.error) ? 'Remove the file that failed first' : 'Waiting for the upload'} disabled={!ready}><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 7h9M7.5 3.5 11 7l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg></button>}
        </span>
      </div>
    </form>
  );
}

/** The way back to the newest entry. It says "New messages" when the scrolling box marks some as unseen (scroll.ts). */
export const JumpToEnd = ({ onClick, writing }: { onClick: () => void; writing?: boolean }) => (
  <button type="button" className="jump" onClick={onClick}>{writing && <span className="dot teal" />}<span className="jl">Jump to latest</span><span className="jn">New messages</span><Chevron /></button>
);

/** Copies a message; says so for a moment. */
export function CopyAction({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="mact" title={label} aria-label={label} onClick={() => void copyText(text).then((ok) => { setDone(ok); setTimeout(() => setDone(false), 1500); })}>
      <Icon size={14} d={done ? 'M5 12.5l4.5 4.5L19 7' : 'M9 9h11v11H9zM5 15H4V4h11v1'} />
    </button>
  );
}
