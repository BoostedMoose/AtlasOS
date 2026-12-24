// What the diff viewer needs to know about lines, without drawing any: which stand side by side, what one edit of an
// agent changed, and which files are open at first.
import type { DiffHunk, DiffRow, FileDiff, Json } from '@atlas/protocol';
import { diffLines, folded } from '../artifact/diff.ts';

/** One line of the view: a line of the file, the head of a hunk, or an empty place beside a line of the other side. */
export type Cell = { row: DiffRow } | { head: string } | null;

export const extOf = (path: string) => {
  const name = path.split('/').pop()!.toLowerCase();
  return name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : name;
};

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const linesOf = (f: Pick<FileDiff, 'hunks'>) => f.hunks.reduce((n, h) => n + h.lines.length, 0);

const headOf = (h: DiffHunk) => (h.newStart || h.oldStart ? `Line ${h.newStart || h.oldStart}` : '') + (h.header ? `  ${h.header}` : '');
/** a new file is one hunk from line 1: its head would say nothing */
const needsHead = (hunks: DiffHunk[]) => hunks.length > 1 || (hunks[0]?.newStart || hunks[0]?.oldStart || 0) > 1 || !!hunks[0]?.header;

export function unified(hunks: DiffHunk[]): Cell[] {
  const heads = needsHead(hunks);
  return hunks.flatMap((h) => [...(heads ? [{ head: headOf(h) }] : []), ...h.lines.map((row) => ({ row }))]);
}

/** Old on the left, new on the right; what replaced each other stands in the same line. Both are of the same length. */
export function sides(hunks: DiffHunk[]): [Cell[], Cell[]] {
  const heads = needsHead(hunks), left: Cell[] = [], right: Cell[] = [];
  for (const h of hunks) {
    if (heads) { left.push({ head: headOf(h) }); right.push({ head: '' }); }
    let gone: DiffRow[] = [], came: DiffRow[] = [];
    const flush = () => {
      for (let i = 0; i < Math.max(gone.length, came.length); i++) { left.push(gone[i] ? { row: gone[i] } : null); right.push(came[i] ? { row: came[i] } : null); }
      gone = []; came = [];
    };
    for (const row of h.lines) {
      if (row.type === 'del') { if (came.length) flush(); gone.push(row); } else if (row.type === 'add') came.push(row); else { flush(); left.push({ row }); right.push({ row }); }
    }
    flush();
  }
  return [left, right];
}

/** columns the longest line takes, so that the width is known before all lines are drawn */
export function columns(cells: Cell[], tab = 4): number {
  let most = 0;
  for (const c of cells) {
    const t = !c ? '' : 'row' in c ? c.row.text : c.head;
    // tabs reach at most `tab` columns further
    let n = t.length;
    if (t.includes('\t')) { n = 0; for (const ch of t) n = ch === '\t' ? n - (n % tab) + tab : n + 1; }
    if (n > most) most = n;
  }
  return most;
}

export const LARGE = 400;

/** Which files are open at first: not the long ones, and on a narrow screen with many files none, so it reads as a list. */
export function openAtFirst(files: FileDiff[], narrow: boolean): Set<string> {
  const out = new Set<string>();
  if (narrow && files.length > 6) return out;
  let sum = 0;
  for (const f of files) {
    const n = linesOf(f);
    if (n > LARGE || sum + n > 4000) continue;
    sum += n;
    out.add(f.path);
  }
  return out;
}

// ── the edit steps of a run ──

/** Two texts as a change of a file. `whole`: they are the entire file, so the line numbers are right. */
export function changeOf(path: string, old: string, now: string, whole = false): FileDiff {
  const cut = (s: string) => s.replace(/\r\n/g, '\n').replace(/\n$/, '');
  const a = cut(old), b = cut(now);
  const lines = a === b ? [] : folded(diffLines(a, b)).filter((l) => !(l.kind === 'old' && !a) && !(l.kind === 'new' && !b));
  const hunks: DiffHunk[] = [];
  let open: DiffHunk | undefined;
  for (const l of lines) {
    if (l.kind === 'gap') { open = undefined; continue; }
    if (!open) hunks.push(open = { oldStart: whole ? l.a ?? 1 : 0, newStart: whole ? l.b ?? 1 : 0, lines: [] });
    open.lines.push({ type: l.kind === 'old' ? 'del' : l.kind === 'new' ? 'add' : 'context', text: l.text, ...(whole && l.a ? { old: l.a } : {}), ...(whole && l.b ? { new: l.b } : {}) });
  }
  const n = (k: string) => lines.filter((l) => l.kind === k).length;
  return { path: path.replace(/\\/g, '/'), state: 'modified', added: n('new'), deleted: n('old'), hunks };
}

const text = (v: Json | undefined) => (typeof v === 'string' ? v : undefined);

/** What an edit step of an agent changed, when its input holds the texts; undefined: show the input as it is. */
export function editOf(input: Json | undefined): FileDiff | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const i = input as Record<string, Json>;
  const path = text(i.file_path) ?? text(i.path);
  if (!path) return undefined;
  const pair = (e: Record<string, Json>): [string, string] | undefined => {
    const old = text(e.old_string) ?? text(e.old_text), now = text(e.new_string) ?? text(e.new_text);
    return old === undefined || now === undefined ? undefined : [old, now];
  };
  const one = pair(i);
  if (one) return { ...changeOf(path, ...one), ...(i.replace_all === true ? { note: 'At every place where this text stood.' } : {}) };
  if (Array.isArray(i.edits)) {
    const all = i.edits.map((e) => (e && typeof e === 'object' && !Array.isArray(e) ? pair(e as Record<string, Json>) : undefined));
    if (!all.length || all.some((x) => !x)) return undefined;
    const parts = all.map((x) => changeOf(path, ...x!));
    return { ...parts[0], added: parts.reduce((n, p) => n + p.added, 0), deleted: parts.reduce((n, p) => n + p.deleted, 0), hunks: parts.flatMap((p) => p.hunks) };
  }
  const content = text(i.content);
  return content === undefined ? undefined : { ...changeOf(path, '', content, true), note: 'The whole file as it was written; what stood there before is not part of this step.' };
}
