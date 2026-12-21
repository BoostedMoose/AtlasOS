// Text for the local model (ideas) and for the building agent (the task). Kept short: a 32k-context
// local model reads the task together with the guide, the charter and its own tool results.
import type { Kind, Proposal, Size } from './proposal.ts';
import { oneLine, titleKey } from './proposal.ts';

export const SUGGEST_SYSTEM = `You propose improvements to AtlasOS, a self-hosted control center (Node server with modules, React web panels).
Each idea must be concrete and small: one new server module with one to three actions, or one new panel, or one focused fix, that one agent can build and test in an hour.
Base every idea on what you are shown (modules, actions, failures, todos). Do not repeat existing proposals. No vague ideas ("improve performance"), no rewrites, no new dependencies.
Answer with JSON only: {"ideas":[{"title":"...","why":"...","change":"...","kind":"module|panel|improvement","size":"small|medium"}]}
title: under 80 characters, starts with a verb. why: one sentence. change: two to four sentences naming the files or actions. At most 3 ideas; {"ideas":[]} if nothing qualifies.`;

export interface Idea { title: string; why: string; change: string; kind: Kind; size: Size }

/** Read the model's answer; drop what is vague, large, too long or already known. */
export function parseIdeas(raw: string | null, known: string[], max = 3): Idea[] {
  if (!raw) return [];
  let data: unknown;
  try {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) return [];
    data = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return [];
  }
  const list = (data as { ideas?: unknown }).ideas;
  if (!Array.isArray(list)) return [];
  const seen = new Set(known.map(titleKey));
  const out: Idea[] = [];
  for (const x of list) {
    if (!x || typeof x !== 'object') continue;
    const o = x as Record<string, unknown>;
    const title = typeof o.title === 'string' ? oneLine(o.title) : '';
    const change = typeof o.change === 'string' ? o.change.trim() : '';
    if (title.length < 8 || title.length > 120 || change.length < 20) continue;
    const size = o.size === 'small' || o.size === 'medium' ? o.size : o.size === 'large' ? null : 'small';
    if (!size) continue;
    const key = titleKey(title);
    if (seen.has(key)) continue;
    seen.add(key);
    const kind: Kind = o.kind === 'module' || o.kind === 'panel' ? o.kind : 'improvement';
    out.push({ title, why: typeof o.why === 'string' ? o.why.trim() : '', change, kind, size });
    if (out.length >= max) break;
  }
  return out;
}

/** What the model sees for ideas: compact lists, capped. */
export function suggestPrompt(input: {
  modules: { id: string; name: string; description?: string; ok: boolean }[];
  actions: { name: string; module: string }[];
  failures: string[];
  todos: string[];
  proposals: { title: string; status: string }[];
  panels: string[];
}, maxChars = 9000): string {
  const byModule = new Map<string, string[]>();
  for (const a of input.actions) byModule.set(a.module, [...(byModule.get(a.module) ?? []), a.name]);
  const parts: string[] = [];
  parts.push('Server modules (id: description; actions):');
  for (const m of input.modules) parts.push(`- ${m.id}${m.ok ? '' : ' (FAILED TO START)'}: ${oneLine(m.description ?? m.name).slice(0, 120)}; ${(byModule.get(m.id) ?? []).join(', ') || 'no actions'}`);
  if (input.panels.length) parts.push('', `Web panels: ${input.panels.join(', ')}`);
  parts.push('', 'Recent failures and notices:', ...(input.failures.length ? input.failures.slice(0, 15).map((f) => `- ${oneLine(f).slice(0, 200)}`) : ['- none']));
  parts.push('', 'Open todos:', ...(input.todos.length ? input.todos.slice(0, 12).map((t) => `- ${oneLine(t).slice(0, 160)}`) : ['- none']));
  parts.push('', 'Existing proposals (do not repeat):', ...(input.proposals.length ? input.proposals.slice(0, 40).map((p) => `- ${p.title} (${p.status})`) : ['- none']));
  parts.push('', 'Suggest up to 3 small, concrete ideas. Every action listed above already exists and works: do not suggest something an existing action already does under another name (check the list first). Fewer ideas, or none, is better than a duplicate.');
  let text = parts.join('\n');
  if (text.length > maxChars) text = text.slice(0, maxChars - 200) + '\n…\nSuggest up to 3 small, concrete ideas.';
  return text;
}

/** First line of every proposal task; the server finds its builds by it. */
export const taskHead = (p: Proposal) => `AtlasOS proposal ${p.id}: ${p.title}`;
export const proposalOfTask = (title: string) => /^AtlasOS proposal (p-[0-9a-z]{8})\b/i.exec(title)?.[1];

/** The agent's task: the proposal, where its code goes, how to check, and the guide itself. */
export function buildTask(input: { proposal: Proposal; branch: string; base: string; guide: string | null; checkCommand: string }): string {
  const { proposal: p } = input;
  const where = p.kind === 'improvement'
    ? 'This is a change to existing code: change only the files the proposal needs, and keep the change small.'
    : `This is a new ${p.kind}. Its code goes only into its own folders: ${p.kind === 'panel' ? '`apps/web/src/panels/<id>/` (and, if it needs server data, a server module in `modules/<id>/`)' : '`modules/<id>/` (and, if it has a view, `apps/web/src/panels/<id>/`)'}. Choose a short lowercase id. Do not edit the kernel, other modules, other panels, package.json or lock files.`;
  return [
    taskHead(p),
    '',
    `You are building a change to AtlasOS itself, in a git worktree on branch \`${input.branch}\` (started from ${input.base.slice(0, 10)}). Nothing here is live: the owner reviews your branch and decides whether to accept it.`,
    '',
    '## The proposal',
    `Title: ${p.title}`,
    `Why: ${p.why || '(not given)'}`,
    `What it changes: ${p.change || '(not given)'}`,
    `Size: ${p.size}`,
    '',
    '## How',
    `1. ${where}`,
    '2. Read the guide below first, then only the contract files you need (read the parts you need, not whole large files).',
    '3. Write the code and at least one unit test (`*.test.ts` next to the code, node:test).',
    `4. Check: \`${input.checkCommand}\`. It type-checks, runs the tests of what you changed and loads your module. Fix what it reports and run it again until it passes.`,
    `5. Commit on this branch: \`git add -A\`, then \`git commit -m "${p.title.replace(/"/g, "'").slice(0, 70)}"\`. Never push.`,
    '6. Finish with a short report: the files you added or changed, what the check said, what is still open.',
    '',
    '## Guide (docs/MODULES.md)',
    '',
    input.guide?.trim() || 'docs/MODULES.md is missing in this checkout. Follow the example of an existing module in apps/server/src/modules/ and an existing panel in apps/web/src/panels/.',
  ].join('\n');
}
