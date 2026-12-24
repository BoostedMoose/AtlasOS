// What a run may do while it works on a plan: look, and nothing else. The agent program is told the same, but what counts
// is decided here, before the policy is asked: the policy still has the last word on everything that is not refused.
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { AgentQuestion, Session } from '@atlas/protocol';
import type { ToolRequest } from '../../kernel/services.ts';
import { classify, flavorFor } from '../harness/shell.ts';

const WHY = 'This run works on a plan: nothing is changed before the owner approves it. Put the change into the plan.';
const fold = (p: string) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));

/** Claude Code keeps the text of a plan in a file of its own, outside every project. */
export function isPlanFile(tool: ToolRequest, home = homedir()): boolean {
  const dir = fold(join(home, '.claude', 'plans'));
  return tool.kind === 'edit' && !!tool.files?.length && tool.files.every((f) => fold(dirname(resolve(f))) === dir && /\.md$/i.test(basename(f)));
}

/** Why a tool call is refused while the run works on a plan; undefined: the policy decides it as always. */
export function planRefuses(tool: ToolRequest, cwd: string, home = homedir()): string | undefined {
  if (tool.kind === 'edit') return isPlanFile(tool, home) ? undefined : WHY;
  if (tool.kind !== 'shell') return undefined;
  const v = classify(tool.command ?? '', { cwd, home, root: cwd, flavor: flavorFor(tool.name) });
  return tool.command?.trim() && v.level === 'read' && !v.writes.length ? undefined : `${WHY} Only commands that change nothing run now.`;
}

/** What a plan needs and the policy would ask for: its own file, and finding the tool that hands it over. */
export const planNeeds = (tool: ToolRequest, home = homedir()) => isPlanFile(tool, home) || tool.name === 'ToolSearch';

/** A session as the policy sees it: tools nobody knows are asked for while it plans, also in an Autonomous Loop. */
export const planned = (s: Session, tool: ToolRequest): Session => (s.plan && s.free && tool.kind === 'other' ? { ...s, free: undefined } : s);

/** Questions with their options as text, for lists, push messages and a mandate's review. */
export function questionText(list: AgentQuestion[]): string {
  return list.map((q) => [q.question, ...q.options.map((o) => `- ${o.label}${o.description ? `: ${o.description}` : ''}`)].join('\n')).join('\n\n');
}
