// AtlasOS service worker: push notifications and tap handling. It caches nothing: live data makes a stale shell worse than none.
const OFFLINE = '/offline.html';
const OFFLINE_CACHE = 'atlas-offline-v1';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(OFFLINE_CACHE).then((c) => c.addAll([OFFLINE, '/icon-192.png'])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== OFFLINE_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Only page navigations that fail get the small fallback page; everything else goes straight to the network.
self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(fetch(event.request).catch(() => caches.match(OFFLINE).then((r) => r || Response.error())));
});

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { title: 'AtlasOS', body: event.data ? event.data.text() : '' }; }
  event.waitUntil(self.registration.showNotification(data.title || 'AtlasOS', {
    body: data.body || '',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: data.tag || 'atlas',
    data: { url: data.url || '/', item: data.tag },
    // an approval: the server says which answers the message shows enough for. Devices without buttons show none.
    ...(data.answer ? { actions: [...(data.answer === 'allow' ? [{ action: 'allow', title: 'Allow' }] : []), { action: 'deny', title: 'Deny' }] } : {}),
  }));
});

/** Answer an approval without opening the app. The request carries the sign-in of this device like any other. */
async function answer(item, option, url) {
  let why = 'AtlasOS cannot be reached.';
  try {
    const r = await fetch('/api/actions/attention.resolve', {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: item, option }),
    });
    if (r.ok) return;
    why = r.status === 401 || r.status === 403 ? 'Sign in to AtlasOS on this device first.' : (await r.json().catch(() => ({}))).error || 'AtlasOS did not take the answer.';
  } catch { /* said below */ }
  await self.registration.showNotification('Not answered', { body: String(why), icon: '/icon-192.png', badge: '/icon-192.png', tag: item, data: { url } });
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { url, item } = event.notification.data || {};
  if (item && (event.action === 'allow' || event.action === 'deny')) {
    event.waitUntil(answer(item, event.action, url || '/'));
    return;
  }
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const mine = wins.find((w) => new URL(w.url).origin === self.location.origin);
    if (mine) {
      await mine.focus();
      mine.postMessage({ type: 'atlas-open', url: url || '/' });
      return;
    }
    await self.clients.openWindow(url || '/');
  })());
});
