// What a reading tool step looked at: a picture as a thumbnail, the first lines of a text file, the start of a PDF or
// document. Read through the Files preview route and file.peek, so the places and their zones still decide.
import { useEffect, useRef, useState } from 'react';
import type { Json } from '@atlas/protocol';
import { act } from '../../state.ts';
import { useHandoff } from '../../ui/bus.ts';
import { baseName, cx, FileIcon, fileKind, fmtSize, message, openPanel, typeOf } from '../../ui/index.tsx';
import { contentUrl } from '../files/index.tsx';
import './toolfile.css';

/** tools that show the agent one file */
export const READ_TOOLS = new Set(['Read', 'NotebookRead', 'view_image', 'read_file']);
const LINES = 8;
/** read this much of a text file: enough to know how many lines most have */
const HEAD = 65_536;

export const showFile = (path: string) => { useHandoff.getState().showFile(path); openPanel('files'); };

const absolute = (p: string) => /^([A-Za-z]:[\\/]|\\\\|\/)/.test(p);

/** The file a reading tool looked at, when its path is a full one. */
export function readFileOf(name: string, input: Json | undefined, files?: string[]): string | undefined {
  if (!READ_TOOLS.has(name)) return undefined;
  const i = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const path = files?.[0] ?? [i.file_path, i.notebook_path, i.path].find((v): v is string => typeof v === 'string');
  return path && absolute(path) ? path : undefined;
}

interface Look { size?: number; lines?: string; /** how it goes on */ more?: string; error?: string; outside?: boolean }

const why = (status: number, text: string): Look => (status === 403 || /outside the registered places|belongs to AtlasOS/.test(text)
  ? { error: 'outside the registered places', outside: true }
  : { error: status === 404 || /does not exist/.test(text) ? 'no longer there' : text || `HTTP ${status}` });

/** The start of a file; a short while cached, a run shows the same file often. */
const cache = new Map<string, { at: number; look: Promise<Look> }>();
function look(path: string, how: 'head' | 'text' | 'peek'): Promise<Look> {
  const key = `${how}:${path}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 30_000) return hit.look;
  const p = how === 'peek'
    ? act<{ size: number; text?: string; more?: boolean; reason?: string }>('file.peek', { path, chars: 400 })
      .then((r): Look => ({ size: r.size, lines: r.text ?? (r.reason ? `(${r.reason === 'no text layer' ? 'a scan without text' : r.reason})` : undefined), more: r.more ? '…' : undefined }), (e) => why(0, message(e)))
    : fetch(contentUrl(path), { credentials: 'same-origin', headers: { Range: how === 'text' ? `bytes=0-${HEAD - 1}` : 'bytes=0-0' } }).then(async (r): Promise<Look> => {
      if (r.status === 416) return { size: 0, lines: how === 'text' ? '' : undefined };
      if (!r.ok) {
        let msg = r.statusText;
        try { msg = (await r.json()).error ?? msg; } catch { /* plain */ }
        return why(r.status, msg);
      }
      const size = Number(r.headers.get('content-range')?.split('/')[1] ?? r.headers.get('content-length')) || undefined;
      if (how === 'head') { void r.body?.cancel(); return { size }; }
      const text = await r.text();
      if (/\u0000/.test(text)) return { size, lines: '(binary content)' };
      const all = text.replace(/\n$/, '').split('\n'), cut = !!size && size > HEAD;
      if (cut && all.length > 1) all.pop(); // not shown half
      const rest = all.length - LINES;
      return { size, lines: all.slice(0, LINES).join('\n').replace(/\s+$/, ''), more: cut ? '…' : rest > 0 ? `… (${rest} more ${rest === 1 ? 'line' : 'lines'})` : undefined };
    }, (e) => ({ error: message(e) }));
  cache.set(key, { at: Date.now(), look: p });
  return p;
}

/** true once the element has been on screen: a long run does not load every file at once */
function useSeen<T extends Element>() {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    if (typeof IntersectionObserver === 'undefined') { setSeen(true); return; }
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setSeen(true); io.disconnect(); } }, { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);
  return [ref, seen] as const;
}

/** A card for the file a reading tool step looked at; click shows it in Files. */
export function ToolFileCard({ path }: { path: string }) {
  const name = baseName(path);
  const kind = fileKind(name);
  const how = kind === 'img' ? 'head' : kind === 'code' ? 'text' : kind === 'pdf' || kind === 'doc' ? 'peek' : null;
  const [ref, seen] = useSeen<HTMLButtonElement>();
  const [got, setGot] = useState<Look | null>(null);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    setGot(null);
    setBroken(false);
    if (!seen || !how) return;
    let off = false;
    look(path, how).then((l) => { if (!off) setGot(l); });
    return () => { off = true; };
  }, [path, how, seen]);
  if (!how) return null;
  const outside = !!got?.outside;
  const facts = [typeOf(name), got?.size !== undefined ? fmtSize(got.size) : null, got?.error].filter(Boolean).join(' · ');
  return (
    <button ref={ref} type="button" className={cx('tfile', kind === 'img' && 'pic', got?.error && 'off')} disabled={outside}
      onClick={() => showFile(path)} title={outside ? `${path}\nOutside the registered places: Files cannot show it.` : `${path}\nShow in Files`}>
      {kind === 'img' && seen && !got?.error && !broken && <img src={contentUrl(path)} alt={name} loading="lazy" onError={() => setBroken(true)} />}
      <span className="hd"><FileIcon kind={kind} /><span className="n">{name}</span><span className="d">{facts}</span></span>
      {how !== 'head' && got?.lines ? <span className={cx('tx', how === 'peek' && 'prose')}>{got.lines}{got.more ? `\n${got.more}` : ''}</span> : null}
      {broken && !got?.error && <span className="d">the picture cannot be shown</span>}
    </button>
  );
}
