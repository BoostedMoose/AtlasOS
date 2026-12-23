// Which Settings page is open, and what it was opened for (another page may send the owner on with a task,
// and the search sends them to one card).
import { create } from 'zustand';
import { openPanel } from '../../ui/actions.ts';

export type PageId =
  | 'start' | 'core' | 'models' | 'agents' | 'connections' | 'rules' | 'places' | 'apps' | 'resources' | 'knowledge' | 'machines'
  | 'access' | 'notifications' | 'storage' | 'advanced';

/** ids of pages that are now part of another one; they still lead there */
const MOVED = { corepermissions: 'core', modules: 'advanced', file: 'advanced' } as const;
export type AnyPageId = PageId | keyof typeof MOVED;

const current = (id: AnyPageId): PageId => (id in MOVED ? MOVED[id as keyof typeof MOVED] : (id as PageId));

/** what the page should do on arrival: open the add form, run detection */
export type Intent = 'add' | 'detect' | null;

/** the card to show and mark on arrival; `n` tells two visits to the same card apart */
export interface Seek { card: string; n: number }

const saved = (() => {
  try {
    const id = sessionStorage.getItem('atlas.settings.page') as AnyPageId | null;
    return id ? current(id) : null;
  } catch { return null; }
})();

interface Nav {
  page: PageId | null;
  intent: Intent;
  seek: Seek | null;
  go(page: AnyPageId | null, intent?: Intent, card?: string): void;
  done(): void;
  found(): void;
}

let visits = 0;

export const useNav = create<Nav>((set) => ({
  page: saved,
  intent: null,
  seek: null,
  go: (to, intent = null, card) => {
    const page = to ? current(to) : null;
    try { if (page) sessionStorage.setItem('atlas.settings.page', page); else sessionStorage.removeItem('atlas.settings.page'); } catch { /* private mode */ }
    set({ page, intent, seek: card ? { card, n: ++visits } : null });
  },
  done: () => set({ intent: null }),
  found: () => set({ seek: null }),
}));

/** Open Settings on one page from anywhere else in the app. */
export function openSettings(page: AnyPageId, intent: Intent = null, card?: string) {
  useNav.getState().go(page, intent, card);
  openPanel('settings');
}
