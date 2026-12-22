// A text file in the tile: read it, change it, save it. Three things can be in front of the text: a change Atlas proposes,
// the question what to do when somebody else changed the file, and (for Markdown) the page as it reads.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { applyEdits } from '@atlas/protocol';
import type { Proposal } from '@atlas/protocol';
import { act, useAtlas } from '../state.ts';
import { Btn, cx, extOf, message } from '../ui/index.tsx';
import { diffLines, folded } from './diff.ts';
import { highlight, knows } from './highlight.ts';
import { Page } from './Page.tsx';
import { answerProposal, keys, saveDraft, setDraft, useTile } from './store.ts';
import type { FileText } from './store.ts';

/** is the file still the one that was read? asked this often while it is in front of the owner */
const LOOK_MS = 3000;
/** colours are recomputed with every key */
const COLOUR_MAX = 150_000;
const PROSE = new Set(['md', 'markdown', 'txt', 'text', 'log']);
/** the extension, or the whole name of files that have none (Makefile) */
const langOf = (name: string) => extOf(name) || name.toLowerCase();
const isPage = (name: string) => /\.(md|markdown)$/i.test(name);

// ── the text field ──

function Editor({ text, ext, wrap, readOnly, line, label, onChange }: { text: string; ext: string; wrap: boolean; readOnly: boolean; line?: number; label: string; onChange: (t: string) => void }) {
  const area = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const coloured = knows(ext) && text.length <= COLOUR_MAX;
  const html = useMemo(() => (coloured ? highlight(text, ext) : null), [text, ext, coloured]);
  const count = useMemo(() => text.split('\n').length, [text]);
  const numbers = useMemo(() => Array.from({ length: count }, (_, i) => i + 1).join('\n'), [count]);
  const indent = useMemo(() => { const m = /^(\t| {2,8})\S/m.exec(text); return m ? m[1] : '  '; }, [text === '']); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    if (!line || !box.current) return;
    const h = parseFloat(getComputedStyle(box.current).lineHeight) || 18;
    box.current.scrollTop = Math.max(0, (line - 1) * h - box.current.clientHeight / 3);
  }, [line]);

  return (
    <div ref={box} className={cx('ed', wrap && 'wrap')}>
      {!wrap && <pre className="ed-ln" aria-hidden="true">{numbers}</pre>}
      <div className="ed-tx">
        {/* the text below the field gives it its size and its colours; the last line needs something in it to count */}
        {html !== null ? <pre aria-hidden="true" dangerouslySetInnerHTML={{ __html: html + '\n' }} /> : <pre aria-hidden="true">{text + '\n'}</pre>}
        <textarea ref={area} value={text} readOnly={readOnly} spellCheck={wrap} aria-label={label} autoCapitalize="off" autoComplete="off" autoCorrect="off" wrap={wrap ? 'soft' : 'off'}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Tab' || e.ctrlKey || e.altKey || e.shiftKey || readOnly) return;
            e.preventDefault();
            document.execCommand('insertText', false, indent); // keeps the browser's undo
          }} />
      </div>
    </div>
  );
}

// ── old and new ──

export function Diff({ old, now }: { old: string; now: string }) {
  const lines = useMemo(() => folded(diffLines(old, now)), [old, now]);
  return (
    <div className="df" role="table" aria-label="Old and new">
      {lines.map((l, i) => (l.kind === 'gap'
        ? <div key={i} className="df-gap">{l.text}</div>
        : (
          <div key={i} className={`df-l ${l.kind}`} role="row">
            <span className="n">{l.a ?? ''}</span><span className="n">{l.b ?? ''}</span><span className="s">{l.kind === 'old' ? '−' : l.kind === 'new' ? '+' : ''}</span><span className="t">{l.text || ' '}</span>
          </div>
        )))}
    </div>
  );
}

function ProposalView({ path, text, unsaved, proposal, readOnly, onTake }: { path: string; text: string; unsaved: boolean; proposal: Proposal; readOnly?: string; onTake: (t: string) => Promise<void> }) {
  const r = useMemo(() => applyEdits(text, proposal.edits), [text, proposal]);
  if ('problem' in r) {
    return (
      <div className="tl-ask">
        <div className="tl-say"><b>Atlas proposed a change that does not fit the text any more.</b><span>{unsaved ? 'You have changed the text since. ' : ''}{r.problem === 'The edits change nothing.' ? 'It may be in the file already.' : r.problem}</span></div>
        <Btn sm onClick={() => answerProposal(path, 'discarded')}>Close</Btn>
      </div>
    );
  }
  return (
    <>
      <div className="tl-ask">
        <div className="tl-say"><b>Atlas proposes this change.</b><span>{proposal.note ?? 'Nothing is saved until you accept.'}</span></div>
        <Btn sm kind="ghost" onClick={() => answerProposal(path, 'discarded')}>Discard</Btn>
        <Btn sm kind="pri" disabled={!!readOnly} title={readOnly} onClick={() => onTake(r.text)}>{unsaved ? 'Accept (save later)' : 'Accept and save'}</Btn>
      </div>
      <div className="tl-scroll"><Diff old={text} now={r.text} /></div>
    </>
  );
}

// ── the file ──

export interface TextTools { mode: 'read' | 'edit'; setMode?: (m: 'read' | 'edit') => void; unsaved: boolean; save?: () => Promise<void>; readOnly?: string; facts?: FileText }

export function TextFile({ path, name, line, proposal, tools, none }: { path: string; name: string; line?: number; proposal?: Proposal; /** buttons and state for the head of the tile */ tools: (t: TextTools) => void; /** what to show when it is no text */ none: (why: string, f: FileText) => React.ReactNode }) {
  const [file, setFile] = useState<FileText | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** the file as somebody else left it, while there are changes here that are not saved */
  const [theirs, setTheirs] = useState<FileText | null>(null);
  const [compare, setCompare] = useState(false);
  const draft = useTile((s) => s.drafts[path]);
  const page = isPage(name);
  const [mode, setMode] = useState<'read' | 'edit'>(page && !line ? 'read' : 'edit');
  const latest = useRef(file);
  latest.current = file;

  const look = useCallback(async (first = false) => {
    const have = latest.current;
    const r = await act<FileText>('file.read', { path, ...(have?.version ? { version: have.version } : {}) });
    setError(null);
    if (r.same) { setFile((f) => (f && f.readOnly !== r.readOnly && first ? { ...f, readOnly: r.readOnly } : f)); return; }
    const mine = useTile.getState().drafts[path];
    if (mine && r.version !== mine.version) { setTheirs(r); if (first) setFile(r); }
    else { setTheirs(null); setFile(r); }
  }, [path]);

  useEffect(() => {
    let off = false;
    const run = (first = false) => look(first).catch((e) => { if (!off && (first || !latest.current)) setError(message(e)); });
    void run(true);
    const t = setInterval(() => { if (document.visibilityState === 'visible') void run(); }, LOOK_MS);
    return () => { off = true; clearInterval(t); };
  }, [look]);

  const text = draft?.text ?? file?.text ?? '';
  const unsaved = !!draft;
  const locked = file?.readOnly;

  const change = (t: string) => {
    if (!file?.version) return;
    setDraft(path, { text: t, base: draft?.base ?? file.text ?? '', version: draft?.version ?? file.version });
  };
  const save = useCallback(async () => {
    if (!useTile.getState().drafts[path]) return;
    try {
      const ok = await saveDraft(path, (s) => flushSync(() => { setFile((f) => ({ ...f!, ...s })); setTheirs(null); }));
      if (!ok) await look();
    } catch (e) { useAtlas.getState().toast(message(e), 'bad'); }
  }, [path, look]);

  useEffect(() => { keys.save = () => void save(); return () => { keys.save = null; }; }, [save]);

  const facts = file ?? undefined;
  useEffect(() => {
    tools({ mode, setMode: page && !proposal ? setMode : undefined, unsaved, save: file?.version && !locked ? save : undefined, readOnly: locked, facts });
    useTile.setState({ readOnly: !!locked });
  }, [mode, page, proposal, unsaved, save, locked, facts, file?.version, tools]);

  if (error) return <div className="tl-none"><p className="bad">{error}</p></div>;
  if (!file) return <div className="tl-none"><p>Loading…</p></div>;
  if (file.reason) return <>{none(file.reason, file)}</>;

  if (theirs) {
    const mine = () => { setDraft(path, { text, base: theirs.text ?? '', version: theirs.version ?? '' }); setFile(theirs); setTheirs(null); setCompare(false); };
    const take = () => { setDraft(path, null); setFile(theirs); setTheirs(null); setCompare(false); };
    return (
      <>
        <div className="tl-ask warn" role="alert">
          <div className="tl-say"><b>This file was changed meanwhile, by an agent or another program.</b><span>Your changes are not saved. {compare ? 'Red is in the file now, green is your text.' : ''}</span></div>
          <Btn sm kind="ghost" onClick={() => setCompare(!compare)}>{compare ? 'Back to my text' : 'Compare'}</Btn>
          <Btn sm kind="ghost" onClick={take} title="Your changes are gone">Take the new file</Btn>
          <Btn sm onClick={mine} title="Your text replaces the file when you save">Keep my text</Btn>
        </div>
        {compare ? <div className="tl-scroll"><Diff old={theirs.text ?? ''} now={text} /></div> : <Editor text={text} ext={langOf(name)} wrap={PROSE.has(langOf(name))} readOnly={false} label={name} onChange={change} />}
      </>
    );
  }
  if (proposal) {
    return <ProposalView path={path} text={text} unsaved={unsaved} proposal={proposal} readOnly={locked} onTake={async (t) => {
      const alone = !unsaved;
      change(t);
      answerProposal(path, 'accepted');
      if (alone) await save();
    }} />;
  }
  if (page && mode === 'read') return <div className="tl-scroll"><Page path={path} text={text} /></div>;
  return <Editor text={text} ext={langOf(name)} wrap={PROSE.has(langOf(name))} readOnly={!!locked} line={line} label={name} onChange={change} />;
}
