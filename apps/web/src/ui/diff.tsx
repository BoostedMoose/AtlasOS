// The diff viewer: file by file, one column on the phone and side by side where there is room. Lines keep their length
// and scroll sideways, so every line is equally high and only the ones near the screen have to be drawn.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import type { FileDiff, Json } from '@atlas/protocol';
import { highlight } from '../artifact/highlight.ts';
import { columns, count, editOf, extOf, LARGE, linesOf, openAtFirst, sides, unified } from './diffrows.ts';
import type { Cell } from './diffrows.ts';
import { Btn, Chevron, cx, Kind } from './index.tsx';
import './diff.css';

const BLOCK = 60;
/** from this width on, two columns of code fit */
const TWO = 880;
const NARROW = 560;

type Side = 'both' | 'one' | 'old' | 'new';

const Line = memo(function Line({ c, side, ext }: { c: Cell; side: Side; ext: string }) {
  if (!c) return <div className="dv-l none" />;
  if ('head' in c) return <div className="dv-l head"><span>{c.head || ' '}</span></div>;
  const { row } = c;
  const sign = row.type === 'add' ? '+' : row.type === 'del' ? '−' : ' ';
  const nr = side === 'old' ? row.old : side === 'new' ? row.new : row.new ?? row.old;
  return (
    <div className={cx('dv-l', row.type)}>
      <span className="dv-g">{side === 'both' ? <><i>{row.type === 'add' ? '' : row.old}</i><i>{row.new}</i></> : <i>{nr}</i>}<b>{sign}</b></span>
      <code dangerouslySetInnerHTML={{ __html: highlight(row.text, ext) || ' ' }} />
      {row.cut && <span className="mu">… (longer)</span>}
      {row.noEol && <span className="mu" title="The file ends here without a line break"> ⌀</span>}
    </div>
  );
});

const Block = memo(function Block({ cells, side, ext, root }: { cells: Cell[]; side: Side; ext: string; root: RefObject<HTMLElement | null> }) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') { setNear(true); return; }
    const io = new IntersectionObserver((es) => setNear(es[es.length - 1].isIntersecting), { root: scroller(root.current), rootMargin: '900px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [root]);
  return <div ref={ref} style={{ height: `calc(${cells.length} * var(--dvh))` }}>{near && cells.map((c, i) => <Line key={i} c={c} side={side} ext={ext} />)}</div>;
});

/** what scrolls the view up and down; null: the page */
function scroller(el: HTMLElement | null): HTMLElement | null {
  for (let p = el?.parentElement; p; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowY)) return p;
  return null;
}

function Lines({ cells, side, ext, root }: { cells: Cell[]; side: Side; ext: string; root: RefObject<HTMLElement | null> }) {
  const parts = useMemo(() => Array.from({ length: Math.ceil(cells.length / BLOCK) }, (_, i) => cells.slice(i * BLOCK, (i + 1) * BLOCK)), [cells]);
  const wide = useMemo(() => columns(cells), [cells]);
  return (
    <div className={cx('dv-code', side)} tabIndex={-1}>
      <div className="dv-in" style={{ minWidth: `max(100%, calc(${wide + 2}ch + var(--dvg)))` }}>
        {parts.map((p, i) => <Block key={i} cells={p} side={side} ext={ext} root={root} />)}
      </div>
    </div>
  );
}

function Code({ f, two, narrow, root }: { f: FileDiff; two: boolean; narrow: boolean; root: RefObject<HTMLElement | null> }) {
  const ext = extOf(f.path);
  // nothing to compare in a new or a deleted file
  const split = two && f.added > 0 && f.deleted > 0;
  const cells = useMemo(() => (split ? sides(f.hunks) : unified(f.hunks)), [f, split]);
  const numbers = f.hunks.some((h) => h.lines.some((l) => l.old || l.new));
  const cls = cx('dv-body', split && 'two', !numbers && 'plain');
  if (split) { const [a, b] = cells as [Cell[], Cell[]]; return <div className={cls}><Lines cells={a} side="old" ext={ext} root={root} /><Lines cells={b} side="new" ext={ext} root={root} /></div>; }
  return <div className={cls}><Lines cells={cells as Cell[]} side={narrow || !f.added || !f.deleted ? 'one' : 'both'} ext={ext} root={root} /></div>;
}

export const Counts = ({ added, deleted }: { added: number; deleted: number }) => (
  <span className="dv-n">{added > 0 && <span className="ok">+{added}</span>}{deleted > 0 && <span className="bad">−{deleted}</span>}</span>
);

const STATE: Record<FileDiff['state'], [string, 'ok' | 'bad' | 'teal' | 'warn' | undefined]> = {
  added: ['new', 'ok'], deleted: ['deleted', 'bad'], renamed: ['renamed', 'teal'], copied: ['copied', 'teal'], conflict: ['conflict', 'warn'], modified: ['', undefined],
};

function File({ given, open, toggle, two, narrow, root, more, tools, note }: {
  given: FileDiff; open: boolean; toggle: (path: string) => void; two: boolean; narrow: boolean; root: RefObject<HTMLElement | null>;
  more?: (path: string) => Promise<FileDiff | undefined>; tools?: ReactNode; note?: ReactNode;
}) {
  const [full, setFull] = useState<FileDiff | null>(null);
  useEffect(() => setFull(null), [given]);
  const f = full ?? given;
  const [word, tone] = STATE[f.state];
  const cut = f.path.lastIndexOf('/') + 1, n = linesOf(f);
  return (
    <section className={cx('dv-f', open && 'open')} aria-label={f.path}>
      <div className="dv-h">
        <button type="button" onClick={() => toggle(f.path)} aria-expanded={open} title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}>
          <Chevron dir={open ? 'down' : 'right'} />
          <span className="dv-p"><b>{f.path.slice(cut)}</b>{cut > 0 && <small>{f.path.slice(0, cut - 1)}</small>}</span>
          {word && <Kind tone={tone}>{word}</Kind>}
          <Counts added={f.added} deleted={f.deleted} />
        </button>
        {tools}
      </div>
      {note}
      {open && (
        <>
          {f.oldPath && <div className="dv-m">Was {f.oldPath}</div>}
          {f.note && <div className="dv-m">{f.note}</div>}
          {f.binary ? <div className="dv-m">Not a text file, so there are no lines to show.</div> : n > 0 ? <Code f={f} two={two} narrow={narrow} root={root} /> : !f.note && !f.truncated && <div className="dv-m">No lines changed.</div>}
          {f.truncated && <div className="dv-m">{n ? 'Not all lines are shown.' : 'This file is large, so its lines were left out.'} {more && !full && <Btn sm kind="ghost" onClick={async () => { const got = await more(f.path); if (got) setFull(got); }}>Show more</Btn>}</div>}
        </>
      )}
      {!open && n > LARGE && <div className="dv-m">{count(Math.max(n, f.added + f.deleted), 'line')}, folded because it is long. <button type="button" className="lnk" onClick={() => toggle(f.path)}>Show</button></div>}
    </section>
  );
}

const SPLIT = 'atlas.diff.unified';

/**
 * `more`: gets one file with more of its lines. `tools`: buttons beside a file's name. `note`: a line under it that is
 * also seen while the file is closed.
 */
export function DiffView({ files, left = 0, more, tools, note }: {
  files: FileDiff[]; /** changed files that are not listed */ left?: number;
  more?: (path: string) => Promise<FileDiff | undefined>; tools?: (f: FileDiff) => ReactNode; note?: (f: FileDiff) => ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [apart, setApart] = useState(() => { try { return localStorage.getItem(SPLIT) !== '1'; } catch { return true; } });
  useLayoutEffect(() => {
    const el = root.current!;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const narrow = width < NARROW;
  /** what the reader opened or closed; the rest is as at first */
  const [turned, setTurned] = useState<Record<string, boolean>>({});
  const first = useMemo(() => (width ? openAtFirst(files, narrow) : new Set<string>()), [files, narrow, width > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const now = useRef(first);
  now.current = first;
  const toggle = useCallback((path: string) => setTurned((t) => ({ ...t, [path]: !(t[path] ?? now.current.has(path)) })), []);
  const isOpen = (f: FileDiff) => turned[f.path] ?? first.has(f.path);
  const anyOpen = files.some(isOpen);
  const added = files.reduce((n, f) => n + f.added, 0), deleted = files.reduce((n, f) => n + f.deleted, 0);
  const split = (to: boolean) => { setApart(to); try { if (to) localStorage.removeItem(SPLIT); else localStorage.setItem(SPLIT, '1'); } catch { /* private mode */ } };
  return (
    <div className="dv" ref={root}>
      {(files.length > 1 || width >= TWO) && (
        <div className="dv-top">
          <span>{count(files.length + left, 'file')}</span><Counts added={added} deleted={deleted} />
          <span className="r">
            {width >= TWO && <button type="button" className="lnk" onClick={() => split(!apart)}>{apart ? 'One column' : 'Side by side'}</button>}
            {files.length > 1 && <button type="button" className="lnk" onClick={() => setTurned(Object.fromEntries(files.map((f) => [f.path, !anyOpen])))}>{anyOpen ? 'Close all' : 'Open all'}</button>}
          </span>
        </div>
      )}
      {files.map((f) => <File key={f.path} given={f} open={isOpen(f)} toggle={toggle} two={apart && width >= TWO} narrow={narrow} root={root} more={more} tools={tools?.(f)} note={note?.(f)} />)}
      {left > 0 && <div className="dv-m">{count(left, 'more file')} changed; {left === 1 ? 'it is' : 'they are'} not listed here.</div>}
    </div>
  );
}

const STEP_LINES = 14;
/** text for people: memory, notes, briefings. Its lines are whole paragraphs, so they wrap; that many are drawn at once */
const PROSE = /^(md|mdx|markdown|txt)$/, PROSE_LINES = 600;

/** The change of one edit step in a run; undefined when its input does not hold the texts. */
export function EditDiff({ input }: { input: Json | undefined }) {
  const f = useMemo(() => editOf(input), [input]);
  const root = useRef<HTMLDivElement>(null);
  const [all, setAll] = useState(false);
  const cells = useMemo(() => (f ? unified(f.hunks) : []), [f]);
  if (!f || !cells.length) return null;
  const shown = all || cells.length <= STEP_LINES + 4 ? cells : cells.slice(0, STEP_LINES);
  const numbers = cells.some((c) => c && 'row' in c && (c.row.new || c.row.old));
  const ext = extOf(f.path), prose = PROSE.test(ext) && shown.length <= PROSE_LINES;
  return (
    <div className="dv edit" ref={root}>
      <div className={cx('dv-body', !numbers && 'plain')}>{prose ? <div className="dv-code one prose">{shown.map((c, i) => <Line key={i} c={c} side="one" ext={ext} />)}</div> : <Lines cells={shown} side="one" ext={ext} root={root} />}</div>
      <div className="dv-m"><Counts added={f.added} deleted={f.deleted} /> {f.note}{shown.length < cells.length && <button type="button" className="lnk" onClick={() => setAll(true)}>Show all {cells.length} lines</button>}</div>
    </div>
  );
}
