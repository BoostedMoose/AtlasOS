// Paths as the map compares them: forward slashes, no slash at the end, and in lower case where the file system does not
// tell cases apart (drive letters, network shares). The root of a Linux machine is the empty string.

export function norm(path: string): string {
  let p = path.replace(/\\/g, '/').replace(/(.)\/+$/, '$1');
  if (p === '/') return '';
  if (/^[a-z]:/i.test(p) || p.startsWith('//')) p = p.toLowerCase();
  return p;
}

/** both normalised: p is root or lies in it (whole names only) */
export const inside = (root: string, p: string) => p === root || p.startsWith(root + '/');

/** last name of a path, as it was written */
export const base = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
