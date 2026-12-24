// Changing a repository, only ever for the owner. Each step says what happened, also when it stopped half way, and
// nothing here rewrites history or git's settings.
import type { InProgress } from '@atlas/protocol';
import { ActionError } from '../../kernel/actions.ts';
import { Finder, identityOf, MISSING, PRIVATE } from './identity.ts';
import { inProgress, statusOf } from './read.ts';
import { onDisk, refName } from './repo.ts';
import type { Repo } from './repo.ts';
import { said } from './run.ts';
import type { Git } from './run.ts';

/** a commit or merge runs the project's own hooks, which may build and test */
const HOOKS_MS = 10 * 60_000;
const NET_MS = 3 * 60_000;

/** Commits need a name and an address: none stops them, a private one needs the owner's yes. */
export async function mayCommit(git: Git, dir: string, confirmed: boolean) {
  const id = await identityOf(git, dir);
  if (id.state === 'missing') throw new ActionError(MISSING);
  if (id.state === 'private' && !confirmed) throw new ActionError(`Nothing was done. ${PRIVATE} Set the public address for this project, or confirm that this one may be used.`);
}

const busyWith: Record<InProgress, string> = { merge: 'a merge', rebase: 'a rebase', 'cherry-pick': 'a cherry-pick', revert: 'a revert', bisect: 'a bisect' };
/** A step that git would refuse, or that would mix with the unfinished one. */
export function notInside(repo: Pick<Repo, 'gitDir' | 'name'>) {
  const now = inProgress(repo.gitDir);
  if (now) throw new ActionError(`${repo.name} is in the middle of ${busyWith[now]}. Finish or abort it first.`);
}

const conflictsOf = async (git: Git, dir: string) => ((await git.ask(dir, ['diff', '--name-only', '--diff-filter=U', '-z'])) ?? '').split('\0').filter(Boolean);

export async function stage(git: Git, dir: string, paths: string[]) {
  await git.must(dir, ['add', '--all', '--', ...paths], 'Staging failed', { timeoutMs: 60_000 });
}

export async function unstage(git: Git, dir: string, paths: string[]) {
  // before the first commit there is nothing to go back to
  if (await git.commit(dir, 'HEAD')) await git.must(dir, ['reset', '--quiet', 'HEAD', '--', ...paths], 'Unstaging failed', { timeoutMs: 60_000 });
  else await git.must(dir, ['rm', '--cached', '--quiet', '-r', '--', ...paths], 'Unstaging failed', { timeoutMs: 60_000 });
}

export type Committed = { committed: true; hash: string; short: string; subject: string; branch: string | null } | { committed: false; warnings: string[]; note: string };

export async function commit(git: Git, repo: Repo, message: string, all: boolean, confirmed: boolean): Promise<Committed> {
  const text = message.trim();
  if (!text) throw new ActionError('Write a message for the commit.');
  const id = await identityOf(git, repo.dir);
  if (id.state === 'missing') throw new ActionError(`Nothing was committed. ${MISSING}`);
  const now = inProgress(repo.gitDir);
  if (now === 'rebase' || now === 'bisect') throw new ActionError(`${repo.name} is in the middle of ${busyWith[now]}. A commit now would become part of it; finish it where it was started.`);
  const open = await conflictsOf(git, repo.dir);
  if (open.length) throw new ActionError(`Nothing was committed: ${open.length === 1 ? 'one file has' : `${open.length} files have`} an unsolved conflict (${open.slice(0, 5).join(', ')}).`);
  if (all) await git.must(repo.dir, ['add', '--all'], 'Staging failed', { timeoutMs: 120_000 });
  const staged = await git.run(repo.dir, ['diff', '--cached', '--quiet']);
  if (staged.ok && now !== 'merge') throw new ActionError(all ? 'There is nothing to commit.' : 'Nothing is staged. Stage files first, or commit everything.');
  if (!confirmed) {
    const find = new Finder(id.state === 'private' ? [id.email!] : []);
    find.patch((await git.run(repo.dir, ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--unified=0'], { timeoutMs: 60_000 })).out);
    for (const l of text.split('\n')) find.look(l, 'the message');
    const warnings = [...(id.state === 'private' ? [PRIVATE] : []), ...find.warnings()];
    if (warnings.length) return { committed: false, warnings, note: 'Nothing was committed yet. Look at the warnings, then confirm or change it.' };
  }
  const r = await git.run(repo.dir, ['commit', '--quiet', '--file=-'], { input: `${text}\n`, timeoutMs: HOOKS_MS });
  if (!r.ok) throw new ActionError(`Nothing was committed: ${said(r, 1500)}`);
  const [hash, short, subject] = ((await git.ask(repo.dir, ['log', '-1', '--format=%H%n%h%n%s'])) ?? '').split('\n');
  return { committed: true, hash, short, subject, branch: (await git.ask(repo.dir, ['symbolic-ref', '--short', '-q', 'HEAD'])) ?? null };
}

export interface Discarded { discarded: string[]; /** new files, and where they went */ recycled: string[]; kept: { path: string; why: string }[] }

/**
 * Put files back to the last commit. What git knows is restored from there; a file it does not know has no other copy,
 * so it goes to the system's recycle bin instead of being deleted.
 */
export async function discard(git: Git, repo: Pick<Repo, 'dir'>, paths: string[], recycle: (path: string) => Promise<unknown>): Promise<Discarded> {
  const raw = await statusOf(git, repo.dir);
  const has = !!(await git.commit(repo.dir, 'HEAD'));
  const inside = (p: string) => paths.some((x) => p === x || p.startsWith(`${x}/`));
  const mine = raw.entries.filter((e) => inside(e.path) || (e.oldPath && inside(e.oldPath)));
  const out: Discarded = { discarded: [], recycled: [], kept: paths.filter((p) => !mine.some((e) => e.path === p || e.oldPath === p || e.path.startsWith(`${p}/`))).map((path) => ({ path, why: 'It has no changes.' })) };
  const restore: string[] = [], bin: { path: string; indexed: boolean }[] = [];
  for (const e of mine) {
    if (e.conflict) { out.kept.push({ path: e.path, why: 'It has a conflict; abort the merge instead.' }); continue; }
    if (e.untracked) { bin.push({ path: e.path, indexed: false }); continue; }
    // in the last commit there is nothing by this name: added, or renamed to it
    if (!has || e.index === 'A' || e.index === 'R' || e.index === 'C') bin.push({ path: e.path, indexed: true }); else restore.push(e.path);
    if (e.oldPath && e.index === 'R') restore.push(e.oldPath);
  }
  if (bin.length > 40) throw new ActionError(`These are ${bin.length} new files, which go to the recycle bin one by one. Choose at most 40 at a time.`);
  for (const b of bin) {
    const at = await onDisk(repo.dir, b.path);
    if (!at) { out.kept.push({ path: b.path, why: 'It lies behind a link that leads out of the project.' }); continue; }
    try {
      // added and then deleted: only the index still has it
      if (!raw.entries.some((e) => e.path === b.path && e.work === 'D')) await recycle(at);
      if (b.indexed) await git.must(repo.dir, ['rm', '--cached', '--quiet', '--force', '--', b.path], 'git kept it');
      out.recycled.push(b.path);
    } catch (e) { out.kept.push({ path: b.path, why: (e as Error).message }); }
  }
  if (restore.length) {
    const r = await git.run(repo.dir, ['restore', '--source=HEAD', '--staged', '--worktree', '--', ...restore], { timeoutMs: 120_000 });
    // what is still changed was not restored, whatever git said
    const left = new Set((await statusOf(git, repo.dir)).entries.filter((e) => !e.untracked).flatMap((e) => [e.path, e.oldPath ?? '']));
    for (const p of restore) if (left.has(p)) out.kept.push({ path: p, why: r.ok ? 'It is still changed, perhaps because a program writes to it.' : said(r) }); else out.discarded.push(p);
  }
  return out;
}

export async function switchTo(git: Git, repo: Repo, branch: string) {
  notInside(repo);
  await git.must(repo.dir, ['switch', branch], 'The branch was not switched', { timeoutMs: 120_000 });
  return { branch: (await git.ask(repo.dir, ['symbolic-ref', '--short', '-q', 'HEAD'])) ?? null };
}

export async function createBranch(git: Git, repo: Repo, given: string, from: string | undefined, change: boolean) {
  const name = refName(given, 'branch');
  if (!(await git.run(repo.dir, ['check-ref-format', '--branch', name])).ok) throw new ActionError(`"${name}" is not a valid name for a branch.`);
  const start = await git.commit(repo.dir, from ?? 'HEAD');
  if (!start) throw new ActionError(from ? `There is no commit or branch "${from}" here.` : 'Make a first commit before creating a branch.');
  if (change) { notInside(repo); await git.must(repo.dir, ['switch', '--no-track', '-c', name, start], 'The branch was not created', { timeoutMs: 120_000 }); }
  else await git.must(repo.dir, ['branch', '--no-track', '--', name, start], 'The branch was not created');
  return { branch: name, current: change };
}

export async function deleteBranch(git: Git, repo: Repo, name: string, force: boolean) {
  const hash = await git.commit(repo.dir, `refs/heads/${name}`);
  if (!hash) throw new ActionError(`There is no branch "${name}" here.`);
  if (!force && !(await git.run(repo.dir, ['merge-base', '--is-ancestor', hash, 'HEAD'])).ok) {
    const n = await git.ask(repo.dir, ['rev-list', '--count', hash, '--not', 'HEAD']);
    throw new ActionError(`"${name}" has ${n === '1' ? 'one commit' : `${n} commits`} that ${n === '1' ? 'is' : 'are'} not in the current branch. Merge it first, or delete it anyway.`);
  }
  // merged into the current branch, or the owner said anyway; git still refuses one that is checked out
  await git.must(repo.dir, ['branch', '-D', '--', name], 'The branch was not deleted');
  return { deleted: name, was: hash };
}

export interface Merged { merged: boolean; /** nothing was to be merged */ upToDate?: true; conflicts?: string[]; note: string; head?: string }

/** The outcome of a command that may leave a merge open: said plainly, with the files, never passed over. */
async function outcome(git: Git, repo: Repo, before: string | undefined, r: Awaited<ReturnType<Git['run']>>, what: string): Promise<Merged> {
  const head = await git.commit(repo.dir, 'HEAD');
  if (r.ok) return head === before ? { merged: true, upToDate: true, note: 'It was up to date already.', head } : { merged: true, note: 'Done.', head };
  if (inProgress(repo.gitDir) === 'merge') {
    const conflicts = await conflictsOf(git, repo.dir);
    return {
      merged: false, conflicts,
      note: conflicts.length ? `The merge is not finished: ${conflicts.length === 1 ? 'one file has' : `${conflicts.length} files have`} conflicts. Let an agent solve them and commit, or abort the merge.`
        : `The merge is not finished: ${said(r)}. Commit it, or abort the merge.`,
    };
  }
  throw new ActionError(`${what}: ${said(r)}`);
}

export async function merge(git: Git, repo: Repo, given: string, confirmed: boolean): Promise<Merged> {
  notInside(repo);
  const name = refName(given, 'branch');
  const other = await git.commit(repo.dir, name);
  if (!other) throw new ActionError(`There is no branch "${name}" here.`);
  const before = await git.commit(repo.dir, 'HEAD');
  // moving forward makes no commit, so it needs no name
  if (before && !(await git.run(repo.dir, ['merge-base', '--is-ancestor', before, other])).ok) await mayCommit(git, repo.dir, confirmed);
  return outcome(git, repo, before, await git.run(repo.dir, ['merge', '--no-edit', name], { timeoutMs: HOOKS_MS }), 'Nothing was merged');
}

export async function abortMerge(git: Git, repo: Repo) {
  if (inProgress(repo.gitDir) !== 'merge') throw new ActionError('There is no merge to abort.');
  await git.must(repo.dir, ['merge', '--abort'], 'The merge was not aborted', { timeoutMs: 60_000 });
  return { aborted: true };
}

export async function stash(git: Git, repo: Repo, message?: string) {
  notInside(repo);
  const before = await git.ask(repo.dir, ['rev-parse', '-q', '--verify', 'refs/stash']);
  await git.must(repo.dir, ['stash', 'push', '--include-untracked', ...(message?.trim() ? [`--message=${message.trim().split('\n')[0].slice(0, 200)}`] : [])], 'Nothing was put aside', { timeoutMs: 120_000 });
  const now = await git.ask(repo.dir, ['rev-parse', '-q', '--verify', 'refs/stash']);
  if (!now || now === before) throw new ActionError('There are no changes to put aside.');
  return { stashed: true };
}

export async function stashPop(git: Git, repo: Repo, ref = 'stash@{0}') {
  notInside(repo);
  if (!/^stash@\{\d+\}$/.test(ref)) throw new ActionError('That is not a stash.');
  const r = await git.run(repo.dir, ['stash', 'pop', '--index', ref], { timeoutMs: 120_000 });
  if (r.ok) return { restored: true, note: 'The changes are back.' };
  const conflicts = await conflictsOf(git, repo.dir);
  if (conflicts.length) return { restored: false, conflicts, note: `The changes are back, but ${conflicts.length === 1 ? 'one file has' : `${conflicts.length} files have`} conflicts. The stash is kept until you delete it.` };
  // staged parts that no longer fit: the changes themselves may still
  const plain = /conflicts in index|--index/i.test(r.err) ? await git.run(repo.dir, ['stash', 'pop', ref], { timeoutMs: 120_000 }) : r;
  if (plain.ok) return { restored: true, note: 'The changes are back; nothing is staged.' };
  throw new ActionError(`The changes were not brought back: ${said(plain)}`);
}

export async function fetch(git: Git, repo: Repo) {
  if (!(await git.ask(repo.dir, ['remote']))) throw new ActionError(`${repo.name} has no remote.`);
  await git.must(repo.dir, ['fetch'], 'Fetching failed', { timeoutMs: NET_MS });
  const s = await statusOf(git, repo.dir);
  return { branch: s.branch, upstream: s.upstream ?? null, ahead: s.ahead, behind: s.behind };
}

export async function pull(git: Git, repo: Repo, ffOnly: boolean, confirmed: boolean): Promise<Merged> {
  notInside(repo);
  const s = await statusOf(git, repo.dir);
  if (!s.branch) throw new ActionError('No branch is checked out, so there is nothing to pull into.');
  if (!s.upstream || s.upstreamGone) throw new ActionError(`"${s.branch}" follows no branch on a remote (any more). Push it first, or switch to one that does.`);
  if (!ffOnly) await mayCommit(git, repo.dir, confirmed);
  const before = await git.commit(repo.dir, 'HEAD');
  const r = await git.run(repo.dir, ['pull', '--no-rebase', ...(ffOnly ? ['--ff-only'] : ['--no-edit'])], { timeoutMs: NET_MS });
  if (!r.ok && ffOnly && /not possible to fast-forward|diverging/i.test(r.err)) {
    const n = await statusOf(git, repo.dir);
    throw new ActionError(`Nothing was changed: "${s.branch}" has ${n.ahead} ${n.ahead === 1 ? 'commit' : 'commits'} the remote does not have, and the remote ${n.behind}. Pull with a merge, or let an agent sort it out.`);
  }
  return outcome(git, repo, before, r, 'Nothing was pulled');
}
