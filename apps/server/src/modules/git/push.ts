// What a push would send, and the push itself. Pushed is exactly the commit the owner was shown, never a branch by
// its name (an agent may have added to it since), never by force, and nothing beside it (no tags, no submodules).
import type { GitOutgoing, GitPerson, OutgoingCommit } from '@atlas/protocol';
import { ActionError } from '../../kernel/actions.ts';
import { cleanUrl, Finder, isPublic, publicSide } from './identity.ts';
import { groups, parseNumstat } from './parse.ts';
import { refName } from './repo.ts';
import type { Repo } from './repo.ts';
import { said } from './run.ts';
import type { Git } from './run.ts';

const LISTED = 200;
const SCAN_BYTES = 48 * 1024 * 1024;
const PUSH_MS = 10 * 60_000;

/** The remote a branch goes to: the one set for it, else origin, else the only one. */
export async function remoteOf(git: Git, dir: string, branch?: string): Promise<string | undefined> {
  const names = ((await git.ask(dir, ['remote'])) ?? '').split('\n').filter(Boolean);
  const set = async (key: string) => { const v = await git.ask(dir, ['config', '--get', key]); return v && names.includes(v) ? v : undefined; };
  return (branch && ((await set(`branch.${branch}.pushRemote`)) ?? (await set('remote.pushDefault')) ?? (await set(`branch.${branch}.remote`))))
    || (names.includes('origin') ? 'origin' : names.length === 1 ? names[0] : undefined);
}

export async function outgoing(git: Git, repo: Repo, wanted?: string): Promise<GitOutgoing> {
  const { dir } = repo;
  const branch = wanted ? refName(wanted, 'branch') : await git.ask(dir, ['symbolic-ref', '--short', '-q', 'HEAD']);
  if (!branch) throw new ActionError('No branch is checked out. Name the branch to push.');
  const head = await git.commit(dir, `refs/heads/${branch}`);
  if (!head) throw new ActionError(wanted ? `There is no branch "${branch}" here.` : 'There is no commit yet.');
  const remote = await remoteOf(git, dir, branch);
  if (!remote) throw new ActionError(`${repo.name} has no remote to push to.`);
  const url = cleanUrl((await git.ask(dir, ['remote', 'get-url', '--push', remote])) ?? '');

  // what is there now decides what is new, not what was there at the last fetch
  const there = await git.run(dir, ['ls-remote', '--heads', '--tags', remote], { timeoutMs: 45_000 });
  const refs = new Map(there.ok ? there.out.split('\n').map((l) => l.trim().split('\t')).filter((x) => x.length === 2).map(([hash, ref]) => [ref, hash]) : []);
  const known = there.ok ? [...new Set(refs.values())] : ((await git.ask(dir, ['for-each-ref', '--format=%(objectname)', `refs/remotes/${remote}/`])) ?? '').split('\n').filter(Boolean);
  const target = `refs/heads/${branch}`;
  const at = there.ok ? refs.get(target) : await git.commit(dir, `refs/remotes/${remote}/${branch}`);

  if (there.ok) {
    // a commit nobody here has seen says nothing about what is below it: get it, or old commits would count as new
    const look = await git.run(dir, ['cat-file', '--batch-check=%(objecttype)'], { input: `${known.join('\n')}\n` });
    if (/ missing$/m.test(look.out)) await git.run(dir, ['fetch', '--no-tags', remote], { timeoutMs: 120_000 });
  }

  // what is still unknown is skipped by --ignore-missing; then the list is longer than it need be, never shorter
  const input = `${[head, ...known.map((h) => `^${h}`)].join('\n')}\n`;
  const range = ['--ignore-missing', '--stdin'];
  const side = await publicSide(git, dir);
  const F = ['%H', '%h', '%at', '%an', '%ae', '%cn', '%ce', '%s'];
  const list = groups(await git.must(dir, ['log', '-z', `--format=${F.join('%x00')}`, ...range], 'What goes out could not be read', { input, timeoutMs: 60_000 }), F.length);
  const person = (name: string, email: string): GitPerson => ({ name, email, public: isPublic(email, side) });
  const commits = list.map(([hash, short, time, an, ae, cn, ce, subject]): OutgoingCommit => ({ hash: hash.trim(), short, at: Number(time) * 1000, subject, author: person(an, ae), committer: person(cn, ce) }));

  const o: GitOutgoing = {
    project: repo.id, branch, head, remote, url, target: branch, newBranch: !at, fresh: there.ok, commits: commits.slice(0, LISTED), total: commits.length, files: [], warnings: [],
    hasUpstream: !!(await git.ask(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', `${branch}@{upstream}`])),
  };
  if (!there.ok) o.blocked = `The remote does not answer: ${said(there)}`;
  else if (at && at !== head && !(await git.run(dir, ['merge-base', '--is-ancestor', at, head])).ok) o.blocked = `"${branch}" has commits on ${remote} that are not here. Pull first; AtlasOS never overwrites them.`;
  else if (at === head) o.blocked = `${remote} has everything already.`;
  if (!commits.length) return o;

  // the lines of every single commit: what one adds and the next removes goes out as well
  const hidden = [...new Set(commits.flatMap((c) => [c.author, c.committer]).filter((p) => !p.public).map((p) => p.email!))];
  const mail = await git.ask(dir, ['config', '--get', 'user.email']);
  const find = new Finder([...hidden, ...(mail && !isPublic(mail, side) ? [mail] : [])]);
  const text = await git.run(dir, ['log', '-m', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--patch', '--unified=0', '--src-prefix=a/', '--dst-prefix=b/', '--format=%x01%h%n%B%x02', ...range], { input, timeoutMs: 120_000, maxBytes: SCAN_BYTES });
  for (const part of text.out.split('\x01').slice(1)) {
    const short = part.slice(0, part.indexOf('\n')), end = part.indexOf('\x02');
    for (const l of part.slice(short.length + 1, end < 0 ? undefined : end).split('\n')) find.look(l, `the message of ${short}`);
    if (end >= 0) find.patch(part.slice(end + 1), short);
  }
  const bad = commits.filter((c) => !c.author.public || !c.committer.public).length;
  if (bad) o.warnings.push(`${bad === 1 ? 'One commit names' : `${bad} commits name`} an address that is not this repository's public one${side.github ? ' (for GitHub: a noreply address)' : ''}.`);
  o.warnings.push(...find.warnings());
  if (text.cut || !text.ok) o.warnings.push('There is too much to look through: only the beginning was searched for keys and private data.');

  // the files as a whole, against where the branch leaves what the remote has
  const oldest = (await git.ask(dir, ['rev-list', '--boundary', ...range], { input }))?.split('\n').filter((l) => l.startsWith('-')).map((l) => l.slice(1));
  const base = at && (await git.run(dir, ['merge-base', '--is-ancestor', at, head])).ok ? at : oldest?.[0];
  const from = base ?? (await git.ask(dir, ['hash-object', '-t', 'tree', '--stdin']));
  if (from) {
    const args = ['diff', '--no-ext-diff', '-z', '-M', from, head];
    const letters = new Map<string, string>();
    const names = ((await git.run(dir, [...args, '--name-status'], { timeoutMs: 60_000 })).out).split('\0');
    for (let i = 0; i + 1 < names.length; i++) { const l = names[i][0]; const two = l === 'R' || l === 'C'; letters.set(names[i + (two ? 2 : 1)], l); i += two ? 2 : 1; }
    for (const [path, n] of parseNumstat((await git.run(dir, [...args, '--numstat'], { timeoutMs: 60_000 })).out)) {
      const l = letters.get(path);
      o.files.push({ path, added: n.added, deleted: n.deleted, state: l === 'A' ? 'added' : l === 'D' ? 'deleted' : l === 'R' ? 'renamed' : l === 'C' ? 'copied' : 'modified' });
    }
  }
  return o;
}

export type Pushed = { pushed: true; branch: string; remote: string; target: string; commits: number; note: string } | { pushed: false; outgoing: GitOutgoing; note: string };

/** `seen`: the `head` of what the owner was shown. Without it, or when the branch has moved since, nothing is sent. */
export async function push(git: Git, repo: Repo, q: { branch?: string; seen?: string; setUpstream?: boolean; confirmed: boolean }): Promise<Pushed> {
  const o = await outgoing(git, repo, q.branch);
  if (!q.seen) return { pushed: false, outgoing: o, note: 'Nothing was sent. This is what would go out; call again with seen = head to send exactly this.' };
  if (q.seen !== o.head) return { pushed: false, outgoing: o, note: `Nothing was sent: "${o.branch}" has changed since you looked. Look again at what goes out.` };
  if (o.blocked) throw new ActionError(`Nothing was sent. ${o.blocked}`);
  if (o.warnings.length && !q.confirmed) return { pushed: false, outgoing: o, note: 'Nothing was sent. Something in it looks private; confirm it, or have it changed first.' };
  const r = await git.run(repo.dir, ['push', '--porcelain', '--no-follow-tags', '--recurse-submodules=check', o.remote, `${o.head}:refs/heads/${o.target}`], { timeoutMs: PUSH_MS });
  if (!r.ok) {
    const why = /^!.*\((.+)\)$/m.exec(r.out)?.[1];
    throw new ActionError(`Nothing was sent: ${why ? `${why}. ` : ''}${said({ ...r, out: '' }, 1500)}`);
  }
  let note = `Sent to ${o.remote}/${o.target}.`;
  if (q.setUpstream) {
    const set = await git.run(repo.dir, ['branch', `--set-upstream-to=${o.remote}/${o.target}`, o.branch]);
    if (!set.ok) note += ` The branch does not follow it yet: ${said(set)}`;
  }
  return { pushed: true, branch: o.branch, remote: o.remote, target: o.target, commits: o.total, note };
}
