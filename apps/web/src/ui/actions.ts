// Calling actions from the UI: every failure reaches the owner as a toast with the server's message.
import type { AppThrough, Thing } from '@atlas/protocol';
import { makeRoom } from '../artifact/store.ts';
import { PHONE, smallScreen } from '../prefs.ts';
import { act, useAtlas } from '../state.ts';
import { appAddress, isLocal } from './appaddress.ts';
import { closeApp, showApp, useAppFrame } from './appframe.ts';

/** Call an action; show the server's message if it fails, and an optional confirmation when it works. Rejects on failure. */
export async function call<T = unknown>(name: string, params: Record<string, unknown> = {}, okText?: string): Promise<T> {
  try {
    const result = await act<T>(name, params);
    if (okText) useAtlas.getState().toast(okText, 'ok');
    return result;
  } catch (e) {
    useAtlas.getState().toast(message(e), 'bad');
    throw e;
  }
}

/** Same as call(), but swallows the rejection after it was shown (for click handlers). */
export const fire = (name: string, params: Record<string, unknown> = {}, okText?: string) => call(name, params, okText).catch(() => undefined);

export const message = (e: unknown) => (e instanceof Error ? e.message : String(e)) || 'Failed';

/** Select a thing: the map flies there and the side area shows what it is. */
export function go(id: string | null) {
  makeRoom();
  useAtlas.setState({ selected: id, panel: null });
}

/** Open a dock panel, optionally about a thing. */
export function openPanel(panel: string | null, thing?: string) {
  if (panel) makeRoom(panel);
  useAtlas.getState().openPanel(panel, thing);
}

/** The address of an app for this browser. */
export const reachable = (url: string, local = true, through?: AppThrough): string => (local ? appAddress(url, location, through) : url);

/** Where this browser finds an app. */
export async function addressOf(id: string): Promise<string> {
  const r = await act<{ url: string; local?: boolean; through?: AppThrough }>('app.open', { app: id });
  return reachable(r.url, r.local !== false, r.through);
}

/** Apps lie over the map in the same window on a phone and in the app on the home screen, if they come through AtlasOS. */
export function framesHere(app: Thing | undefined): boolean {
  const alone = matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
  return !!app?.attrs.inside && !isLocal(location.hostname) && (alone || smallScreen() || matchMedia(PHONE).matches);
}

/** Open an app, started first when it does not run: over the map (shell/AppFrame.tsx) or in a window of its own. */
export function openApp(app: Thing | string) {
  const { things } = useAtlas.getState();
  const id = typeof app === 'string' ? app : app.id;
  if (!framesHere(things[id])) return void openWindow(id);
  // one that does not run any more makes room without a question
  const open = useAppFrame.getState().app;
  if (open && open !== id && things[open]?.state !== 'running') closeApp();
  showApp(id, true);
}

/** End an app. Its window over the map goes with it, once it has really ended. */
export async function stopApp(id: string) {
  try { await call('app.stop', { app: id }); } catch { return; }
  if (useAppFrame.getState().app === id) closeApp();
}

/** The window opens right away (browsers block those opened later) and gets its address once the app runs. */
export async function openWindow(id: string) {
  const win = window.open('about:blank', '_blank');
  try {
    const t = useAtlas.getState().things[id];
    if (t?.state === 'starting' || (t?.state === 'stopped' && t.attrs.startable)) {
      if (win) win.document.body.textContent = `Starting ${t.name}…`;
      const r = t.state === 'stopped' ? await act<{ status?: string; message?: string } | null>('app.start', { app: id }) : null;
      if (r?.status === 'asked') throw new Error(r.message);
      // that it ended instead is announced already (shell/Toasts.tsx)
      if (!await runs(id)) return void win?.close();
    }
    const address = await addressOf(id);
    if (win) win.location.href = address;
    else window.open(address, '_blank');
  } catch (e) {
    win?.close();
    useAtlas.getState().toast(message(e), 'bad');
  }
}

/** Whether the app got to run, once that is known. What the server says about its start may arrive a moment after the answer. */
function runs(id: string): Promise<boolean> {
  return new Promise((ok) => {
    let begun = false;
    const look = () => {
      const t = useAtlas.getState().things[id];
      if (t?.state === 'starting') begun = true;
      if (t && t.state !== 'running' && (t.state !== 'stopped' || !begun)) return;
      off();
      clearTimeout(late);
      ok(t?.state === 'running');
    };
    const off = useAtlas.subscribe(look);
    // it may wait first until the local model has left the GPU
    const late = setTimeout(() => { begun = true; look(); }, 60_000);
    look();
  });
}
