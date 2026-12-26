// The app that lies over the map in the same window (shell/AppFrame.tsx): one at a time, since a cookie of this browser
// says which app the server passes on (server: modules/apps/through.ts). Put away it goes on and comes back as it was.
import { create } from 'zustand';

interface AppFrameState {
  /** thing id */
  app: string | null;
  /** false: put away, the map is seen */
  shown: boolean;
  /** the owner opened it: it is started if it does not run. Never set for a page Atlas asks to show */
  start: boolean;
  /** another app that wants its place; the owner is asked */
  next: string | null;
}

const NONE: AppFrameState = { app: null, shown: false, start: false, next: null };
export const useAppFrame = create<AppFrameState>(() => NONE);

export function showApp(app: string, start = false) {
  const now = useAppFrame.getState().app;
  useAppFrame.setState(now && now !== app ? { shown: true, next: app, start } : { app, shown: true, next: null, start });
}
/** The answer to `next`: it takes the place of the app that is open, or that one stays. */
export function takeNext(yes: boolean) {
  const { next, start } = useAppFrame.getState();
  useAppFrame.setState(yes && next ? { app: next, next: null, start } : { next: null, start: false });
}
export const started = () => useAppFrame.setState({ start: false });
export const minimizeApp = () => useAppFrame.setState({ shown: false, next: null, start: false });
/** The window goes, the app itself keeps running. */
export const closeApp = () => useAppFrame.setState(NONE);
