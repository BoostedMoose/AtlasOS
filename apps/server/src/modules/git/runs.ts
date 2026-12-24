// What one agent run changed. A run with a mandate works in a copy of its own: there everything is its work. A run in
// the owner's folder shares it with the owner and with other runs, so its part is put together from what is certain
// (commits its own commands made, files its own edit steps wrote) and the rest is named as not certain.
import { existsSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { FileDiff, GitCommit, GitDiff, Item, Json, RunChanges, RunFile, RunReverted, Session } from '@atlas/protocol';
import { ActionError } from '../../kernel/actions.ts';
import type { Db } from '../../kernel/db.ts';
import { verbFor } from '../agents/act.ts';
import { discard, mayCommit, notInside } from './change.ts';
import { diffOf, LOG_FORMAT, readCommits, statusOf } from './read.ts';
import type { Repo } from './repo.ts';
import { said } from './run.ts';
import type { Git } from './run.ts';

const LIVE = new Set(['starting', 'running', 'waiting']);
/** a commit belongs to a command when it was made this long after the command began at most */
const COMMAND_MS = 15 * 60_000;
const MAX_COMMITS = 500;

/** How a folder stood when a run began. */
export interface Start {
  head: string | null;
  /** files with changes that were not committed: path → hash of the content; null: deleted or not readable */
  dirty: Record<string, string | null>;
  at: number;
  how: 'recorded' | 'branch';
}

export class Starts {
  private db: Db;
  private git: Git;
  /** still being written down */
  private open = new Map<string, Promise<void>>();

  constructor(db: Db, git: Git) {
    this.db = db;
    this.git = git;
    db.migrate('git', ['CREATE TABLE git_runs (session TEXT PRIMARY KEY, at INTEGER NOT NULL, json TEXT NOT NULL)']);
  }

  /** Note how the folder stands. The first start of a run counts: a follow-up goes on with the same work. */
  record(session: string, dir: string, how: Start['how'] = 'recorded'): Promise<void> {
    if (how === 'recorded' && (this.open.has(session) || this.get(session))) return Promise.resolve();
    const at = Date.now();
    const before = this.open.get(session);
    const job = (async () => {
      await before?.catch(() => undefined); // a mandate follows right after the start: its answer has to be the last one
      // git reads the folder at once; the agent only starts to think meanwhile
      const s = await statusOf(this.git, dir);
      const dirty = await contentOf(this.git, dir, s.entries.map((e) => e.path));
      const start: Start = { head: s.head, dirty, at, how };
      this.db.run('INSERT INTO git_runs (session, at, json) VALUES (?, ?, ?) ON CONFLICT (session) DO UPDATE SET at = excluded.at, json = excluded.json', session, at, JSON.stringify(start));
    })();
    this.open.set(session, job);
    return job.finally(() => { if (this.open.get(session) === job) this.open.delete(session); });
  }

  async settled(session: string): Promise<Start | undefined> {
    await this.open.get(session)?.catch(() => undefined);
    return this.get(session);
  }

  private get(session: string): Start | undefined {
    const r = this.db.get<{ json: string }>('SELECT json FROM git_runs WHERE session = ?', session);
    return r && (JSON.parse(r.json) as Start);
  }

  forget(session: string) {
    this.db.run('DELETE FROM git_runs WHERE session = ?', session);
  }
}

/** A fingerprint of each file as it is now; nothing is written to the repository. */
export async function contentOf(git: Git, dir: string, paths: string[]): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  const read: string[] = [];
  for (const p of paths.slice(0, 2000)) {
    out[p] = null;
    try { const st = statSync(join(dir, p)); if (st.isFile() && st.size < 50 * 1024 * 1024 && !/[\r\n]/.test(p)) read.push(p); } catch { /* deleted */ }
  }
  if (!read.length) return out;
  const r = await git.run(dir, ['hash-object', '--no-filters', '--stdin-paths'], { input: `${read.join('\n')}\n`, timeoutMs: 60_000 });
  const ids = r.out.split('\n');
  if (r.ok) read.forEach((p, i) => { out[p] = ids[i] || null; });
  return out;
}

// ── what its steps say ──

export interface Steps {
  /** files its edit steps wrote, by their path in the repository */
  edited: Set<string>;
  /** files its edit steps wrote elsewhere */
  outside: string[];
  /** commands that commit, with when they began and what they printed */
  commits: { at: number; command: string; output: string }[];
  /** it ran commands: these may change files without a trace here */
  commands: number;
  /** its last step, unless that one was a tool, which may have gone on for long */
  until?: number;
}

const commandOf = (i: Item): string => {
  const input = i.tool?.input;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return '';
  const c = (input as Record<string, Json>).command ?? (input as Record<string, Json>).cmd;
  return Array.isArray(c) ? c.join(' ') : typeof c === 'string' ? c : '';
};

const samePath = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);

/** `dirs`: folders that count as the repository (its own, and the worktree a run used) */
export function stepsOf(items: Item[], dirs: string[], cwd: string): Steps {
  const s: Steps = { edited: new Set(), outside: [], commits: [], commands: 0 };
  const outside = new Set<string>();
  for (const i of items) {
    if (i.type !== 'tool' || !i.tool) continue;
    const command = commandOf(i);
    if (command) {
      s.commands++;
      if (/\bgit\b[^|;&\n]*\bcommit\b/.test(command) && i.tool.status !== 'denied') s.commits.push({ at: i.ts, command, output: i.tool.output ?? '' });
      continue;
    }
    if (i.tool.status !== 'ok' || verbFor(i.tool.name) !== 'edit') continue;
    for (const f of i.tool.files ?? []) {
      const abs = isAbsolute(f) ? resolve(f) : resolve(cwd, f);
      const rel = dirs.map((d) => relative(d, abs)).find((r) => r && r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r));
      if (rel) s.edited.add(rel.split(sep).join('/')); else outside.add(abs);
    }
  }
  s.outside = [...outside];
  const last = items.at(-1);
  if (last && last.type !== 'tool') s.until = last.ts;
  return s;
}

/** Short ids of the commits a command says it made: "[main 1a2b3c4] Subject" */
export const madeIn = (output: string) => [...output.matchAll(/^\[[^\]\n]*?\b([0-9a-f]{7,64})\] /gm)].map((m) => m[1]);

/** Whether a commit surely comes from one of the commands: git named it, or the command carries its subject and ran just then. */
export function madeByRun(c: Pick<GitCommit, 'hash' | 'subject' | 'at'>, commands: Steps['commits']): boolean {
  return commands.some((x) => madeIn(x.output).some((id) => c.hash.startsWith(id))
    || (c.subject.length > 3 && x.command.includes(c.subject) && c.at >= x.at - 5000 && c.at <= x.at + COMMAND_MS));
}

// ── putting it together ──

export interface MandateInfo { id: string; session?: string; state: string; worktree?: string; branch?: string }

export interface RunDeps {
  git: Git;
  starts: Starts;
  session(id: string): Session | undefined;
  items(id: string): Item[];
  /** other runs in the same project that were at work since then */
  others(s: Session): Session[];
  mandate(id: string): Promise<MandateInfo | undefined>;
  recycle(path: string): Promise<unknown>;
}

/** Opens the project of a run, with all checks of who may look. */
export type OpenRepo = (s: Session) => Promise<Repo>;

interface Found { changes: RunChanges; repo: Repo; /** where its commits and files are */ dir: string }

const EMPTY = { files: [] as RunFile[], added: 0, deleted: 0, truncated: false };
const summed = (d: GitDiff, doubt: (f: FileDiff) => string | undefined = () => undefined) => ({
  files: d.files.map((f): RunFile => { const why = doubt(f); return why ? { ...f, doubt: why } : f; }), added: d.added, deleted: d.deleted, truncated: d.truncated,
});
const plural = (n: number, one: string, many = `${one}s`) => `${n === 1 ? 'one' : n} ${n === 1 ? one : many}`;

export class Runs {
  private d: RunDeps;
  constructor(d: RunDeps) {
    this.d = d;
  }

  async changes(id: string, open: OpenRepo, q: { path?: string; context?: number } = {}): Promise<RunChanges> {
    return (await this.find(id, open, q)).changes;
  }

  private async find(id: string, open: OpenRepo, q: { path?: string; context?: number } = {}): Promise<Found> {
    const s = this.d.session(id);
    if (!s) throw new ActionError('This run is not known (any more).');
    const repo = await open(s);
    const m = await this.d.mandate(id);
    return m?.branch ? this.inCopy(s, repo, m, q) : this.inFolder(s, repo, q);
  }

  /** Commits of a range, newest first, without merges' second sides mixed up. */
  private async between(dir: string, from: string | undefined, to: string): Promise<GitCommit[]> {
    return readCommits(await this.d.git.must(dir, ['log', '-z', LOG_FORMAT, `--max-count=${MAX_COMMITS}`, '--topo-order', to, ...(from ? [`^${from}`] : []), '--'], 'The commits could not be read', { timeoutMs: 60_000 }));
  }

  private async inCopy(s: Session, repo: Repo, m: MandateInfo, q: { path?: string; context?: number }): Promise<Found> {
    const { git } = this.d;
    const here = !!m.worktree && existsSync(m.worktree);
    const dir = here ? m.worktree! : repo.dir;
    const notes: string[] = [];
    const tip = await git.commit(dir, here ? 'HEAD' : `refs/heads/${m.branch}`);
    const out = (changes: Partial<RunChanges>): Found => ({
      repo, dir, changes: { session: s.id, project: repo.id, place: here ? 'worktree' : 'branch', branch: m.branch, base: null, commits: [], committed: EMPTY, uncommitted: EMPTY, others: { commits: [], files: [] }, notes, revert: { commits: false, files: [] }, ...changes },
    });
    if (!tip) { notes.push(`The branch "${m.branch}" and its worktree are gone, so what this run changed cannot be shown any more.`); return out({ revert: { commits: false, files: [], why: notes[0] } }); }

    const start = await this.d.starts.settled(s.id);
    let base = start?.how === 'branch' && start.head ? start.head : undefined;
    let how: 'recorded' | 'branch' = 'recorded';
    if (!base || !(await git.commit(dir, base))) {
      how = 'branch';
      // the first entry of a branch's own log is where it was created
      base = (await git.ask(repo.dir, ['reflog', 'show', '--format=%H', `refs/heads/${m.branch}`, '--']))?.split('\n').filter(Boolean).at(-1) ?? (await git.ask(repo.dir, ['merge-base', 'HEAD', tip]));
      if (base === tip && !here) notes.push('Where this branch began was not recorded, and it is part of the current branch already: its commits cannot be told apart any more.');
    }
    if (!base) { notes.push('Where this branch began is not known.'); return out({}); }
    const commits = await this.between(dir, base, tip);
    const committed = commits.length ? summed(await diffOf(git, dir, { from: base, to: tip, paths: q.path ? [q.path] : undefined, context: q.context })) : EMPTY;
    const uncommitted = here ? summed(await diffOf(git, dir, { from: 'HEAD', paths: q.path ? [q.path] : undefined, context: q.context })) : EMPTY;
    const inMain = commits.length > 0 && (await git.run(repo.dir, ['merge-base', '--is-ancestor', tip, 'HEAD'])).ok;
    if (!here) notes.push(inMain ? 'Its worktree was removed; its commits are part of the current branch.' : `Its worktree was removed; its commits are still on "${m.branch}".`);
    else if (inMain) notes.push('Its commits are part of the project\'s current branch already. Taking them back here changes only the worktree.');
    const why = m.state === 'active' ? 'Its mandate is still running.' : !here && !inMain ? `Nothing of it is in the project yet: delete the branch "${m.branch}" to drop it.` : undefined;
    return out({
      base: { hash: base, short: base.slice(0, 8), how }, commits, committed, uncommitted,
      revert: { commits: !why && commits.length > 0, files: why || !here ? [] : uncommitted.files.map((f) => f.path), ...(why ? { why } : {}) },
    });
  }

  private async inFolder(s: Session, repo: Repo, q: { path?: string; context?: number }): Promise<Found> {
    const { git } = this.d;
    const { dir } = repo;
    const notes: string[] = [];
    const steps = stepsOf(this.d.items(s.id), [dir], s.cwd);
    const start = await this.d.starts.settled(s.id);
    const head = await git.commit(dir, 'HEAD');
    if (s.forgotten) notes.push('The steps of this run were removed to save space, so files it edited without committing cannot be told from others.');

    // ── its commits ──
    let base = start?.head ?? undefined;
    let how: 'recorded' | 'time' = 'recorded';
    if (start && !start.head && head) base = undefined; // it began before the first commit
    else if (!base || !(await git.commit(dir, base))) {
      how = 'time';
      base = head && (await git.ask(dir, ['rev-list', '-1', `--before=${new Date(s.startedAt).toISOString()}`, 'HEAD'])) || undefined;
      notes.push('The state of the folder was not recorded when this run began. The commit it started from is worked out from the time.');
    }
    const named = new Set<string>();
    for (const c of steps.commits) for (const short of madeIn(c.output)) { const full = await git.commit(dir, short); if (full) named.add(full); }
    const since = head ? await this.between(dir, base, head) : [];
    const mine = since.filter((c) => named.has(c.hash) || madeByRun(c, steps.commits));
    const foreign = since.filter((c) => !mine.includes(c));
    const inHead = new Set(since.map((c) => c.hash));
    const elsewhere = [...named].filter((h) => !inHead.has(h));
    if (elsewhere.length) notes.push(`${plural(elsewhere.length, 'commit')} it made ${elsewhere.length === 1 ? 'is' : 'are'} not on the current branch (${elsewhere.slice(0, 5).map((h) => h.slice(0, 8)).join(', ')}): another branch is checked out, or the commit was replaced.`);
    if (since.length >= MAX_COMMITS) notes.push(`Only the newest ${MAX_COMMITS} commits since then were looked at.`);

    let committed = EMPTY as RunChanges['committed'];
    let foreignFiles = new Set<string>();
    if (mine.length) {
      const last = mine[0].hash, first = mine.at(-1)!.hash;
      const from = (await git.commit(dir, `${first}^`)) ?? (await git.must(dir, ['hash-object', '-t', 'tree', '--stdin'], 'The first commit could not be read')).trim();
      const files = async (list: string[]) => new Set((await Promise.all(list.map((h) => git.ask(dir, ['show', '--format=', '--name-only', '-z', '-m', '--first-parent', '--no-renames', h, '--'])))).flatMap((t) => (t ?? '').split('\0')).map((p) => p.trim()).filter(Boolean));
      const own = await files(mine.slice(0, 100).map((c) => c.hash));
      // commits of others that lie between its own
      const a = since.indexOf(mine[0]), b = since.indexOf(mine.at(-1)!);
      foreignFiles = await files(since.slice(a, b).filter((c) => foreign.includes(c)).slice(0, 100).map((c) => c.hash));
      const paths = q.path ? [q.path].filter((p) => own.has(p)) : [...own];
      if (paths.length) {
        // `from` may be the empty tree: a run that made the first commit
        const diff = await diffOf(git, dir, { from, to: last, paths, context: q.context, trees: true });
        committed = summed(diff, (f) => (foreignFiles.has(f.path) ? 'Another commit in between changed this file too, so not every line here is from this run. Look at the single commits.' : undefined));
      }
    }

    // ── its files that are not committed ──
    const raw = await statusOf(git, dir);
    const now = await contentOf(git, dir, raw.entries.map((e) => e.path).filter((p) => start && p in start.dirty));
    const others = this.d.others(s);
    const byOthers = new Map<string, string>();
    for (const o of others) for (const p of stepsOf(this.d.items(o.id), [dir], o.cwd).edited) byOthers.set(samePath(p), o.title);
    const edited = new Set([...steps.edited].map(samePath));
    const open: string[] = [], unclear: string[] = [], safe: string[] = [];
    const doubts = new Map<string, string>();
    // somebody goes on in a file after the run is over: then it is not the run's any more
    const over = LIVE.has(s.state) ? Infinity : (steps.until ?? s.updatedAt) + 2000;
    const touchedSince = (p: string) => { try { return statSync(join(dir, p)).mtimeMs > over; } catch { return false; } };
    for (const e of raw.entries) {
      const before = start?.dirty && e.path in start.dirty;
      if (before && start!.dirty[e.path] !== null && start!.dirty[e.path] === now[e.path]) continue; // as it was when the run began
      if (!edited.has(samePath(e.path)) && !(e.oldPath && edited.has(samePath(e.oldPath)))) { unclear.push(e.path); continue; }
      open.push(e.path);
      const other = byOthers.get(samePath(e.path));
      const doubt = before ? 'It had changes before this run began; they are shown here too.' : other ? `${other} edited this file too since then.` : touchedSince(e.path) ? 'It was changed again after this run was over.' : how === 'time' ? 'Whether it had changes before this run began was not recorded.' : undefined;
      if (doubt) doubts.set(e.path, doubt); else safe.push(e.path);
    }
    const paths = q.path ? open.filter((p) => p === q.path) : open;
    const uncommitted = paths.length ? summed(await diffOf(git, dir, { ...(head ? { from: 'HEAD' } : {}), paths, context: q.context }), (f) => doubts.get(f.path)) : EMPTY;

    if (unclear.length && steps.commands) notes.push(`${plural(unclear.length, 'more changed file')} in the folder ${unclear.length === 1 ? 'was' : 'were'} not written by one of its edit steps. A command of this run may have changed ${unclear.length === 1 ? 'it' : 'them'}, or you, or another program.`);
    else if (unclear.length) notes.push(`${plural(unclear.length, 'more changed file')} in the folder ${unclear.length === 1 ? 'is' : 'are'} not from this run's edit steps.`);
    if (foreign.length) notes.push(`${plural(foreign.length, 'more commit')} since it began ${foreign.length === 1 ? 'is' : 'are'} not surely its own.`);
    if (steps.outside.length) notes.push(`It also wrote ${plural(steps.outside.length, 'file')} outside this project, which git here does not know.`);
    if (!steps.edited.size && !mine.length && !s.forgotten) notes.push('No step of this run edited a file here and no commit is surely its own.');

    const live = LIVE.has(s.state);
    const merges = mine.some((c) => c.parents > 1);
    const why = live ? 'It is still working. End or interrupt it first.' : merges ? 'One of its commits is a merge, which has to be taken back by hand.' : undefined;
    return {
      repo, dir,
      changes: {
        session: s.id, project: repo.id, place: 'folder', ...(raw.branch ? { branch: raw.branch } : {}),
        base: base ? { hash: base, short: base.slice(0, 8), how } : null, commits: mine, committed, uncommitted,
        others: { commits: foreign.slice(0, 50), files: unclear.slice(0, 200) }, notes,
        revert: { commits: !live && !merges && mine.length > 0, files: live ? [] : safe.sort(), ...(why ? { why } : {}) },
      },
    };
  }

  /**
   * Take a run back: its commits with new commits that undo them (history stays as it is), its files that are not
   * committed by putting them back to the last commit. What is not surely its own is left alone and named.
   */
  async revert(id: string, open: OpenRepo, q: { commits: boolean; files: boolean; confirmed: boolean }): Promise<RunReverted> {
    const s = this.d.session(id);
    if (s && LIVE.has(s.state)) throw new ActionError('This run is still working. End or interrupt it first.');
    const { changes: c, repo, dir } = await this.find(id, open);
    const { git } = this.d;
    if (!repo.writable) throw new ActionError(`${repo.name} is read only.`);
    const out: RunReverted = { reverted: [], discarded: [], kept: [] };
    const commits = q.commits && c.commits.length ? c.commits : [];
    const files = q.files ? c.revert.files : [];
    if (commits.length && !c.revert.commits) throw new ActionError(`Nothing was changed. ${c.revert.why ?? 'Its commits cannot be taken back here.'}`);
    if (!commits.length && !files.length) throw new ActionError(`Nothing was changed. ${c.revert.why ?? 'There is nothing that is surely from this run and can be taken back.'}`);
    if (!q.confirmed) throw new ActionError('Nothing was changed yet: this has to be confirmed.');
    if (q.files) for (const f of c.uncommitted.files) if (!files.includes(f.path)) out.kept.push({ path: f.path, why: f.doubt ?? 'It is not surely from this run.' });

    if (commits.length) {
      notInside({ gitDir: (await git.ask(dir, ['rev-parse', '--absolute-git-dir'])) ?? repo.gitDir, name: repo.name });
      await mayCommit(git, dir, q.confirmed);
      // git would stop at these; better said before anything is touched
      const touched = new Set(c.committed.files.flatMap((f) => [f.path, f.oldPath ?? '']));
      const left = (await statusOf(git, dir)).entries.filter((e) => !files.includes(e.path));
      const staged = left.filter((e) => !e.untracked && e.index !== '.');
      const same = left.filter((e) => touched.has(e.path));
      if (staged.length || same.length) throw new ActionError(`Nothing was changed. Its commits can only be taken back once these files are committed, unstaged or put aside: ${[...new Set([...staged, ...same].map((e) => e.path))].slice(0, 8).join(', ')}.`);
    }
    if (files.length) {
      const d = await discard(git, { dir }, files, this.d.recycle);
      out.discarded.push(...d.discarded, ...d.recycled);
      out.kept.push(...d.kept);
    }
    if (commits.length) {
      const before = await git.commit(dir, 'HEAD');
      const r = await git.run(dir, ['revert', '--no-edit', ...commits.map((x) => x.hash)], { timeoutMs: 10 * 60_000 });
      if (r.ok) out.reverted = commits;
      else {
        const conflicts = ((await git.ask(dir, ['diff', '--name-only', '--diff-filter=U'])) ?? '').split('\n').filter(Boolean);
        const abort = await git.run(dir, ['revert', '--abort']);
        const back = (await git.commit(dir, 'HEAD')) === before;
        out.problem = `Its commits were not taken back: ${conflicts.length ? `later changes to ${conflicts.slice(0, 5).join(', ')} stand in the way` : said(r)}. ${back && (abort.ok || !conflicts.length) ? 'The branch is as it was.' : 'The repository is left in the middle of a revert; look at Changes.'}`;
      }
    }
    return out;
  }
}
