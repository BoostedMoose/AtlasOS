// The sign-in cookie. HTTP and HTTPS each have their own: a browser shares cookies between the ports of a host, and
// once it holds a Secure one it takes no other of that name over HTTP, so signing in there would silently fail.
import type { FastifyRequest } from 'fastify';
import { SESSION_MS } from './sessions.ts';

type Asked = Pick<FastifyRequest, 'protocol' | 'headers'>;

const isHttps = (req: Asked) => req.protocol === 'https';
export const cookieName = (req: Asked) => (isHttps(req) ? 'atlas_session_https' : 'atlas_session');

/**
 * Every value sent under the cookie's name, in order. A page of an app behind AtlasOS shares the cookie jar and can add
 * one of the same name with another path, which the browser sends first: the caller takes the first that is a session.
 */
export function sessionTokens(req: Asked): string[] {
  const name = cookieName(req);
  return (req.headers.cookie ?? '').split(';').flatMap((part) => {
    const i = part.indexOf('=');
    return i > 0 && part.slice(0, i).trim() === name ? part.slice(i + 1).trim() : [];
  });
}

/** Every session a browser sends to an app behind AtlasOS: cookies do not know ports, so over https both kinds arrive. */
export const guestTokens = (header: string | undefined): string[] =>
  (header ?? '').split(/;\s*/).flatMap((c) => /^atlas_session(?:_https)?=([\w-]+)$/.exec(c)?.[1] ?? []);

export function cookieValue(token: string, req: Asked, maxAgeSec = Math.floor(SESSION_MS / 1000)): string {
  return `${cookieName(req)}=${token}; Max-Age=${maxAgeSec}; Path=/; HttpOnly; SameSite=Lax${isHttps(req) ? '; Secure' : ''}`;
}
