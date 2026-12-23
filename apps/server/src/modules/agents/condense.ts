// What a run was about, short enough for the prompt of the run that takes over from it: task, what was said,
// files changed, open points. The files and points come from the same rules as the task reports.
import type { Item, Session } from '@atlas/protocol';

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}… (${s.length - n} more characters)` : s);
const NAMES: Record<string, string> = { owner: 'Owner', core: 'Atlas', system: 'AtlasOS' };

export async function condense(s: Session, items: Item[], maxChars: number): Promise<string> {
  // loaded when needed: the harness reads its folders on import
  const { buildReport } = await import('../harness/tasks.ts');
  const task = items.find((i) => i.type === 'user')?.text ?? s.task ?? s.title;
  const facts = buildReport({ session: s, items, task, projectRoot: s.cwd, projectName: s.project ?? s.cwd });
  const said = items.filter((i) => !i.parentItem && (i.text?.trim() || i.attachments?.length) && ['user', 'assistant', 'result'].includes(i.type));
  const head = [
    '## Earlier run',
    `You take over from another agent (${s.provider}${s.model ? `, ${s.model}` : ''}). Its work is in the folder as it left it; check the state before you go on.`,
    '', '### Its task', clip(task, Math.floor(maxChars * 0.25)),
  ].join('\n');
  const tail = [
    ...(facts.files.length ? ['', '### Files it changed', ...facts.files.slice(0, 60).map((f) => `- ${f}`)] : []),
    ...(facts.open.length ? ['', '### Open points', ...facts.open.map((o) => `- ${o}`)] : []),
  ].join('\n');
  // the latest exchanges matter most: fill from the end
  let room = maxChars - head.length - tail.length;
  const lines: string[] = [];
  for (let n = said.length - 1; n >= 0; n--) {
    const i = said[n]!;
    if (i.text === task && i.type === 'user') continue;
    const line = `${i.type === 'user' ? NAMES[i.from ?? 'owner'] : 'Agent'}: ${clip((i.text ?? '').trim(), 3000)}${i.attachments?.length ? ` [attached then: ${i.attachments.map((a) => a.name).join(', ')}]` : ''}`;
    room -= line.length + 1;
    if (room < 0) { lines.unshift(`(${n + 1} earlier messages left out)`); break; }
    lines.unshift(line);
  }
  return `${head}\n${lines.length ? `\n### What was said\n${lines.join('\n')}\n` : ''}${tail}`;
}
