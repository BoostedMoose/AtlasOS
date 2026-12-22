# Home-screen app and push notifications

Files in this folder are copied into the build as they are (Vite `public/`): `manifest.webmanifest`, `sw.js`, `offline.html`, icons.
Regenerate the icons with `node apps/server/src/modules/notify/make-icons.mjs`.

Push needs HTTPS (or localhost). On iPhone and iPad the app must first be added to the home screen, and the permission must be asked from a tap.

## In `index.html`

```html
<link rel="manifest" href="/manifest.webmanifest">
<link rel="icon" href="/icon.svg?v=2" type="image/svg+xml">
<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png?v=2">
<meta name="theme-color" content="#0e0e11">
<meta name="apple-mobile-web-app-capable" content="yes">
```

## Register, ask, subscribe (call from a button tap)

```ts
const b64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export async function enablePush(act: (name: string, params?: object) => Promise<any>) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('Push is not available here (needs HTTPS; on iPhone add AtlasOS to the home screen first).');
  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications were not allowed.');
  const { publicKey } = await act('push.key');
  const sub = (await reg.pushManager.getSubscription()) ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(publicKey) });
  await act('push.subscribe', { subscription: sub.toJSON(), label: navigator.userAgent.slice(0, 60) });
}

export async function disablePush(act: (name: string, params?: object) => Promise<any>) {
  const sub = await (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription();
  if (!sub) return;
  await act('push.unsubscribe', { endpoint: sub.endpoint });
  await sub.unsubscribe();
}
```

Register the worker at start-up too (`navigator.serviceWorker.register('/sw.js')`) so that taps on notifications work; this is harmless without a subscription.

## Focus message (app already open)

```ts
navigator.serviceWorker?.addEventListener('message', (e) => {
  if (e.data?.type === 'atlas-focus' && e.data.thing) focusThing(e.data.thing);
});
```

## Cold start from a tap (app was closed)

The notification opens `/?focus=<thing id>`. At start-up, after the model has loaded:

```ts
const focus = new URLSearchParams(location.search).get('focus');
if (focus) { focusThing(focus); history.replaceState(null, '', location.pathname); }
```
