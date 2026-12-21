// Refs connect sheet elements to things on the map. A ref is either a thing id (`project:sensor-board`,
// `agent:arm-motion`, `app:image-studio`) or a path inside the sheet's project (`src/bus`, `src/bus/motion.c`).
// Resolution finds the thing to select: the exact one, else the closest containing area, else the project.
import type { Thing } from '@atlas/protocol';

const KIND_PREFIX = /^([a-z][a-z0-9_-]*):(.+)$/;

const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\.?\//, '').replace(/\/+$/, '').toLowerCase();

/** The project a thing belongs to (itself if it is one), walking parents. */
export function projectOf(id: string | undefined, things: Record<string, Thing>): string | undefined {
  let cur = id ? things[id] : undefined;
  for (let i = 0; cur && i < 12; i++) {
    if (cur.kind === 'project') return cur.id;
    cur = cur.parent ? things[cur.parent] : undefined;
  }
  return id?.startsWith('project:') ? id : undefined;
}

/** Path of a thing relative to its project, if both have paths. */
function relPath(t: Thing, projectPath: string): string | undefined {
  const p = typeof t.attrs?.path === 'string' ? t.attrs.path.replace(/\\/g, '/') : undefined;
  if (!p) return undefined;
  const base = projectPath.replace(/\\/g, '/').replace(/\/+$/, '');
  if (p.toLowerCase().startsWith(base.toLowerCase() + '/')) return norm(p.slice(base.length + 1));
  if (!/^([a-z]:)?\//i.test(p)) return norm(p);
  return undefined;
}

/**
 * The thing id a ref points at, or null when nothing on the map fits.
 * `context` is the sheet's thing (a project, area or file); paths resolve inside its project.
 */
export function resolveRef(ref: string | undefined, context: string | undefined, things: Record<string, Thing>): string | null {
  if (!ref) return null;
  const r = ref.trim();
  if (things[r]) return r;
  const m = r.match(KIND_PREFIX);
  if (m && !/^[a-z]:[\\/]/i.test(r)) {
    const [, kind, rest] = m;
    const want = rest.toLowerCase();
    for (const t of Object.values(things)) {
      if (t.kind !== kind) continue;
      if (t.name.toLowerCase() === want || t.id.toLowerCase().endsWith(':' + want) || String(t.attrs?.slug ?? '').toLowerCase() === want) return t.id;
    }
    return r;
  }
  const project = projectOf(context, things);
  const pt = project ? things[project] : undefined;
  const ppath = pt && typeof pt.attrs?.path === 'string' ? pt.attrs.path : undefined;
  const want = norm(r);
  if (!want) return project ?? null;
  let best: { id: string; len: number } | null = null;
  for (const t of Object.values(things)) {
    if (t.kind === 'project' || t.kind === 'machine' || t.kind === 'drive' || t.kind === 'place') continue;
    if (project && projectOf(t.id, things) !== project) continue;
    const rp = ppath ? relPath(t, ppath) : undefined;
    if (rp === undefined) continue;
    if (rp === want) return t.id;
    if (want.startsWith(rp + '/') && (!best || rp.length > best.len)) best = { id: t.id, len: rp.length };
  }
  if (best) return best.id;
  // a project referred to by name
  for (const t of Object.values(things)) if (t.kind === 'project' && (t.name.toLowerCase() === want || String(t.attrs?.slug ?? '') === want)) return t.id;
  return project ?? null;
}

/** Short text for a ref chip: the last part of a path, the name after the kind. */
export function refLabel(ref: string, things?: Record<string, Thing>): string {
  if (things?.[ref]) return things[ref].name;
  const m = ref.match(KIND_PREFIX);
  if (m && !/^[a-z]:[\\/]/i.test(ref)) return m[2];
  return ref.replace(/\\/g, '/').replace(/\/+$/, '');
}
