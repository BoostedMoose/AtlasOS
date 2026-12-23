import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Git } from './git.ts';
import { tempDir } from '../../testing/temp.ts';

const git = new Git(() => 'git');
const who = ['-c', 'user.name=Test', '-c', 'user.email=test@localhost'];

function repo() {
  const dir = tempDir('atlas-merge-');
  git.run(dir, ['init', '-q', '-b', 'main']);
  git.run(dir, ['config', 'core.autocrlf', 'false']);
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  git.run(dir, ['add', '-A']);
  git.run(dir, [...who, 'commit', '-q', '-m', 'first']);
  return dir;
}
function commitOn(dir: string, branch: string, file: string, text: string) {
  git.run(dir, ['checkout', '-q', branch]);
  writeFileSync(join(dir, file), text);
  git.run(dir, ['add', '-A']);
  git.run(dir, [...who, 'commit', '-q', '-m', `${file} on ${branch}`]);
}

test('a branch ahead of the current one is fast-forwarded', () => {
  const dir = repo();
  try {
    git.run(dir, ['branch', 'proposal/p-1']);
    commitOn(dir, 'proposal/p-1', 'b.txt', 'new\n');
    git.run(dir, ['checkout', '-q', 'main']);
    const before = git.head(dir)!;
    const changes = git.changes(dir, before, 'proposal/p-1');
    assert.deepEqual(changes, [{ file: 'b.txt', status: 'A', added: 1, deleted: 0 }]);
    const r = git.merge(dir, 'proposal/p-1', 'Accept');
    assert.equal(r.ok, true);
    assert.equal(r.ok && r.how, 'fast-forward');
    assert.equal(readFileSync(join(dir, 'b.txt'), 'utf8'), 'new\n');
    const again = git.merge(dir, 'proposal/p-1', 'Accept');
    assert.equal(again.ok && again.how, 'already merged');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('diverged branches get a merge commit when they do not conflict', () => {
  const dir = repo();
  try {
    git.run(dir, ['branch', 'proposal/p-2']);
    commitOn(dir, 'proposal/p-2', 'b.txt', 'from the proposal\n');
    commitOn(dir, 'main', 'c.txt', 'from the owner\n');
    const r = git.merge(dir, 'proposal/p-2', 'Accept proposal p-2');
    assert.equal(r.ok && r.how, 'merge commit');
    assert.match(git.out(dir, ['log', '-1', '--format=%s'])!, /Accept proposal p-2/);
    assert.equal(git.out(dir, ['rev-list', '--parents', '-n', '1', 'HEAD'])!.split(' ').length, 3);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a conflicting branch is not merged and the checkout stays as it was', () => {
  const dir = repo();
  try {
    git.run(dir, ['branch', 'proposal/p-3']);
    commitOn(dir, 'proposal/p-3', 'a.txt', 'proposal\n');
    commitOn(dir, 'main', 'a.txt', 'owner\n');
    const before = git.head(dir);
    const r = git.merge(dir, 'proposal/p-3', 'Accept');
    assert.equal(r.ok, false);
    assert.match(!r.ok ? r.reason : '', /does not merge cleanly into main: both sides changed a\.txt\. Nothing was changed\./);
    assert.equal(git.head(dir), before);
    assert.equal(git.out(dir, ['status', '--porcelain']), '');
    assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'owner\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('uncommitted changes the merge would overwrite stop it, untouched', () => {
  const dir = repo();
  try {
    git.run(dir, ['branch', 'proposal/p-4']);
    commitOn(dir, 'proposal/p-4', 'a.txt', 'proposal\n');
    git.run(dir, ['checkout', '-q', 'main']);
    writeFileSync(join(dir, 'a.txt'), 'owner is still typing\n');
    const before = git.head(dir);
    const r = git.merge(dir, 'proposal/p-4', 'Accept');
    assert.equal(r.ok, false);
    assert.match(!r.ok ? r.reason : '', /would overwrite uncommitted changes in your checkout.*Nothing was changed/);
    assert.equal(git.head(dir), before);
    assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'owner is still typing\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a detached checkout is refused', () => {
  const dir = repo();
  try {
    git.run(dir, ['branch', 'proposal/p-5']);
    git.run(dir, ['checkout', '-q', '--detach']);
    const r = git.merge(dir, 'proposal/p-5', 'Accept');
    assert.match(!r.ok ? r.reason : '', /not on a branch/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
