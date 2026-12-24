// The command line: one field for commands and, while one runs, for what it asks. Below it the keys a phone keyboard does
// not have; they leave the focus in the field, so the keyboard stays up.
import { useLayoutEffect, useRef, useState } from 'react';
import type { TerminalInfo } from '@atlas/protocol';
import { act, useAtlas } from '../../state.ts';
import { Btn, cx, Icon, message } from '../../ui/index.tsx';
import { run, setDraft, useTerminals } from './store.ts';
import { complete, earlier, partsOf, wordAt } from './typing.ts';
import type { Entry } from './typing.ts';
import { fullPath } from './results.ts';

const SIGNS = ['|', '&', ';', '~', '/', '-', '"', '$', '>'];
const toast = (e: unknown) => useAtlas.getState().toast(message(e), 'bad');

export function CommandInput({ t, commands, ask, setAsk, onRun }: {
  t: TerminalInfo; commands: { command: string }[];
  /** a command that waits for "Run anyway" */
  ask: { command: string; why: string[] } | null; setAsk: (a: { command: string; why: string[] } | null) => void; onRun: () => void;
}) {
  const text = useTerminals((s) => s.drafts[t.id] ?? '');
  const field = useRef<HTMLTextAreaElement>(null);
  /** where the cursor goes after the next drawing */
  const caret = useRef<number | null>(null);
  const [back, setBack] = useState(-1); // how far one has gone back in the history
  const typed = useRef('');
  const [choices, setChoices] = useState<Entry[]>([]);
  const [history, setHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  const old = earlier(commands);
  const running = !!t.running;

  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = '0';
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
    if (caret.current !== null) { el.setSelectionRange(caret.current, caret.current); caret.current = null; }
  }, [text]);

  const put = (value: string, at = value.length) => { caret.current = at; setDraft(t.id, value); };
  const change = (value: string) => { setDraft(t.id, value); setBack(-1); setChoices([]); if (ask) setAsk(null); };

  async function send(value = text, confirm = false) {
    if (busy) return;
    if (!running && !value.trim()) return;
    setBusy(true);
    setChoices([]);
    setHistory(false);
    try {
      if (running) { await act('terminal.input', { id: t.id, text: value }); put(''); } else {
        const r = await run(t.id, value, confirm);
        if (r && 'confirm' in r) setAsk({ command: value, why: r.confirm });
        else if (r) { setAsk(null); put(''); setBack(-1); onRun(); }
      }
    } catch (e) { toast(e); } finally { setBusy(false); }
  }

  /** up is older */
  function walk(step: 1 | -1) {
    const next = back + step;
    if (next < -1 || next >= old.length) return;
    if (back === -1) typed.current = text;
    setBack(next);
    if (ask) setAsk(null);
    put(next === -1 ? typed.current : old[next]);
  }

  function insert(s: string) {
    const el = field.current, from = el?.selectionStart ?? text.length, to = el?.selectionEnd ?? text.length;
    const value = text.slice(0, from) + s + text.slice(to);
    change(value);
    put(value, from + s.length);
  }

  async function tab() {
    if (running) return insert('\t');
    const at = field.current?.selectionStart ?? text.length, { folder } = partsOf(wordAt(text, at).word);
    if (folder.startsWith('~') || folder.includes('$')) return;
    try {
      const r = await act<{ entries: Entry[] }>('fs.list', { path: folder ? fullPath(t.cwd, folder) : t.cwd, hidden: true });
      if (field.current?.value !== text) return; // typed on meanwhile
      const done = complete(text, at, r.entries, t.shell === 'powershell' || t.shell === 'gitbash');
      if (done.text !== text) put(done.text, done.caret);
      setChoices(done.choices.slice(0, 40));
    } catch { /* no such folder: nothing to finish */ }
  }

  const move = (d: -1 | 1) => { const el = field.current; if (el) { const at = Math.max(0, Math.min(text.length, (el.selectionStart ?? 0) + d)); el.setSelectionRange(at, at); } };
  const stop = () => act('terminal.interrupt', { id: t.id }).catch(toast);

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    const el = e.currentTarget, one = !text.includes('\n');
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } else if (e.key === 'Tab' && !e.shiftKey && text) { e.preventDefault(); void tab(); } else if (e.key === 'ArrowUp' && one) { e.preventDefault(); walk(1); } else if (e.key === 'ArrowDown' && one) { e.preventDefault(); walk(-1); } else if (e.key === 'c' && e.ctrlKey && el.selectionStart === el.selectionEnd && running) { e.preventDefault(); void stop(); } else if (e.key === 'd' && e.ctrlKey && running && !text) { e.preventDefault(); void end(); } else if (e.key === 'Escape' && (ask || history || choices.length)) { e.stopPropagation(); setAsk(null); setHistory(false); setChoices([]); }
  };
  const end = () => act('terminal.input', { id: t.id, eof: true }).catch(toast);

  const key = (name: string, label: string, fn: () => unknown, className?: string) => (
    // the press must not take the focus from the field, or the phone's keyboard goes down
    <button key={name} type="button" className={cx('tkey', className)} aria-label={label} onPointerDown={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()} onClick={() => void fn()}>{name}</button>
  );

  return (
    <div className="tfoot">
      {ask && (
        <div className="cfm task" role="alertdialog" aria-label="Run this command?">
          <code>{ask.command}</code>
          <ul>{ask.why.map((w) => <li key={w}>{w.replaceAll('`', '')}</li>)}</ul>
          <div className="acts"><Btn kind="ghost" onClick={() => { setAsk(null); field.current?.focus(); }}>Cancel</Btn><Btn kind="warn" onClick={() => send(ask.command, true)}>Run anyway</Btn></div>
        </div>
      )}
      {history && !running && (
        <div className="thist" role="listbox" aria-label="Earlier commands">
          {old.map((c) => <button key={c} type="button" role="option" aria-selected={false} onClick={() => { put(c); setHistory(false); setAsk(null); field.current?.focus(); }}>{c}</button>)}
          {!old.length && <span className="mu">No command was run here yet.</span>}
        </div>
      )}
      {choices.length > 0 && <div className="tchoice">{choices.map((c) => <button key={c.name} type="button" onPointerDown={(e) => e.preventDefault()} onClick={() => {
        const at = field.current?.selectionStart ?? text.length, done = complete(text, at, [c], false);
        const { start, word } = wordAt(text, at), whole = done.text === text ? text.slice(0, start) + partsOf(word).folder + c.name + text.slice(at) : done.text;
        put(whole, done.text === text ? whole.length : done.caret);
        setChoices([]);
      }}>{c.name}{c.dir ? '/' : ''}</button>)}</div>}
      <form className={cx('tin', running && 'run')} onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <span className="tsign" aria-hidden="true">{running ? '…' : t.shell === 'powershell' ? '>' : '$'}</span>
        <textarea ref={field} rows={1} value={text} aria-label={running ? 'Input for the running command' : 'Command'} placeholder={running ? 'Input for it' : 'Command'}
          autoCapitalize="none" autoCorrect="off" autoComplete="off" spellCheck={false} inputMode="text" enterKeyHint={running ? 'send' : 'go'}
          onKeyDown={onKey}
          onChange={(e) => {
            // keyboards that send no Enter key insert a line break instead
            const by = (e.nativeEvent as InputEvent).inputType;
            if ((by === 'insertLineBreak' || by === 'insertParagraph') && matchMedia('(pointer: coarse)').matches) void send(); else change(e.target.value);
          }} />
        {running
          ? <button type="button" className="tstop" onPointerDown={(e) => e.preventDefault()} onClick={() => void stop()}>Stop</button>
          : null}
        <button type="submit" className="ib go" disabled={busy || (!running && !text.trim())} aria-label={running ? 'Send' : 'Run'} onPointerDown={(e) => e.preventDefault()}><Icon d={running ? 'M12 19V5M6 11l6-6 6 6' : 'M8 5l11 7-11 7z'} /></button>
      </form>
      <div className="tkeys" role="group" aria-label="Keys">
        {key('Tab', running ? 'Tab' : 'Finish the name', tab)}
        {running ? [key('Ctrl+C', 'Ctrl+C: end the command', stop, 'hot'), key('Ctrl+D', 'Ctrl+D: end of the input', end)] : key('History', 'Earlier commands', () => setHistory(!history), history ? 'on' : undefined)}
        {key('↑', 'Older command', () => walk(1))}
        {key('↓', 'Newer command', () => walk(-1))}
        {key('←', 'Cursor left', () => move(-1))}
        {key('→', 'Cursor right', () => move(1))}
        {SIGNS.map((s) => key(s, s, () => insert(s)))}
      </div>
    </div>
  );
}
