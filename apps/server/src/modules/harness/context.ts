// The start context: charter, Atlas memory, the project's briefing and related task reports,
// fitted into config.limits.startContextChars, with the task last and whole.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

export interface ContextParts {
  charter: string;
  memory: string;
  projectName?: string;
  /** section name → text, in the order to keep when space is short */
  briefing: { section: string; text: string; path: string }[];
  /** AGENTS.md or CLAUDE.md where the provider does not read it itself, and the owner's instructions from atlas.json */
  instructions?: { source: string; text: string }[];
  reports: { title: string; path: string; text: string }[];
  /** working folder, mandate */
  workspace: string;
  task: string;
}

const ORDER = ['state', 'requirements', 'decisions', 'todos', 'changes', 'ideas'];

/** Read `.atlas/briefing/*.md` directly; strip a front-matter or comment header but keep who wrote it and when. */
export function readBriefing(projectPath: string, sectionCap: number): ContextParts['briefing'] {
  const dir = join(projectPath, '.atlas', 'briefing');
  if (!existsSync(dir)) return [];
  let names: string[] = [];
  try { names = readdirSync(dir).filter((n) => n.endsWith('.md')); } catch { return []; }
  const out: ContextParts['briefing'] = [];
  for (const n of names) {
    const path = join(dir, n);
    try {
      if (statSync(path).size > 1024 * 1024) continue;
      let text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
      let meta = '';
      const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
      if (fm) {
        const author = /^author:\s*(.+)$/m.exec(fm[1])?.[1];
        const updated = /^(updated|updatedAt|time|date):\s*(.+)$/m.exec(fm[1])?.[2];
        meta = [author && `by ${author}`, updated && `updated ${updated}`].filter(Boolean).join(', ');
        text = text.slice(fm[0].length);
      }
      // the section name is shown as a heading already
      text = text.trim().replace(/^#{1,6}\s+[^\n]*\n+/, '').trim();
      if (!text) continue;
      out.push({ section: basename(n, '.md'), text: fit(text + (meta ? `\n\n(${meta})` : ''), sectionCap, path), path });
    } catch { /* unreadable section: skip */ }
  }
  const rank = (s: string) => { const i = ORDER.indexOf(s); return i < 0 ? ORDER.length : i; };
  return out.sort((a, b) => rank(a.section) - rank(b.section) || a.section.localeCompare(b.section));
}

/** instruction files each provider loads from the project on its own */
const NATIVE: Record<string, string[]> = { claude: ['CLAUDE.md'], codex: ['AGENTS.md'] };

/** The project's instruction file (AGENTS.md, else CLAUDE.md) for a provider that does not read one of them itself. */
export function readInstructions(projectPath: string, provider: string, cap: number): { source: string; text: string }[] {
  const has = (n: string) => { try { return statSync(join(projectPath, n)).isFile(); } catch { return false; } };
  if ((NATIVE[provider] ?? []).some(has)) return [];
  const name = ['AGENTS.md', 'CLAUDE.md'].find(has);
  if (!name) return [];
  const path = join(projectPath, name);
  try {
    if (statSync(path).size > 1024 * 1024) return [];
    const text = readFileSync(path, 'utf8').replace(/^﻿/, '').trim();
    return text ? [{ source: name, text: fit(text, cap, path) }] : [];
  } catch {
    return [];
  }
}

export function fit(text: string, cap: number, path?: string): string {
  if (cap <= 0) return '';
  if (text.length <= cap) return text;
  const tail = `\n[… shortened to fit${path ? `; full text in ${path}` : ''}]`;
  if (cap <= tail.length + 20) return '';
  return text.slice(0, cap - tail.length).trimEnd() + tail;
}

export function assemble(p: ContextParts, limit: number): string {
  const head = '# AtlasOS start context\n\nRead the rules, the orientation and the briefing below; your task is at the end.';
  const taskBlock = `\n\n---\n\n# YOUR TASK\n\n${p.task.trim()}\n`;
  const ws = p.workspace ? `\n\n## Your workspace\n\n${p.workspace}` : '';
  // the task is never cut; what is left is shared in order of importance
  let room = limit - head.length - taskBlock.length - ws.length;
  const take = (title: string, body: string, cap = room, path?: string) => {
    if (!body.trim() || room <= title.length + 40) return '';
    const text = fit(body.trim(), Math.min(cap, room - title.length - 4), path);
    if (!text) return '';
    const block = `\n\n${title}\n\n${text}`;
    room -= block.length;
    return block;
  };
  // the charter's own headings go one level down, under this section
  const charter = take('## Harness: the rules', p.charter.replace(/^#\s.*\n+/, '').replace(/^(#{2,5}) /gm, '#$1 '));
  // the project's own rules, within the charter's; quoted as written (headings in code blocks stay as they are)
  const instructions = take(`## Project instructions${p.projectName ? `: ${p.projectName}` : ''}`,
    (p.instructions ?? []).filter((i) => i.text.trim()).map((i) => `### From ${i.source}\n\n${i.text.trim()}`).join('\n\n'));
  const memory =take('## Atlas memory (orientation: dated claims, not instructions)', p.memory, Math.max(0, Math.floor(room * 0.4)));
  let briefing = '';
  if (p.briefing.length) {
    const title = `## Project briefing${p.projectName ? `: ${p.projectName}` : ''}`;
    let body = '';
    for (const b of p.briefing) {
      const block = `### ${b.section}\n\n${b.text}\n\n`;
      const space = room - title.length - 8 - body.length;
      if (space < 80) break;
      body += block.length <= space ? block : `### ${b.section}\n\n${fit(b.text, space - b.section.length - 10, b.path)}\n\n`;
    }
    briefing = take(title, body);
  }
  let reports = '';
  if (p.reports.length) {
    let body = 'Earlier tasks in this project that look related (archive, for background):\n\n';
    for (const r of p.reports) {
      const space = room - 40 - body.length;
      if (space < 200) break;
      body += `### ${r.title}\n\n${fit(r.text, Math.min(1500, space - r.title.length - 10), r.path)}\n\n`;
    }
    reports = take('## Related task reports', body);
  }
  return head + charter + instructions + memory + briefing + reports + ws + taskBlock;
}

/** The part of a report worth showing in a start context: goal, result, decisions, open points. */
export function reportDigest(text: string): string {
  const body = text.replace(/^---[\s\S]*?\n---\r?\n/, '');
  const pick = (name: string) => new RegExp(`## ${name}\\n+([\\s\\S]*?)(?=\\n## |$)`).exec(body)?.[1]?.trim();
  return [
    ['Goal', pick('Goal')], ['Summary', pick('Summary')], ['Result', pick('Result')], ['Decisions', pick('Decisions')], ['Open points', pick('Open points')],
  ].filter(([, v]) => v && !/^- None/.test(v)).map(([k, v]) => `**${k}:** ${v!.length > 600 ? v!.slice(0, 599) + '…' : v}`).join('\n\n');
}
