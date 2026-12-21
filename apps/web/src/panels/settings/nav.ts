// Which Settings page is open, and what it was opened for (another page may send the owner on with a task).
import { create } from 'zustand';

export type PageId =
  | 'start' | 'places' | 'machines' | 'apps' | 'agents' | 'corepermissions' | 'knowledge' | 'access' | 'notifications' | 'rules' | 'modules' | 'file';

/** what the page should do on arrival: open the add form, run detection */
export type Intent = 'add' | 'detect' | null;

const saved = (() => {
  try { return (sessionStorage.getItem('atlas.settings.page') as PageId | null) ?? null; } catch { return null; }
})();

export const useNav = create<{ page: PageId | null; intent: Intent; go(page: PageId | null, intent?: Intent): void; done(): void }>((set) => ({
  page: saved,
  intent: null,
  go: (page, intent = null) => {
    try { if (page) sessionStorage.setItem('atlas.settings.page', page); else sessionStorage.removeItem('atlas.settings.page'); } catch { /* private mode */ }
    set({ page, intent });
  },
  done: () => set({ intent: null }),
}));
