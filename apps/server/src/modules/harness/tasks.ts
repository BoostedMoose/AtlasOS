// Task reports: when a session ends, a rule-based report of what happened is written to
// <project>/.atlas/tasks/. Reports are an archive: searchable, never loaded automatically
// (except the few related ones the start context picks for a new task in the same project).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import type { Item, Json, Session } from '@atlas/protocol';
import { slug } from '../../kernel/store.ts';
import { isInside } from './paths.ts';

export interface ReportFacts {
  title: string;
  markdown: string;
  files: string[];
  decisions: string[];
  open: string[];
}

export interface ReportInfo {
  id: string;
  path: string;
  project: string | null;
  title: string;
  session: string | null;
  state: string | null;
  date: number;
}

const DECISION_RE = /\b(decided|decision|i chose|we chose|chose to|went with|opted|instead of|rather than|because)\b/i;
const OPEN_RE = /\b(todo|open question|not yet|still open|remaining|could not|couldn't|unable to|left to do|follow-up|next step|not done|unclear|needs? the owner|blocked)\b/i;

function inputOf(i: Item): Record<string, Json> {
  const v = i.tool?.input;
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, Json>) : {};
}

function commandOf(i: Item): string {
  const c = inputOf(i).command ?? inputOf(i).cmd;
  return Array.isArray(c) ? c.join(' ') : typeof c === 'string' ? c : '';
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

function sentences(text: string): string[] {
  return text.split(/\n+|(?<=[.!?])\s+(?=[A-ZÄÖÜ])/).map((s) => s.replace(/^[-*#>\s]+/, '').trim()).filter((s) => s.length > 12 && s.length < 400);
}

export function buildReport(input: {
  session: Session;
  items: Item[];
  task: string;
  projectRoot: string;
  projectName: string;
  mandate?: { id: string; branch: string; parked: { question: string }[]; endReason?: string };
}): ReportFacts {
  const { session: s, items, projectRoot } = input;
  const title = s.task || s.title || clip(input.task.split('\n')[0], 70);
  const files = new Set<string>();
  const commands: string[] = [];
  const refused: string[] = [];
  const errors: string[] = [];
  const texts: string[] = [];
  let edits = 0;
  const parkedText = (input.mandate?.parked ?? []).map((p) => p.question).join('\n');
  for (const i of items) {
    // what a subagent says is addressed to its parent agent, not a result of the session
    if (i.type === 'assistant' || i.type === 'result') { if (i.text && !i.parentItem) texts.push(i.text); continue; }
    if (i.type === 'error' && i.text && !i.parentItem) { errors.push(clip(i.text.split('\n')[0], 200)); continue; }
    if (i.type !== 'tool' || !i.tool) continue;
    const cmd = commandOf(i);
    if (i.tool.status === 'denied' && !parkedText.includes(cmd || '\u0000') && !(i.tool.files ?? []).some((f) => parkedText.includes(f))) refused.push(clip(`${i.tool.name}${cmd ? ` \`${clip(cmd, 100)}\`` : i.tool.files?.length ? ` ${i.tool.files.map((f) => rel(projectRoot, f)).join(', ')}` : ''}`, 200));
    if (cmd) commands.push(`\`${clip(cmd.replace(/\s+/g, ' '), 120)}\` (${i.tool.status === 'ok' ? 'ok' : i.tool.status === 'error' ? 'failed' : i.tool.status})`);
    else if (i.tool.status === 'ok' && i.tool.files?.length && /edit|write|patch|create|multi|notebook/i.test(i.tool.name)) {
      edits++;
      for (const f of i.tool.files) files.add(rel(projectRoot, f));
    }
  }
  const last = [...items].reverse().find((i) => (i.type === 'result' || i.type === 'assistant') && !i.parentItem && i.text?.trim())?.text?.trim() ?? '';
  const all = texts.flatMap(sentences);
  const decisions = [...new Set(all.filter((x) => DECISION_RE.test(x)))].slice(-8).map((x) => clip(x, 300));
  const open = [
    ...(input.mandate?.parked ?? []).map((p) => `Parked: ${clip(p.question, 250)}`),
    ...refused.map((r) => `Refused or not approved: ${r}`),
    ...errors.map((e) => `Error: ${e}`),
    ...[...new Set(all.filter((x) => OPEN_RE.test(x)))].slice(-6).map((x) => clip(x, 300)),
  ].slice(0, 14);

  const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
  const head: string[] = [
    '---',
    `session: ${s.id}`,
    `provider: ${s.provider}`,
    s.model ? `model: ${s.model}` : '',
    `project: ${s.project ?? input.projectName}`,
    `state: ${s.state}`,
    `started: ${iso(s.startedAt)}`,
    `ended: ${iso(s.updatedAt || Date.now())}`,
    input.mandate ? `mandate: ${input.mandate.id}` : '',
    input.mandate ? `branch: ${input.mandate.branch}` : '',
    s.usage?.turns !== undefined ? `turns: ${s.usage.turns}` : '',
    s.usage?.inputTokens !== undefined ? `tokens: ${(s.usage.inputTokens ?? 0) + (s.usage.outputTokens ?? 0)}` : '',
    '---',
  ].filter(Boolean);
  const body: string[] = [
    '', `# ${title}`, '',
    '## Goal', '', clip(input.task.trim(), 2000) || '(no task text recorded)', '',
    '## What was done', '',
  ];
  if (edits) body.push(`- Edited ${files.size} file(s) in ${edits} step(s).`);
  if (commands.length) {
    body.push(`- Ran ${commands.length} command(s)${commands.length > 15 ? ', the last 15:' : ':'}`);
    for (const c of commands.slice(-15)) body.push(`  - ${c}`);
  }
  if (input.mandate) body.push(`- Worked under mandate ${input.mandate.id} on branch \`${input.mandate.branch}\`${input.mandate.endReason ? ` (ended: ${input.mandate.endReason})` : ''}.`);
  if (!edits && !commands.length) body.push('- No file edits or commands were recorded.');
  body.push('', '## Result', '', last ? clip(last, 2500) : `The session ended as "${s.state}" without a closing message.`, '');
  body.push('## Decisions', '');
  body.push(...(decisions.length ? decisions.map((d) => `- ${d}`) : ['- None recorded.']), '');
  body.push('## Open points', '');
  body.push(...(open.length ? open.map((d) => `- ${d}`) : ['- None recorded.']), '');
  body.push('## Files touched', '');
  body.push(...(files.size ? [...files].sort().slice(0, 60).map((f) => `- ${f}`) : ['- None.']), '');
  return { title, markdown: [...head, ...body].join('\n'), files: [...files], decisions, open };
}

function rel(root: string, f: string): string {
  return isInside(root, f) ? relative(root, f).replace(/\\/g, '/') : f;
}

export function reportName(s: Session, title: string): string {
  const d = new Date(s.startedAt || Date.now()).toISOString().slice(0, 10);
  return `${d}-${slug(title).slice(0, 40)}-${s.id}.md`;
}

/** Put a refined summary (from the local model) after the goal, keeping the rule-based facts. */
export function withSummary(markdown: string, summary: string): string {
  const clean = summary.trim().replace(/^#+\s.*\n/, '').trim();
  if (!clean) return markdown;
  const marker = '\n## What was done';
  const i = markdown.indexOf(marker);
  const block = `\n## Summary\n\n${clean}\n`;
  return i < 0 ? markdown + block : markdown.slice(0, i) + block + markdown.slice(i);
}

export function headerOf(text: string): Record<string, string> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const out: Record<string, string> = {};
  if (!m) return out;
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

export function readReports(dirs: { dir: string; project: string | null }[], max = 2000): (ReportInfo & { text: string })[] {
  const out: (ReportInfo & { text: string })[] = [];
  for (const { dir, project } of dirs) {
    if (!existsSync(dir)) continue;
    let names: string[] = [];
    try { names = readdirSync(dir).filter((n) => n.endsWith('.md')); } catch { continue; }
    for (const n of names) {
      if (out.length >= max) break;
      const path = join(dir, n);
      try {
        const st = statSync(path);
        if (!st.isFile() || st.size > 512 * 1024) continue;
        const text = readFileSync(path, 'utf8');
        const h = headerOf(text);
        const title = /^#\s+(.+)$/m.exec(text.replace(/^---[\s\S]*?\n---/, ''))?.[1]?.trim() ?? basename(n, '.md');
        const date = Date.parse(h.started ?? '') || st.mtimeMs;
        out.push({ id: basename(n, '.md'), path, project: h.project ?? project, title, session: h.session ?? null, state: h.state ?? null, date, text });
      } catch { /* unreadable report: skip */ }
    }
  }
  return out.sort((a, b) => b.date - a.date);
}

const STOP = new Set('the and for with that this from into have will what when then than them they their there were been also only some more such each make made does done task please should would could about after before your just like need want work file files code'.split(' '));

export function terms(text: string): string[] {
  return [...new Set(text.toLowerCase().split(/[^a-z0-9äöüß_.-]+/).filter((w) => w.length >= 4 && !STOP.has(w)))];
}

export function search(reports: (ReportInfo & { text: string })[], query: string, limit = 30) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const hits: (ReportInfo & { snippet: string })[] = [];
  for (const r of reports) {
    const lower = r.text.toLowerCase();
    if (!words.every((w) => lower.includes(w))) continue;
    const at = lower.indexOf(words[0]);
    const from = Math.max(0, at - 120);
    const snippet = (from ? '…' : '') + r.text.slice(from, at + 200).replace(/\s+/g, ' ').trim() + '…';
    const { text: _t, ...info } = r;
    hits.push({ ...info, snippet });
    if (hits.length >= limit) break;
  }
  return hits;
}

/** Reports most related to a new task: shared rare words, newest first on ties. */
export function related(reports: (ReportInfo & { text: string })[], task: string, max = 3) {
  const want = terms(task);
  if (!want.length) return [];
  const scored = reports.map((r) => {
    const have = new Set(terms(r.text));
    return { r, score: want.filter((w) => have.has(w)).length };
  }).filter((x) => x.score >= Math.min(2, want.length)).sort((a, b) => b.score - a.score || b.r.date - a.r.date);
  return scored.slice(0, max).map((x) => x.r);
}
