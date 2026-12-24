// Looking at a repository: its state, what is changed, its commits and branches. Nothing here changes anything; git is
// told not even to refresh its index (--no-optional-locks), so an agent at work next to it is not disturbed.
import { existsSync } from 'node:fs';
import { lstat, open, readlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { FileDiff, FileState, GitBranch, GitCommit, GitCommitDetail, GitDiff, InProgress, StatusFile } from '@atlas/protocol';
import { ActionError } from '../../kernel/actions.ts';
import { groups, parseNumstat, parsePatch, parseStatus, total } from './parse.ts';
import type { DiffLimits, RawStatus } from './parse.ts';
import { onDisk } from './repo.ts';
import { said } from './run.ts';
import type { Git } from './run.ts';

const QUIET = '--no-optional-locks';
const LIMITS: DiffLimits = { perFile: 1500, total: 8000, files: 300, line: 2000 };
/** one file, asked for on its own */
const ONE: DiffLimits = { perFile: 20_000, total: 20_000, files: 300, line: 5000 };
const PATCH_BYTES = 32 * 1024 * 1024;
/** a new file is read up to here; of a larger one only its size is told */
const NEW_FILE_BYTES = 2 * 1024 * 1024;
const LISTED = 1500;

// ── state ──

export async function statusOf(git: Git, dir: string): Promise<RawStatus> {
  return parseStatus(await git.must(dir, [QUIET, 'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'], 'The state could not be read', { timeoutMs: 60_000 }));
}

/** What git is in the middle of, from the files it leaves for that. */
export function inProgress(gitDir: string): InProgress | undefined {
  const has = (n: string) => existsSync(join(gitDir, n));
  if (has('rebase-merge') || has('rebase-apply')) return 'rebase';
  if (has('MERGE_HEAD')) return 'merge';
  if (has('CHERRY_PICK_HEAD')) return 'cherry-pick';
  if (has('REVERT_HEAD')) return 'revert';
  if (has('BISECT_LOG')) return 'bisect';
  return undefined;
}

export interface Lists { staged: StatusFile[]; unstaged: StatusFile[]; untracked: StatusFile[]; conflicts: StatusFile[]; more?: number }

/** The changed files, by where the change stands, with their lines counted. */
export async function listsOf(git: Git, dir: string, raw: RawStatus): Promise<Lists> {
  const count = async (extra: string[]) => parseNumstat((await git.run(dir, [QUIET, 'diff', '--no-ext-diff', '--no-textconv', '--numstat', '-z', '-M', ...extra], { timeoutMs: 60_000 })).out);
  const hasStaged = raw.entries.some((e) => e.index !== '.' && !e.conflict), hasWork = raw.entries.some((e) => e.work !== '.' && !e.untracked);
  const [inIndex, inFolder] = await Promise.all([hasStaged ? count(['--cached']) : undefined, hasWork ? count([]) : undefined]);
  const l: Lists = { staged: [], unstaged: [], untracked: [], conflicts: [] };
  const lines = (m: ReturnType<typeof parseNumstat> | undefined, path: string) => { const n = m?.get(path); return n && !n.binary ? { added: n.added, deleted: n.deleted } : {}; };
  for (const e of raw.entries.slice(0, LISTED)) {
    if (e.untracked) l.untracked.push({ path: e.path, letter: '?' });
    else if (e.conflict) l.conflicts.push({ path: e.path, letter: 'U' });
    else {
      // a rename stands in the index or, seldom, in the folder; the old name belongs to that side
      if (e.index !== '.') l.staged.push({ path: e.path, letter: e.index, ...(e.oldPath && 'RC'.includes(e.index) ? { oldPath: e.oldPath } : {}), ...lines(inIndex, e.path) });
      if (e.work !== '.') l.unstaged.push({ path: e.path, letter: e.work, ...(e.oldPath && 'RC'.includes(e.work) ? { oldPath: e.oldPath } : {}), ...lines(inFolder, e.path) });
    }
  }
  if (raw.entries.length > LISTED) l.more = raw.entries.length - LISTED;
  return l;
}

// ── diffs ──

export interface DiffQuery {
  paths?: string[];
  staged?: boolean;
  from?: string;
  to?: string;
  /** from where the two parted, as for a pull request */
  sinceParted?: boolean;
  context?: number;
  /** `from` and `to` are ids that are known to exist; `from` may be the empty tree */
  trees?: boolean;
}

const patchArgs = (context = 3) => ['--no-color', '--no-ext-diff', '--no-textconv', '--patch', '-M', '--src-prefix=a/', '--dst-prefix=b/', `--unified=${Math.max(0, Math.min(100_000, Math.floor(context) || 0))}`];

/** Run a patch command. Where the output is too large, the files are still all there, with their counts. */
async function patch(git: Git, dir: string, head: string[], tail: string[], context: number | undefined, limits: DiffLimits, what: string): Promise<GitDiff> {
  const r = await git.run(dir, [QUIET, ...head, ...patchArgs(context), ...tail], { timeoutMs: 120_000, maxBytes: PATCH_BYTES });
  if (r.cut) {
    const counts = parseNumstat(await git.must(dir, [QUIET, ...head, '--no-ext-diff', '--no-textconv', '--numstat', '-z', '-M', ...tail], what, { timeoutMs: 120_000 }));
    const seen = new Map(parsePatch(r.out, limits).files.map((f) => [f.path, f]));
    const files = [...counts].map(([path, n]): FileDiff => {
      const f = seen.get(path);
      const whole = f && f.added === n.added && f.deleted === n.deleted;
      return { ...(f ?? { path, state: n.oldPath ? 'renamed' : 'modified', hunks: [], ...(n.oldPath ? { oldPath: n.oldPath } : {}) }), added: n.added, deleted: n.deleted, ...(n.binary ? { binary: true as const } : {}), ...(whole || n.binary ? {} : { truncated: true as const }) };
    });
    return total(files, limits.files);
  }
  if (!r.ok) throw new ActionError(`${what}: ${said(r)}`);
  return parsePatch(r.out, limits);
}

export async function diffOf(git: Git, dir: string, q: DiffQuery): Promise<GitDiff> {
  const limits = q.paths?.length === 1 ? ONE : LIMITS;
  const tail = q.paths?.length ? ['--', ...q.paths] : ['--'];
  const what = 'The changes could not be read';
  const need = async (name: string) => {
    const id = await git.commit(dir, name);
    if (!id) throw new ActionError(name === 'HEAD' ? 'There is no commit yet.' : `There is no commit or branch "${name}" here. If it is on the remote only, fetch first.`);
    return id;
  };
  if (q.from && q.to) {
    const [a, b] = q.trees ? [q.from, q.to] : [await need(q.from), await need(q.to)];
    const from = q.sinceParted ? await git.ask(dir, ['merge-base', a, b]) : a;
    if (!from) throw new ActionError(`"${q.from}" and "${q.to}" have no common history.`);
    return patch(git, dir, ['diff'], [from, b, ...tail], q.context, limits, what);
  }
  if (q.to) throw new ActionError('Say from where the changes should be shown (from).');
  if (q.staged) return patch(git, dir, ['diff'], ['--cached', ...(q.from ? [await need(q.from)] : []), ...tail], q.context, limits, what);
  const known = await patch(git, dir, ['diff'], [...(q.from ? [await need(q.from)] : []), ...tail], q.context, limits, what);
  // files git does not know yet are changes too
  const fresh = await untrackedDiff(git, dir, q.paths, limits, known.files.reduce((n, f) => n + f.hunks.reduce((k, h) => k + h.lines.length, 0), 0));
  // against a commit git shows an unsolved conflict like any other change
  const clash = new Set(((await git.ask(dir, [QUIET, 'diff', '--name-only', '--diff-filter=U', '-z'])) ?? '').split('\0').filter(Boolean));
  for (const f of known.files) if (clash.has(f.path) && f.state !== 'conflict') { f.state = 'conflict'; f.note = 'This file has a conflict that is not solved.'; }
  if (!fresh.length) return known;
  const all = total([...known.files, ...fresh].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)), limits.files, known.more);
  return { ...all, added: known.added + fresh.reduce((n, f) => n + f.added, 0), deleted: known.deleted };
}

export async function untracked(git: Git, dir: string, paths?: string[]): Promise<string[]> {
  return (await git.must(dir, [QUIET, 'ls-files', '--others', '--exclude-standard', '-z', '--', ...(paths ?? [])], 'The new files could not be listed', { timeoutMs: 60_000 })).split('\0').filter(Boolean);
}

async function untrackedDiff(git: Git, dir: string, paths: string[] | undefined, limits: DiffLimits, used: number): Promise<FileDiff[]> {
  const out: FileDiff[] = [];
  let room = Math.max(0, limits.total - used);
  for (const path of await untracked(git, dir, paths)) {
    // beyond what can be listed only the name counts
    if (out.length >= limits.files) { out.push({ path, state: 'added', added: 0, deleted: 0, untracked: true, truncated: true, hunks: [] }); continue; }
    const f = await newFile(dir, path, { ...limits, perFile: Math.min(limits.perFile, room) });
    room -= f.hunks[0]?.lines.length ?? 0;
    out.push(f);
  }
  return out;
}

/** A file git does not know, shown as one that comes as a whole. */
export async function newFile(dir: string, path: string, limits: DiffLimits): Promise<FileDiff> {
  const f: FileDiff = { path, state: 'added', added: 0, deleted: 0, untracked: true, hunks: [] };
  const at = await onDisk(dir, path);
  if (!at) return { ...f, note: 'It lies behind a link that leads out of the project and is not shown.' };
  try {
    const st = await lstat(at);
    if (st.isSymbolicLink()) return { ...f, added: 1, note: 'New link.', hunks: [{ oldStart: 0, newStart: 1, lines: [{ type: 'add', text: await readlink(at), new: 1, noEol: true }] }] };
    if (!st.isFile()) return { ...f, note: 'A folder with a repository of its own; git does not take its files along.' };
    const big = st.size > NEW_FILE_BYTES;
    const h = await open(at, 'r');
    let buf: Buffer;
    try {
      buf = Buffer.alloc(big ? 8000 : st.size);
      const { bytesRead } = await h.read(buf, 0, buf.length, 0);
      buf = buf.subarray(0, bytesRead);
    } finally { await h.close(); }
    // the same test git uses
    if (buf.subarray(0, 8000).includes(0)) return { ...f, binary: true };
    if (big) return { ...f, truncated: true, note: `Too large to show here (${(st.size / 1048576).toFixed(1)} MB).` };
    if (!buf.length) return { ...f, note: 'An empty file.' };
    const lines = buf.toString('utf8').split('\n');
    const ends = lines.at(-1) === '';
    if (ends) lines.pop();
    f.added = lines.length;
    const shown = lines.slice(0, limits.perFile);
    f.hunks = shown.length ? [{ oldStart: 0, newStart: 1, lines: shown.map((l, i) => {
      const text = l.endsWith('\r') ? l.slice(0, -1) : l;
      return { type: 'add' as const, text: text.slice(0, limits.line), new: i + 1, ...(text.length > limits.line ? { cut: true as const } : {}), ...(!ends && i === lines.length - 1 ? { noEol: true as const } : {}) };
    }) }] : [];
    if (shown.length < lines.length) f.truncated = true;
    return f;
  } catch (e) {
    return { ...f, note: `It could not be read (${(e as NodeJS.ErrnoException).code ?? 'unknown reason'}).` };
  }
}

// ── commits ──

const FIELDS = ['%H', '%h', '%an', '%at', '%P', '%D', '%s'];
export const LOG_FORMAT = `--format=${FIELDS.join('%x00')}`;

function refsOf(text: string): string[] {
  return text.split(', ').map((r) => r.replace(/^HEAD -> /, '').replace(/^tag: /, '')).filter((r) => r && r !== 'HEAD' && !/^[^/]+\/HEAD$/.test(r));
}

export const readCommits = (text: string): GitCommit[] => groups(text, FIELDS.length).map(([hash, short, author, at, parents, refs, subject]) => ({
  hash: hash.trim(), short, author, at: Number(at) * 1000, subject, refs: refsOf(refs), parents: parents.split(' ').filter(Boolean).length,
}));

export async function logOf(git: Git, dir: string, q: { limit?: number; skip?: number; branch?: string; path?: string }): Promise<{ commits: GitCommit[]; more: boolean }> {
  const limit = Math.max(1, Math.min(200, Math.floor(q.limit ?? 40) || 40)), skip = Math.max(0, Math.floor(q.skip ?? 0) || 0);
  const from = await git.commit(dir, q.branch ?? 'HEAD');
  if (!from) { if (q.branch) throw new ActionError(`There is no branch or commit "${q.branch}" here.`); return { commits: [], more: false }; }
  const tail = q.path ? ['--', q.path] : ['--'];
  const list = readCommits(await git.must(dir, [QUIET, 'log', '-z', LOG_FORMAT, `--max-count=${limit + 1}`, `--skip=${skip}`, from, ...tail], 'The history could not be read', { timeoutMs: 60_000 }));
  // on no remote yet; where there is no remote at all the mark would say nothing
  if (await git.ask(dir, ['remote'])) {
    const own = new Set((await git.ask(dir, [QUIET, 'rev-list', `--max-count=${skip + limit + 500}`, from, '--not', '--remotes']) ?? '').split('\n'));
    for (const c of list) if (own.has(c.hash)) c.unpushed = true;
  }
  return { commits: list.slice(0, limit), more: list.length > limit };
}

export async function showOf(git: Git, dir: string, name: string, q: { path?: string; context?: number } = {}): Promise<GitCommitDetail> {
  const hash = await git.commit(dir, name);
  if (!hash) throw new ActionError(`There is no commit "${name}" here.`);
  const [c] = readCommits(await git.must(dir, [QUIET, 'log', '-z', LOG_FORMAT, '--max-count=1', hash, '--'], 'The commit could not be read'));
  const body = (await git.ask(dir, [QUIET, 'log', '--format=%b', '--max-count=1', hash, '--'])) ?? '';
  // a merge is shown as what it brought into its branch
  const diff = await patch(git, dir, ['show', '--format=', '-m', '--first-parent'], [hash, '--', ...(q.path ? [q.path] : [])], q.context, q.path ? ONE : LIMITS, 'The commit could not be read');
  return { ...c, ...(body ? { body: body.slice(0, 20_000) } : {}), diff };
}

// ── branches ──

export async function branchesOf(git: Git, dir: string): Promise<GitBranch[]> {
  const f = ['%(refname)', '%(HEAD)', '%(upstream:short)', '%(upstream:track,nobracket)', '%(objectname:short)', '%(contents:subject)', '%(committerdate:unix)', '%(worktreepath)', '%(symref)'];
  const out = await git.must(dir, [QUIET, 'for-each-ref', '--sort=-committerdate', `--format=${f.join('%00')}%00`, 'refs/heads', 'refs/remotes'], 'The branches could not be read', { timeoutMs: 60_000 });
  const merged = new Set((await git.ask(dir, [QUIET, 'for-each-ref', '--merged=HEAD', '--format=%(refname)', 'refs/heads']) ?? '').split('\n'));
  // every record ends with NUL and a line break, which then stands before the next name
  return groups(out, f.length).filter((r) => !r[8]).map(([ref, head, upstream, track, short, subject, at, tree]): GitBranch => {
    const full = ref.trim(), remote = full.startsWith('refs/remotes/'), current = head === '*';
    const ahead = /ahead (\d+)/.exec(track), behind = /behind (\d+)/.exec(track);
    return {
      name: full.replace(/^refs\/(heads|remotes)\//, ''), short, subject, at: Number(at) * 1000,
      ...(remote ? { remote: true } : {}), ...(current ? { current: true } : {}), ...(upstream ? { upstream } : {}),
      ...(upstream && track !== 'gone' ? { ahead: Number(ahead?.[1] ?? 0), behind: Number(behind?.[1] ?? 0) } : {}), ...(track === 'gone' ? { gone: true } : {}),
      ...(!remote && !current && merged.has(full) ? { merged: true } : {}), ...(tree && !current ? { worktree: tree } : {}),
    };
  });
}

export interface Tree { path: string; branch?: string; short?: string; missing?: true }

/** The first one is the repository's own folder. */
export async function treesOf(git: Git, dir: string): Promise<Tree[]> {
  const out = await git.must(dir, [QUIET, 'worktree', 'list', '--porcelain'], 'The worktrees could not be listed');
  return out.split(/\r?\n\r?\n/).filter((b) => b.startsWith('worktree ')).map((b) => {
    const get = (k: string) => new RegExp(`^${k} (.+)$`, 'm').exec(b)?.[1]?.trim();
    const path = get('worktree')!;
    return { path, ...(get('branch') ? { branch: get('branch')!.replace('refs/heads/', '') } : {}), ...(get('HEAD') ? { short: get('HEAD')!.slice(0, 8) } : {}), ...(existsSync(path) ? {} : { missing: true as const }) };
  });
}

export const stateOf = (letter: string): FileState => (letter === 'A' || letter === '?' ? 'added' : letter === 'D' ? 'deleted' : letter === 'R' ? 'renamed' : letter === 'C' ? 'copied' : letter === 'U' ? 'conflict' : 'modified');
