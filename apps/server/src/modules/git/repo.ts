// Which repository an action means and what may be done there: only the folder of a registered project that is a
// repository itself, never one around it, and within it only paths that stay inside.
import { realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Json } from '@atlas/protocol';
import { ActionError } from '../../kernel/actions.ts';
import type { Caller } from '../../kernel/actions.ts';
import type { Policy, Projects } from '../../kernel/services.ts';
import { findGitDir } from '../projects/git.ts';

export interface Repo {
  /** thing id of the project */
  id: string;
  name: string;
  dir: string;
  /** folder with HEAD and index */
  gitDir: string;
  writable: boolean;
}

export interface RepoDeps {
  projects(): Projects | undefined;
  policy(): Policy | undefined;
  /** zone of a path as the places say, for when no policy is loaded */
  placeZone(path: string): string;
}

/** Atlas, also where the owner handed it an owner-only action. */
export const isOwner = (c: Caller) => (c.kind === 'owner' || c.kind === 'system') && c.via !== 'core';

/** The owner's second yes. Atlas cannot give it itself: only what the owner confirmed counts then. */
export const sure = (p: Record<string, Json>, c: Caller) => p.confirm === true && (c.via !== 'core' || c.confirmed === true);

export class Repos {
  private d: RepoDeps;
  private turns = new Map<string, Promise<unknown>>();
  constructor(d: RepoDeps) {
    this.d = d;
  }

  zone(path: string): string {
    return this.d.policy()?.zoneOf(path) ?? this.d.placeZone(path);
  }

  /** `change`: the action writes to the repository or the folder. */
  async open(ref: Json | undefined, caller: Caller, change = false): Promise<Repo> {
    const projects = this.d.projects();
    const want = String(ref ?? '');
    const found = projects?.find ? projects.find(want) : { thing: projects?.resolve(want), tier: undefined, candidates: [] };
    const thing = found.thing;
    const dir = thing && projects?.pathOf(thing.id);
    if (!thing || !dir) throw new ActionError(`Project "${want}" was not found.`);
    // a part of a name or a typo is a guess: enough to look, not enough to change something
    if (change && (found.tier === 'part' || found.tier === 'typo')) throw new ActionError(`"${want}" is not the exact name of a project. Did you mean ${thing.name}?`);
    const zone = this.zone(dir);
    if (zone === 'request' && !isOwner(caller)) throw new ActionError(`${thing.name} lies in a place that is "on request". Only the owner looks there.`);
    if (zone === 'outside') throw new ActionError(`${thing.name} lies outside the folders AtlasOS knows (Settings → Folders).`);
    if (change && zone === 'read') throw new ActionError(`${thing.name} is read only. Set its zone to "work" first (Settings → Folders).`);
    const gitDir = await findGitDir(dir, 10_000);
    if (!gitDir) throw new ActionError(`${thing.name} is not a git repository of its own.`);
    return { id: thing.id, name: thing.name, dir, gitDir, writable: zone !== 'read' };
  }

  /** Changes to one repository one after the other: two at once would stop at git's lock. */
  async turn<T>(repo: Pick<Repo, 'dir'>, work: () => Promise<T>): Promise<T> {
    const key = resolve(repo.dir).toLowerCase();
    const before = this.turns.get(key) ?? Promise.resolve();
    const mine = before.catch(() => undefined).then(work);
    this.turns.set(key, mine);
    try { return await mine; } finally { if (this.turns.get(key) === mine) this.turns.delete(key); }
  }
}

/** Paths as git takes them, relative to the repository. Refuses everything that leads out of it or into `.git`. */
export function pathsIn(dir: string, given: Json | undefined): string[] {
  const list = Array.isArray(given) ? given : given === undefined || given === null ? [] : [given];
  const out = new Set<string>();
  for (const g of list) {
    if (typeof g !== 'string' || !g.trim() || g.includes('\0')) throw new ActionError('That is not the path of a file.');
    const abs = isAbsolute(g) ? resolve(g) : resolve(dir, g);
    const rel = relative(dir, abs);
    if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) throw new ActionError(`${g} does not lie inside the project.`);
    const parts = rel.split(sep);
    if (parts.some((x) => /^\.git[. ]*$/i.test(x))) throw new ActionError(`${g} belongs to git itself.`);
    out.add(parts.join('/'));
  }
  if (!out.size) throw new ActionError('Name at least one file.');
  return [...out];
}

/** The path on disk of a file in the repository, unless a link on the way leads somewhere else. */
export async function onDisk(dir: string, path: string): Promise<string | undefined> {
  const full = join(dir, path);
  try {
    const root = await realpath(dir), folder = await realpath(resolve(full, '..'));
    const rel = relative(root, folder);
    return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? undefined : full;
  } catch { return undefined; }
}

/** A branch, tag or commit as the owner or Atlas names it: never something git could take for an option or a range. */
export function refName(given: Json | undefined, what = 'commit'): string {
  const s = String(given ?? '').trim();
  if (!s || s.length > 250 || s.startsWith('-') || /[\0-\x20\x7f:?*[\\]|\.\.|@\{(?!u(pstream)?\}|push\}|\d)/.test(s)) throw new ActionError(`"${s.slice(0, 80)}" is not the name of a ${what}.`);
  return s;
}
