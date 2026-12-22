// View preferences of this browser (not of the server): kept in localStorage.
import { create } from 'zustand';

export interface Prefs {
  /** open the live view of an agent as soon as it starts */
  followNewAgents: boolean;
  /** show reasoning unfolded instead of as one line */
  reasoningOpen: boolean;
  /** Enter sends (else it starts a new line and the button sends); null: by device, a touch screen starts a new line */
  enterSends: boolean | null;
}

const KEY = 'atlas.prefs';
const DEFAULTS: Prefs = { followNewAgents: true, reasoningOpen: true, enterSends: null };

function load(): Prefs {
  try { return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Prefs>) }; } catch { return DEFAULTS; }
}

/** A screen without a mouse or a keyboard of its own: its Enter key cannot be shifted. */
export const touchOnly = () => matchMedia('(hover: none) and (pointer: coarse)').matches;
/** a phone, also when it is held sideways: by the screen, not the window, which a keyboard makes smaller */
export const smallScreen = () => touchOnly() && Math.min(screen.width, screen.height) <= 500;

export const usePrefs = create<Prefs & { setPref<K extends keyof Prefs>(key: K, value: Prefs[K]): void }>((set, get) => ({
  ...load(),
  setPref: (key, value) => {
    set({ [key]: value } as Partial<Prefs>);
    const { followNewAgents, reasoningOpen, enterSends } = get();
    try { localStorage.setItem(KEY, JSON.stringify({ followNewAgents, reasoningOpen, enterSends })); } catch { /* private mode: for this tab only */ }
  },
}));
