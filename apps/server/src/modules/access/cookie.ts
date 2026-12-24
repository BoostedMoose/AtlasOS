// The sign-in cookie. HTTP and HTTPS each have their own: a browser shares cookies between the ports of a host, and
// once it holds a Secure one it takes no other of that name over HTTP, so signing in there would silently fail.
import type { FastifyRequest } from 'fastify';
import { SESSION_MS } from './sessions.ts';

type Asked = Pick<FastifyRequest, 'protocol' | 'headers'> & { cookies?: Record<string, string | undefined> };

const isHttps = (req: Asked) => req.protocol === 'https';
export const cookieName = (req: Asked) => (isHttps(req) ? 'atlas_session_https' : 'atlas_session');

export function readCookie(req: Asked): string | undefined {
  const name = cookieName(req);
  if (req.cookies) return req.cookies[name];
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

/** Every session a browser sends to an app behind AtlasOS: cookies do not know ports, so over https both kinds arrive. */
export const guestTokens = (header: string | undefined): string[] =>
  (header ?? '').split(/;\s*/).flatMap((c) => /^atlas_session(?:_https)?=([\w-]+)$/.exec(c)?.[1] ?? []);

export function cookieValue(token: string, req: Asked, maxAgeSec = Math.floor(SESSION_MS / 1000)): string {
  return `${cookieName(req)}=${token}; Max-Age=${maxAgeSec}; Path=/; HttpOnly; SameSite=Lax${isHttps(req) ? '; Secure' : ''}`;
}
