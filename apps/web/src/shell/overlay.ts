// What the map lists on demand in this page: any folder of the machine (fs.list; an older server: folders inside places,
// file.list), and the first lines or the picture of a file in a place. None of it enters the store (state.ts): the map
// merges it into the things it draws (AtlasMap), the context panel and the trail look things up here when the store
// does not know them.
import { create } from 'zustand';
import type { AtlasEvent, Thing } from '@atlas/protocol';
import { verbOf } from '@atlas/protocol';
import { norm } from '../map/paths.ts';
import { ancestry, between, Listings, pathOf, Queue, within, type Entry } from '../map/world-listing.ts';
import { act, useAtlas } from '../state.ts';
import { useHandoff } from '../ui/bus.ts';
import { fileKind, isSecret, message } from '../ui/index.tsx';

// the Files panel's preview route (panels/files contentUrl); not imported from there: the shell loads this module
// before the panel registry, and the panel module would pull the registry in half-built
const contentUrl = (path: string) => `/api/files/content?path=${encodeURIComponent(path)}`;

export const overlay = new Listings();

/** the overlay's version, for whoever has to follow it (the map, React views) */
export const useOverlay = create<{ version: number }>(() => ({ version: 0 }));
const changed = () => useOverlay.setState({ version: overlay.version });
// what arrives together is one change of the map
let soon: ReturnType<typeof setTimeout> | undefined;
const changedSoon = () => { soon ??= setTimeout(() => { soon = undefined; changed(); }, 60); };

const known = (id: string): Thing | undefined => useAtlas.getState().things[id] ?? overlay.get(id);
/** a thing of the store or, failing that, a folder or file the map listed or only passes through */
export const thingOf = (id: string | null | undefined): Thing | undefined => (id ? known(id) ?? between(id, known) : undefined);

/** the same for React: follows the store and the overlay */
export function useThing(id: string | null | undefined): Thing | undefined {
  useOverlay((s) => s.version);
  useAtlas((s) => (id ? s.things[id] : undefined));
  return thingOf(id);
}

/** a listing is asked for again when the folder is opened after this long */
const FRESH_MS = 60_000;
/** and after this long when it could not be read; a little less than the pause after which the map asks again */
const RETRY_MS = 9000;
/** a folder an agent works in is read again at most this often */
const CALM_MS = 5000;
/** the start of a text file that is read for its page on the map */
const HEAD_BYTES = 4096;
const HEAD_LINES = 80;
const inflight = new Set<string>();
const queue = new Queue();

/** keep the overlay small; what is on the way to the selection or to what fills the view stays */
function tidy() {
  const now = Date.now(), keep = [...ancestry(useAtlas.getState().selected, thingOf), ...inView];
  overlay.touch(keep, now);
  if (overlay.evict(keep, now)) changedSoon();
}
let inView: string[] = [];
/** the way to what fills the view: its listings are kept */
export function keepInView(ids: string[]) { inView = ids; overlay.touch(ids, Date.now()); }

/** the server cannot list folders outside places */
let old = false;
async function read(path: string): Promise<{ entries: Entry[]; total: number }> {
  type Answer = { entries?: Entry[]; total?: number; truncated?: boolean } | null;
  const made = (r: Answer) => { const entries = Array.isArray(r?.entries) ? r.entries : []; return { entries, total: Number(r?.total) || entries.length }; };
  if (!old) {
    try { return made(await act<Answer>('fs.list', { path })); } catch (e) {
      const why = message(e);
      if (/^Unknown action/i.test(why)) old = true;
      // refused here, but it may lie in a place; the first reason is the one to tell
      try { return made(await act<Answer>('file.list', { path })); } catch (e2) { throw old ? e2 : e; }
    }
  }
  return made(await act<Answer>('file.list', { path }));
}

/**
 * List the folder `id` stands for (a drive, a pin, a place, a project, an area, a folder) and put its entries into the
 * overlay. Nothing happens while it is listed and fresh.
 */
export function listFolder(id: string, path: string, force = false) {
  const had = overlay.listing(id);
  overlay.touch([id], Date.now());
  if (!force && had && Date.now() - had.at < (had.read ? FRESH_MS : RETRY_MS)) return;
  // the map compares paths in lower case; the thing knows how its path is written
  const real = pathOf(thingOf(id)) ?? (path || '/');
  queue.add(id, real, async () => {
    let entries: Entry[] = [], total = 0, error: string | undefined;
    try { ({ entries, total } = await read(real)); } catch (e) { error = message(e); }
    const t = thingOf(id), now = Date.now();
    if (!t) return;
    const server = (x: string) => useAtlas.getState().things[x];
    if (error) overlay.fail(t, real, error, now, server);
    else overlay.put(t, real, entries, now, server, { total });
    // the map asks on its own for all it shows; only what the owner went to is worth a message
    if (error && useAtlas.getState().selected === id) useAtlas.getState().toast(`${t.name}: ${error}`, 'warn');
    tidy();
    changedSoon();
  }, force);
}

// what failed while the connection was gone is asked for again at once, what was in view last first
useAtlas.subscribe((s, prev) => {
  if (s.connection === 'online' && prev.connection !== 'online') for (const f of overlay.failed()) listFolder(f.id, f.path, true);
});

/** a folder that was listed before is listed again when it is selected and its listing is old */
export function refresh(id: string | null) {
  const l = id ? overlay.listing(id) : undefined;
  if (id && l && Date.now() - l.at >= (l.read ? FRESH_MS : RETRY_MS)) listFolder(id, l.path);
  else if (id) tidy();
}

const due = new Map<string, ReturnType<typeof setTimeout>>();
/** files changed or an agent wrote one: the listed folders around them are read again */
export function followFiles(e: AtlasEvent) {
  const d = e.data ?? {};
  const list = e.type === 'file.changed' ? d.paths : e.type === 'agent.tool' && (d.verb ?? verbOf(typeof d.tool === 'string' ? d.tool : undefined)) === 'edit' ? d.files : null;
  if (!Array.isArray(list)) return;
  const before = overlay.version;
  for (const path of list) {
    if (typeof path !== 'string' || !/^([a-z]:|[\\/])/i.test(path)) continue;
    for (const f of overlay.wrote(path, e.ts)) {
      const id = f.id;
      if (due.has(id) && !f.news) continue;
      clearTimeout(due.get(id));
      const wait = f.news ? 500 : Math.max(500, CALM_MS - (Date.now() - (overlay.listing(id)?.at ?? 0)));
      due.set(id, setTimeout(() => { due.delete(id); if (overlay.listing(id)) listFolder(id, f.path, true); }, wait));
    }
  }
  if (overlay.version !== before) changedSoon();
}

// previews are read through the places' own route: outside of them there are none
let placesOf: unknown, places: string[] = [];
function inPlace(path: string): boolean {
  const { things } = useAtlas.getState();
  if (things !== placesOf) {
    placesOf = things;
    places = Object.values(things).filter((t) => t.kind === 'place' || t.kind === 'project').flatMap((t) => (typeof t.attrs.path === 'string' ? [norm(t.attrs.path)] : []));
  }
  return within(path, places);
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
  path = pathOf(thingOf(id)) ?? path;
  const name = thingOf(id)?.name ?? path, kind = fileKind(name);
  if (isSecret(name) || !inPlace(path)) { overlay.patch(id, { head: null }); return changedSoon(); }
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

const THUMB_MB: Partial<Record<ReturnType<typeof fileKind>, number>> = { img: 25, pdf: 15, doc: 15, code: Infinity };
const THUMB_LANES = 2;
let thumbs = 0;

/** the preview for a file's tile, a few at a time; the map asks again for what had to wait */
export async function thumbFile(id: string, path: string) {
  const t = thingOf(id), name = t?.name ?? path, most = THUMB_MB[fileKind(name)];
  if (thumbs >= THUMB_LANES || most === undefined || isSecret(name) || !inPlace(path) || (Number(t?.attrs.size) || 0) > most * 1048576) return;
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
