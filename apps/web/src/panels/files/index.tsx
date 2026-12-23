// Files: browse places and folders, search names and contents, preview text, images and PDF, and act on a file.
// Rename, move and delete always go through a confirmation step.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Thing } from '@atlas/protocol';
import { definePanel } from '../../panels.ts';
import { act, useAtlas } from '../../state.ts';
import { useHandoff } from '../../ui/bus.ts';
import { DispatchForm } from '../../ui/dispatch.tsx';
import { addPath } from '../../ui/attachments.tsx';
import { openArtifact } from '../../artifact/store.ts';
import { draftKey, openConversation, useTalk } from '../../ui/talk.ts';
import type { Conversation } from '../../ui/talk.ts';
import {
  attr, baseName, Btn, call, Chevron, Confirm, cx, Empty, fileKind, FileIcon, fire, fmtAgo, fmtDate, fmtSize, message, typeOf, useNow,
} from '../../ui/index.tsx';

interface Entry { name: string; path: string; dir: boolean; size?: number; modified?: number }
interface Hit { name: string; path: string; place?: string; size?: number; modified?: number }
interface GrepHit { path: string; line: number; text: string }

const sepOf = (p: string) => (p.includes('\\') && !p.includes('/') ? '\\' : '/');
export const dirname = (p: string) => {
  const d = p.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]*$/, '');
  return /^[A-Za-z]:$/.test(d) ? `${d}\\` : d || '/';
};
const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const inside = (p: string, root: string) => norm(p) === norm(root) || norm(p).startsWith(`${norm(root)}/`);
export const contentUrl = (path: string) => `/api/files/content?path=${encodeURIComponent(path)}`;

function placeFor(path: string, places: Thing[]): Thing | undefined {
  let best: Thing | undefined;
  for (const p of places) {
    const root = attr<string>(p, 'path');
    if (root && inside(path, root) && (!best || root.length > String(attr(best, 'path')).length)) best = p;
  }
  return best;
}

function projectFor(path: string, things: Record<string, Thing>): Thing | undefined {
  let best: Thing | undefined;
  for (const t of Object.values(things)) {
    if (t.kind !== 'project') continue;
    const root = attr<string>(t, 'path');
    if (root && inside(path, root) && (!best || root.length > String(attr(best, 'path')).length)) best = t;
  }
  return best;
}

// ── preview ──

const TEXT_LIMIT = 2_000_000;

export function Preview({ file, line }: { file: Entry; line?: number }) {
  const kind = fileKind(file.name, file.dir);
  const url = contentUrl(file.path);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hl = useRef<HTMLSpanElement>(null);
  const textual = kind === 'code' && (file.size ?? 0) <= TEXT_LIMIT;

  useEffect(() => {
    setText(null);
    setError(null);
    if (!textual) return;
    let off = false;
    fetch(url, { credentials: 'same-origin' }).then(async (r) => {
      if (!r.ok) {
        let msg = r.statusText;
        try { msg = (await r.json()).error ?? msg; } catch { /* plain */ }
        throw new Error(msg || `HTTP ${r.status}`);
      }
      return r.text();
    }).then((t) => { if (!off) setText(t); }).catch((e) => { if (!off) setError(message(e)); });
    return () => { off = true; };
  }, [url, textual]);
  useEffect(() => { hl.current?.scrollIntoView({ block: 'center' }); }, [text, line]);

  if (kind === 'img') return <div className="pv"><img src={url} alt={file.name} /><span className="foot">{typeOf(file.name)} · {fmtSize(file.size)}</span></div>;
  if (kind === 'pdf') return <div className="pv"><iframe src={url} title={file.name} /><span className="foot">PDF · {fmtSize(file.size)} · <a className="tt" href={url} target="_blank" rel="noreferrer">open in a new tab</a></span></div>;
  if (kind === 'vid') return <div className="pv"><video src={url} controls style={{ display: 'block', width: '100%', maxHeight: 320 }} /><span className="foot">{typeOf(file.name)} · {fmtSize(file.size)}</span></div>;
  if (kind === 'aud') return <div className="pv"><audio src={url} controls style={{ display: 'block', width: '100%' }} /><span className="foot">{typeOf(file.name)} · {fmtSize(file.size)}</span></div>;
  if (!textual) return <div className="pv"><div className="pv-msg">{kind === 'code' ? 'Too large to preview here. Open it in the editor.' : `No preview for ${typeOf(file.name)}. Open it with its app.`}</div></div>;
  if (error) return <div className="pv"><div className="pv-msg bad">{error}</div></div>;
  if (text === null) return <div className="pv"><div className="pv-msg">Loading…</div></div>;
  if (/\u0000/.test(text.slice(0, 4000))) return <div className="pv"><div className="pv-msg">Binary content; no text preview.</div></div>;
  const lines = text.split('\n');
  const shown = lines.slice(0, 3000);
  return (
    <div className="pv pv-code">
      <pre>
        {shown.map((l, i) => (
          <span key={i} ref={i + 1 === line ? hl : undefined} style={i + 1 === line ? { background: 'var(--color-teal-soft)', display: 'inline-block', minWidth: '100%' } : undefined}>
            <span className="ln">{i + 1}</span>{l}{'\n'}
          </span>
        ))}
        {lines.length > shown.length && <span className="mu">… {lines.length - shown.length} more lines</span>}
      </pre>
    </div>
  );
}

// ── file details with actions ──

/** Into the draft of the conversation that is open in Chats, or of a new chat when that one takes no files. */
function attachToChat(file: Entry) {
  const open = useTalk.getState().open;
  const watchOnly = open?.kind === 'run' && !useAtlas.getState().sessions[open.id]?.controllable;
  const to: Conversation = open && draftKey(open) && !watchOnly ? open : { kind: 'new-chat' };
  addPath(draftKey(to)!, file.path, file.name);
  openConversation(to);
}

/** preview, facts and every action on one file; used here and by the file view of the context panel */
export function FileBody({ file, line, onChanged }: { file: Entry; line?: number; onChanged?: () => void }) {
  const things = useAtlas((s) => s.things);
  const [confirm, setConfirm] = useState<'rename' | 'move' | 'delete' | null>(null);
  const [value, setValue] = useState('');
  const [give, setGive] = useState(false);
  const project = projectFor(file.path, things);
  const kind = fileKind(file.name, file.dir);
  useEffect(() => { setConfirm(null); setGive(false); }, [file.path]);

  const ask = (c: 'rename' | 'move' | 'delete') => {
    setConfirm(c);
    setValue(c === 'rename' ? file.name : c === 'move' ? dirname(file.path) : '');
  };
  const go = async () => {
    if (confirm === 'rename') await call('file.rename', { path: file.path, name: value.trim() }, `Renamed to ${value.trim()}`);
    if (confirm === 'move') await call('file.move', { path: file.path, to: value.trim() }, 'Moved');
    if (confirm === 'delete') await call('file.delete', { path: file.path }, `Deleted ${file.name}`);
    setConfirm(null);
    onChanged?.();
  };

  return (
    <>
      {!file.dir && <Preview file={file} line={line} />}
      <div className="fmeta">
        <div><span className="cap">Type</span><span>{typeOf(file.name, file.dir)}</span></div>
        <div><span className="cap">Size</span><span>{fmtSize(file.size)}</span></div>
        <div><span className="cap">Modified</span><span>{fmtDate(file.modified)}</span></div>
        <div><span className="cap">Project</span><span>{project?.name ?? '–'}</span></div>
      </div>
      <div className="acts" style={{ marginTop: 10 }}>
        {!file.dir && <Btn kind="pri" onClick={() => openArtifact({ kind: 'file', path: file.path, ...(line ? { line } : {}) })} title={kind === 'code' ? 'Read and change it here' : 'Show it large'}>Open large</Btn>}
        <Btn kind={file.dir ? 'pri' : 'ghost'} onClick={() => fire('file.open', { path: file.path })}>{file.dir ? 'Open' : 'Open in editor'}</Btn>
        <Btn kind="ghost" onClick={() => fire('file.reveal', { path: file.path })}>Reveal in file manager</Btn>
        <Btn kind="ghost" onClick={() => setGive(!give)}>Give to agent as context</Btn>
        {!file.dir && <Btn kind="ghost" onClick={() => attachToChat(file)} title="Adds the file to the conversation open in History, or to a new one">Attach to chat</Btn>}
      </div>
      {give && <DispatchForm project={project?.id} context={file.path} onDone={() => setGive(false)} />}
      <div className="danger">
        <span className="cap">Changes on disk</span>
        <div className="acts">
          {(['move', 'rename', 'delete'] as const).map((c) => (
            <Btn key={c} sm kind="ghost" onClick={() => ask(c)}>{c[0].toUpperCase() + c.slice(1)}…<span className="needs">confirm</span></Btn>
          ))}
        </div>
      </div>
      {confirm && (
        <Confirm
          text={confirm === 'delete' ? <>Delete <code>{file.name}</code>? It goes to the recycle bin. If that is not possible, you are asked again.</> : confirm === 'rename' ? <>Rename <code>{file.name}</code> to:</> : <>Move <code>{file.name}</code> into the folder:</>}
          label={confirm === 'delete' ? 'Delete' : confirm === 'rename' ? 'Rename' : 'Move'}
          onCancel={() => setConfirm(null)}
          onGo={() => go().catch(() => undefined)}
        >
          {confirm !== 'delete' && <input className="inp mono" value={value} onChange={(e) => setValue(e.target.value)} autoFocus aria-label={confirm === 'rename' ? 'New name' : 'Destination folder'} />}
        </Confirm>
      )}
    </>
  );
}

function FileDetail({ file, line, onChanged, onClose }: { file: Entry; line?: number; onChanged: () => void; onClose: () => void }) {
  return (
    <div className="box" style={{ marginTop: 10 }}>
      <div className="hd">
        <span className="mono" style={{ fontSize: 14, fontWeight: 600, overflowWrap: 'anywhere' }}>{file.name}</span>
        <span className="r"><button className="ib x" style={{ width: 28, height: 28 }} onClick={onClose} aria-label="Close preview">✕</button></span>
      </div>
      <div className="sub mono">{file.path}</div>
      <FileBody file={file} line={line} onChanged={onChanged} />
    </div>
  );
}

// ── the panel ──

type Sort = 'name' | 'size' | 'modified';

function Files({ thing }: { thing?: string }) {
  const things = useAtlas((s) => s.things);
  const selected = thing ? things[thing] : undefined;
  const places = useMemo(() => Object.values(things).filter((t) => t.kind === 'place' && attr(t, 'path')).sort((a, b) => a.name.localeCompare(b.name)), [things]);
  const handoff = useHandoff((s) => s.filePath);
  const startPath = attr<string>(selected, 'path') && ['place', 'project', 'area', 'folder'].includes(selected!.kind) ? attr<string>(selected, 'path')! : null;
  const [path, setPath] = useState<string | null>(startPath);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<{ entry: Entry; line?: number } | null>(null);
  const [sort, setSort] = useState<Sort>('name');
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<'name' | 'content'>('name');
  const [hits, setHits] = useState<Hit[] | GrepHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [tick, setTick] = useState(0);
  const now = useNow(60_000);

  // a file handed over from Atlas's input or elsewhere
  useEffect(() => {
    if (!handoff) return;
    setPath(dirname(handoff));
    setFile({ entry: { name: baseName(handoff), path: handoff, dir: false } });
    setHits(null);
    useHandoff.setState({ filePath: null });
  }, [handoff]);

  useEffect(() => {
    if (!path) { setEntries(null); return; }
    let off = false;
    setError(null);
    act<{ entries: Entry[] }>('file.list', { path }).then((r) => {
      if (off) return;
      setEntries(r?.entries ?? []);
      setFile((f) => {
        if (!f) return f;
        const fresh = r?.entries?.find((e) => norm(e.path) === norm(f.entry.path));
        return fresh ? { ...f, entry: fresh } : f;
      });
    }).catch((e) => { if (!off) { setEntries([]); setError(message(e)); } });
    return () => { off = true; };
  }, [path, tick]);

  // name search runs as you type; content search on Enter
  useEffect(() => {
    if (mode !== 'name') return;
    const q = query.trim();
    if (q.length < 2) { setHits(null); return; }
    const t = setTimeout(() => {
      const place = path ? placeFor(path, places) : undefined;
      setSearching(true);
      act<Hit[]>('file.search', { query: q, ...(place ? { place: place.id } : {}), limit: 60 })
        .then((r) => setHits(Array.isArray(r) ? r : []))
        .catch((e) => { setHits([]); setError(message(e)); })
        .finally(() => setSearching(false));
    }, 250);
    return () => clearTimeout(t);
  }, [query, mode, path, places]);

  const grep = () => {
    const q = query.trim();
    const root = path ?? (places[0] ? attr<string>(places[0], 'path') : undefined);
    if (!q || !root) return;
    setSearching(true);
    call<GrepHit[]>('file.grep', { query: q, path: root }).then((r) => setHits(Array.isArray(r) ? r : [])).catch(() => setHits([])).finally(() => setSearching(false));
  };

  const place = path ? placeFor(path, places) : undefined;
  const placeRoot = place ? attr<string>(place, 'path')! : null;
  const up = () => {
    if (!path) return;
    if (placeRoot && norm(path) === norm(placeRoot)) { setPath(null); return; }
    setPath(dirname(path));
  };
  const open = (e: Entry) => {
    if (e.dir) { setPath(e.path); setFile(null); setHits(null); setQuery(''); }
    else setFile({ entry: e });
  };

  const sorted = useMemo(() => {
    const list = [...(entries ?? [])];
    const by = sort === 'name' ? (a: Entry, b: Entry) => a.name.localeCompare(b.name, undefined, { numeric: true })
      : sort === 'size' ? (a: Entry, b: Entry) => (b.size ?? 0) - (a.size ?? 0)
        : (a: Entry, b: Entry) => (b.modified ?? 0) - (a.modified ?? 0);
    return list.sort((a, b) => Number(b.dir) - Number(a.dir) || by(a, b));
  }, [entries, sort]);

  // breadcrumb inside the place
  const crumbs = useMemo(() => {
    if (!path || !placeRoot || !place) return [];
    const rest = path.slice(placeRoot.length).split(/[\\/]/).filter(Boolean);
    const sep = sepOf(placeRoot);
    const out: { name: string; path: string }[] = [{ name: place.name, path: placeRoot }];
    let acc = placeRoot.replace(/[\\/]+$/, '');
    for (const r of rest) { acc = `${acc}${sep}${r}`; out.push({ name: r, path: acc }); }
    return out;
  }, [path, placeRoot, place]);

  return (
    <div className="cx">
      <form onSubmit={(e) => { e.preventDefault(); if (mode === 'content') grep(); }} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <input className="inp" style={{ flex: 1, minWidth: 0 }} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={mode === 'name' ? 'Find a file by name' : `Search inside files${path ? ' in this folder' : ''} (Enter)`} aria-label="Search files" />
        <div className="seg" style={{ flex: 'none', flexWrap: 'nowrap' }} role="radiogroup" aria-label="Search mode">
          <button type="button" className={cx(mode === 'name' && 'on')} onClick={() => { setMode('name'); setHits(null); }}>Name</button>
          <button type="button" className={cx(mode === 'content' && 'on')} onClick={() => { setMode('content'); setHits(null); }}>Content</button>
        </div>
      </form>

      {hits && (
        <div style={{ marginTop: 8 }}>
          <div className="sec first" style={{ marginTop: 6 }}><span className="cap">{mode === 'name' ? 'Files' : 'Matches'}</span><span className="r">{searching ? 'searching…' : `${hits.length}`} · <button className="lnk" onClick={() => { setHits(null); setQuery(''); }}>clear</button></span></div>
          {!hits.length && !searching && <Empty>Nothing found{place ? ` in ${place.name}` : ''}.</Empty>}
          {mode === 'name' && (hits as Hit[]).map((h) => (
            <button key={h.path} className="sr" onClick={() => { setPath(dirname(h.path)); setFile({ entry: { name: h.name, path: h.path, dir: false, size: h.size, modified: h.modified } }); }}>
              <FileIcon kind={fileKind(h.name)} />
              <span className="nm">{h.name}</span>
              <span className="pt">{dirname(h.path)}</span>
              <span className="md2">{h.modified ? fmtAgo(h.modified, now) : ''}</span>
            </button>
          ))}
          {mode === 'content' && (hits as GrepHit[]).map((h, i) => (
            <button key={`${h.path}:${h.line}:${i}`} className="grep" onClick={() => { setPath(dirname(h.path)); setFile({ entry: { name: baseName(h.path), path: h.path, dir: false }, line: h.line }); }}>
              <span className="p">{baseName(h.path)}:{h.line} <span className="mu">{dirname(h.path)}</span></span>
              <span className="l">{h.text.trim()}</span>
            </button>
          ))}
        </div>
      )}

      {!path && !hits && (
        <>
          <div className="sec"><span className="cap">Places</span><span className="r">{places.length}</span></div>
          {places.map((p) => (
            <button key={p.id} className="plrow" onClick={() => setPath(attr<string>(p, 'path')!)}>
              <FileIcon kind={attr(p, 'kind') === 'projects' ? 'par' : 'dir'} />
              <span className="nm">{p.name}<small>{attr<string>(p, 'path')}</small></span>
              <span className="ag">{attr<number>(p, 'files') != null ? `${Number(attr(p, 'files')).toLocaleString('en')} files` : ''}</span>
            </button>
          ))}
          {!places.length && <Empty>No places yet. Add folders in Settings → Folders; AtlasOS indexes their names so you can search and browse them.</Empty>}
        </>
      )}

      {path && !hits && (
        <>
          <div className="crumbsf">
            <button onClick={up} aria-label="Up one folder"><Chevron dir="left" /></button>
            {crumbs.length ? crumbs.map((c, i) => (
              <span key={c.path} style={{ display: 'contents' }}>
                {i > 0 && <span>/</span>}
                <button onClick={() => { setPath(c.path); setFile(null); }}>{c.name}</button>
              </span>
            )) : <span>{path}</span>}
            <span style={{ marginLeft: 'auto' }}><button onClick={() => fire('file.reveal', { path })} title="Reveal this folder">reveal</button></span>
          </div>
          {error && <div className="empty bad">{error}</div>}
          <div className="lst">
            <div className="lh">
              <span />
              <button className={cx(sort === 'name' && 'on')} onClick={() => setSort('name')}>Name</button>
              <span>Type</span>
              <button className={cx(sort === 'size' && 'on')} onClick={() => setSort('size')} style={{ textAlign: 'right' }}>Size</button>
              <button className={cx(sort === 'modified' && 'on')} onClick={() => setSort('modified')} style={{ textAlign: 'right' }}>Modified</button>
            </div>
            <div className="lb">
              {entries === null && <div className="lf">Loading…</div>}
              {sorted.map((e) => {
                const fresh = e.modified && now - e.modified < 2 * 86400_000;
                return (
                  <button key={e.path} className={cx('lr', file?.entry.path === e.path && 'on')} onClick={() => open(e)} onDoubleClick={() => !e.dir && fire('file.open', { path: e.path })}>
                    <FileIcon kind={fileKind(e.name, e.dir)} />
                    <span className="nm">{e.name}</span>
                    <span className="ty">{typeOf(e.name, e.dir)}</span>
                    <span className="sz">{e.dir ? '' : fmtSize(e.size)}</span>
                    <span className={cx('md2', fresh && 'tt')}>{fmtDate(e.modified, now)}</span>
                  </button>
                );
              })}
            </div>
            {entries && <div className="lf">{entries.length ? `${entries.length} item${entries.length === 1 ? '' : 's'}` : 'Empty folder'}</div>}
          </div>
        </>
      )}

      {file && <FileDetail file={file.entry} line={file.line} onClose={() => setFile(null)} onChanged={() => { setFile(null); setTick(tick + 1); }} />}
    </div>
  );
}

export default definePanel({
  id: 'files',
  title: 'Files',
  slot: 'dock',
  order: 40,
  icon: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  component: Files,
});
