// Path helpers shared by the policy and the classifier. Windows paths compare case-insensitively.
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';

export const WIN = process.platform === 'win32';

export const fold = (p: string) => (WIN ? p.toLowerCase() : p);

/** Absolute, normalised, without a trailing separator (except a root). */
export function norm(p: string): string {
  const r = resolve(p);
  return r.length > 3 ? r.replace(/[\\/]+$/, '') : r;
}

/** `p` is `root` or lies below it. Whole segments only: /a/proj does not contain /a/proj2. */
export function isInside(root: string, p: string): boolean {
  const r = fold(norm(root));
  const q = fold(norm(p));
  if (q === r) return true;
  const withSep = r.endsWith(sep) || r.endsWith('/') ? r : r + sep;
  return q.startsWith(withSep);
}

export const samePath = (a: string, b: string) => fold(norm(a)) === fold(norm(b));

/** Real location of a path that may not exist yet: the nearest existing ancestor is resolved, the rest appended. */
export function realLoose(p: string): string {
  try {
    return realpathSync.native(p);
  } catch {
    const parent = dirname(p);
    if (parent === p) return p;
    return join(realLoose(parent), basename(p));
  }
}

const reals = new Map<string, { real: string; at: number }>();

/** Real location of a configured root (place, project, working folder), remembered for a minute. A mapped
 *  network drive (P:\x) resolves to its share (\\host\share\x), as realLoose does for every path it is given. */
export function realRoot(p: string, now = Date.now()): string {
  const key = norm(p);
  const hit = reals.get(key);
  if (hit && now - hit.at < 60_000) return hit.real;
  const real = norm(realLoose(key));
  reals.set(key, { real, at: now });
  return real;
}

/** drive or share a path is on: "c:", "\\host\share", or "/" */
function volume(p: string): string {
  const n = fold(norm(p));
  return /^\\\\[^\\]+\\[^\\]+/.exec(n)?.[0] ?? /^[a-z]:/i.exec(n)?.[0] ?? '/';
}

/** isInside for a configured root, by the name it was given or by its real location. The real location is only
 *  looked up where it can lead: a drive letter to a share, or a link on the same volume. So a mapped drive that
 *  is not reachable does not hold up decisions about other paths. */
export function within(root: string, p: string): boolean {
  if (isInside(root, p)) return true;
  const r = volume(root);
  const q = volume(p);
  if (r !== q && !(q.startsWith('\\\\') && !r.startsWith('\\\\'))) return false;
  return isInside(realRoot(root), p);
}

/** Git Bash writes C:\x as /c/x; turn that back into a Windows path. */
export function fromMsys(p: string): string {
  if (!WIN) return p;
  // Git Bash keeps /tmp in the user's temporary folder
  const t = /^\/tmp(\/.*)?$/.exec(p);
  if (t) return join(tmpdir(), (t[1] ?? '').replace(/\//g, '\\'));
  const m = /^\/([a-zA-Z])(\/.*)?$/.exec(p);
  return m ? `${m[1].toUpperCase()}:${(m[2] ?? '/').replace(/\//g, '\\')}` : p;
}

export function resolveFrom(cwd: string, p: string): string {
  const q = fromMsys(p);
  return norm(isAbsolute(q) ? q : join(cwd, q));
}
