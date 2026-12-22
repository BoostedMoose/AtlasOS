// The artifact tile: one thing large over the map and the right column. It opens from the map (one more step in on a
// file), from Files, from a sheet and from Atlas. Esc, Out, Ctrl + wheel and two fingers
// together lead back.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Artifact, Sheet } from '@atlas/protocol';
import { act, useAtlas } from '../state.ts';
import { SheetView } from '../sheets/SheetView.tsx';
import { Guard } from '../ui/Guard.tsx';
import { attr, baseName, Btn, call, Chevron, CloseIcon, cx, FileIcon, fileKind, fire, fmtSize, message, typeOf } from '../ui/index.tsx';
import { PanZoom } from './PanZoom.tsx';
import { closeArtifact, discardAndClose, keys, openArtifact, previousArtifact, saveDraft, updateArtifact, useTile } from './store.ts';
import type { FileText } from './store.ts';
import { TextFile } from './TextFile.tsx';
import type { TextTools } from './TextFile.tsx';
import './artifact.css';

const contentUrl = (path: string) => `/api/files/content?path=${encodeURIComponent(path)}`;

function Head({ icon, title, sub, children }: { icon?: React.ReactNode; title: string; sub?: React.ReactNode; children?: React.ReactNode }) {
  const back = useTile((s) => s.back.length);
  return (
    <header className="tl-head">
      {back > 0 && <button type="button" className="ib" onClick={previousArtifact} aria-label="Back to what was open before" title="Back to what was open before"><Chevron dir="left" /></button>}
      {icon}
      <div className="tl-name"><b title={title}>{title}</b>{sub && <small>{sub}</small>}</div>
      <div className="tl-tools">{children}</div>
      <button type="button" className="ib" onClick={closeArtifact} aria-label="Close" title="Close (Esc)"><CloseIcon /></button>
    </header>
  );
}

function None({ why, path, name }: { why: string; path: string; name: string }) {
  return (
    <div className="tl-none">
      <p>{why}</p>
      <div className="acts"><Btn onClick={() => fire('file.open', { path })}>Open in editor</Btn><Btn kind="ghost" onClick={() => fire('file.reveal', { path })}>Reveal in file manager</Btn></div>
      <small>{typeOf(name)}</small>
    </div>
  );
}

/** Word and OpenDocument: the text of it, to read */
function DocText({ path, name }: { path: string; name: string }) {
  const [got, setGot] = useState<{ text?: string; more?: boolean; reason?: string } | null>(null);
  useEffect(() => {
    let off = false;
    act<{ text?: string; more?: boolean; reason?: string }>('file.peek', { path, chars: 200_000 }).then((r) => { if (!off) setGot(r); }, (e) => { if (!off) setGot({ reason: message(e) }); });
    return () => { off = true; };
  }, [path]);
  if (!got) return <div className="tl-none"><p>Loading…</p></div>;
  if (got.text === undefined) return <None why={`This ${typeOf(name)} cannot be shown here (${got.reason ?? 'no text'}).`} path={path} name={name} />;
  return <div className="tl-scroll"><div className="tl-page plain"><p className="mu">Only the text; pictures and layout are left out.</p>{got.text}{got.more ? '\n…' : ''}</div></div>;
}

const DRAWN = /\.kicad_sch$/i;
/** a schematic is drawn anew when KiCad has saved it */
const LOOK_MS = 4000;

/** A KiCad schematic, drawn by KiCad itself. */
function Schematic({ path, name, onText }: { path: string; name: string; onText: () => void }) {
  const [got, setGot] = useState<{ src?: string; error?: string }>({});
  useEffect(() => {
    let off = false, tag: string | null = null, src = '', busy = false;
    const look = async () => {
      if (busy) return;
      busy = true;
      try {
        const r = await fetch(`/api/files/drawing?path=${encodeURIComponent(path)}`, { credentials: 'same-origin' });
        if (!r.ok) {
          const why = await r.json().then((j: { error?: string }) => j.error, () => undefined);
          if (!off) { tag = null; setGot({ error: why ?? `HTTP ${r.status}` }); }
          return;
        }
        const now = r.headers.get('etag');
        if (now && now === tag) { void r.body?.cancel(); return; }
        const next = URL.createObjectURL(await r.blob());
        if (off) { URL.revokeObjectURL(next); return; }
        if (src) URL.revokeObjectURL(src);
        src = next;
        tag = now;
        setGot({ src });
      } catch (e) { if (!off && !src) setGot({ error: message(e) }); } finally { busy = false; }
    };
    void look();
    const t = setInterval(() => { if (document.visibilityState === 'visible') void look(); }, LOOK_MS);
    return () => { off = true; clearInterval(t); if (src) URL.revokeObjectURL(src); };
  }, [path]);
  if (got.error) return <div className="tl-none"><p>{got.error}</p><div className="acts"><Btn onClick={onText}>Show the text of the file</Btn></div></div>;
  if (!got.src) return <div className="tl-none"><p>KiCad is drawing the schematic…</p></div>;
  return <PanZoom src={got.src} alt={name} paper />;
}

function FileTile({ a }: { a: Extract<Artifact, { kind: 'file' }> }) {
  const name = baseName(a.path);
  const kind = fileKind(name);
  const [t, setT] = useState<TextTools | null>(null);
  const [broken, setBroken] = useState(false);
  const [drawn, setDrawn] = useState(DRAWN.test(name));
  // a change Atlas proposes is shown in the text
  const drawing = drawn && !a.proposal;
  const url = contentUrl(a.path);
  const none = useCallback((why: string, _f: FileText) => <None why={why} path={a.path} name={name} />, [a.path, name]);
  const size = t?.facts?.size;
  return (
    <>
      <Head icon={<FileIcon kind={kind} />} title={name} sub={<><span className="p" title={a.path}>{a.path}</span>{size !== undefined && <span>{fmtSize(size)}</span>}{t?.readOnly && <span className="ro" title={t.readOnly}>read-only</span>}{t?.unsaved && <span className="un">not saved</span>}</>}>
        {DRAWN.test(name) && !a.proposal && (
          <div className="seg" role="radiogroup" aria-label="View">
            {[true, false].map((d) => <button key={String(d)} type="button" role="radio" aria-checked={drawn === d} className={cx(drawn === d && 'on')} onClick={() => { setDrawn(d); setT(null); }}>{d ? 'Schematic' : 'Text'}</button>)}
          </div>
        )}
        {t?.setMode && (
          <div className="seg" role="radiogroup" aria-label="View">
            {(['read', 'edit'] as const).map((m) => <button key={m} type="button" role="radio" aria-checked={t.mode === m} className={cx(t.mode === m && 'on')} onClick={() => t.setMode!(m)}>{m === 'read' ? 'Read' : t.readOnly ? 'Source' : 'Edit'}</button>)}
          </div>
        )}
        {t?.save && <Btn sm kind={t.unsaved ? 'pri' : 'ghost'} disabled={!t.unsaved} onClick={t.save} title="Ctrl + S">Save</Btn>}
        <Btn sm kind="ghost" onClick={() => fire('file.open', { path: a.path })}>Open in editor</Btn>
      </Head>
      {broken ? <None why="The browser cannot show this file." path={a.path} name={name} />
        : drawing ? <Schematic path={a.path} name={name} onText={() => setDrawn(false)} />
        : kind === 'img' ? <PanZoom src={url} alt={name} onError={() => setBroken(true)} />
        : kind === 'pdf' ? <iframe className="tl-frame" src={url} title={name} />
        : kind === 'vid' ? <div className="tl-media"><video src={url} controls autoPlay onError={() => setBroken(true)} /></div>
        : kind === 'aud' ? <div className="tl-media"><audio src={url} controls autoPlay onError={() => setBroken(true)} /></div>
        : kind === 'doc' ? <DocText path={a.path} name={name} />
        : kind === 'bin' ? <None why={`There is no preview for this kind of file (${typeOf(name)}).`} path={a.path} name={name} />
        : <TextFile path={a.path} name={name} line={a.line} proposal={a.proposal} tools={setT} none={none} />}
    </>
  );
}

function ArticleTile({ a }: { a: Extract<Artifact, { kind: 'article' }> }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const page = useTile((s) => s.page);
  const steps = useRef(0);
  const [walked, setWalked] = useState(false);
  // a page of our own server without scripts: its links and keys are looked after from here
  const loaded = () => {
    const w = frame.current?.contentWindow, d = frame.current?.contentDocument;
    if (!w || !d) return;
    steps.current++;
    setWalked(steps.current > 1);
    useTile.setState({ page: { title: (d.title || a.title).trim(), url: w.location.pathname }, selected: '' });
    d.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeArtifact(); });
    d.addEventListener('wheel', leaveByWheel, { passive: false });
    leaveByPinch(d);
    d.addEventListener('selectionchange', () => useTile.setState({ selected: String(d.getSelection() ?? '') }));
    d.addEventListener('click', (e) => {
      const l = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!l || l.host === location.host) return;
      e.preventDefault();
      window.open(l.href, '_blank', 'noopener,noreferrer');
    });
  };
  return (
    <>
      <Head icon={<span className="tl-w" aria-hidden="true">W</span>} title={page?.title ?? a.title} sub={<span>Offline encyclopedia</span>}>
        {walked && <Btn sm kind="ghost" onClick={() => frame.current?.contentWindow?.history.back()}>Previous article</Btn>}
        <Btn sm kind="ghost" onClick={() => window.open(page?.url ?? a.url, '_blank', 'noopener')}>New tab</Btn>
      </Head>
      <iframe ref={frame} className="tl-frame" src={a.url} title={a.title} onLoad={loaded} />
    </>
  );
}

const slug = (s: string) => s.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'drawing';

/** A drawing of Atlas is gone with the tile unless the owner keeps it as a sheet of a project. */
function Keep({ sheet }: { sheet: Sheet }) {
  const things = useAtlas((s) => s.things);
  const selected = useAtlas((s) => s.selected);
  const back = useTile((s) => s.back);
  const projects = useMemo(() => Object.values(things).filter((t) => t.kind === 'project').sort((x, y) => x.name.localeCompare(y.name)), [things]);
  // the project it most likely belongs to: the one selected on the map, or that of the file that was open before
  const guess = useMemo(() => {
    for (let t = selected ? things[selected] : undefined, i = 0; t && i < 10; i++) { if (t.kind === 'project') return t.id; t = t.parent ? things[t.parent] : undefined; }
    const file = back.findLast((b) => b.kind === 'file');
    const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase();
    const of = file?.kind === 'file' ? projects.filter((p) => norm(file.path).startsWith(`${norm(attr<string>(p, 'path') ?? '?')}/`)) : [];
    return of.sort((x, y) => String(attr(y, 'path')).length - String(attr(x, 'path')).length)[0]?.id;
  }, [selected, things, back, projects]);
  const [chosen, setChosen] = useState<string | null>(null);
  const project = chosen ?? guess ?? '';
  const keep = async () => {
    const taken = new Set((await act<Sheet[]>('sheet.list', { thing: project })).map((s) => s.id.slice(s.id.indexOf('/') + 1)));
    let id = slug(sheet.title);
    for (let n = 2; taken.has(id); n++) id = `${slug(sheet.title)}-${n}`;
    const name = things[project]?.name ?? project;
    const r = await call<{ id: string }>('sheet.put', { project, sheet: { id, template: sheet.template, title: sheet.title, author: 'Atlas', content: sheet.content } }, `Kept in ${name}`);
    updateArtifact({ kind: 'sheet', sheet: { ...sheet, id: r.id, thing: project } });
  };
  return (
    <span className="tl-keep">
      <select className="inp" value={project} onChange={(e) => setChosen(e.target.value)} aria-label="Project to keep it in">
        <option value="" disabled>Choose a project</option>
        {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <Btn sm kind="pri" disabled={!project} onClick={() => keep().catch(() => undefined)} title="Save this drawing as a sheet of the project">Keep</Btn>
    </span>
  );
}

function SheetTile({ a }: { a: Extract<Artifact, { kind: 'sheet' }> }) {
  const back = useTile((s) => s.back.length);
  return (
    <SheetView sheet={a.sheet} onClose={closeArtifact} tools={<>
      {back > 0 && <Btn sm kind="ghost" onClick={previousArtifact}>Back to what was open before</Btn>}
      {a.temporary && <Keep sheet={a.sheet} />}
    </>} />
  );
}

/** Ctrl + wheel towards the owner, or two fingers together on a touch pad: one level out, back to the map. */
let out = 0, outAt = 0;
function leaveByWheel(e: WheelEvent) {
  if (!e.ctrlKey || e.defaultPrevented) return;
  e.preventDefault(); // the browser would zoom the whole page
  if (e.timeStamp - outAt > 500) out = 0;
  outAt = e.timeStamp;
  out = e.deltaY > 0 ? out + e.deltaY : 0;
  if (out < 60) return;
  out = 0;
  closeArtifact();
  // the rest of the same movement must not lead further out on the map
  const swallow = (w: WheelEvent) => { w.preventDefault(); w.stopPropagation(); };
  addEventListener('wheel', swallow, { capture: true, passive: false });
  setTimeout(() => removeEventListener('wheel', swallow, { capture: true }), 600);
}

/** Two fingers together on a touch screen: the same way out, unless there is still something to make smaller. */
function leaveByPinch(at: HTMLElement | Document) {
  let from = 0, leave = false;
  const apart = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  const start = (e: TouchEvent) => {
    const busy = (e.target as Element).closest?.('.pz-close, .sh-canvas') || (visualViewport?.scale ?? 1) > 1.01;
    from = e.touches.length === 2 && !busy ? apart(e.touches) : 0;
    leave = false;
  };
  const move = (e: TouchEvent) => {
    if (!from || e.touches.length !== 2) return;
    const d = apart(e.touches);
    if (d < from && e.cancelable) e.preventDefault(); // the browser would zoom the page
    leave = from > 80 && d < from * 0.7;
  };
  const end = () => { if (leave) closeArtifact(); from = 0; leave = false; };
  const cancel = () => { from = 0; leave = false; };
  const ons = [['touchstart', start], ['touchmove', move], ['touchend', end], ['touchcancel', cancel]] as [string, EventListener][];
  for (const [ev, fn] of ons) at.addEventListener(ev, fn, { passive: ev !== 'touchmove' });
  return () => { for (const [ev, fn] of ons) at.removeEventListener(ev, fn); };
}

function Leaving() {
  const drafts = useTile((s) => s.drafts);
  const names = Object.keys(drafts).map(baseName);
  const save = async () => {
    for (const path of Object.keys(useTile.getState().drafts)) {
      let ok = false;
      try { ok = !!(await saveDraft(path)); } catch (e) { useAtlas.getState().toast(message(e), 'bad'); }
      // the file itself then shows what is in the way
      if (!ok) { useTile.setState({ asking: false }); openArtifact({ kind: 'file', path }); return; }
    }
    closeArtifact();
  };
  return (
    <div className="tl-leave" role="alertdialog" aria-label="Changes that are not saved">
      <div className="tl-ask">
        <div className="tl-say"><b>{names.length === 1 ? `${names[0]} is not saved.` : `${names.length} files are not saved.`}</b><span>{names.length > 1 ? names.join(', ') : 'Save your changes before you leave?'}</span></div>
        <Btn sm kind="ghost" onClick={() => useTile.setState({ asking: false })}>Stay</Btn>
        <Btn sm kind="warn" onClick={discardAndClose}>Discard changes</Btn>
        <Btn sm kind="pri" onClick={save}>Save and close</Btn>
      </div>
    </div>
  );
}

export function ArtifactTile() {
  const a = useTile((s) => s.current);
  const asking = useTile((s) => s.asking);
  const root = useRef<HTMLElement>(null);
  const open = !!a;

  useEffect(() => {
    const el = root.current;
    if (!open || !el) return;
    el.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault(); // not the browser's "save page"
        keys.save?.();
      }
      // outside of a text field Esc comes through the shell (goOut)
      if (e.key === 'Escape' && (e.target as HTMLElement).closest?.('.tile') && (e.target as HTMLElement).closest('input, textarea, select')) { e.stopPropagation(); leave(); }
    };
    const leave = () => (useTile.getState().asking ? useTile.setState({ asking: false }) : closeArtifact());
    const marked = () => {
      const at = document.activeElement;
      if (at instanceof HTMLTextAreaElement && el.contains(at)) { useTile.setState({ selected: at.value.slice(at.selectionStart, at.selectionEnd) }); return; }
      const s = document.getSelection();
      // what is marked in the conversation, or nothing because the owner writes to Atlas now, leaves it as it was
      if (s?.anchorNode && el.contains(s.anchorNode) && !(at && at !== document.body && !el.contains(at))) useTile.setState({ selected: String(s) });
    };
    addEventListener('keydown', key, true);
    el.addEventListener('wheel', leaveByWheel, { passive: false });
    const offPinch = leaveByPinch(el);
    document.addEventListener('selectionchange', marked);
    return () => { removeEventListener('keydown', key, true); el.removeEventListener('wheel', leaveByWheel); offPinch(); document.removeEventListener('selectionchange', marked); };
  }, [open]);

  if (!a) return null;
  const id = a.kind === 'file' ? a.path : a.kind === 'article' ? a.url : a.sheet.id;
  return (
    <section ref={root} className={cx('tile', `tile-${a.kind}`)} tabIndex={-1} aria-label="Artifact">
      <Guard key={id} name="The artifact tile">
        {a.kind === 'file' ? <FileTile a={a} /> : a.kind === 'article' ? <ArticleTile a={a} /> : <SheetTile a={a} />}
      </Guard>
      {asking && <Leaving />}
    </section>
  );
}
