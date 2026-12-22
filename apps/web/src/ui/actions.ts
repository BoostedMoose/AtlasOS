// Calling actions from the UI: every failure reaches the owner as a toast with the server's message.
import type { Thing } from '@atlas/protocol';
import { makeRoom } from '../artifact/store.ts';
import { act, useAtlas } from '../state.ts';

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

/** URLs of apps on this machine name localhost; from the phone that must be the host the page was opened under. */
export function reachable(url: string, local = true): string {
  if (!local) return url;
  try {
    const u = new URL(url, location.href);
    if (['localhost', '127.0.0.1', '[::1]', '0.0.0.0'].includes(u.hostname) && !['localhost', '127.0.0.1'].includes(location.hostname)) {
      u.hostname = location.hostname;
    }
    return u.toString();
  } catch {
    return url;
  }
}

/**
 * Open an app: `app.open` may start it first. A window is opened right away (phones block windows opened later)
 * and pointed at the URL once the server answers.
 */
export async function openApp(app: Thing | string) {
  const id = typeof app === 'string' ? app : app.id;
  const thing = typeof app === 'string' ? useAtlas.getState().things[app] : app;
  const win = window.open('about:blank', '_blank');
  try {
    const r = await act<{ url?: string; local?: boolean } | string | null>('app.open', { app: id });
    const url = typeof r === 'string' ? r : r?.url ?? (thing?.attrs.url as string | undefined);
    const local = typeof r === 'object' && r ? r.local ?? !!thing?.attrs.local : true;
    if (!url) { win?.close(); return; }
    const target = reachable(url, local !== false);
    if (win) win.location.href = target;
    else window.open(target, '_blank');
  } catch (e) {
    win?.close();
    useAtlas.getState().toast(message(e), 'bad');
  }
}
