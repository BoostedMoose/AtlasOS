// The prompt for one project: what the local model sees (README start, top-level names, briefing, the other
// projects in one line each) and what it must answer. Kept compact: the model reads about 300 tokens per second.
import { createHash } from 'node:crypto';

/** Characters of each part; together about 3,000 tokens, a tenth of the context. */
export const LIMITS = { readme: 1800, briefing: 700, topEntries: 40, subEntries: 20, subDirs: 3, catalogue: 60, blurb: 90, relations: 10 };

export interface TopDir { name: string; files: number }

export interface ProjectInput {
  id: string;
  name: string;
  languages: string[];
  remote?: string;
  /** top-level folders with their file counts, and top-level files */
  dirs: TopDir[];
  files: string[];
  /** names inside the biggest folders: folder → entries (folders end with /) */
  inside: Record<string, string[]>;
  readme: string;
  briefing: string;
  /** relations AtlasOS already knows, as "depends on x" */
  known: string[];
  /** the owner already declared areas in .atlas/atlas.json */
  declaredAreas: boolean;
}

export interface CatalogueEntry { name: string; blurb: string }

/** Folder names that say nothing about what is inside (src and lib are conventions; a src/ holding nearly everything is caught by the share rule). */
const GENERIC = new Set(['app', 'code', 'misc', 'stuff', 'new', 'tmp', 'temp', 'old', 'folder', 'files', 'other', 'main', 'project', 'work', 'test2', 'backup', 'copy', 'neuer ordner', 'new folder']);

/** Whether the top-level folders describe the project poorly enough to ask for a better split; the reason in words. */
export function areasNeeded(input: Pick<ProjectInput, 'dirs' | 'declaredAreas'>): string | null {
  if (input.declaredAreas) return null;
  const dirs = input.dirs.filter((d) => d.files > 0);
  const total = dirs.reduce((s, d) => s + d.files, 0);
  if (total < 15) return null;
  if (dirs.length < 2) return dirs.length ? `all files are in one folder (${dirs[0].name}/)` : null;
  if (dirs.length > 12) return `${dirs.length} top-level folders are too many for an overview`;
  const biggest = [...dirs].sort((a, b) => b.files - a.files)[0];
  if (biggest.files / total >= 0.7) return `${Math.round((biggest.files / total) * 100)}% of the files are in ${biggest.name}/`;
  const generic = dirs.filter((d) => GENERIC.has(d.name.toLowerCase()));
  if (generic.reduce((s, d) => s + d.files, 0) / total >= 0.5) return `the folder names (${generic.map((d) => d.name).join(', ')}) say little`;
  return null;
}

/** README text without badges, images, HTML and link targets; blank lines collapsed. */
export function cleanReadme(text: string): string {
  return text
    .replace(/^\uFEFF/, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/!\[[^\]]*]\([^)]*\)/g, '')
    .replace(/\[!\[[^\]]*]\([^)]*\)]\([^)]*\)/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\[([^\]]+)]\([^)]*\)/g, '$1')
    .replace(/```[\s\S]*?```/g, (m) => (m.length > 400 ? m.slice(0, 400) + '\n…```' : m))
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** First real sentence of a README (or a description), for the one-line catalogue of other projects. */
export function blurbOf(readme: string, max = LIMITS.blurb): string {
  const lines = cleanReadme(readme).split('\n').map((l) => l.trim()).filter(Boolean);
  const line = lines.find((l) => !/^#/.test(l) && !/^[-=*_|>]{3,}/.test(l) && /[a-zA-Z]{3,}/.test(l) && l.length > 15)
    ?? lines.find((l) => /^#/.test(l))?.replace(/^#+\s*/, '') ?? '';
  const sentence = (/^(.+?[.!?])(\s|$)/.exec(line)?.[1] ?? line).replace(/[*_`]/g, '');
  return sentence.length > max ? sentence.slice(0, max - 1).replace(/\s+\S*$/, '') + '…' : sentence;
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n).replace(/\s+\S*$/, '') + ' …' : s);

export const SYSTEM = 'You describe software and hardware projects for a map of one person\'s workstation. You answer with one JSON object and nothing else. You only state what the given text supports.';

export const RELATION_KINDS = ['tests', 'uses', 'depends', 'hardware', 'protocol', 'related'] as const;

/** The user message for one project. `catalogue` lists the other projects. */
export function buildPrompt(input: ProjectInput, catalogue: CatalogueEntry[], areasReason: string | null): string {
  const parts: string[] = [];
  parts.push(`Project: ${input.name}`);
  if (input.languages.length) parts.push(`Languages: ${input.languages.slice(0, 5).join(', ')}`);
  if (input.remote) parts.push(`Git remote: ${input.remote}`);
  const dirs = input.dirs.slice(0, LIMITS.topEntries).map((d) => `${d.name}/ (${d.files} files)`);
  const files = input.files.slice(0, Math.max(0, LIMITS.topEntries - dirs.length));
  parts.push(`Top level: ${[...dirs, ...files].join(', ') || '(empty)'}`);
  for (const [dir, names] of Object.entries(input.inside).slice(0, LIMITS.subDirs)) {
    parts.push(`Inside ${dir}/: ${names.slice(0, LIMITS.subEntries).join(', ')}`);
  }
  if (input.readme.trim()) parts.push(`README (start):\n"""\n${clip(cleanReadme(input.readme), LIMITS.readme)}\n"""`);
  else parts.push('README: none');
  if (input.briefing.trim()) parts.push(`Current state (from its briefing):\n"""\n${clip(input.briefing.trim(), LIMITS.briefing)}\n"""`);
  if (input.known.length) parts.push(`Relations already known: ${input.known.slice(0, LIMITS.relations).join('; ')}`);

  const others = catalogue.filter((c) => c.name !== input.name).slice(0, LIMITS.catalogue);
  parts.push(others.length
    ? `Other projects on this machine:\n${others.map((c) => `- ${c.name}${c.blurb ? `: ${clip(c.blurb, LIMITS.blurb)}` : ''}`).join('\n')}`
    : 'Other projects on this machine: none');

  const areaRule = areasReason
    ? `"areas": 3 to 7 parts of the project, because ${areasReason}. Each {"name": short name, "paths": [existing paths from the listing above, relative, with / ], "summary": a few words}. Every path must appear above.`
    : '"areas": null (the folders are fine).';
  parts.push([
    'Answer with this JSON object:',
    '{"summary": "...", "areas": ..., "relations": [...]}',
    '"summary": one line, at most 90 characters, what the project is and does; no project name at the start, no marketing words.',
    areaRule,
    `"relations": links to other projects from the list that a file scan cannot see: the same hardware or device, the same bus or protocol, one is firmware and the other its test or flashing tool, one uses the other's service. Each {"to": exact name from the list, "kind": one of ${RELATION_KINDS.join('|')}, "why": the concrete reason in a few words}. "tests" means this project tests or drives the other. Leave out links already known and links you would have to guess; [] when there are none.`,
  ].join('\n'));
  return parts.join('\n\n');
}

/** What the model sees of this project, apart from the other projects: when it is unchanged, the project is not analysed again. */
export function fingerprint(input: ProjectInput, areasReason: string | null): string {
  const h = createHash('sha1');
  h.update(JSON.stringify([
    input.name, input.languages.slice(0, 5), input.dirs.map((d) => d.name), input.files, input.inside,
    clip(cleanReadme(input.readme), LIMITS.readme), clip(input.briefing.trim(), LIMITS.briefing), areasReason,
  ]));
  return h.digest('hex').slice(0, 16);
}
