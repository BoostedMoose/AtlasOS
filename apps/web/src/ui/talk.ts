// Which conversation the Chats workspace shows, and what the owner has typed but not sent. Kept outside the panel,
// so a draft survives switching to another conversation, and an agent may open its run from anywhere.
import { create } from 'zustand';
import type { Author, Chat, CoreMessage, Item, ServiceLevel, Session } from '@atlas/protocol';
import { openPanel } from './actions.ts';

export type Conversation =
  | { kind: 'core' }
  | { kind: 'chat'; id: string }
  | { kind: 'run'; id: string }
  | { kind: 'job'; id: string }
  | { kind: 'service'; id: string }
  | { kind: 'new-chat' }
  | { kind: 'new-agent' };

interface Talk {
  /** null: only the list (where there is no room for both) */
  open: Conversation | null;
  /** desktop: the workspace takes the room of the map instead of the side area */
  wide: boolean;
  /** what the list is narrowed to */
  filter: 'all' | 'agents' | 'chats' | 'services' | 'jobs';
  drafts: Record<string, string>;
  show(c: Conversation | null): void;
  setWide(wide: boolean): void;
  setDraft(key: string, text: string): void;
}

const WIDE = 'atlas.chats.narrow';
const startWide = () => { try { return localStorage.getItem(WIDE) !== '1'; } catch { return true; } };

export const useTalk = create<Talk>((set) => ({
  open: null,
  wide: startWide(),
  filter: 'all',
  drafts: {},
  show: (open) => set({ open }),
  setWide: (wide) => {
    set({ wide });
    try { if (wide) localStorage.removeItem(WIDE); else localStorage.setItem(WIDE, '1'); } catch { /* private mode */ }
  },
  setDraft: (key, text) => set((s) => ({ drafts: { ...s.drafts, [key]: text } })),
}));

/** Show a conversation in the Chats workspace, opening the workspace if needed. */
export function openConversation(c: Conversation) {
  useTalk.getState().show(c);
  openPanel('chats');
}

/** Key under which the unsent text and files of a conversation are kept. */
export const draftKey = (c: Conversation): string | null => (c.kind === 'chat' ? `chat:${c.id}` : c.kind === 'run' ? `run:${c.id}` : c.kind === 'core' || c.kind === 'new-chat' ? c.kind : null);

export const openRun = (session: string) => openConversation({ kind: 'run', id: session });

/** What the back gesture of the phone does first while a subagent's transcript is open: back to where it was opened from. */
let leave: (() => void) | null = null;
export function onLeaveTranscript(fn: () => void) {
  leave = fn;
  return () => { if (leave === fn) leave = null; };
}
export function leaveTranscript(): boolean {
  const fn = leave;
  fn?.();
  return !!fn;
}

/** Starting, working or waiting on the owner; everything else is at rest. */
export const isLive = (s: Pick<Session, 'state'>) => s.state === 'starting' || s.state === 'running' || s.state === 'waiting';

/** What a run was asked last, in one line. */
export const lastAsked = (s: Session | undefined) => s?.asked ?? s?.task;

/** Everything somebody asked of a run, the newest last; not what AtlasOS itself or a subagent was told. */
export const promptsOf = (items: Item[]) => items.filter((i) => i.type === 'user' && !i.parentItem && i.from !== 'system' && !!i.text?.trim());

/** Who started or wrote something, as the owner reads it. Undefined on older records: say nothing rather than guess. */
export const authorName = (by: Author | undefined): string | undefined => (by === 'owner' ? 'You' : by === 'core' ? 'Atlas' : by === 'system' ? 'AtlasOS' : undefined);

/** What the key of a connected service allows, in the words of the settings. */
export const LEVEL_NAMES: Record<ServiceLevel, string> = { talk: 'Only talk', read: 'Also look things up', act: 'Also do things' };

/** For a model that is not in the providers' lists: a local one is named by its file ("C:\\models\\qwen-7b.gguf" is "qwen-7b"). */
export const modelFileName = (m: string) => (/[\\/]/.test(m) ? m.split(/[\\/]/).pop()! : m).replace(/(-\d{5}-of-\d{5})?\.gguf$/i, '');

/** "claude-opus-5-5" is said as "opus-5-5" next to the provider's name. */
export const shortModel = (m: string | undefined) => (m ? modelFileName(m).replace(/^claude-/, '') : m);

/** The run or chat an action of Atlas's opened or was about. Only what the message itself names: a wrong link is worse than none. */
export function actionTarget(m: CoreMessage, sessions: Record<string, Session>, chats: Record<string, Chat>): Conversation | null {
  const { opened, params } = m.action ?? {};
  if (opened?.session) return { kind: 'run', id: opened.session };
  if (opened?.chat) return { kind: 'chat', id: opened.chat };
  const p = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
  if (typeof p.session === 'string' && sessions[p.session]) return { kind: 'run', id: p.session };
  if (typeof p.chat === 'string' && chats[p.chat]) return { kind: 'chat', id: p.chat };
  return null;
}

// ── agents started from a form in this browser: the form opens the run itself, so following must not do it twice ──

const starting = new Set<Promise<string | null>>();
export function startingHere(session: Promise<string | null>) {
  starting.add(session);
  void session.finally(() => starting.delete(session));
}
/** Was this session started by a form here? Waits for dispatches still under way. */
export async function startedHere(id: string): Promise<boolean> {
  return (await Promise.all(starting)).includes(id);
}
