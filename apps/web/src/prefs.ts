// View preferences of this browser (not of the server): kept in localStorage.
import { create } from 'zustand';
import { ALL_LINES, linesFrom } from './map/links-rules.ts';
import type { Lines } from './map/links-rules.ts';

export interface Prefs {
  /** open the live view of an agent as soon as it starts */
  followNewAgents: boolean;
  /** show reasoning unfolded; as it comes it is one line that can be opened */
  reasoningOpen: boolean;
  /** Enter sends (else it starts a new line and the button sends); null: by device, a touch screen starts a new line */
  enterSends: boolean | null;
  /** the map goes along with an agent: keep its subagents in view too */
  followSubagents: boolean;
  /** the card on the map with what the chosen agent does is open; else a small button stands for it */
  agentCard: boolean;
  /** the kinds of relation lines the map draws (map/links-rules.ts) */
  lines: Lines;
}

const KEY = 'atlas.prefs';
const DEFAULTS: Prefs = { followNewAgents: true, reasoningOpen: false, enterSends: null, followSubagents: false, agentCard: true, lines: ALL_LINES };
/** 2: reasoning is folded unless the owner says otherwise. Before, every saved choice carried the old default along. */
const VERSION = 2;

function load(): Prefs {
  try {
    const { v, ...saved } = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Prefs> & { v?: number };
    if ((v ?? 1) < 2) delete saved.reasoningOpen;
    return { ...DEFAULTS, ...saved, lines: linesFrom(saved.lines) };
  } catch { return DEFAULTS; }
}

/** A screen without a mouse or a keyboard of its own: its Enter key cannot be shifted. */
export const touchOnly = () => matchMedia('(hover: none) and (pointer: coarse)').matches;
/** a window as narrow as a phone gets the phone layout */
export const PHONE = '(max-width: 760px)';
/** a phone, also when it is held sideways: by the screen, not the window, which a keyboard makes smaller */
export const smallScreen = () => touchOnly() && Math.min(screen.width, screen.height) <= 500;

export const usePrefs = create<Prefs & { setPref<K extends keyof Prefs>(key: K, value: Prefs[K]): void }>((set, get) => ({
  ...load(),
  setPref: (key, value) => {
    set({ [key]: value } as Partial<Prefs>);
    const { followNewAgents, reasoningOpen, enterSends, followSubagents, agentCard, lines } = get();
    try { localStorage.setItem(KEY, JSON.stringify({ v: VERSION, followNewAgents, reasoningOpen, enterSends, followSubagents, agentCard, lines })); } catch { /* private mode: for this tab only */ }
  },
}));
