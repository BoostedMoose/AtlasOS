// Web Push on this device: register the service worker, ask, subscribe with the server's key.
import { act } from '../../state.ts';

export interface PushState {
  /** the browser has service workers and the Push API */
  supported: boolean;
  /** HTTPS or localhost */
  secure: boolean;
  ios: boolean;
  /** opened from the home screen */
  standalone: boolean;
  permission: NotificationPermission | 'unsupported';
  subscribed: boolean;
}

const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export async function pushState(): Promise<PushState> {
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const standalone = matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
  let subscribed = false;
  if (supported) {
    try {
      const reg = await navigator.serviceWorker.getRegistration('/');
      subscribed = !!(await reg?.pushManager.getSubscription());
    } catch { /* no worker yet */ }
  }
  return {
    supported,
    secure: window.isSecureContext,
    ios: isIos(),
    standalone,
    permission: 'Notification' in window ? Notification.permission : 'unsupported',
    subscribed,
  };
}

const b64 = (s: string) => {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  return Uint8Array.from(atob((s + pad).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
};

const deviceLabel = () => {
  const ua = navigator.userAgent;
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return `${browser} on ${os}`;
};

/** Must be called from a tap: browsers only ask for permission then. */
export async function enablePush() {
  const s = await pushState();
  if (!s.secure) throw new Error('Notifications need HTTPS. Turn it on under Access and open AtlasOS through its https address.');
  if (s.ios && !s.standalone) throw new Error('On iPhone and iPad, add AtlasOS to the home screen first (Share → Add to Home Screen) and open it from there.');
  if (!s.supported) throw new Error('This browser cannot receive push notifications.');
  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error(permission === 'denied'
      ? 'Notifications are blocked for this site. Allow them in the browser\'s site settings, then try again.'
      : 'Notifications were not allowed.');
  }
  const { publicKey } = await act<{ publicKey: string }>('push.key');
  const sub = (await reg.pushManager.getSubscription())
    ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(publicKey) });
  await act('push.subscribe', { subscription: sub.toJSON(), label: deviceLabel() });
}

export async function disablePush() {
  const sub = await (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription();
  if (!sub) return;
  await act('push.unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe();
}
