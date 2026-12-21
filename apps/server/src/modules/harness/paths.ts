// Path helpers shared by the policy and the classifier. Windows paths compare case-insensitively.
import { realpathSync } from 'node:fs';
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

/** Git Bash writes C:\x as /c/x; turn that back into a Windows path. */
export function fromMsys(p: string): string {
  if (!WIN) return p;
  const m = /^\/([a-zA-Z])(\/.*)?$/.exec(p);
  return m ? `${m[1].toUpperCase()}:${(m[2] ?? '/').replace(/\//g, '\\')}` : p;
}

export function resolveFrom(cwd: string, p: string): string {
  const q = fromMsys(p);
  return norm(isAbsolute(q) ? q : join(cwd, q));
}
