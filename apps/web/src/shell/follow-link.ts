// Follows the link of a notification: from the address when it opened the app, from the service worker when the app was open.
import { useEffect, useRef, useState } from 'react';
import { useAtlas } from '../state.ts';
import { go } from '../ui/index.tsx';
import { openAttention, useLinked } from '../ui/attention.ts';
import { openRun } from '../ui/talk.ts';
import { parseLink, withoutLink } from './link.ts';
import type { Link } from './link.ts';
import { notify } from './Toasts.tsx';

/** After a phone wakes up the list is as old as its last connection; an item counts as answered only after this long online. */
const ANSWERED_MS = 4000;

export function useLinks() {
  const [link, setLink] = useState<Link | null>(() => parseLink(location.href));
  const online = useAtlas((s) => s.connection === 'online');
  const thing = useAtlas((s) => (link?.to === 'thing' ? s.things[link.id] : undefined));
  const linked = useLinked((s) => s.id);
  const listed = useAtlas((s) => !!linked && s.attention.some((a) => a.id === linked));

  useEffect(() => {
    if (link && location.search) history.replaceState(history.state, '', withoutLink(location.href));
  }, []);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onMessage = (e: MessageEvent) => {
      const data = e.data as { type?: string; url?: string } | null;
      if (data?.type === 'atlas-open' && data.url) setLink(parseLink(data.url));
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    navigator.serviceWorker.startMessages();
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, []);

  useEffect(() => {
    if (!link || !online) return;
    if (link.to === 'thing' && !thing) return;
    if (link.to === 'attention') openAttention(link.id);
    else if (link.to === 'run') openRun(link.id);
    else go(link.id);
    setLink(null);
  }, [link, online, thing]);

  const seen = useRef<string | null>(null);
  useEffect(() => {
    if (!linked) return;
    if (listed) { seen.current = linked; return; }
    if (seen.current === linked) { useLinked.setState({ id: null }); return; } // answered here
    if (!online) return;
    const t = setTimeout(() => {
      useLinked.setState({ id: null });
      notify({ t1: 'Already settled', t2: 'What this notification was about is not open any more.', tone: 'teal' });
    }, ANSWERED_MS);
    return () => clearTimeout(t);
  }, [linked, listed, online]);
}
