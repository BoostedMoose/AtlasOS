// What the map lists on demand in this page: folders and files below areas and folder places (file.list), and the
// first lines or the picture of an opened file. None of it enters the store (state.ts): the map merges it into the
// things it draws (AtlasMap), the context panel and the trail look things up here when the store does not know them.
import { create } from 'zustand';
import type { Thing } from '@atlas/protocol';
import { ancestry, Overlay, type Entry } from '../atlas/overlay.ts';
import { act, useAtlas } from '../state.ts';
import { useHandoff } from '../ui/bus.ts';
import { fileKind, isSecret, message } from '../ui/index.tsx';

// the Files panel's preview route (panels/files contentUrl); not imported from there: the shell loads this module
// before the panel registry, and the panel module would pull the registry in half-built
const contentUrl = (path: string) => `/api/files/content?path=${encodeURIComponent(path)}`;

export const overlay = new Overlay();

/** the overlay's version, for whoever has to follow it (the map, React views) */
export const useOverlay = create<{ version: number }>(() => ({ version: 0 }));
const changed = () => useOverlay.setState({ version: overlay.version });

/** a thing of the store or, failing that, of the overlay */
export const thingOf = (id: string | null | undefined): Thing | undefined => (id ? useAtlas.getState().things[id] ?? overlay.get(id) : undefined);

/** the same for React: follows the store and the overlay */
export function useThing(id: string | null | undefined): Thing | undefined {
  useOverlay((s) => s.version);
  const t = useAtlas((s) => (id ? s.things[id] : undefined));
  return t ?? (id ? overlay.get(id) : undefined);
}

/** a listing is asked for again when the folder is opened after this long */
const FRESH_MS = 60_000;
/** the start of a text file that is read for its page on the map */
const HEAD_BYTES = 4096;
const HEAD_LINES = 80;
const inflight = new Set<string>();

/** keep the overlay small; what is on the way to the selection stays */
function tidy() {
  const keep = ancestry(useAtlas.getState().selected, thingOf);
  overlay.touch(keep, Date.now());
  if (overlay.evict(keep)) changed();
}

/**
 * List the folder `id` stands for (an area, a folder, a folder place) and put its entries into the overlay.
 * Nothing happens while it is listed already and fresh. A folder place shows its folders only.
 */
export async function listFolder(id: string, path: string, force = false) {
  const had = overlay.listing(id);
  if (inflight.has(id) || (!force && had && Date.now() - had.at < FRESH_MS)) return;
  const t = thingOf(id);
  inflight.add(id);
  try {
    const r = await act<{ entries?: Entry[]; truncated?: boolean } | null>('file.list', { path });
    overlay.put(id, Array.isArray(r?.entries) ? r!.entries : [], Date.now(), { dirsOnly: t?.kind === 'place', truncated: !!r?.truncated });
  } catch (e) {
    // remembered as empty for a while, so that the map does not ask again at once
    overlay.put(id, [], Date.now(), { error: message(e) });
    useAtlas.getState().toast(`${t?.name ?? path}: ${message(e)}`, 'warn');
  } finally {
    inflight.delete(id);
  }
  tidy();
  changed();
}

/** a folder that was listed before is listed again when it is selected and its listing is old */
export function refresh(id: string | null) {
  const l = id ? overlay.listing(id) : undefined;
  const path = l && typeof thingOf(id)?.attrs.path === 'string' ? (thingOf(id)!.attrs.path as string) : null;
  if (id && l && path && Date.now() - l.at >= FRESH_MS) void listFolder(id, path);
  else if (id) tidy();
}

/** open the Files panel at a path: the folder it is in, with it marked */
export function showInFiles(path: string) {
  useHandoff.getState().showFile(path);
  useAtlas.getState().openPanel('files');
}

/**
 * A page for an opened file: the first lines of a text file (attrs.head, read with a range request), the picture
 * of an image (attrs.image, a URL of this server) or the start of a PDF or Word file (file.peek). Anything else gets
 * head: null, which the map draws as the outline of a page.
 */
export async function previewFile(id: string, path: string) {
  const key = 'pv:' + id;
  if (inflight.has(key) || overlay.patched(id)) return;
  const kind = fileKind(thingOf(id)?.name ?? path);
  inflight.add(key);
  try {
    const v = `&v=${Number(thingOf(id)?.attrs.modified) || 0}`; // a changed picture is another picture
    if (kind === 'img') overlay.patch(id, { image: contentUrl(path) + v });
    else if (/\.kicad_sch$/i.test(path) && (await drawn(path))) overlay.patch(id, { image: `/api/files/drawing?path=${encodeURIComponent(path)}${v}` });
    else if (kind === 'code') overlay.patch(id, { head: await readHead(path) });
    else if ((kind === 'pdf' || kind === 'doc') && useAtlas.getState().actions.some((a) => a.name === 'file.peek')) {
      const r = await act<{ text?: string; reason?: string } | null>('file.peek', { path, chars: 3000 });
      overlay.patch(id, { head: typeof r?.text === 'string' && r.text.trim() ? r.text.split('\n').slice(0, HEAD_LINES).join('\n') : null });
    } else overlay.patch(id, { head: null });
  } catch {
    overlay.patch(id, { head: null });
  } finally {
    inflight.delete(key);
  }
  changedSoon();
}

/** whether KiCad can draw this schematic; the drawing is ready on the server then */
async function drawn(path: string): Promise<boolean> {
  const r = await fetch(`/api/files/drawing?path=${encodeURIComponent(path)}`, { credentials: 'same-origin' }).catch(() => null);
  void r?.body?.cancel().catch(() => undefined);
  return !!r?.ok;
}

// previews that arrive together are one change of the map
let soon: ReturnType<typeof setTimeout> | undefined;
const changedSoon = () => { soon ??= setTimeout(() => { soon = undefined; changed(); }, 60); };

const THUMB_MB: Partial<Record<ReturnType<typeof fileKind>, number>> = { img: 25, pdf: 15, doc: 15, code: Infinity };
const THUMB_LANES = 2;
let thumbs = 0;

/** the preview for a file's tile, a few at a time; the map asks again for what had to wait */
export async function thumbFile(id: string, path: string) {
  const t = thingOf(id), name = t?.name ?? path, most = THUMB_MB[fileKind(name)];
  if (thumbs >= THUMB_LANES || most === undefined || isSecret(name) || (Number(t?.attrs.size) || 0) > most * 1048576) return;
  if (inflight.has('pv:' + id) || overlay.patched(id)) return;
  thumbs++;
  try { await previewFile(id, path); } finally { thumbs--; }
}

/** the first lines of a text file; null for binary content */
async function readHead(path: string): Promise<string | null> {
  const r = await fetch(contentUrl(path), { credentials: 'same-origin', headers: { Range: `bytes=0-${HEAD_BYTES - 1}` } });
  if (!r.ok || !r.body) return null;
  // a server that ignores the range must not send the whole file: read the first bytes and stop
  const reader = r.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  while (n < HEAD_BYTES) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    parts.push(value);
    n += value.length;
  }
  void reader.cancel().catch(() => undefined);
  const buf = new Uint8Array(Math.min(n, HEAD_BYTES));
  let at = 0;
  for (const p of parts) { const k = Math.min(p.length, buf.length - at); buf.set(p.subarray(0, k), at); at += k; if (at >= buf.length) break; }
  if (buf.includes(0)) return null;
  const lines = new TextDecoder('utf-8').decode(buf).replace(/\r\n?/g, '\n').split('\n');
  if (n >= HEAD_BYTES && lines.length > 1) lines.pop(); // the last line is cut off
  return lines.slice(0, HEAD_LINES).join('\n');
}
