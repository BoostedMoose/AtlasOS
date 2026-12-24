// What a run changed, told apart from the owner's own work and that of other runs, and taking it back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import type { RunChanges, RunReverted } from '@atlas/protocol';
import { prepareWorktree } from '../harness/mandates.ts';
import { tempDir } from '../../testing/temp.ts';
import { put, repo, save, sh, world } from './fixtures.ts';
import type { World } from './fixtures.ts';
import { madeByRun, madeIn, stepsOf } from './runs.ts';

const paths = (c: { files: { path: string }[] }) => c.files.map((f) => f.path);
const changes = (w: World, session: string) => w.call<RunChanges>('git.run.changes', { session });
const edit = (w: World, dir: string, session: string, path: string, text: string) => { put(dir, path, text); w.step(session, { name: 'Edit', input: { file_path: join(dir, path) }, files: [join(dir, path)] }); };
const commit = (w: World, dir: string, session: string, message: string) => { sh(dir, 'add', '-A'); const output = sh(dir, 'commit', '-m', message); w.step(session, { name: 'Bash', input: { command: `git add -A && git commit -m "${message}"` }, output }); };
const end = (w: World, session: string) => { const s = w.store.sessions.get(session)!; w.store.saveSession({ ...s, state: 'finished' }); };

test('its commits and files are told apart from what was there before and what others did', async () => {
  const dir = repo();
  for (const f of ['own.txt', 'before.txt', 'both.txt', 'later.txt']) put(dir, f, `${f}\n`);
  save(dir, 'Files');
  put(dir, 'before.txt', 'my own open work\n');
  put(dir, 'both.txt', 'begun by me\n');
  const w = await world(dir);
  w.start('r');
  await changes(w, 'r'); // waits until the start is written down

  edit(w, dir, 'r', 'done.ts', 'const a = 1;\n');
  sh(dir, 'add', 'done.ts');
  w.step('r', { name: 'Bash', input: { command: 'git commit -m "Add done"' }, output: sh(dir, 'commit', '-m', 'Add done') });
  put(dir, 'later.txt', 'by the owner\n');
  sh(dir, 'commit', '-q', '-m', 'By the owner', 'later.txt');
  edit(w, dir, 'r', 'own.txt', 'changed by the run\n');
  edit(w, dir, 'r', 'both.txt', 'begun by me\nand the run\n');
  edit(w, dir, 'r', 'new.txt', 'new\n');
  put(dir, 'generated.txt', 'by a command\n');

  const c = await changes(w, 'r');
  assert.deepEqual([c.place, c.base?.how, c.commits.map((x) => x.subject)], ['folder', 'recorded', ['Add done']]);
  assert.deepEqual(paths(c.committed), ['done.ts']);
  assert.deepEqual(paths(c.uncommitted), ['both.txt', 'new.txt', 'own.txt']);
  assert.match(c.uncommitted.files[0].doubt!, /before this run began/);
  assert.deepEqual([c.others.commits.map((x) => x.subject), c.others.files], [['By the owner'], ['generated.txt']]);
  assert.deepEqual([c.revert.commits, c.revert.files], [false, []]);
  assert.match(c.revert.why!, /still working/);
  assert.ok(c.notes.some((n) => /command of this run may have changed/.test(n)));
  await assert.rejects(w.call('git.run.revert', { session: 'r', confirm: true }), /still working/);
  end(w, 'r');
  assert.deepEqual((await changes(w, 'r')).revert.files, ['new.txt', 'own.txt']);
});

test('taking a run back undoes its commits with new ones and leaves the rest alone', async () => {
  const dir = repo();
  put(dir, 'x.txt', 'x\n');
  save(dir, 'x');
  put(dir, 'open.txt', 'my open work\n');
  const w = await world(dir);
  w.start('r');
  await changes(w, 'r');
  edit(w, dir, 'r', 'a.txt', 'one\nTWO\nthree\n');
  sh(dir, 'add', 'a.txt');
  w.step('r', { name: 'Bash', input: { command: 'git commit -m "Shout"' }, output: sh(dir, 'commit', '-m', 'Shout') });
  edit(w, dir, 'r', 'x.txt', 'run\n');
  end(w, 'r');
  const head = sh(dir, 'rev-parse', 'HEAD');
  await assert.rejects(w.call('git.run.revert', { session: 'r' }), /has to be confirmed/);
  assert.equal(readFileSync(join(dir, 'x.txt'), 'utf8'), 'run\n');
  const r = await w.call<RunReverted>('git.run.revert', { session: 'r', confirm: true });
  assert.deepEqual([r.reverted.map((c) => c.subject), r.discarded, r.kept, r.problem], [['Shout'], ['x.txt'], [], undefined]);
  assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'one\ntwo\nthree\n');
  assert.equal(readFileSync(join(dir, 'open.txt'), 'utf8'), 'my open work\n');
  assert.equal(sh(dir, 'rev-parse', 'HEAD^'), head);
});

test('a commit that later work stands on is not taken back, and the branch stays as it was', async () => {
  const dir = repo(), w = await world(dir);
  w.start('r');
  await changes(w, 'r');
  edit(w, dir, 'r', 'a.txt', 'one\nrun\nthree\n');
  commit(w, dir, 'r', 'By the run');
  end(w, 'r');
  put(dir, 'a.txt', 'one\nowner\nthree\n');
  const head = save(dir, 'By the owner');
  const r = await w.call<RunReverted>('git.run.revert', { session: 'r', confirm: true });
  assert.match(r.problem!, /later changes to a\.txt stand in the way.*as it was/);
  assert.deepEqual([r.reverted, sh(dir, 'rev-parse', 'HEAD'), sh(dir, 'status', '--porcelain')], [[], head, '']);
  // an open change in the same file stops it before anything is touched
  put(dir, 'a.txt', 'open\n');
  utimesSync(join(dir, 'a.txt'), new Date(), new Date(Date.now() + 60_000));
  assert.match((await changes(w, 'r')).uncommitted.files[0].doubt!, /after this run was over/);
  await assert.rejects(w.call('git.run.revert', { session: 'r', confirm: true }), /Nothing was changed.*a\.txt/);
});

test('two runs in one folder, a commit without its id in the output, and a run nobody recorded', async () => {
  const dir = repo(), w = await world(dir);
  w.start('one');
  w.start('two');
  await changes(w, 'one'); await changes(w, 'two');
  edit(w, dir, 'one', 'a.txt', 'from one\n');
  edit(w, dir, 'two', 'a.txt', 'from two\n');
  edit(w, dir, 'two', 'b.txt', 'b\n');
  const one = await changes(w, 'one');
  assert.match(one.uncommitted.files[0].doubt!, /Agent two edited this file too/);
  assert.deepEqual(one.others.files, ['b.txt']);
  sh(dir, 'add', '-A');
  w.step('two', { name: 'Bash', input: { command: 'git commit -q -m "Quiet work"' }, output: '' });
  sh(dir, 'commit', '-q', '-m', 'Quiet work');
  assert.deepEqual((await changes(w, 'two')).commits.map((c) => c.subject), ['Quiet work']);
  assert.deepEqual((await changes(w, 'one')).commits, []);
  // seen only from outside: no start event
  w.store.saveSession({ id: 'old', provider: 'claude', project: 'project:demo', cwd: dir, title: 'Old', state: 'finished', controllable: false, startedAt: Date.now() - 3600_000, updatedAt: Date.now() });
  const old = await changes(w, 'old');
  assert.deepEqual([old.base, old.commits], [null, []]);
  assert.ok(old.notes.some((n) => /not recorded/.test(n)));
});

test('a run with a mandate: everything in its worktree is its work, also after the worktree is gone', async () => {
  const dir = repo();
  const tree = join(tempDir('trees-'), 'demo-m1');
  const m = { id: 'm1', session: 'r', state: 'active', worktree: tree, branch: 'atlas/x', parked: [], project: 'project:demo' };
  const w = await world(dir, { actions: { 'mandate.list': () => [m] } });
  w.start('r');
  prepareWorktree({ projectPath: dir, worktreePath: tree, branch: 'atlas/x' });
  w.store.emit('mandate.granted', { data: { mandate: 'm1', session: 'r', branch: 'atlas/x', worktree: tree } });
  await changes(w, 'r');
  put(tree, 'a.txt', 'in the copy\n');
  save(tree, 'Work in the copy');
  put(tree, 'open.txt', 'open\n');
  put(dir, 'elsewhere.txt', 'by the owner\n');
  save(dir, 'Owner goes on');
  const c = await changes(w, 'r');
  assert.deepEqual([c.place, c.base?.how, c.commits.map((x) => x.subject), paths(c.committed), paths(c.uncommitted)], ['worktree', 'recorded', ['Work in the copy'], ['a.txt'], ['open.txt']]);
  assert.match(c.revert.why!, /still running/);
  const { worktrees } = await w.call('git.worktrees');
  assert.deepEqual(worktrees.map((t: any) => [t.branch, !!t.main, t.mandate?.id]), [['main', true, undefined], ['atlas/x', false, 'm1']]);
  // Atlas may look into it as well, the place decides
  assert.equal((await w.call('git.run.changes', { session: 'r' }, { kind: 'core' })).commits.length, 1);

  end(w, 'r');
  m.state = 'done';
  sh(tree, 'add', '-A');
  sh(tree, 'commit', '-q', '-m', 'Rest');
  sh(dir, 'worktree', 'remove', tree);
  assert.ok(!existsSync(tree));
  const gone = await changes(w, 'r');
  assert.deepEqual([gone.place, gone.commits.length, paths(gone.committed), gone.revert.commits], ['branch', 2, ['a.txt', 'open.txt'], false]);
  await w.call('git.merge', { branch: 'atlas/x' });
  const merged = await changes(w, 'r');
  assert.deepEqual([merged.commits.length, merged.revert.commits], [2, true]);
  const r = await w.call<RunReverted>('git.run.revert', { session: 'r', confirm: true });
  assert.equal(r.reverted.length, 2);
  assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'one\ntwo\nthree\n');
});

test('what the steps of a run say', () => {
  const at = Date.now();
  const step = (tool: object, more = {}) => ({ id: 'x', session: 's', turn: 1, ts: at, type: 'tool', tool: { status: 'ok', ...tool }, ...more }) as any;
  const dir = join(tempDir('steps-'), 'p');
  const s = stepsOf([
    step({ name: 'Edit', files: [join(dir, 'a.ts')] }), step({ name: 'write_file', files: [join(dir, 'b', 'c.ts')] }), step({ name: 'apply_patch', files: [join(dir, '..', 'other.ts')] }),
    step({ name: 'Read', files: [join(dir, 'read.ts')] }), step({ name: 'Edit', status: 'denied', files: [join(dir, 'no.ts')] }), step({ name: 'Bash', input: { command: 'git -C x commit -m y' }, output: '[main 1a2b3c4] y' }), step({ name: 'Bash', input: { command: 'npm test' } }),
  ], [dir], dir);
  assert.deepEqual([[...s.edited], s.outside, s.commits.length, s.commands], [['a.ts', 'b/c.ts'], [join(dir, '..', 'other.ts')], 1, 2]);
  assert.deepEqual(madeIn('x\n[main 1a2b3c4] A [b]\n[main (root-commit) abcdef0] B\n[detached HEAD 1234567] C\n[1/2] no'), ['1a2b3c4', 'abcdef0', '1234567']);
  const c = { hash: 'f'.repeat(40), subject: 'Do it', at: at + 1000 };
  assert.ok(madeByRun(c, [{ at, command: 'git commit -qm "Do it"', output: '' }]));
  assert.ok(!madeByRun({ ...c, at: at - 60_000 }, [{ at, command: 'git commit -qm "Do it"', output: '' }]));
});
