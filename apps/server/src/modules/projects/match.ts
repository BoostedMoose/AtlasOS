// Finding a project from what a person or an agent calls it: "vinet arm", "ViNet-ARM", "kt", "vient-hub".
const norm = (s: string) => s.toLowerCase().replace(/^project:/, '').replace(/[^a-z0-9]/g, '');

export function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 3) return 99;
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length];
}

export interface Candidate {
  id: string;
  /** names it goes by: id key, folder slug, display name */
  names: string[];
  /** on another machine: a local project of the same name is preferred */
  remote: boolean;
}

/** how a name was found: the same name, its start, a part of it, a small typo */
export type MatchTier = 'exact' | 'prefix' | 'part' | 'typo';

export interface Match {
  id?: string;
  tier?: MatchTier;
  /** the projects that tier found: the one picked, or the ones it could not choose between */
  candidates: string[];
}

/** Same name ignoring case and punctuation, then prefix, then part of the name, then a small typo. Ambiguity gives nothing. */
export function matchProject(ref: string, list: Candidate[]): string | undefined {
  return findProject(ref, list).id;
}

/** matchProject, saying which tier matched and what else it found there. */
export function findProject(ref: string, list: Candidate[]): Match {
  const n = norm(ref);
  if (!n) return { candidates: [] };
  const names = (c: Candidate) => c.names.map(norm);
  const pick = (hits: Candidate[]): Candidate | undefined => {
    if (hits.length <= 1) return hits[0];
    const local = hits.filter((c) => !c.remote);
    if (local.length === 1) return local[0];
    // "comfy" for comfyos and comfyos-v0292: the one whose name starts every other
    const pool = local.length ? local : hits;
    const shortest = (c: Candidate) => names(c).sort((a, b) => a.length - b.length)[0];
    const short = [...pool].sort((a, b) => shortest(a).length - shortest(b).length)[0];
    return pool.every((c) => names(c).some((x) => x.startsWith(shortest(short)))) ? short : undefined;
  };
  const found = (tier: MatchTier, hits: Candidate[]): Match => {
    const id = pick(hits)?.id;
    return { ...(id ? { id, tier } : {}), candidates: hits.map((c) => c.id) };
  };
  const tiers: [MatchTier, (c: Candidate) => boolean][] = [
    ['exact', (c) => names(c).includes(n)],
    ['prefix', (c) => names(c).some((x) => x.startsWith(n))],
    ['part', (c) => names(c).some((x) => x.includes(n))],
  ];
  for (const [tier, test] of tiers) {
    const hits = list.filter(test);
    if (hits.length) return found(tier, hits);
  }
  if (n.length < 4) return { candidates: [] };
  const limit = n.length >= 8 ? 2 : 1;
  const dist = list.map((c) => ({ c, d: Math.min(...names(c).map((x) => editDistance(x, n))) })).filter((x) => x.d <= limit);
  if (!dist.length) return { candidates: [] };
  const best = Math.min(...dist.map((x) => x.d));
  return found('typo', dist.filter((x) => x.d === best).map((x) => x.c));
}
