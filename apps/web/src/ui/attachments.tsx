// Files and pictures added to a message. They upload as soon as they are added and belong to the draft of their
// conversation; a message names them by id. Ways in: button, drop, paste, and "attach to chat" in the Files panel.
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import type { Attachment } from '@atlas/protocol';
import { PanZoom } from '../artifact/PanZoom.tsx';
import { act } from '../state.ts';
import { message } from './actions.ts';
import { CloseIcon, cx, fmtSize, Icon } from './index.tsx';
import './attachments.css';

const MAX = 25 * 1024 * 1024;

export interface DraftFile {
  key: string;
  name: string;
  size?: number;
  image: boolean;
  /** local picture of what was added, shown before the server has it */
  preview?: string;
  /** 0 to 1 while it uploads */
  progress: number;
  error?: string;
  /** set once the server has it */
  file?: Attachment;
  abort?: () => void;
}

const useFiles = create<{ of: Record<string, DraftFile[]> }>(() => ({ of: {} }));
const NONE: DraftFile[] = [];
const change = (draft: string, f: (list: DraftFile[]) => DraftFile[]) => useFiles.setState((s) => ({ of: { ...s.of, [draft]: f(s.of[draft] ?? NONE) } }));
const patch = (draft: string, key: string, p: Partial<DraftFile>) => change(draft, (l) => l.map((x) => (x.key === key ? { ...x, ...p } : x)));

export const useDraftFiles = (draft: string) => useFiles((s) => s.of[draft] ?? NONE);
export const draftFiles = (draft: string) => useFiles.getState().of[draft] ?? NONE;
/** files are attached somewhere that were not sent yet */
export const anyDraftFiles = () => Object.values(useFiles.getState().of).some((l) => l.length > 0);
/** Every file has arrived; one that failed has to be removed first, so nothing goes missing unnoticed. */
export const filesReady = (files: DraftFile[]) => files.every((f) => f.file);
export const attachmentUrl = (a: Attachment) => `/api/attachments/${encodeURIComponent(a.id)}`;

let made = 0;

/** fetch cannot report upload progress, so this goes through XMLHttpRequest. */
function upload(file: File, onProgress: (p: number) => void) {
  const x = new XMLHttpRequest();
  const done = new Promise<Attachment>((resolve, reject) => {
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    x.onerror = () => reject(new Error('The upload broke off. Remove it and try again.'));
    x.onload = () => {
      let body: (Attachment & { error?: string }) | null = null;
      try { body = JSON.parse(x.responseText); } catch { /* not ours */ }
      if (x.status >= 200 && x.status < 300 && body?.id) resolve(body);
      else reject(new Error(body?.error ?? (x.status === 413 ? 'Larger than 25 MB.' : `Upload failed (${x.status}).`)));
    };
    x.open('POST', `/api/attachments?name=${encodeURIComponent(file.name)}`);
    x.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    x.send(file);
  });
  return { done, abort: () => x.abort() };
}

export function addFiles(draft: string, files: Iterable<File>) {
  for (const f of files) {
    const key = `f${++made}`;
    const image = f.type.startsWith('image/');
    // a pasted screenshot has no telling name
    const file = f.name && f.name !== 'image.png' ? f : new File([f], `Screenshot ${new Date().toTimeString().slice(0, 8).replaceAll(':', '-')}.png`, { type: f.type });
    const entry: DraftFile = { key, name: file.name, size: f.size, image, progress: 0, preview: image ? URL.createObjectURL(f) : undefined };
    if (f.size > MAX) { change(draft, (l) => [...l, { ...entry, error: 'Larger than 25 MB.' }]); continue; }
    const up = upload(file, (progress) => patch(draft, key, { progress }));
    change(draft, (l) => [...l, { ...entry, abort: up.abort }]);
    up.done.then((a) => patch(draft, key, { file: a, progress: 1, abort: undefined }), (e) => patch(draft, key, { error: message(e), abort: undefined }));
  }
}

/** A file on this machine, by its path (Files panel). */
export function addPath(draft: string, path: string, name: string) {
  const key = `f${++made}`;
  change(draft, (l) => [...l, { key, name, image: false, progress: 0 }]);
  act<Attachment>('attachment.fromFile', { path }).then((a) => patch(draft, key, { file: a, size: a.size, image: a.kind === 'image', progress: 1 }), (e) => patch(draft, key, { error: message(e) }));
}

/** Start from files that are at the server already (editing a message). */
export const setAttached = (draft: string, list: Attachment[]) => change(draft, () => list.map((a) => ({ key: a.id, name: a.name, size: a.size, image: a.kind === 'image', progress: 1, file: a })));

const release = (l: DraftFile[]) => { for (const f of l) if (f.preview) URL.revokeObjectURL(f.preview); };

/** Take the files out of the draft for sending. `keep` puts them back if sending failed; `drop` forgets them. */
export function takeFiles(draft: string) {
  const list = draftFiles(draft);
  change(draft, () => NONE);
  return {
    ids: list.flatMap((f) => (f.file ? [f.file.id] : [])),
    list: list.flatMap((f) => (f.file ? [f.file] : [])),
    keep: () => change(draft, (l) => [...list, ...l]),
    drop: () => release(list),
  };
}

function remove(draft: string, f: DraftFile) {
  f.abort?.();
  release([f]);
  change(draft, (l) => l.filter((x) => x.key !== f.key));
}

/** The files of a draft, above its text. */
export function DraftFiles({ draft }: { draft: string }) {
  const files = useDraftFiles(draft);
  if (!files.length) return null;
  return (
    <div className="dfiles">
      {files.map((f) => {
        const src = f.preview ?? (f.file?.kind === 'image' ? attachmentUrl(f.file) : undefined);
        const unreadable = f.file?.kind === 'unreadable';
        const line = f.error ?? (!f.file ? `${Math.round(f.progress * 100)}%${f.size ? ` of ${fmtSize(f.size)}` : ''}` : unreadable ? f.file.note ?? 'The model cannot read this file' : [fmtSize(f.file.size), f.file.note].filter(Boolean).join(' · '));
        return (
          <div key={f.key} className={cx('dfile', f.error && 'bad', unreadable && 'warn')} title={`${f.name}\n${line}`}>
            {src ? <img src={src} alt="" /> : <span className="fic"><Icon size={16} d="M6 3h8l5 5v13H6zM14 3v5h5" /></span>}
            <span className="tx"><span className="n">{f.name}</span><span className="d" role={f.error ? 'alert' : undefined}>{line}</span></span>
            <button type="button" className="rm" onClick={() => remove(draft, f)} aria-label={`Remove ${f.name}`} title="Remove"><CloseIcon /></button>
            {!f.file && !f.error && <i className="bar" style={{ width: `${Math.max(4, f.progress * 100)}%` }} />}
          </div>
        );
      })}
    </div>
  );
}

export function AttachButton({ draft }: { draft: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className="mact" onClick={() => input.current?.click()} title="Attach files or pictures" aria-label="Attach files or pictures"><Icon size={16} d="M20 11.5l-8.5 8a5 5 0 0 1-7-7l8.5-8.5a3.5 3.5 0 0 1 5 5l-8.5 8.5a1.8 1.8 0 0 1-2.5-2.5l7.5-7.5" /></button>
      <input ref={input} type="file" multiple hidden onChange={(e) => { addFiles(draft, [...(e.target.files ?? [])]); e.target.value = ''; }} />
    </>
  );
}

/** Pasting a screenshot attaches it. Programs that copy text and a picture of it (Word, Excel) mean the text. */
export function pasteFiles(draft: string, e: React.ClipboardEvent) {
  const files = [...e.clipboardData.files];
  if (!files.length || e.clipboardData.getData('text/plain')) return;
  e.preventDefault();
  addFiles(draft, files);
}

const hasFiles = (e: React.DragEvent | DragEvent) => !!e.dataTransfer?.types.includes('Files');

/** Files dropped anywhere on this go to the draft. */
export function DropZone({ draft, className, children, ...rest }: { draft: string | null; className?: string; children: ReactNode; 'aria-label'?: string }) {
  const [over, setOver] = useState(0);
  if (!draft) return <section className={className} {...rest}>{children}</section>;
  return (
    <section
      className={cx('dropz', className)} {...rest}
      onDragEnter={(e) => { if (hasFiles(e)) { e.preventDefault(); setOver((n) => n + 1); } }}
      onDragLeave={(e) => { if (hasFiles(e)) setOver((n) => Math.max(0, n - 1)); }}
      onDragOver={(e) => { if (hasFiles(e)) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; } }}
      onDrop={(e) => { if (!hasFiles(e)) return; e.preventDefault(); e.stopPropagation(); setOver(0); addFiles(draft, [...e.dataTransfer.files]); }}
    >
      {children}
      {over > 0 && <div className="dropnote">Drop to attach</div>}
    </section>
  );
}

/** A file dropped beside a conversation would replace the page, and every draft with it. */
export function useDropGuard() {
  useEffect(() => {
    const on = (e: DragEvent) => { if (hasFiles(e)) { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'none'; } };
    addEventListener('dragover', on);
    addEventListener('drop', on);
    return () => { removeEventListener('dragover', on); removeEventListener('drop', on); };
  }, []);
}

/** Attachments of a message in the conversation: pictures open large, other files download (the server never shows them as a page). */
export function Attachments({ list }: { list?: Attachment[] }) {
  const [large, setLarge] = useState<Attachment | null>(null);
  const root = useRef<HTMLDivElement>(null);
  if (!list?.length) return null;
  return (
    <div className="atts" ref={root}>
      {list.map((a) => a.kind === 'image' ? (
        <button key={a.id} type="button" className="athumb" onClick={() => setLarge(a)} title={a.note ? `${a.name}\n${a.note}` : a.name}><img src={attachmentUrl(a)} alt={a.name} loading="lazy" /></button>
      ) : (
        <a key={a.id} className={cx('afile', a.kind === 'unreadable' && 'warn')} href={attachmentUrl(a)} download={a.name} title={`Download ${a.name}`}>
          <span className="fic"><Icon size={16} d="M6 3h8l5 5v13H6zM14 3v5h5" /></span>
          <span className="tx"><span className="n">{a.name}</span><span className="d">{[fmtSize(a.size), a.note ?? (a.kind === 'unreadable' ? 'the model could not read it' : '')].filter(Boolean).join(' · ')}</span></span>
          <Icon size={14} d="M12 4v11M7 11l5 5 5-5M5 20h14" />
        </a>
      ))}
      {large && createPortal(<Large a={large} close={() => setLarge(null)} />, root.current?.closest('.atlas-root') ?? document.body)}
    </div>
  );
}

function Large({ a, close }: { a: Attachment; close: () => void }) {
  const x = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    x.current?.focus();
    return () => before?.focus();
  }, []);
  return (
    <div className="lbox" role="dialog" aria-modal="true" aria-label={a.name} onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } }}>
      <PanZoom src={attachmentUrl(a)} alt={a.name} onBeside={close} />
      <div className="lbar">
        <span className="n">{a.name}</span><span className="mu">{[fmtSize(a.size), a.note].filter(Boolean).join(' · ')}</span>
        <a className="btn sm" href={attachmentUrl(a)} download={a.name}>Download</a>
        <button ref={x} type="button" className="btn sm" onClick={close}>Close</button>
      </div>
    </div>
  );
}
