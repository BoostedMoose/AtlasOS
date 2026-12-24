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
