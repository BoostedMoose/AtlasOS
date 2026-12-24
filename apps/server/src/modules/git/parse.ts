// What git prints, read into data. Plain functions, so that every odd case can be tested with text.
import type { DiffHunk, DiffRow, FileDiff, GitDiff } from '@atlas/protocol';

export interface DiffLimits {
  /** lines kept per file, and in all */
  perFile: number;
  total: number;
  files: number;
  /** characters kept per line */
  line: number;
}

/** A name as git writes it: in quotes with escapes where it holds quotes, line breaks or control characters. */
export function unquote(name: string): string {
  if (!name.startsWith('"') || !name.endsWith('"') || name.length < 2) return name;
  const bytes: number[] = [];
  const s = name.slice(1, -1), plain: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };
  for (let i = 0; i < s.length;) {
    if (s[i] !== '\\') { const c = String.fromCodePoint(s.codePointAt(i)!); bytes.push(...Buffer.from(c)); i += c.length; continue; }
    const oct = /^[0-7]{3}/.exec(s.slice(i + 1, i + 4));
    if (oct) { bytes.push(parseInt(oct[0], 8)); i += 4; } else { bytes.push(plain[s[i + 1]] ?? s.charCodeAt(i + 1)); i += 2; }
  }
  return Buffer.from(bytes).toString('utf8');
}

const side = (raw: string, prefix: string) => {
  // git ends a name with a tab when it holds a space
  const n = unquote(raw.replace(/\t$/, ''));
  return n === '/dev/null' ? undefined : n.startsWith(prefix) ? n.slice(prefix.length) : n;
};

/** The one name in `diff --git a/x b/x`; for what is renamed, the lines below name both. */
function nameIn(line: string): string {
  const rest = line.slice('diff --git '.length);
  if (rest.startsWith('"')) return side(/^"(?:\\.|[^"\\])*"/.exec(rest)?.[0] ?? rest, 'a/') ?? rest;
  const half = (rest.length - 1) / 2;
  if (Number.isInteger(half) && rest.slice(2, half) === rest.slice(half + 3)) return rest.slice(2, half);
  return side(rest.split(' b/')[0], 'a/') ?? rest;
}

const MODES: Record<string, string> = { 100644: 'normal file', 100755: 'executable', 120000: 'link', 160000: 'submodule' };
const mode = (m: string) => MODES[m] ?? m;

/**
 * A patch as git prints it. The counts in the head of each hunk say how many lines belong to it, so a line of a file
 * that looks like the head of a diff is not taken for one. Everything is counted, also what is over the limits.
 */
export function parsePatch(text: string, limits: DiffLimits): GitDiff {
  const files: FileDiff[] = [];
  let f: FileDiff | undefined, hunk: DiffHunk | undefined;
  /** lines still to come in this hunk: per old side (a merge has several), and of the new one */
  let left: number[] = [], right = 0;
  let old = 0, now = 0, parents = 1;
  let kept = 0, inFile = 0, last: DiffRow | undefined;
  /** line ends of the lines that go and come: when only they differ, both sides look the same */
  let cr = { del: 0, add: 0 };
  let oldMode = '';
  const notes = (s: string) => { if (f) f.note = f.note ? `${f.note} ${s}` : s; };
  const finish = () => {
    if (!f) return;
    if (f.deleted && f.added && cr.del === f.deleted && !cr.add) notes('Line endings changed from CRLF to LF.');
    else if (f.deleted && f.added && cr.add === f.added && !cr.del) notes('Line endings changed from LF to CRLF.');
  };
  const begin = (path: string) => {
    finish();
    // a file with a conflict is named first and then shown like any other
    const again = files.at(-1);
    if (again?.state === 'conflict' && again.path === path && !again.hunks.length) f = again;
    else files.push(f = { path, state: 'modified', added: 0, deleted: 0, hunks: [] });
    hunk = last = undefined;
    left = [];
    right = inFile = 0;
    parents = 1;
    cr = { del: 0, add: 0 };
    oldMode = '';
  };

  for (let at = 0; at < text.length;) {
    let end = text.indexOf('\n', at);
    if (end < 0) end = text.length;
    const line = text.slice(at, end);
    at = end + 1;

    if (f && (right > 0 || left.some((n) => n > 0))) {
      if (line.startsWith('\\')) { if (last) last.noEol = true; continue; }
      const signs = line.slice(0, parents);
      const isAdd = signs.includes('+'), isDel = !isAdd && signs.includes('-');
      let body = line.slice(parents);
      const ended = body.endsWith('\r');
      if (ended) body = body.slice(0, -1);
      const row: DiffRow = { type: isAdd ? 'add' : isDel ? 'del' : 'context', text: body };
      if (isAdd) { row.new = now++; right--; [...signs].forEach((c, i) => { if (c === ' ') left[i]--; }); f.added++; if (ended) cr.add++; }
      else if (isDel) { row.old = old++; [...signs].forEach((c, i) => { if (c === '-') left[i]--; }); f.deleted++; if (ended) cr.del++; }
      else { row.old = old++; row.new = now++; right--; left = left.map((n) => n - 1); }
      if (body.length > limits.line) { row.text = body.slice(0, limits.line); row.cut = true; }
      if (inFile < limits.perFile && kept < limits.total && files.length <= limits.files) { hunk!.lines.push(row); inFile++; kept++; last = row; }
      else { f.truncated = true; last = undefined; }
      continue;
    }
    if (line.startsWith('\\')) { if (last) last.noEol = true; continue; }
    if (line.startsWith('diff --git ')) { begin(nameIn(line)); continue; }
    if (/^diff --(cc|combined) /.test(line)) { begin(unquote(line.replace(/^diff --(cc|combined) /, ''))); f!.state = 'conflict'; continue; }
    if (line.startsWith('* Unmerged path ')) { begin(unquote(line.slice(16))); f!.state = 'conflict'; notes('This file has a conflict that is not solved.'); continue; }
    if (!f) continue;
    const head = /^(@@+) (.+?) @@+(?: (.*))?$/.exec(line);
    if (head) {
      // `@@ -1,3 +1,4 @@`, or for a merge with two parents `@@@ -1,3 -1,2 +1,4 @@@`
      const ranges = head[2].split(' ').map((r) => { const [start, count] = r.slice(1).split(','); return { start: Number(start), count: count === undefined ? 1 : Number(count) }; });
      parents = head[1].length - 1;
      const before = ranges[0], after = ranges[ranges.length - 1];
      left = ranges.slice(0, -1).map((x) => x.count);
      right = after.count;
      old = before.start;
      now = after.start;
      hunk = { oldStart: before.start, newStart: after.start, ...(head[3] ? { header: head[3].slice(0, 200) } : {}), lines: [] };
      if (inFile < limits.perFile && kept < limits.total && files.length <= limits.files) f.hunks.push(hunk);
      continue;
    }
    let m: RegExpExecArray | null;
    if (line.startsWith('--- ')) { const n = side(line.slice(4), 'a/'); if (n && f.state === 'deleted') f.path = n; }
    else if (line.startsWith('+++ ')) { const n = side(line.slice(4), 'b/'); if (n) f.path = n; }
    else if ((m = /^new file mode (\d+)/.exec(line))) { f.state = 'added'; if (m[1] !== '100644') notes(`New ${mode(m[1])}.`); }
    else if (/^deleted file mode /.test(line)) f.state = 'deleted';
    else if ((m = /^old mode (\d+)/.exec(line))) oldMode = m[1];
    else if ((m = /^new mode (\d+)/.exec(line))) notes(`Mode changed from ${mode(oldMode)} to ${mode(m[1])}.`);
    else if ((m = /^rename from (.+)$/.exec(line))) { f.state = 'renamed'; f.oldPath = unquote(m[1]); }
    else if ((m = /^rename to (.+)$/.exec(line))) f.path = unquote(m[1]);
    else if ((m = /^copy from (.+)$/.exec(line))) { f.state = 'copied'; f.oldPath = unquote(m[1]); }
    else if ((m = /^copy to (.+)$/.exec(line))) f.path = unquote(m[1]);
    else if (/^Binary files .* differ$|^GIT binary patch$/.test(line)) f.binary = true;
  }
  finish();
  return total(files, limits.files);
}

/** Sums and what is left out; `before`: files a caller has left out already (their lines are in no sum). */
export function total(files: FileDiff[], most = Infinity, before = 0): GitDiff {
  const shown = files.slice(0, most);
  const more = files.length - shown.length + before;
  return {
    files: shown, added: files.reduce((n, f) => n + f.added, 0), deleted: files.reduce((n, f) => n + f.deleted, 0),
    truncated: more > 0 || shown.some((f) => f.truncated), ...(more ? { more } : {}),
  };
}

// ── git status ──

export interface RawStatus {
  branch: string | null;
  head: string | null;
  upstream?: string;
  upstreamGone?: true;
  ahead: number;
  behind: number;
  entries: { path: string; oldPath?: string; /** letters: in the index, in the folder */ index: string; work: string; conflict?: true; untracked?: true }[];
}

/** `git status --porcelain=v2 --branch -z` */
export function parseStatus(text: string): RawStatus {
  const s: RawStatus = { branch: null, head: null, ahead: 0, behind: 0, entries: [] };
  let counted = false;
  const parts = text.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.startsWith('# ')) {
      const [, key, ...rest] = p.split(' ');
      const v = rest.join(' ');
      if (key === 'branch.oid') s.head = v === '(initial)' ? null : v;
      else if (key === 'branch.head') s.branch = v === '(detached)' ? null : v;
      else if (key === 'branch.upstream') s.upstream = v;
      else if (key === 'branch.ab') { counted = true; s.ahead = Number(rest[0]); s.behind = Math.abs(Number(rest[1])); }
    } else if (p.startsWith('1 ')) {
      const f = p.split(' ');
      s.entries.push({ index: f[1][0], work: f[1][1], path: f.slice(8).join(' ') });
    } else if (p.startsWith('2 ')) {
      const f = p.split(' ');
      s.entries.push({ index: f[1][0], work: f[1][1], path: f.slice(9).join(' '), oldPath: parts[++i] });
    } else if (p.startsWith('u ')) {
      const f = p.split(' ');
      s.entries.push({ index: f[1][0], work: f[1][1], path: f.slice(10).join(' '), conflict: true });
    } else if (p.startsWith('? ')) s.entries.push({ index: '.', work: '?', path: p.slice(2), untracked: true });
  }
  if (s.upstream && !counted && s.head) s.upstreamGone = true;
  return s;
}

/** `git diff --numstat -z`: lines per file, by its present name */
export function parseNumstat(text: string): Map<string, { added: number; deleted: number; binary: boolean; oldPath?: string }> {
  const out = new Map<string, { added: number; deleted: number; binary: boolean; oldPath?: string }>();
  const parts = text.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const m = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(parts[i].replace(/^\n/, ''));
    if (!m) continue;
    const e = { added: Number(m[1]) || 0, deleted: Number(m[2]) || 0, binary: m[1] === '-' };
    // renamed: an empty name, then the old and the new one
    if (m[3]) out.set(m[3], e); else { out.set(parts[i + 2], { ...e, oldPath: parts[i + 1] }); i += 2; }
  }
  return out;
}

/** Fields separated and closed by NUL, in groups of `n`. */
export function groups(text: string, n: number): string[][] {
  const all = text.split('\0');
  if (all.at(-1)?.trim() === '') all.pop();
  const out: string[][] = [];
  for (let i = 0; i + n <= all.length; i += n) out.push(all.slice(i, i + n));
  return out;
}
