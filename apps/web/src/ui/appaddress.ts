import type { AppThrough } from '@atlas/protocol';

const LOCAL = ['localhost', '127.0.0.1', '[::1]'];

/**
 * Where a browser finds an app of AtlasOS's machine. On that machine it is the app's own address. Any other device goes
 * through AtlasOS: on its ports by the other scheme, http where AtlasOS was opened over http and https where over https
 * (which the microphone needs). Without an https port only https on the http port is left.
 */
export function appAddress(url: string, page: { hostname: string; protocol: string; href: string }, through?: AppThrough): string {
  try {
    const u = new URL(url, page.href);
    if (![...LOCAL, '0.0.0.0'].includes(u.hostname) || LOCAL.includes(page.hostname)) return u.toString();
    if (through) {
      const plain = page.protocol === 'http:' && through.httpsPort;
      return `${plain ? 'http' : 'https'}://${page.hostname}:${plain ? through.httpsPort : through.port}${through.path}`;
    }
    u.hostname = page.hostname;
    return u.toString();
  } catch {
    return url;
  }
}

/**
 * May a page show this address of an app in a frame over the map: only through AtlasOS, on the same host and by the same
 * scheme. A page over http never frames https, where a certificate the browser does not trust leaves the frame blank.
 */
export function canFrame(address: string, page: { hostname: string; protocol: string }): boolean {
  try {
    const u = new URL(address);
    return u.protocol === page.protocol && u.hostname === page.hostname && u.pathname.startsWith('/__atlas/open/');
  } catch {
    return false;
  }
}

/** on AtlasOS's own machine */
export const isLocal = (hostname: string) => LOCAL.includes(hostname);
