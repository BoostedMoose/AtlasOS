// After the connection was lost and is there again: says so when AtlasOS was restarted, and loads the page anew when
// there is a newer interface. What was typed and what was open is kept over that.
import { useEffect } from 'react';
import { onBack, useAtlas } from '../state.ts';
import type { Back } from '../state.ts';
import { useTile } from '../artifact/store.ts';
import { anyDraftFiles } from '../ui/attachments.tsx';
import { fmtDur } from '../ui/format.ts';
import { useTalk } from '../ui/talk.ts';
import type { Conversation } from '../ui/talk.ts';
import { assetsOf } from './assets.ts';
import { notify } from './Toasts.tsx';

/** what this page was built from; read before anything is loaded later on */
const MINE = assetsOf(document.documentElement.outerHTML);
const KEY = 'atlas.comeback';

interface Kept { at: number; assets: string; back: Back; drafts: Record<string, string>; open: Conversation | null; panel: string | null; selected: string | null }

/** The files of the interface the server has now, if they are others than those of this page. */
async function newer(): Promise<string | null> {
  if (!MINE) return null;
  try {
    const res = await fetch('/', { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
    const now = res.ok ? assetsOf(await res.text()) : '';
    return now && now !== MINE ? now : null;
  } catch { return null; } // gone again: the next connection asks once more
}

/** Something would be lost by loading the page anew: files not sent, a file edited in the tile, a field being filled in. */
function unsaved(): boolean {
  if (anyDraftFiles() || Object.keys(useTile.getState().drafts).length) return true;
  const el = document.activeElement;
  if (!(el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !/^(checkbox|radio|range|button|search)$/.test(el.type)))) return false;
  return !!el.value && !Object.values(useTalk.getState().drafts).includes(el.value);
}

function reload(assets: string, back: Back) {
  const { panel, selected } = useAtlas.getState(), { drafts, open } = useTalk.getState();
  try { sessionStorage.setItem(KEY, JSON.stringify({ at: Date.now(), assets, back, drafts, open, panel, selected } satisfies Kept)); } catch { /* private mode: it opens at the beginning */ }
  location.reload();
}

/** What the page put aside before it was loaded anew; once only. */
function kept(): Kept | null {
  try {
    const k = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Kept | null;
    sessionStorage.removeItem(KEY);
    return k && Date.now() - k.at < 120_000 ? k : null;
  } catch { return null; }
}

/** Said a moment after the connection: by then it is known how the local model is. */
function say(back: Back, fresh: boolean) {
  if (!back.restarted && !fresh) return;
  setTimeout(() => {
    const model = Object.values(useAtlas.getState().things).find((t) => t.kind === 'model' && t.attrs.loaded === false && !/switched off/.test(t.summary ?? '')); // off is as the owner wants it
    notify({
      key: 'comeback', tone: 'ok', ttl: 8000,
      t1: back.restarted ? `AtlasOS is back${back.took ? ` after ${fmtDur(back.took)}` : ''}${fresh ? ', with a new interface' : ''}` : 'The interface was updated',
      t2: back.restarted ? model?.summary : undefined,
    });
  }, 900);
}

let restored: Kept | null | undefined;

export function useReturn() {
  const online = useAtlas((s) => s.connection === 'online');
  useEffect(() => {
    if (restored !== undefined) return;
    restored = kept();
    if (!restored) return;
    const { drafts, open, panel, selected } = restored;
    useTalk.setState({ drafts, open });
    useAtlas.setState({ panel, selected });
  }, []);
  useEffect(() => {
    if (!online || !restored) return;
    const { back, assets } = restored;
    say(back, assets === MINE);
    restored = null;
  }, [online]);
  useEffect(() => onBack((back) => {
    void newer().then((assets) => {
      if (!assets) return say(back, false);
      if (!unsaved()) return reload(assets, back);
      notify({ key: 'comeback', tone: 'teal', ttl: 0, t1: `${back.restarted ? 'AtlasOS is back, with' : 'There is'} a new interface`, t2: 'Send or save what you are writing first', action: { label: 'Load it', run: () => reload(assets, back) } });
    });
  }), []);
}
