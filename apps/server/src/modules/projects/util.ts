// Small helpers: timeouts for slow shares, path comparison that respects the platform's case rules.
import { isAbsolute, relative, resolve, sep } from 'node:path';

export class TimeoutError extends Error {}

/** Wait at most `ms` for a promise. The underlying work cannot be cancelled, but the caller moves on. */
export function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(`${what} took longer than ${Math.round(ms / 1000)} s`)), ms);
  });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

const caseless = process.platform === 'win32' || process.platform === 'darwin';

/** Comparable form of an absolute path: resolved, no trailing separator, lower case where the file system ignores case. */
export function pathKey(p: string): string {
  let r = resolve(p);
  if (r.length > 1 && r.endsWith(sep) && !/^[A-Za-z]:\\$/.test(r)) r = r.slice(0, -1);
  return caseless ? r.toLowerCase() : r;
}

/** child lies inside parent (or is it) */
export function isInside(parent: string, child: string): boolean {
  const rel = relative(pathKey(parent), pathKey(child));
  return rel === '' || (!!rel && !rel.startsWith('..') && !isAbsolute(rel));
}

/** forward slashes, for relative paths shown to people and matched by .gitignore */
export const posix = (p: string) => p.split(sep).join('/').replace(/\\/g, '/');

/** Run async jobs with a fixed number in flight. */
export async function pool<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}

/** Plain words for an error from the file system or a child process. */
export function plain(e: unknown): string {
  const err = e as NodeJS.ErrnoException;
  if (e instanceof TimeoutError) return 'it did not answer in time';
  if (err?.code === 'ENOENT') return 'the folder does not exist';
  if (err?.code === 'UNKNOWN' || err?.code === 'EIO' || err?.code === 'ENOTCONN' || err?.code === 'ETIMEDOUT' || err?.code === 'EBADF') return 'the network path is not reachable';
  if (err?.code === 'EACCES' || err?.code === 'EPERM') return 'access was denied';
  if (err?.code === 'EHOSTDOWN' || err?.code === 'ENETUNREACH' || err?.code === 'EHOSTUNREACH') return 'the network path is not reachable';
  return err?.message ?? String(e);
}
