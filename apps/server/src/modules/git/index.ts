// Git and GitHub for the projects: what changed, what a run changed, and the steps with which the owner ships it.
// Looking is open to Atlas (not in places "on request"); whatever changes something, sends something out or asks
// GitHub is the owner's. The logic lies in the files beside this one.
import { resolve } from 'node:path';
import type { GitOutgoing, GitStatus, GitWorktree, Json, ParamSchema, Session } from '@atlas/protocol';
import { ActionError } from '../../kernel/actions.ts';
import type { ActionDef, Caller, Params } from '../../kernel/actions.ts';
import { defineModule } from '../../kernel/module.ts';
import { recycle } from '../files/recycle.ts';
import * as change from './change.ts';
import { Github, slugOf } from './github.ts';
import type { Slug } from './github.ts';
import { identityOf } from './identity.ts';
import { outgoing, push, remoteOf } from './push.ts';
import { branchesOf, diffOf, inProgress, listsOf, logOf, showOf, statusOf, treesOf } from './read.ts';
import { isOwner, pathsIn, refName, Repos, sure } from './repo.ts';
import type { Repo } from './repo.ts';
import { Git } from './run.ts';
import { Runs, Starts } from './runs.ts';
import type { MandateInfo } from './runs.ts';

const LIVE = new Set(['starting', 'running', 'waiting']);
const json = (v: unknown) => JSON.parse(JSON.stringify(v ?? null)) as Json;
const str = (v: Json | undefined) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const num = (v: Json | undefined) => (v === undefined || v === null || !Number.isFinite(Number(v)) ? undefined : Number(v));

type Props = ParamSchema['properties'];
const PROJECT: Props = { project: { type: 'string', description: 'project name or id' } };
const PATHS: Props = { paths: { type: 'array', items: { type: 'string' }, description: 'files or folders, relative to the project' } };
const CONFIRM: Props = { confirm: { type: 'boolean', description: 'the owner was shown what happens and said yes' } };
const NUMBER: Props = { number: { type: 'number', description: 'number of the pull request' } };

const inside = (dir: string, path: string) => {
  const fold = (p: string) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p)).replace(/\\/g, '/').replace(/\/+$/, '');
  return `${fold(path)}/`.startsWith(`${fold(dir)}/`);
};

/** What goes out in words, for a question to the owner. */
export function outgoingText(o: GitOutgoing): string {
  return [
    `${o.total === 1 ? 'One commit' : `${o.total} commits`} from "${o.branch}" to ${o.remote}/${o.target}${o.newBranch ? ' (a new branch)' : ''}, ${o.url}:`,
    ...o.commits.slice(0, 12).map((c) => `${c.short} ${c.subject} (${c.author.name}${c.author.public ? '' : ', private address'})`), ...(o.total > 12 ? [`… and ${o.total - 12} more`] : []),
    ...o.warnings,
  ].join('\n');
}

export default defineModule({
  id: 'git',
  name: 'Git and GitHub',
  description: 'Changes, history, branches, push, pull requests and what a run changed.',
  setup(ctx) {
    const { store } = ctx;
    const git = new Git(() => ctx.config.value.git);
    const repos = new Repos({
      projects: () => ctx.use('projects'),
      policy: () => ctx.use('policy'),
      placeZone: (path) => ctx.config.value.places.filter((p) => inside(p.path, path)).sort((a, b) => b.path.length - a.path.length)[0]?.zone ?? 'outside',
    });
    const starts = new Starts(ctx.db, git);
    const github = new Github(() => ctx.use('secrets')?.get('github'));

    // ── how a folder stood when a run began ──

    const note = (session: string, dir: string, how: 'recorded' | 'branch') => {
      starts.record(session, dir, how).catch((e) => ctx.log.info(`the start of ${session} was not recorded:`, (e as Error).message));
    };
    store.on('agent.started', (e) => {
      const s = store.sessions.get(String(e.data?.session ?? ''));
      const dir = s?.project && ctx.use('projects')?.pathOf(s.project);
      if (s && dir && !s.mandate) note(s.id, dir, 'recorded');
    });
    // with a mandate it works in a copy, which begins where its branch does
    store.on('mandate.granted', (e) => { if (e.data?.session && e.data.worktree) note(String(e.data.session), String(e.data.worktree), 'branch'); });
    store.onSessionGone((id) => { if (!store.sessions.has(id)) starts.forget(id); });

    const mandates = async () => (ctx.actions.has('mandate.list') ? ((await ctx.call('mandate.list', {}, { kind: 'system' })) as unknown as (MandateInfo & { project?: string; endReason?: string; review?: string; parked?: unknown[] })[]) : []);

    const runs = new Runs({
      git, starts, recycle,
      session: (id) => store.sessions.get(id),
      items: (id) => store.items(id, 20_000),
      others: (s) => [...store.sessions.values()].filter((o) => o.id !== s.id && o.project === s.project && !o.mandate && o.updatedAt >= s.startedAt).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 20),
      mandate: async (id) => (await mandates()).find((m) => m.session === id),
    });
    const repoOf = (caller: Caller, change = false) => async (s: Session): Promise<Repo> => {
      const project = s.project ?? ctx.use('projects')?.forPath(s.cwd)?.id;
      if (!project) throw new ActionError('This run did not work in a project AtlasOS knows, so there is nothing to compare.');
      return repos.open(project, caller, change);
    };

    /** runs of agents that work in the project's own folder now */
    const atWork = (dir: string) => [...store.sessions.values()].filter((s) => LIVE.has(s.state) && inside(dir, s.cwd)).map((s) => ({ session: s.id, title: s.title }));
    /** Moving a folder to other files under an agent at work confuses it: only with the owner's yes. */
    const notUnder = (repo: Repo, p: Params, caller: Caller) => {
      const at = atWork(repo.dir);
      if (at.length && !sure(p, caller)) throw new ActionError(`${at.map((a) => a.title).join(' and ')} ${at.length === 1 ? 'is' : 'are'} working in this folder now, and the files would change under ${at.length === 1 ? 'it' : 'them'}. Wait, or confirm to do it anyway.`);
    };

    // ── the actions ──

    const read = (name: string, description: string, params: Props, required: string[], handler: (repo: Repo, p: Params, caller: Caller) => Promise<unknown>) => ctx.action({
      name, description, params: { type: 'object', properties: { ...PROJECT, ...params }, required: ['project', ...required] },
      handler: async (p, caller) => json(await handler(await repos.open(p.project, caller), p, caller)),
    });
    /** Changing: the owner's, one after the other, and every open screen looks again afterwards. */
    const act = (name: string, description: string, params: Props, required: string[], handler: (repo: Repo, p: Params, caller: Caller) => Promise<unknown>, more: Partial<ActionDef> = {}) => ctx.action({
      name, description, audience: 'owner', params: { type: 'object', properties: { ...PROJECT, ...params }, required: ['project', ...required] }, ...more,
      handler: async (p, caller) => {
        const repo = await repos.open(p.project, caller, true);
        try { return json(await repos.turn(repo, () => handler(repo, p, caller))); } finally { store.emit('git.changed', { thing: repo.id, data: { action: name } }); }
      },
    });

    read('git.status', 'State of a project\'s repository: branch, ahead and behind, staged, changed, new and conflicting files, an unfinished merge or rebase.', {}, [], async (repo): Promise<GitStatus> => {
      const raw = await statusOf(git, repo.dir);
      const [lists, stashes, remotes, id] = await Promise.all([
        listsOf(git, repo.dir, raw), git.ask(repo.dir, ['stash', 'list', '--format=%gd%x09%ct%x09%gs']), git.ask(repo.dir, ['remote']), identityOf(git, repo.dir),
      ]);
      const now = inProgress(repo.gitDir);
      return {
        project: repo.id, name: repo.name, branch: raw.branch, head: raw.head, ...(raw.upstream ? { upstream: raw.upstream } : {}), ...(raw.upstreamGone ? { upstreamGone: true } : {}),
        ahead: raw.ahead, behind: raw.behind, ...lists, ...(now ? { inProgress: now } : {}),
        stashes: (stashes ?? '').split('\n').filter(Boolean).map((l) => { const [ref, at, ...s] = l.split('\t'); return { ref, at: Number(at) * 1000, subject: s.join('\t') }; }),
        agents: atWork(repo.dir), writable: repo.writable, identity: { ...(id.name ? { name: id.name } : {}), state: id.state }, remotes: (remotes ?? '').split('\n').filter(Boolean),
      };
    });

    read('git.diff', 'What changed, file by file with its lines. Without from: what is not staged, new files included. from alone: since that commit until now.', {
      path: { type: 'string', description: 'one file or folder; shows more of it' }, staged: { type: 'boolean', description: 'only what is staged' },
      from: { type: 'string', description: 'commit or branch to compare with' }, to: { type: 'string', description: 'commit or branch, instead of the files as they are now' },
      parted: { type: 'boolean', description: 'with from and to: only what `to` changed since the two parted, as in a pull request' },
      commit: { type: 'string', description: 'the changes of this one commit' }, context: { type: 'number', description: 'unchanged lines around each change, default 3' },
    }, [], async (repo, p) => {
      const path = str(p.path) ? pathsIn(repo.dir, p.path)[0] : undefined, context = num(p.context);
      if (str(p.commit)) return (await showOf(git, repo.dir, refName(p.commit), { path, context })).diff;
      return diffOf(git, repo.dir, {
        ...(path ? { paths: [path] } : {}), staged: p.staged === true, ...(str(p.from) ? { from: refName(p.from) } : {}), ...(str(p.to) ? { to: refName(p.to) } : {}), sinceParted: p.parted === true, context,
      });
    });
    read('git.show', 'One commit: author, message and its changes.', { commit: { type: 'string', description: 'commit id, branch or tag' } }, ['commit'], (repo, p) => showOf(git, repo.dir, refName(p.commit)));
    read('git.log', 'The history of a project, newest first: id, author, date, subject, branches and tags, and whether it is on a remote yet.', {
      limit: { type: 'number', description: 'at most this many, default 40' }, skip: { type: 'number', description: 'leave out this many first' }, branch: { type: 'string', description: 'default: the current branch' }, path: { type: 'string', description: 'only commits that changed this file or folder' },
    }, [], (repo, p) => logOf(git, repo.dir, { limit: num(p.limit), skip: num(p.skip), ...(str(p.branch) ? { branch: refName(p.branch, 'branch') } : {}), ...(str(p.path) ? { path: pathsIn(repo.dir, p.path)[0] } : {}) }));
    read('git.branches', 'The branches of a project, here and as last seen on its remotes, with how far they are apart.', {}, [], async (repo) => ({ branches: await branchesOf(git, repo.dir) }));
    read('git.worktrees', 'Further working copies of a project, such as those of agents with a mandate.', {}, [], async (repo): Promise<{ worktrees: GitWorktree[] }> => {
      const [trees, list] = [await treesOf(git, repo.dir), await mandates()];
      return {
        worktrees: trees.map((t, i) => {
          const m = i ? list.find((x) => x.worktree && resolve(x.worktree).toLowerCase() === resolve(t.path).toLowerCase()) : undefined;
          const s = m?.session ? store.sessions.get(m.session) : undefined;
          return {
            ...t, ...(i ? {} : { main: true as const }),
            ...(m ? { mandate: { id: m.id, state: m.state, parked: m.parked?.length ?? 0, ...(m.session ? { session: m.session } : {}), ...(s ? { title: s.task ?? s.title } : {}), ...(m.review ? { review: m.review } : {}), ...(m.endReason ? { endReason: m.endReason } : {}) } } : {}),
          };
        }),
      };
    });

    act('git.stage', 'Stage files for the next commit.', PATHS, ['paths'], async (repo, p) => { await change.stage(git, repo.dir, pathsIn(repo.dir, p.paths)); });
    act('git.unstage', 'Take files out of the next commit; their changes stay.', PATHS, ['paths'], async (repo, p) => { await change.unstage(git, repo.dir, pathsIn(repo.dir, p.paths)); });
    act('git.commit', 'Commit what is staged. Uses the name and address the repository has; keys, private paths and a private address in it need a second yes.', {
      message: { type: 'string', description: 'commit message' }, all: { type: 'boolean', description: 'stage every change first, new files too' }, ...CONFIRM,
    }, ['message'], (repo, p, caller) => change.commit(git, repo, String(p.message), p.all === true, sure(p, caller)));
    act('git.discard', 'Discard the changes of files: back to the last commit. New files go to the recycle bin; changes to the others cannot be brought back.', { ...PATHS, ...CONFIRM }, ['paths'], (repo, p, caller) => {
      const paths = pathsIn(repo.dir, p.paths);
      if (!sure(p, caller)) throw new ActionError('Nothing was discarded yet. Discarded changes cannot be brought back, so this has to be confirmed.');
      return change.discard(git, repo, paths, recycle);
    }, { preview: async (p, caller) => { const repo = await repos.open(p.project, caller, true); return `Discard all changes in ${repo.name} to: ${pathsIn(repo.dir, p.paths).join(', ')}. Except for new files this cannot be undone.`; } });

    act('git.switch', 'Switch the project\'s folder to another branch.', { branch: { type: 'string', description: 'branch to switch to' }, ...CONFIRM }, ['branch'], (repo, p, caller) => { notUnder(repo, p, caller); return change.switchTo(git, repo, refName(p.branch, 'branch')); });
    act('git.branch.create', 'Create a branch, and switch to it unless told otherwise.', {
      name: { type: 'string', description: 'name of the new branch' }, from: { type: 'string', description: 'commit or branch to begin at, default: the current one' }, switch: { type: 'boolean', description: 'false: stay where you are' }, ...CONFIRM,
    }, ['name'], (repo, p, caller) => {
      const from = str(p.from) ? refName(p.from) : undefined;
      if (from && p.switch !== false) notUnder(repo, p, caller);
      return change.createBranch(git, repo, String(p.name), from, p.switch !== false);
    });
    act('git.branch.delete', 'Delete a branch here. One with commits that are not in the current branch only with force.', { name: { type: 'string', description: 'branch to delete' }, force: { type: 'boolean', description: 'also when its commits are nowhere else' } }, ['name'],
      (repo, p) => change.deleteBranch(git, repo, refName(p.name, 'branch'), p.force === true));
    act('git.merge', 'Merge a branch into the current one. With conflicts it stops, says which files, and can be aborted.', { branch: { type: 'string', description: 'branch to merge' }, ...CONFIRM }, ['branch'], (repo, p, caller) => { notUnder(repo, p, caller); return change.merge(git, repo, String(p.branch), sure(p, caller)); });
    act('git.merge.abort', 'Abort an unfinished merge: back to how it was before.', {}, [], (repo) => change.abortMerge(git, repo));
    act('git.stash', 'Put all changes aside, new files too; the folder is then as in the last commit.', { message: { type: 'string', description: 'what it is, for later' }, ...CONFIRM }, [], (repo, p, caller) => { notUnder(repo, p, caller); return change.stash(git, repo, str(p.message)); });
    act('git.stash.pop', 'Bring back changes that were put aside.', { ref: { type: 'string', description: 'default: the newest, stash@{0}' }, ...CONFIRM }, [], (repo, p, caller) => { notUnder(repo, p, caller); return change.stashPop(git, repo, str(p.ref)); });
    act('git.fetch', 'Ask the remote what is new; no file changes.', {}, [], (repo) => change.fetch(git, repo));
    act('git.pull', 'Get the new commits of the remote. Only forward by default; otherwise it merges.', { ffOnly: { type: 'boolean', description: 'false: merge when both sides have new commits' }, ...CONFIRM }, [], (repo, p, caller) => { notUnder(repo, p, caller); return change.pull(git, repo, p.ffOnly !== false, sure(p, caller)); });

    /** Atlas gets no addresses: they may be private, and the names say enough. */
    const forCaller = (o: GitOutgoing, caller: Caller): GitOutgoing => (isOwner(caller) ? o : { ...o, commits: o.commits.map((c) => ({ ...c, author: { ...c.author, email: undefined }, committer: { ...c.committer, email: undefined } })) });
    ctx.action({
      name: 'git.push', audience: 'owner',
      description: 'Push a branch, never by force. Without `seen` nothing is sent and the answer shows what would go out: commits, who they name, files, warnings.',
      params: {
        type: 'object', required: ['project'],
        properties: { ...PROJECT, branch: { type: 'string', description: 'default: the current one' }, seen: { type: 'string', description: 'the `head` of what was shown: exactly this commit is pushed' }, setUpstream: { type: 'boolean', description: 'let the branch follow the one it is pushed to' }, ...CONFIRM },
      },
      preview: async (p, caller) => { const o = await outgoing(git, await repos.open(p.project, caller, true), str(p.branch)); if (o.blocked) throw new ActionError(o.blocked); return p.seen ? `Push now. ${outgoingText(o)}` : `Only look at what would go out; nothing is sent yet. ${outgoingText(o)}`; },
      handler: async (p, caller) => {
        const repo = await repos.open(p.project, caller, true);
        const r = await repos.turn(repo, () => push(git, repo, { branch: str(p.branch), seen: str(p.seen), setUpstream: p.setUpstream === true, confirmed: sure(p, caller) }));
        if (!r.pushed) return json({ ...r, outgoing: forCaller(r.outgoing, caller) });
        store.emit('git.changed', { thing: repo.id, text: `${repo.name}: ${r.commits === 1 ? 'one commit' : `${r.commits} commits`} pushed to ${r.remote}/${r.target}`, data: { action: 'git.push' } });
        return json(r);
      },
    });

    // ── a run ──

    ctx.action({
      name: 'git.run.changes', description: 'What an agent run changed: its commits and its files that are not committed, with their lines, and what cannot be told apart from the work of others.',
      params: { type: 'object', required: ['session'], properties: { session: { type: 'string', description: 'session id of the run' }, path: { type: 'string', description: 'one file; shows more of it' }, context: { type: 'number', description: 'unchanged lines around each change, default 3' } } },
      handler: async (p, caller) => json(await runs.changes(String(p.session), repoOf(caller), { ...(str(p.path) ? { path: str(p.path)!.replace(/\\/g, '/') } : {}), context: num(p.context) })),
    });
    ctx.action({
      name: 'git.run.revert', audience: 'owner',
      description: 'Take back what a run changed: its commits by new commits that undo them, its files that are not committed by discarding their changes. What is not surely its own is left alone.',
      params: { type: 'object', required: ['session'], properties: { session: { type: 'string', description: 'session id of the run' }, commits: { type: 'boolean', description: 'false: leave its commits' }, files: { type: 'boolean', description: 'false: leave its uncommitted files' }, ...CONFIRM } },
      preview: async (p, caller) => {
        const c = await runs.changes(String(p.session), repoOf(caller, true));
        const commits = p.commits !== false && c.revert.commits ? c.commits : [], files = p.files !== false ? c.revert.files : [];
        if (!commits.length && !files.length) throw new ActionError(c.revert.why ?? 'There is nothing of this run that can be taken back.');
        return [commits.length ? `Undo with new commits: ${commits.map((x) => `${x.short} ${x.subject}`).join('; ')}.` : '', files.length ? `Discard the changes to: ${files.join(', ')}.` : ''].filter(Boolean).join('\n');
      },
      handler: async (p, caller) => {
        const open = repoOf(caller, true), s = store.sessions.get(String(p.session));
        if (!s) throw new ActionError('This run is not known (any more).');
        const repo = await open(s);
        try { return json(await repos.turn(repo, () => runs.revert(s.id, open, { commits: p.commits !== false, files: p.files !== false, confirmed: sure(p, caller) }))); } finally { store.emit('git.changed', { thing: repo.id, data: { action: 'git.run.revert', session: s.id } }); }
      },
    });

    // ── GitHub ──

    const slug = async (repo: Repo): Promise<Slug | undefined> => {
      const remote = await remoteOf(git, repo.dir);
      return remote ? slugOf(await git.ask(repo.dir, ['remote', 'get-url', remote])) : undefined;
    };
    const hub = (name: string, description: string, params: Props, required: string[], handler: (s: Slug, p: Params, repo: Repo) => Promise<unknown>, change = false) => ctx.action({
      name, description, audience: 'owner', params: { type: 'object', properties: { ...PROJECT, ...params }, required: ['project', ...required] },
      handler: async (p, caller) => {
        const repo = await repos.open(p.project, caller, change);
        const s = await slug(repo);
        if (!s) throw new ActionError(`The remote of ${repo.name} is not on github.com.`);
        return json(await handler(s, p, repo));
      },
    });
    const pullNumber = (p: Params) => { const n = Number(p.number); if (!Number.isSafeInteger(n) || n < 1) throw new ActionError('That is not the number of a pull request.'); return n; };

    ctx.action({
      name: 'github.token', audience: 'owner', handover: false, description: 'Store the GitHub token AtlasOS uses, or remove it with an empty one. It lies in the vault of the connections and is never shown again.',
      params: { type: 'object', properties: { token: { type: 'string', description: 'personal access token; empty: remove the stored one' } } },
      handler: async (p) => {
        const vault = ctx.use('secrets');
        if (!vault) throw new ActionError('The connections module, which keeps the keys, is not loaded.');
        const token = String(p.token ?? '').trim();
        if (token && !/^[A-Za-z0-9_]{20,300}$/.test(token)) throw new ActionError('That does not look like a GitHub token. It begins with github_pat_ or ghp_ and has no spaces.');
        vault.set('github', token || undefined);
        return { hasToken: !!token };
      },
    });
    read('github.status', 'Whether a project is on GitHub, a token is stored and works, and whether the repository is public.', {}, [], async (repo) => github.status(await slug(repo)));
    hub('github.pulls', 'The pull requests of a project.', { state: { type: 'string', enum: ['open', 'closed', 'all'], description: 'default: open' } }, [], (s, p) => github.pulls(s, (str(p.state) ?? 'open') as 'open'));
    hub('github.pull', 'One pull request: text, whether it can be merged, its checks.', NUMBER, ['number'], (s, p) => github.pull(s, pullNumber(p)));
    hub('github.pull.create', 'Open a pull request on GitHub. Title and text are visible to everybody who sees the repository.', {
      title: { type: 'string', description: 'title' }, body: { type: 'string', description: 'text, Markdown' }, head: { type: 'string', description: 'branch with the changes; it has to be pushed' }, base: { type: 'string', description: 'branch it should go into' }, draft: { type: 'boolean', description: 'open it as a draft' },
    }, ['title', 'head', 'base'], (s, p) => github.create(s, { title: String(p.title).trim(), body: String(p.body ?? ''), head: refName(p.head, 'branch'), base: refName(p.base, 'branch'), draft: p.draft === true }), true);
    hub('github.pull.merge', 'Merge a pull request on GitHub, as long as its last commit is the one that was looked at.', {
      ...NUMBER, method: { type: 'string', enum: ['merge', 'squash', 'rebase'], description: 'how' }, sha: { type: 'string', description: 'last commit of the pull request as it was shown (headSha)' },
    }, ['number', 'method', 'sha'], (s, p) => github.merge(s, pullNumber(p), String(p.method) as 'merge', String(p.sha)), true);
    hub('github.checks', 'State of the checks (CI) of a commit or branch on GitHub.', { ref: { type: 'string', description: 'commit id or branch' } }, ['ref'], (s, p) => github.checks(s, refName(p.ref)));
    hub('github.runs', 'The last workflow runs on GitHub.', { branch: { type: 'string', description: 'only of this branch' } }, [], (s, p) => github.runs(s, str(p.branch) ? refName(p.branch, 'branch') : undefined));
  },
});
