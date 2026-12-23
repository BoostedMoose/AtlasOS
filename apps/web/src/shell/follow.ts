// A new agent, or a chat Atlas started, is shown as soon as it appears (preference "followNewAgents"): an agent on the
// map with its run beside it, or in the Chats workspace if that is open. Not while the owner
// is writing somewhere the switch would take the text away from, or Atlas is still answering. Then, and with the preference
// off, a note offers it.
import { useEffect } from 'react';
import { usePrefs } from '../prefs.ts';
import { onNewChat, onNewSession, useAtlas } from '../state.ts';
import { go, sessionName } from '../ui/index.tsx';
import { isLive, openConversation, startedHere } from '../ui/talk.ts';
import type { Conversation } from '../ui/talk.ts';
import { useTile } from '../artifact/store.ts';
import { notify } from './Toasts.tsx';

/** Would opening another panel now interrupt the owner's writing? The composers keep their drafts, forms do not. */
function ownerIsWriting(): boolean {
  if (useAtlas.getState().panel === 'settings' || useTile.getState().current) return true; // reading something large counts
  const el = document.activeElement;
  if (el instanceof HTMLElement && el.matches('input:not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable=true]')) {
    if (el.closest('.coredock')) return false; // stays where it is, with the text and the focus
    if (!el.closest('.sheetin')) return true;
    if ((el as HTMLInputElement).value) return true;
  }
  return [...document.querySelectorAll<HTMLTextAreaElement>('.side textarea, .sheetbody textarea')].some((t) => !t.closest('.composer') && t.value.trim() !== '');
}

/** Atlas is still answering: switching now would take its thread away mid-answer */
function coreAnswering(): boolean {
  const s = useAtlas.getState();
  return s.coreState ? s.coreState.busy : s.core.some((m) => m.role === 'core' && !m.done);
}

function show(c: Conversation, t1: string, t2: string) {
  const open = () => (c.kind === 'run' && useAtlas.getState().panel !== 'chats' ? go(`agent:${c.id}`) : openConversation(c));
  if (usePrefs.getState().followNewAgents && !ownerIsWriting() && !coreAnswering()) open();
  else notify({ t1, t2, tone: 'ok', ttl: 15_000, action: { label: 'Watch', run: open } });
}

export function useFollow() {
  useEffect(() => {
    const offs = [
      onNewSession(async (s) => {
        if (!s.controllable || !isLive(s) || (await startedHere(s.id))) return;
        show({ kind: 'run', id: s.id }, s.startedBy === 'core' ? 'Atlas started an agent' : 'Agent started', [s.title || sessionName(s), s.task].filter(Boolean).join(': '));
      }),
      onNewChat((c) => {
        if (c.startedBy === 'core') show({ kind: 'chat', id: c.id }, 'Atlas started a chat', c.title);
      }),
    ];
    return () => { for (const off of offs) off(); };
  }, []);
}
