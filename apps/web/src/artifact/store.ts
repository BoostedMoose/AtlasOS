// The artifact tile: which one thing (a file, an article, a drawing) lies large over the map, what was open before it,
// and the changes to files that are not saved yet. Those are kept here and not in the editor, so that Atlas can put
// something else into the tile without anything getting lost.
import { create } from 'zustand';
import type { Artifact, Json, Proposal } from '@atlas/protocol';
import { act, onUi, useAtlas } from '../state.ts';

/** changes to a file that are not saved: `base` is the text as it was read, `version` the file it belongs to */
export interface Draft { text: string; base: string; version: string }

/** answer of file.read */
export interface FileText { path: string; name: string; size: number; modified: number; version?: string; text?: string; readOnly?: string; reason?: string; same?: true }

interface TileState {
  current: Artifact | null;
  back: Artifact[];
  drafts: Record<string, Draft>;
  /** the owner wants to close the tile while something is not saved */
  asking: boolean;
  /** what became of Atlas's last proposal for a file */
  verdict: Record<string, 'accepted' | 'discarded'>;
  readOnly: boolean;
  /** text marked in the tile, for "translate this" */
  selected: string;
  /** how often Atlas has put something here */
  byAtlas: number;
  /** the encyclopedia page the owner has come to by following links */
  page: { title: string; url: string } | null;
}

const CLOSED = { current: null, back: [], asking: false, readOnly: false, selected: '', page: null };
export const useTile = create<TileState>(() => ({ ...CLOSED, drafts: {}, verdict: {}, byAtlas: 0 }));

const sameThing = (a: Artifact, b: Artifact) => (a.kind === 'file' && b.kind === 'file' ? a.path === b.path
  : a.kind === 'article' && b.kind === 'article' ? a.url === b.url
    : a.kind === 'sheet' && b.kind === 'sheet' && a.sheet.id === b.sheet.id);

export function openArtifact(a: Artifact) {
  const { current, back } = useTile.getState();
  const again = !!current && sameThing(current, a);
  useTile.setState({
    current: a, asking: false, ...(again ? {} : { readOnly: false, selected: '', page: null }),
    back: current && !again ? [...back, current].slice(-20) : back,
  });
}

/** replace what is shown without a step back to it (a drawing that was kept, a proposal that was answered) */
export const updateArtifact = (a: Artifact) => useTile.setState({ current: a });

export function previousArtifact() {
  const { back } = useTile.getState();
  if (back.length) useTile.setState({ ...CLOSED, current: back[back.length - 1], back: back.slice(0, -1) });
}

/** Close the tile; with changes that are not saved it asks first. */
export function closeArtifact() {
  const s = useTile.getState();
  if (!s.current) return;
  if (Object.keys(s.drafts).length) useTile.setState({ asking: true });
  else useTile.setState(CLOSED);
}

/** Close it although something is not saved: the changes are gone. */
export const discardAndClose = () => useTile.setState({ ...CLOSED, drafts: {} });

export const setDraft = (path: string, draft: Draft | null) => useTile.setState((s) => {
  const { [path]: _was, ...drafts } = s.drafts;
  return { drafts: draft && draft.text !== draft.base ? { ...drafts, [path]: draft } : drafts };
});

export interface Saved { version: string; text: string; size: number; modified: number }

/** Save the changes to a file. false: the file is another one by now, nothing was saved. `before` runs before the draft
 *  goes: whoever shows the file has the new text by then, and the cursor stays where it is. */
export async function saveDraft(path: string, before?: (s: Saved) => void): Promise<Saved | false> {
  const d = useTile.getState().drafts[path];
  if (!d) return false;
  const r = await act<{ saved: boolean; version: string; size: number; modified: number }>('file.write', { path, text: d.text, version: d.version });
  if (!r.saved) return false;
  const saved = { version: r.version, text: d.text, size: r.size, modified: r.modified };
  before?.(saved);
  // what was typed while it was saved is still to be saved
  const now = useTile.getState().drafts[path];
  setDraft(path, now ? { text: now.text, base: d.text, version: r.version } : null);
  return saved;
}

/** what Ctrl + S does now; set by the text file in the tile */
export const keys: { save: (() => void) | null } = { save: null };

export function answerProposal(path: string, verdict: 'accepted' | 'discarded') {
  const { current } = useTile.getState();
  useTile.setState((s) => ({ verdict: { ...s.verdict, [path]: verdict } }));
  if (current?.kind === 'file' && current.path === path) updateArtifact({ kind: 'file', path });
}

/** For core.say: what lies in front of the owner, so that "this" means something to Atlas. */
export function tileView(): { view?: Record<string, Json> } {
  const s = useTile.getState(), a = s.current;
  if (!a) return {};
  const selected: Record<string, Json> = s.selected.trim() ? { selected: s.selected.slice(0, 1500) } : {};
  if (a.kind === 'file') {
    const proposal = a.proposal ? 'open' : s.verdict[a.path];
    return { view: { kind: 'file', path: a.path, ...(s.drafts[a.path] ? { unsaved: true } : {}), ...(s.readOnly ? { readOnly: true } : {}), ...(proposal ? { proposal } : {}), ...selected } };
  }
  if (a.kind === 'article') return { view: { kind: 'article', title: s.page?.title ?? a.title, url: s.page?.url ?? a.url, ...selected } };
  return { view: { kind: 'sheet', id: a.sheet.id, title: a.sheet.title, ...(a.temporary ? { temporary: true } : {}), ...selected } };
}

/** What a call of Atlas put into the tile, read from the call itself: the conversation can show it again later. */
export function artifactOf(name: string | undefined, params: Json | undefined, id: string, ts: number): Artifact | undefined {
  const p = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
  if (name === 'artifact.open' && typeof p.path === 'string') return { kind: 'file', path: p.path };
  if (name === 'file.propose' && typeof p.path === 'string') {
    return { kind: 'file', path: p.path, ...(Array.isArray(p.edits) ? { proposal: { id, edits: p.edits as unknown as Proposal['edits'], ...(typeof p.note === 'string' ? { note: p.note } : {}) } } : {}) };
  }
  if (name === 'artifact.draw' && typeof p.template === 'string' && p.content !== undefined) {
    const text = p.content && typeof p.content === 'object' && !Array.isArray(p.content) && p.template === 'notes' ? p.content.text ?? p.content.content ?? p.content.markdown : undefined;
    let content = text ?? p.content;
    if (typeof content === 'string' && p.template !== 'notes') try { content = JSON.parse(content) as Json; } catch { /* the sheet says what is wrong */ }
    return { kind: 'sheet', temporary: true, sheet: { id, template: p.template as never, title: String(p.title ?? ''), thing: '', author: 'Atlas', updatedAt: ts, content } };
  }
  return undefined;
}

// Atlas puts something into the tile
onUi((c) => { if (c.c === 'artifact') { openArtifact(c.artifact); useTile.setState((s) => ({ byAtlas: s.byAtlas + 1 })); } });

/** The owner turns to a panel: the tile makes room for it. Atlas's own conversation lies over the tile. */
export function makeRoom(panel?: string | null) {
  if (panel === 'core' || !useTile.getState().current) return;
  closeArtifact();
}

if (typeof addEventListener === 'function') addEventListener('beforeunload', (e) => { if (Object.keys(useTile.getState().drafts).length) e.preventDefault(); });
