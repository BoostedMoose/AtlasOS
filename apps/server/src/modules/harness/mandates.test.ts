import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Session } from '@atlas/protocol';
import { Db } from '../../kernel/db.ts';
import { Store } from '../../kernel/store.ts';
import { git } from './git.ts';
import { Mandates, MandateRefused, prepareWorktree } from './mandates.ts';
import { tempDir } from '../../testing/temp.ts';

const base = tempDir('atlas-mandate-');
const remote = join(base, 'remote.git');
const repo = join(base, 'proj');
const plain = join(base, 'plain');
mkdirSync(repo);
mkdirSync(plain);
const ok = (cwd: string, ...args: string[]) => { const r = git(cwd, args); assert.ok(r.ok, `git ${args.join(' ')}: ${r.err}`); return r.out; };
ok(base, 'init', '--bare', '-q', remote);
ok(repo, 'init', '-q', '-b', 'main');
ok(repo, 'config', 'user.email', 't@example.com');
ok(repo, 'config', 'user.name', 'T');
writeFileSync(join(repo, 'a.txt'), 'one\n');
ok(repo, 'add', '-A');
ok(repo, 'commit', '-q', '-m', 'first');
ok(repo, 'remote', 'add', 'origin', remote.replace(/\\/g, '/'));
ok(repo, 'push', '-q', 'origin', 'main');

test('a project that is not a repository is refused in plain words', () => {
  assert.throws(() => prepareWorktree({ projectPath: plain, worktreePath: join(base, 'wt-x'), branch: 'atlas/x' }), (e: Error) => e instanceof MandateRefused && /not a git repository/.test(e.message));
});

test('worktree on its own branch; push blocked there, the owner’s checkout untouched', () => {
  const wt = prepareWorktree({ projectPath: repo, worktreePath: join(base, 'wt-1'), branch: 'atlas/test-1' });
  assert.ok(existsSync(join(wt.worktree, 'a.txt')));
  assert.equal(git(wt.worktree, ['branch', '--show-current']).out, 'atlas/test-1');
  writeFileSync(join(wt.worktree, 'b.txt'), 'two\n');
  ok(wt.worktree, 'add', '-A');
  ok(wt.worktree, 'commit', '-q', '-m', 'second');
  const push = git(wt.worktree, ['push', 'origin', 'atlas/test-1']);
  assert.equal(push.ok, false);
  assert.match(push.err, /AtlasOS|push-blocked-by-atlasos/);
  const noVerify = git(wt.worktree, ['push', '--no-verify', 'origin', 'atlas/test-1']);
  assert.equal(noVerify.ok, false, 'push URLs are rewritten too, so --no-verify does not help');
  assert.equal(git(remote, ['show-ref', '--verify', '-q', 'refs/heads/atlas/test-1']).ok, false, 'nothing reached the remote');
  // the main checkout keeps its behaviour
  assert.equal(git(repo, ['config', '--get', 'core.hooksPath']).out, '');
  writeFileSync(join(repo, 'c.txt'), 'three\n');
  ok(repo, 'add', '-A');
  ok(repo, 'commit', '-q', '-m', 'owner');
  assert.ok(git(repo, ['push', '-q', 'origin', 'main']).ok, 'the owner can still push from the main checkout');
  // a branch checked out elsewhere is refused
  assert.throws(() => prepareWorktree({ projectPath: repo, worktreePath: join(base, 'wt-2'), branch: 'main' }), /checked out/);
});

test('the project’s own hooks still run in the worktree', () => {
  const r = tempDir('atlas-hooks-');
  ok(r, 'init', '-q', '-b', 'main');
  ok(r, 'config', 'user.email', 't@example.com');
  ok(r, 'config', 'user.name', 'T');
  writeFileSync(join(r, 'x'), '1');
  ok(r, 'add', '-A');
  ok(r, 'commit', '-q', '-m', 'x');
  writeFileSync(join(r, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho hooked > "$(git rev-parse --show-toplevel)/hook-ran"\n');
  const wt = prepareWorktree({ projectPath: r, worktreePath: join(r + '-wt'), branch: 'atlas/h' });
  writeFileSync(join(wt.worktree, 'y'), '2');
  ok(wt.worktree, 'add', 'y');
  ok(wt.worktree, 'commit', '-q', '-m', 'y');
  assert.ok(existsSync(join(wt.worktree, 'hook-ran')), 'pre-commit was forwarded');
});

function harness(now: { t: number }) {
  const db = new Db(join(tempDir('atlas-db-'), 'a.db'));
  const store = new Store(db);
  const interrupted: string[] = [];
  const reviews: string[] = [];
  const mandates = new Mandates({
    store, db, log: { info() {}, warn() {}, error() {} },
    worktreeRoot: join(base, 'worktrees'), maxMinutes: () => 60,
    project: (ref, s) => (ref && ref !== repo ? undefined : { path: repo, thing: undefined, name: 'proj' }) ?? (s ? { path: repo, name: 'proj' } : undefined),
    publishReview: async (_m, md) => { reviews.push(md); return 'review.json'; },
    interrupt: async (s) => { interrupted.push(s); },
    now: () => now.t,
  });
  const session = (id: string, over: Partial<Session> = {}): Session => {
    const s: Session = { id, provider: 'claude', cwd: repo, title: `task ${id}`, state: 'starting', controllable: true, startedAt: now.t, updatedAt: now.t, ...over };
    store.saveSession(s);
    return s;
  };
  return { store, mandates, interrupted, reviews, session };
}

test('grant: refusals are plain; the session moves into the worktree', () => {
  const now = { t: Date.now() };
  const h = harness(now);
  assert.throws(() => h.mandates.grant({ scope: { project: repo }, minutes: 10, budget: { kind: 'turns', amount: 5 } }), /dispatch/);
  const running = h.session('s-run', { state: 'running' });
  assert.throws(() => h.mandates.grant({ session: running.id, scope: { project: repo }, minutes: 10, budget: { kind: 'turns', amount: 5 } }), /when a task starts/);
  const s = h.session('s-a');
  assert.throws(() => h.mandates.grant({ session: s.id, scope: { project: repo }, minutes: 999, budget: { kind: 'turns', amount: 5 } }), /at most 60/);
  assert.throws(() => h.mandates.grant({ session: s.id, scope: { project: repo }, minutes: 10, budget: { kind: 'local-only' } }), /local model/);
  assert.throws(() => h.mandates.grant({ session: s.id, scope: { project: repo }, minutes: 10, budget: { kind: 'tokens' } }), /amount/);
  const m = h.mandates.grant({ session: s.id, scope: { project: repo }, minutes: 10, budget: { kind: 'turns', amount: 5 } });
  assert.equal(h.store.sessions.get(s.id)!.cwd, m.cwd);
  assert.equal(h.store.sessions.get(s.id)!.mandate, m.id);
  assert.equal(h.mandates.of(s.id)?.id, m.id);
  assert.match(m.branch, /^atlas\/mandate-/);
});

test('expiry: time, budget and session end each end the mandate with a review', async () => {
  const now = { t: Date.now() };
  const h = harness(now);
  // time
  const s1 = h.session('s-time');
  const m1 = h.mandates.grant({ session: s1.id, scope: { project: repo }, minutes: 1, budget: { kind: 'turns', amount: 100 } });
  h.store.saveSession({ ...h.store.sessions.get(s1.id)!, state: 'running' });
  h.mandates.park(s1.id, 'May I push to origin?');
  h.mandates.park(s1.id, 'May I push to origin?');
  await h.mandates.tick();
  assert.equal(h.mandates.get(m1.id)!.state, 'active');
  now.t += 61_000;
  await h.mandates.tick();
  assert.equal(h.mandates.get(m1.id)!.state, 'expired');
  assert.match(h.mandates.get(m1.id)!.endReason!, /time/);
  assert.deepEqual(h.interrupted, [s1.id]);
  assert.equal(h.mandates.get(m1.id)!.parked.length, 1, 'the same question is parked once');
  // budget
  const s2 = h.session('s-budget');
  const m2 = h.mandates.grant({ session: s2.id, scope: { project: repo }, minutes: 30, budget: { kind: 'tokens', amount: 1000 } });
  h.store.saveSession({ ...h.store.sessions.get(s2.id)!, state: 'running', usage: { inputTokens: 900, outputTokens: 200 } });
  await h.mandates.tick();
  assert.equal(h.mandates.get(m2.id)!.state, 'expired');
  assert.match(h.mandates.get(m2.id)!.endReason!, /budget/);
  // session end, with uncommitted work committed for the review
  const s3 = h.session('s-done');
  const m3 = h.mandates.grant({ session: s3.id, scope: { project: repo }, minutes: 30, budget: { kind: 'turns', amount: 50 } });
  writeFileSync(join(m3.worktree!, 'new.txt'), 'work\n');
  h.store.saveSession({ ...h.store.sessions.get(s3.id)!, state: 'finished' });
  await h.mandates.sessionEnded(s3.id);
  const done = h.mandates.get(m3.id)!;
  assert.equal(done.state, 'done');
  const review = h.reviews.at(-1)!;
  assert.match(review, /new\.txt/);
  assert.match(review, /Uncommitted changes were committed/);
  assert.match(review, /Diff by area/);
  assert.equal(git(m3.worktree!, ['status', '--porcelain']).out, '');
  // revoke
  const s4 = h.session('s-rev');
  const m4 = h.mandates.grant({ session: s4.id, scope: { project: repo }, minutes: 30, budget: { kind: 'turns', amount: 50 } });
  await h.mandates.revoke(m4.id);
  assert.equal(h.mandates.get(m4.id)!.state, 'revoked');
  await assert.rejects(() => h.mandates.revoke(m4.id), /already ended/);
  const items = [...h.store.attention.values()].filter((a) => a.kind === 'review');
  assert.deepEqual(items.map((a) => [a.level, a.data?.quiet === true]), [[1, false], [2, false], [2, false], [2, true]], 'a parked question is urgent; an end the owner asked for is not announced');
  // whoever granted it presents the result
  const s5 = h.session('s-quiet');
  const m5 = h.mandates.grant({ session: s5.id, scope: { project: repo }, minutes: 30, budget: { kind: 'turns', amount: 50 }, quiet: true });
  await h.mandates.end(m5, 'done', 'the session ended');
  assert.equal(h.store.attention.size, items.length);
  assert.ok(readFileSync(join(repo, 'a.txt'), 'utf8'), 'main checkout intact');
});
