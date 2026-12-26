// Which project an app belongs to: it lies in it, or the project serves it (its working folder, the settings, a port).
import type { Relation, Thing } from '@atlas/protocol';

export function projectOf(app: Thing, things: Record<string, Thing>, relations: Record<string, Relation>): Thing | undefined {
  const up = (id: string | undefined) => {
    for (let t = id ? things[id] : undefined, i = 0; t && i < 40; t = t.parent ? things[t.parent] : undefined, i++) if (t.kind === 'project') return t;
    return undefined;
  };
  const own = up(app.parent);
  if (own) return own;
  for (const r of Object.values(relations)) {
    // a suggested one waits for the owner's word
    if (r.to !== app.id || r.kind !== 'serves' || (r.status && r.status !== 'active')) continue;
    const p = up(r.from);
    if (p) return p;
  }
  return undefined;
}
