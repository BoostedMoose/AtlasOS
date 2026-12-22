// Turns the references found in a project's files into relations with other projects and with apps.
// Deterministic: the same files give the same relations, each with the evidence that produced it.
import type { Json } from '@atlas/protocol';
import type { Identity, Ref } from './refs.ts';
import { isInside } from './util.ts';

export interface KnownProject {
  id: string;
  path: string;
  /** the same folder as the machine that holds it writes it (e.g. /home/owner/Development/x for a mounted share) */
  aliases: string[];
  machine: string;
  /** normalised `host/owner/repo` of its git remotes */
  remotes: string[];
  identity: Identity;
}

export interface KnownApp {
  /** thing id, `app:<id>` */
  thing: string;
  port?: number;
  host?: string;
  /** machine id the app runs on (undefined: this machine) */
  machine?: string;
  cwd?: string;
  project?: string;
}

export interface FoundRelation {
  from: string;
  to: string;
  kind: string;
  evidence: string;
  attrs: Record<string, Json>;
}

const STRENGTH: Record<string, number> = { submodule: 5, depends: 4, serves: 3, uses: 2, references: 1, clone: 1 };
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '[::1]', '::1']);
const posixAbs = (p: string) => p.startsWith('/');

/** The project a path lies in, the innermost one if projects nest. */
export function ownerOf(path: string, projects: KnownProject[]): KnownProject | undefined {
  let best: KnownProject | undefined;
  let bestLen = -1;
  for (const p of projects) {
    const roots = posixAbs(path) && process.platform === 'win32' ? p.aliases : [p.path, ...p.aliases];
    for (const r of roots) {
      const inside = posixAbs(path) && posixAbs(r)
        ? path === r || path.startsWith(r.endsWith('/') ? r : r + '/')
        : !posixAbs(r) && isInside(r, path);
      if (inside && r.length > bestLen) { best = p; bestLen = r.length; }
    }
  }
  return best;
}

interface Hit {
  to: string;
  kind: string;
  where: string;
  file: string;
}

/** One relation per pair of things: the strongest kind wins, its hits become the evidence. */
export function aggregate(from: string, hits: Hit[]): FoundRelation[] {
  const byTarget = new Map<string, Hit[]>();
  for (const h of hits) {
    if (h.to === from) continue;
    const list = byTarget.get(h.to) ?? [];
    list.push(h);
    byTarget.set(h.to, list);
  }
  const out: FoundRelation[] = [];
  for (const [to, list] of byTarget) {
    const kind = list.reduce((k, h) => ((STRENGTH[h.kind] ?? 0) > (STRENGTH[k] ?? 0) ? h.kind : k), list[0].kind);
    const strongest = list.filter((h) => h.kind === kind);
    const seen = new Set<string>();
    const unique = strongest.filter((h) => !seen.has(h.where) && seen.add(h.where));
    const files = [...new Set(list.map((h) => h.file))];
    const extra = unique.length - 1;
    const kinds: Record<string, Json> = {};
    for (const h of list) kinds[h.kind] = ((kinds[h.kind] as number) ?? 0) + 1;
    out.push({
      from, to, kind,
      evidence: unique[0].where + (extra > 0 ? ` (and ${extra} more)` : ''),
      attrs: { hits: list.length, files: files.slice(0, 8), kinds },
    });
  }
  return out.sort((a, b) => a.to.localeCompare(b.to));
}

function appFor(ref: Extract<Ref, { type: 'endpoint' }>, self: KnownProject, apps: KnownApp[], localMachine: string): KnownApp | undefined {
  return apps.find((a) => {
    if (!a.port || a.port !== ref.port) return false;
    const appMachine = a.machine ?? localMachine;
    if (ref.mode === 'serves') return appMachine === self.machine;
    const host = ref.host ?? 'localhost';
    if (LOCAL_HOSTS.has(host)) return appMachine === self.machine || (!!a.host && LOCAL_HOSTS.has(a.host) && !a.machine);
    return !!a.host && a.host.toLowerCase() === host;
  });
}

/** Relations of one project, from the references found in its files. */
export function resolveRefs(self: KnownProject, refs: Ref[], projects: KnownProject[], apps: KnownApp[], localMachine: string): FoundRelation[] {
  return aggregate(self.id, hitsOf(self, refs, projects, apps, localMachine));
}

/** The files the relations of one project rest on. */
export function evidenceFiles(self: KnownProject, refs: Ref[], projects: KnownProject[], apps: KnownApp[], localMachine: string): Set<string> {
  return new Set(hitsOf(self, refs, projects, apps, localMachine).map((h) => h.file));
}

function hitsOf(self: KnownProject, refs: Ref[], projects: KnownProject[], apps: KnownApp[], localMachine: string): Hit[] {
  const others = projects.filter((p) => p.id !== self.id);
  const hits: Hit[] = [];
  const byRemote = (remote: string) => {
    if (self.remotes.includes(remote)) return undefined;
    const matches = others.filter((p) => p.remotes.includes(remote));
    // a repository cloned on several machines: the clone on the same machine is meant
    return matches.find((p) => p.machine === self.machine) ?? matches[0];
  };
  const byName = (eco: keyof Identity, name: string) => {
    if (self.identity[eco].includes(name)) return undefined;
    const matches = others.filter((p) => p.identity[eco].includes(name));
    return matches.find((p) => p.machine === self.machine) ?? matches[0];
  };

  for (const r of refs) {
    const where = `${r.type === 'package' ? `"${r.text}"` : `\`${r.text}\``} in ${r.file}:${r.line}`;
    if (r.type === 'path') {
      for (const c of r.candidates) {
        const owner = ownerOf(c, projects);
        if (owner?.id === self.id) break;
        if (owner) { hits.push({ to: owner.id, kind: r.kind, where, file: r.file }); break; }
      }
    } else if (r.type === 'remote') {
      const p = byRemote(r.remote);
      if (p) hits.push({ to: p.id, kind: r.kind, where, file: r.file });
    } else if (r.type === 'package') {
      const p = byName(r.eco, r.name);
      if (p) hits.push({ to: p.id, kind: 'depends', where, file: r.file });
    } else if (r.type === 'endpoint') {
      const app = appFor(r, self, apps, localMachine);
      if (app) hits.push({ to: app.thing, kind: r.mode, where, file: r.file });
    }
  }
  return hits;
}

/** Apps whose settings place them in a project: working folder inside it, or the project named. */
export function appConfigRelations(projects: KnownProject[], apps: KnownApp[], resolve: (ref: string) => string | undefined): FoundRelation[] {
  const out: FoundRelation[] = [];
  for (const a of apps) {
    const viaCwd = a.cwd ? ownerOf(a.cwd, projects) : undefined;
    const viaName = a.project ? resolve(a.project) : undefined;
    const project = viaCwd?.id ?? viaName;
    if (!project) continue;
    out.push({
      from: project, to: a.thing, kind: 'serves',
      evidence: viaCwd ? `app settings: working folder ${a.cwd}` : `app settings: project "${a.project}"`,
      attrs: { hits: 1, files: [], kinds: { serves: 1 } },
    });
  }
  return out;
}

/** The same repository on two machines (or twice on one). */
export function cloneRelations(projects: KnownProject[]): FoundRelation[] {
  const out: FoundRelation[] = [];
  const sorted = [...projects].sort((a, b) => a.id.localeCompare(b.id));
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const shared = sorted[i].remotes.find((r) => sorted[j].remotes.includes(r));
      if (shared) out.push({ from: sorted[i].id, to: sorted[j].id, kind: 'clone', evidence: `same repository ${shared}`, attrs: { hits: 1, files: [], kinds: { clone: 1 } } });
    }
  }
  return out;
}
