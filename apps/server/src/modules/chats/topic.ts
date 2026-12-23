// Which project a chat is about: the one whose name stands in what was written. No model decides this, so the same words
// always lead to the same place, and the owner can put it elsewhere (chat.update).
import type { Thing } from '@atlas/protocol';

const LEAST = 4;
const words = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;

/** Name, folder name and aliases of a project, as they can stand in a sentence. */
function namesOf(t: Thing): string[] {
  const slug = String(t.attrs.slug ?? t.id.replace(/^project:/, ''));
  const all = [t.name, slug, ...(Array.isArray(t.attrs.aliases) ? t.attrs.aliases.map(String) : [])];
  return [...new Set(all.map(words))].filter((n) => n.trim().length >= LEAST);
}

/** The project named in the text; undefined when none is, or several are and none more often than the others. */
export function projectOf(text: string, projects: Thing[]): string | undefined {
  // one blank between words is shared by two neighbours, so that "atlasos atlasos" counts twice
  const said = words(text).replace(/ /g, '  ');
  const hits: { id: string; n: number; name: string }[] = [];
  for (const t of projects) {
    for (const name of namesOf(t)) {
      const n = said.split(name.replace(/ /g, '  ').replace(/^ | $/g, '')).length - 1;
      if (n) hits.push({ id: t.id, n, name });
    }
  }
  // "vinet hub" is not also "vinet"
  const own = hits.filter((h) => !hits.some((o) => o.id !== h.id && o.name !== h.name && o.name.includes(h.name)));
  const by = new Map<string, number>();
  for (const h of own) by.set(h.id, Math.max(by.get(h.id) ?? 0, h.n));
  const [first, second] = [...by].sort((a, b) => b[1] - a[1]);
  return first && (!second || first[1] > second[1]) ? first[0] : undefined;
}
