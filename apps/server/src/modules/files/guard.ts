// The access rule: files are read and changed only inside registered places.
// Every path is resolved to its real location first, so `..` and links cannot lead out.
import { realpath as realpathCb } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';

export class GuardError extends Error {}

const realpath = {
  native: (p: string) => new Promise<string>((ok, fail) => realpathCb.native(p, (e, r) => (e ? fail(e) : ok(r)))),
};

const WIN = process.platform === 'win32';
const fold = (p: string) => (WIN ? p.toLowerCase() : p);

export interface GuardedPlace {
  id: string;
  name: string;
  path: string;
  zone: 'read' | 'work' | 'request';
}

/** `p` is `root` or lies below it. Whole path segments only: /a/proj does not contain /a/proj2. */
export function isInside(root: string, p: string): boolean {
  const r = fold(root).replace(/[\\/]+$/, '');
  const q = fold(p);
  return q === r || q.startsWith(r + sep) || q.startsWith(r + '/');
}

/** Real path of something that may not exist yet: the nearest existing ancestor is resolved, the rest appended. */
export async function realLoose(p: string): Promise<string> {
  try {
    return await realpath.native(p);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw e;
    const parent = dirname(p);
    if (parent === p) return p;
    return join(await realLoose(parent), basename(p));
  }
}

export interface Resolved<P> {
  place: P;
  /** absolute path as given, normalised (`..` collapsed) */
  path: string;
  /** location on disk after following links */
  real: string;
}

export interface ResolveOptions {
  /** follow a link at the end of the path (default). false: the entry itself is meant, as for rename and delete. */
  follow?: boolean;
  /** the action changes things: refused in a read zone, and never the place folder itself */
  write?: boolean;
  /** who asks (a Caller kind). Anyone but the owner is refused in places that are "on request".
   *  Left out only by the server's own work (indexing), never for an action. */
  caller?: string;
}

/** Zone of a path that lies in a place, when more than the places decide it (the harness policy's zones). */
export type ZoneOf = (real: string) => GuardedPlace['zone'] | 'outside' | undefined;

/** Whether a caller may look into a place that is "on request": only the owner, and the server's own work. */
export const opensOnRequest = (caller: string | undefined) => caller === undefined || caller === 'owner';

export function onRequestMessage(path: string, name: string): string {
  return `${path} lies in "${name}", a place that is "on request". Only the owner looks there: ask the owner to look themselves, or to name the folder in a task they give an agent.`;
}

export class PlaceGuard<P extends GuardedPlace> {
  private places: () => P[];
  private forbidden: () => string[];
  private zoneOf: ZoneOf;

  /** `forbidden`: folders no place may reach, even when one contains them (AtlasOS's own data holds keys and sessions).
   *  `zoneOf`: zones beyond the places' own (deeper policy zones); the deepest place decides when it answers nothing. */
  constructor(places: () => P[], forbidden: () => string[] = () => [], zoneOf: ZoneOf = () => undefined) {
    this.places = places;
    this.forbidden = forbidden;
    this.zoneOf = zoneOf;
  }

  /** The zone of a real path: the policy's when it knows one, else the deepest place containing it. */
  async zoneAt(real: string): Promise<{ zone: GuardedPlace['zone'] | 'outside'; name: string }> {
    let best: { root: string; place: P } | undefined;
    for (const place of this.places()) {
      let root: string;
      try { root = await realpath.native(place.path); } catch { continue; }
      if (isInside(root, real) && (!best || root.length > best.root.length)) best = { root, place };
    }
    const fromPolicy = this.zoneOf(real);
    const zone = fromPolicy && fromPolicy !== 'outside' ? fromPolicy : best?.place.zone ?? 'outside';
    return { zone, name: best?.place.name ?? real };
  }

  /** Refuses a caller other than the owner in an "on request" place. */
  async checkOpen(real: string, path: string, caller: string | undefined) {
    if (opensOnRequest(caller)) return;
    const z = await this.zoneAt(real);
    if (z.zone === 'request') throw new GuardError(onRequestMessage(path, z.name));
  }

  async resolve(input: unknown, opts: ResolveOptions = {}): Promise<Resolved<P>> {
    if (typeof input !== 'string' || !input.trim()) throw new GuardError('A path is needed.');
    if (input.includes('\0')) throw new GuardError('That path is not valid.');
    if (!isAbsolute(input)) throw new GuardError('Give the full path of the file or folder.');
    const path = resolve(input);
    let real: string;
    try {
      real = opts.follow === false ? join(await realLoose(dirname(path)), basename(path)) : await realLoose(path);
    } catch {
      throw new GuardError(`The path ${path} cannot be read.`);
    }
    for (const f of this.forbidden()) {
      if (isInside(f, real) || isInside(f, path)) throw new GuardError('That folder belongs to AtlasOS itself and is not available.');
    }
    for (const place of this.places()) {
      let root: string;
      try { root = await realpath.native(place.path); } catch { continue; }
      if (!isInside(root, real)) continue;
      if (opts.write) {
        if (place.zone === 'read') throw new GuardError(`Place "${place.name}" is read-only. Change its zone in Settings → Folders to allow changes.`);
        if (fold(real) === fold(root) || fold(path) === fold(resolve(place.path))) throw new GuardError('The place folder itself cannot be changed here.');
      }
      await this.checkOpen(real, path, opts.caller);
      return { place, path, real };
    }
    throw new GuardError(`${path} is outside the registered places. Add its folder in Settings → Folders to use it.`);
  }
}
