// The actions on real repositories: reading, staging, committing, branches, merges, and who may do what where.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { discard } from './change.ts';
import { put, remote, repo, save, sh, world } from './fixtures.ts';
import { pathsIn, refName } from './repo.ts';
import { Git, withoutSignIn } from './run.ts';

const git = new Git(() => 'git');
const core = { kind: 'core' as const };

test('status names staged, changed, new and renamed files with their lines', async () => {
  const dir = repo(), w = await world(dir);
  put(dir, 'b.txt', 'x\n');
  save(dir, 'Second');
  put(dir, 'a.txt', 'one\nTWO\nthree\nfour\n');
  sh(dir, 'add', 'a.txt');
  put(dir, 'a.txt', 'one\nTWO\nthree\nfour\nfive\n');
  sh(dir, 'mv', 'b.txt', 'c.txt');
  put(dir, 'neu ä.txt', 'n\n');
  const s = await w.call('git.status');
  assert.deepEqual([s.branch, s.identity.state, s.writable, s.ahead], ['main', 'public', true, 0]);
  assert.deepEqual(s.staged, [{ path: 'a.txt', letter: 'M', added: 2, deleted: 1 }, { path: 'c.txt', letter: 'R', oldPath: 'b.txt', added: 0, deleted: 0 }]);
  assert.deepEqual(s.unstaged, [{ path: 'a.txt', letter: 'M', added: 1, deleted: 0 }]);
  assert.deepEqual(s.untracked, [{ path: 'neu ä.txt', letter: '?' }]);
});

test('the diff of the folder holds new files, and staged and unstaged parts are told apart', async () => {
  const dir = repo(), w = await world(dir);
  put(dir, 'a.txt', 'one\nTWO\nthree\n');
  sh(dir, 'add', 'a.txt');
  put(dir, 'a.txt', 'one\nTWO\nthree\nfour');
  put(dir, 'new.ts', 'const a = 1;\nconst b = 2;\n');
  put(dir, 'pic.bin', Buffer.from([1, 0, 2]));
  const open = await w.call('git.diff');
  assert.deepEqual(open.files.map((f: any) => [f.path, f.added, f.deleted, !!f.untracked, !!f.binary]), [['a.txt', 1, 0, false, false], ['new.ts', 2, 0, true, false], ['pic.bin', 0, 0, true, true]]);
  assert.equal(open.files[0].hunks[0].lines.at(-1).noEol, true);
  assert.deepEqual([open.added, open.deleted], [3, 0]);
  const staged = await w.call('git.diff', { staged: true });
  assert.deepEqual(staged.files.map((f: any) => [f.path, f.added, f.deleted]), [['a.txt', 1, 1]]);
  const all = await w.call('git.diff', { from: 'HEAD', path: 'a.txt' });
  assert.deepEqual(all.files.map((f: any) => [f.path, f.added, f.deleted]), [['a.txt', 2, 1]]);
});

test('a repository without a commit: everything is new, and the first commit works', async () => {
  const dir = repo({ empty: true }), w = await world(dir);
  put(dir, 'x', '1\n');
  assert.deepEqual((await w.call('git.log')).commits, []);
  assert.equal((await w.call('git.status')).head, null);
  assert.equal((await w.call('git.diff')).files[0].added, 1);
  await w.call('git.stage', { paths: ['x'] });
  await w.call('git.unstage', { paths: ['x'] });
  assert.equal((await w.call('git.status')).untracked.length, 1);
  const r = await w.call('git.commit', { message: 'Begin', all: true });
  assert.equal(r.subject, 'Begin');
  assert.equal((await w.call('git.show', { commit: 'HEAD' })).diff.files[0].added, 1);
});

test('history and one commit, without any e-mail address; a merge shows what it brought', async () => {
  const dir = repo(), w = await world(dir);
  remote(dir);
  sh(dir, 'switch', '-q', '-c', 'side');
  put(dir, 'side.txt', 's\n');
  save(dir, 'Side work\n\nWith a body.');
  sh(dir, 'switch', '-q', 'main');
  put(dir, 'main.txt', 'm\n');
  save(dir, 'Main work');
  sh(dir, 'merge', '-q', '--no-edit', 'side');
  const log = await w.call('git.log', { limit: 2 });
  assert.equal(log.more, true);
  assert.deepEqual([log.commits[0].parents, log.commits[0].author, log.commits[0].unpushed, log.commits[0].refs], [2, 'Ada', true, ['main']]);
  assert.doesNotMatch(JSON.stringify(log), /@/);
  assert.equal((await w.call('git.log', { path: 'a.txt' })).commits.length, 1);
  assert.equal((await w.call('git.log', { path: 'a.txt' })).commits[0].unpushed, undefined);
  const merge = await w.call('git.show', { commit: 'HEAD' });
  assert.deepEqual(merge.diff.files.map((f: any) => f.path), ['side.txt']);
  assert.equal((await w.call('git.show', { commit: 'side' })).body, 'With a body.');
  const parted = await w.call('git.diff', { from: 'HEAD^1', to: 'side', parted: true });
  assert.deepEqual(parted.files.map((f: any) => f.path), ['side.txt']);
});

test('committing: message, staged only, nothing to commit', async () => {
  const dir = repo(), w = await world(dir);
  await assert.rejects(w.call('git.commit', { message: 'x', all: true }), /nothing to commit/);
  put(dir, 'a.txt', 'changed\n');
  put(dir, 'b.txt', 'b\n');
  await assert.rejects(w.call('git.commit', { message: 'x' }), /Nothing is staged/);
  await w.call('git.stage', { paths: ['b.txt'] });
  const r = await w.call('git.commit', { message: '# Add b\n\nWhy "$HOME" `x`' });
  assert.equal(r.committed, true);
  assert.equal(sh(dir, 'log', '-1', '--format=%B'), '# Add b\n\nWhy "$HOME" `x`');
  assert.deepEqual((await w.call('git.status')).unstaged.map((f: any) => f.path), ['a.txt']);
});

test('a missing or private address and keys stop a commit, and nothing is written to the settings', async () => {
  const dir = repo({ email: 'ada@home.example' }), w = await world(dir);
  put(dir, 'a.txt', 'changed\n');
  const before = readFileSync(join(dir, '.git', 'config'), 'utf8');
  const no = await w.call('git.commit', { message: 'x', all: true });
  assert.equal(no.committed, false);
  assert.match(no.warnings.join(), /not a public one/);
  assert.equal(sh(dir, 'rev-list', '--count', 'HEAD'), '1');
  assert.equal((await w.call('git.commit', { message: 'x', all: true, confirm: true })).committed, true);
  assert.equal(readFileSync(join(dir, '.git', 'config'), 'utf8'), before);
  sh(dir, 'config', '--unset', 'user.email');
  put(dir, 'a.txt', 'again\n');
  await assert.rejects(w.call('git.commit', { message: 'x', all: true, confirm: true }), /no name and address/);

  const dir2 = repo(), w2 = await world(dir2);
  put(dir2, 'key.ts', `const k = 'ghp_${'a1'.repeat(20)}';\n`);
  const key = await w2.call('git.commit', { message: 'Add key', all: true });
  assert.equal(key.committed, false);
  assert.match(key.warnings.join(), /GitHub token: key\.ts/);
  assert.doesNotMatch(JSON.stringify(key), /ghp_/);
});

test('discarding needs a yes, restores what git knows, and hands new files to the recycle bin', async () => {
  const dir = repo(), w = await world(dir);
  put(dir, 'b.txt', 'b\n');
  save(dir, 'b');
  put(dir, 'a.txt', 'changed\n');
  sh(dir, 'mv', 'b.txt', 'moved.txt');
  put(dir, 'new.txt', 'n\n');
  put(dir, 'stay.txt', 's\n');
  await assert.rejects(w.call('git.discard', { paths: ['a.txt'] }), /has to be confirmed/);
  assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'changed\n');
  const gone: string[] = [];
  const { rmSync } = await import('node:fs');
  const r = await discard(git, { dir }, ['a.txt', 'moved.txt', 'new.txt', 'nothing.txt'], async (p) => { gone.push(p); rmSync(p); });
  assert.deepEqual([r.discarded.sort(), r.recycled.sort(), r.kept.map((k) => k.path)], [['a.txt', 'b.txt'], ['moved.txt', 'new.txt'], ['nothing.txt']]);
  assert.equal(gone.length, 2);
  assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'one\ntwo\nthree\n');
  assert.ok(existsSync(join(dir, 'b.txt')));
  assert.equal(sh(dir, 'status', '--porcelain'), '?? stay.txt');
  // where the bin does not take it, it stays
  const kept = await discard(git, { dir }, ['stay.txt'], async () => { throw new Error('no bin'); });
  assert.deepEqual(kept.kept, [{ path: 'stay.txt', why: 'no bin' }]);
  assert.ok(existsSync(join(dir, 'stay.txt')));
});

test('branches: create, switch, merged or not, delete', async () => {
  const dir = repo(), w = await world(dir);
  await w.call('git.branch.create', { name: 'feature/x' });
  put(dir, 'f.txt', 'f\n');
  save(dir, 'Feature');
  await w.call('git.switch', { branch: 'main' });
  await w.call('git.branch.create', { name: 'same', switch: false });
  const { branches } = await w.call('git.branches');
  assert.deepEqual(branches.map((b: any) => [b.name, !!b.current, !!b.merged]).sort(), [['feature/x', false, false], ['main', true, false], ['same', false, true]]);
  await assert.rejects(w.call('git.branch.delete', { name: 'feature/x' }), /one commit that is not in the current branch/);
  await w.call('git.branch.delete', { name: 'same' });
  await w.call('git.branch.delete', { name: 'feature/x', force: true });
  assert.equal(sh(dir, 'branch', '--format=%(refname:short)'), 'main');
  await assert.rejects(w.call('git.branch.create', { name: '--orphan' }), /not the name of a branch/);
  await assert.rejects(w.call('git.switch', { branch: 'nowhere' }), /was not switched/);
});

test('a merge with conflicts says so and can be aborted; nothing else runs meanwhile', async () => {
  const dir = repo(), w = await world(dir);
  sh(dir, 'switch', '-q', '-c', 'other');
  put(dir, 'a.txt', 'other\n');
  save(dir, 'Other');
  sh(dir, 'switch', '-q', 'main');
  put(dir, 'a.txt', 'mine\n');
  const head = save(dir, 'Mine');
  const r = await w.call('git.merge', { branch: 'other' });
  assert.deepEqual([r.merged, r.conflicts], [false, ['a.txt']]);
  assert.match(r.note, /not finished/);
  const s = await w.call('git.status');
  assert.deepEqual([s.inProgress, s.conflicts], ['merge', [{ path: 'a.txt', letter: 'U' }]]);
  assert.equal((await w.call('git.diff')).files[0].state, 'conflict');
  const all = await w.call('git.diff', { from: 'HEAD' });
  assert.deepEqual(all.files.map((f: any) => [f.path, f.state]), [['a.txt', 'conflict']]);
  await assert.rejects(w.call('git.commit', { message: 'x', all: true }), /unsolved conflict/);
  await assert.rejects(w.call('git.switch', { branch: 'other' }), /in the middle of a merge/);
  await w.call('git.merge.abort');
  assert.equal(sh(dir, 'rev-parse', 'HEAD'), head);
  assert.equal(sh(dir, 'status', '--porcelain'), '');
});

test('stash and back; fetch and pull forward, and a pull that would have to merge', async () => {
  const dir = repo(), w = await world(dir), bare = remote(dir);
  await assert.rejects(w.call('git.stash'), /no changes to put aside/);
  put(dir, 'a.txt', 'aside\n');
  put(dir, 'n.txt', 'n\n');
  await w.call('git.stash', { message: 'for later' });
  assert.equal(sh(dir, 'status', '--porcelain'), '');
  assert.match((await w.call('git.status')).stashes[0].subject, /for later/);
  assert.equal((await w.call('git.stash.pop')).restored, true);
  assert.equal(readFileSync(join(dir, 'n.txt'), 'utf8'), 'n\n');
  save(dir, 'Back');
  sh(dir, 'push', '-q');

  const { tempDir } = await import('../../testing/temp.ts');
  const other = join(tempDir('clone-'), 'c');
  sh(dir, 'clone', '-q', bare, other);
  sh(other, 'config', 'user.name', 'Bo');
  sh(other, 'config', 'user.email', 'bo@users.noreply.github.com');
  put(other, 'o.txt', 'o\n');
  save(other, 'From elsewhere');
  sh(other, 'push', '-q');
  assert.equal((await w.call('git.fetch')).behind, 1);
  assert.equal((await w.call('git.pull')).merged, true);
  assert.ok(existsSync(join(dir, 'o.txt')));
  assert.equal((await w.call('git.pull')).upToDate, true);
  put(other, 'o.txt', 'o2\n');
  save(other, 'Again');
  sh(other, 'push', '-q');
  put(dir, 'mine.txt', 'm\n');
  save(dir, 'Mine');
  await assert.rejects(w.call('git.pull'), /has 1 commit the remote does not have, and the remote 1/);
  assert.equal((await w.call('git.pull', { ffOnly: false })).merged, true);
});

test('who may do what: read only, on request, Atlas, an agent at work', async () => {
  const dir = repo();
  put(dir, 'a.txt', 'x\n');
  const ro = await world(dir, { zone: 'read' });
  assert.equal((await ro.call('git.status')).writable, false);
  await assert.rejects(ro.call('git.stage', { paths: ['a.txt'] }), /read only/);
  const rq = await world(dir, { zone: 'request' });
  await assert.rejects(rq.call('git.diff', {}, core), /on request/);
  assert.equal((await rq.call('git.diff')).files.length, 1);
  const w = await world(dir);
  assert.equal((await w.call('git.diff', {}, core)).files.length, 1);
  await assert.rejects(w.call('git.stage', { paths: ['a.txt'] }, core), /owner's decision/);
  w.start('s1');
  sh(dir, 'branch', 'x');
  await assert.rejects(w.call('git.switch', { branch: 'x' }), /Agent s1 is working in this folder/);
  await w.call('git.switch', { branch: 'x', confirm: true });
  // handed to Atlas, a second yes still has to come from the owner
  const h = await world(dir, { grants: { 'git.discard': 'yes' } });
  await assert.rejects(h.call('git.discard', { paths: ['a.txt'], confirm: true }, core), /has to be confirmed/);
  assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'x\n');
});

test('a folder that is no repository of its own is refused, also inside another one', async () => {
  const dir = repo();
  put(dir, 'sub/x.txt', 'x\n');
  const w = await world(join(dir, 'sub'));
  await assert.rejects(w.call('git.status'), /not a git repository of its own/);
});

test('paths and names cannot lead anywhere else', () => {
  const dir = join(process.cwd(), 'demo');
  assert.deepEqual(pathsIn(dir, ['a/b.txt', join(dir, 'c')]), ['a/b.txt', 'c']);
  for (const p of ['../x', 'a/../../x', '.git/config', 'a/.GIT/hooks', '', join(dir, '..', 'y')]) assert.throws(() => pathsIn(dir, [p]));
  for (const r of ['-x', '--upload-pack=x', 'a..b', 'a b', 'a:b', '']) assert.throws(() => refName(r));
  for (const r of ['main', 'feature/x', 'HEAD~2', 'v1.0', 'abc123^']) assert.equal(refName(r), r);
  assert.equal(withoutSignIn('fatal: https://ada:secret@github.com/x and ssh://git@h/x'), 'fatal: https://github.com/x and ssh://h/x');
});
