// What goes out: which commits, whose names, what they hold, and that exactly this is sent and nothing by force.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tempDir } from '../../testing/temp.ts';
import { put, remote, repo, save, sh, world } from './fixtures.ts';
import { Finder, isNoreply, isPublic } from './identity.ts';

test('a push shows first, sends exactly what was shown, and nothing is written to the settings unasked', async () => {
  const dir = repo(), bare = remote(dir), w = await world(dir);
  sh(dir, 'switch', '-q', '-c', 'feature');
  put(dir, 'f.txt', 'one\ntwo\n');
  save(dir, 'Add f');
  put(dir, 'a.txt', 'one\n');
  const head = save(dir, 'Shorten a');
  const look = await w.call('git.push');
  assert.equal(look.pushed, false);
  const o = look.outgoing;
  assert.deepEqual([o.branch, o.head, o.remote, o.target, o.newBranch, o.fresh, o.total, o.hasUpstream, o.blocked], ['feature', head, 'origin', 'feature', true, true, 2, false, undefined]);
  assert.deepEqual(o.commits.map((c: any) => [c.subject, c.author.name, c.author.public, c.committer.public]), [['Shorten a', 'Ada', true, true], ['Add f', 'Ada', true, true]]);
  assert.deepEqual(o.files, [{ path: 'a.txt', added: 0, deleted: 2, state: 'modified' }, { path: 'f.txt', added: 2, deleted: 0, state: 'added' }]);
  assert.deepEqual(o.warnings, []);
  assert.equal(sh(bare, 'branch', '--format=%(refname:short)'), 'main');

  // an agent commits between looking and pushing
  put(dir, 'late.txt', 'x\n');
  const late = save(dir, 'Late');
  const moved = await w.call('git.push', { seen: head });
  assert.equal(moved.pushed, false);
  assert.match(moved.note, /has changed since you looked/);
  const sent = await w.call('git.push', { seen: late });
  assert.deepEqual([sent.pushed, sent.commits], [true, 3]);
  assert.equal(sh(bare, 'rev-parse', 'feature'), late);
  assert.throws(() => sh(dir, 'rev-parse', '--abbrev-ref', 'feature@{upstream}'));
  await assert.rejects(w.call('git.push', { seen: late }), /has everything already/);
  put(dir, 'late.txt', 'y\n');
  const next = save(dir, 'Later');
  await w.call('git.push', { seen: next, setUpstream: true });
  assert.equal(sh(dir, 'rev-parse', '--abbrev-ref', 'feature@{upstream}'), 'origin/feature');
});

test('private addresses, keys in between and private paths need a second yes', async () => {
  const dir = repo();
  remote(dir);
  const w = await world(dir);
  sh(dir, 'config', 'user.email', 'ada@home.example');
  put(dir, 'k.txt', `-----BEGIN RSA PRIVATE KEY-----\nabc\n`);
  save(dir, 'With key');
  put(dir, 'k.txt', 'gone\n');
  sh(dir, 'config', 'user.email', '1234+ada@users.noreply.github.com');
  const head = save(dir, 'Key removed again');
  const { outgoing: o } = await w.call('git.push');
  assert.deepEqual(o.commits.map((c: any) => c.author.public), [true, false]);
  assert.equal(o.commits[1].author.email, 'ada@home.example');
  assert.equal(o.warnings.length, 2);
  assert.match(o.warnings[0], /One commit names an address/);
  assert.match(o.warnings[1], /a private key: k\.txt \([0-9a-f]+\)/);
  const no = await w.call('git.push', { seen: head });
  assert.equal(no.pushed, false);
  // Atlas is not told the address
  const h = await world(dir, { grants: { 'git.push': 'yes' } });
  const seen = await h.call('git.push', { seen: head, confirm: true }, { kind: 'core' });
  assert.equal(seen.pushed, false);
  assert.doesNotMatch(JSON.stringify(seen), /home\.example/);
  assert.equal((await w.call('git.push', { seen: head, confirm: true })).pushed, true);
});

test('what the remote got meanwhile is seen without asking for a fetch, and never overwritten', async () => {
  const dir = repo(), bare = remote(dir), w = await world(dir);
  const other = join(tempDir('clone-'), 'c');
  sh(dir, 'clone', '-q', bare, other);
  sh(other, 'config', 'user.name', 'Bo');
  sh(other, 'config', 'user.email', 'bo@users.noreply.github.com');
  put(other, 'o.txt', 'o\n');
  const theirs = save(other, 'Theirs');
  sh(other, 'push', '-q');
  put(dir, 'm.txt', 'm\n');
  const head = save(dir, 'Mine');
  const { outgoing: o } = await w.call('git.push');
  assert.match(o.blocked, /has commits on origin that are not here/);
  assert.deepEqual(o.commits.map((c: any) => c.subject), ['Mine']);
  await assert.rejects(w.call('git.push', { seen: head, confirm: true }), /Nothing was sent/);
  assert.equal(sh(bare, 'rev-parse', 'main'), theirs);
});

test('a remote that does not answer blocks the push and says so; sign-in data in its address is not shown', async () => {
  const dir = repo(), w = await world(dir);
  await assert.rejects(w.call('git.push'), /no remote/);
  sh(dir, 'remote', 'add', 'origin', join(tempDir('none-'), 'nothing'));
  const { outgoing: o } = await w.call('git.push');
  assert.deepEqual([o.fresh, o.total], [false, 1]);
  assert.match(o.blocked, /does not answer/);
  sh(dir, 'remote', 'set-url', 'origin', 'https://ada:hunter2secret@127.0.0.1:1/x.git');
  const s = JSON.stringify(await w.call('git.push'));
  assert.doesNotMatch(s, /hunter2/);
});

test('a hook of the project that refuses is quoted', async () => {
  const dir = repo(), w = await world(dir);
  remote(dir);
  put(dir, '.git/hooks/pre-push', '#!/bin/sh\necho "tests fail" >&2\nexit 1\n');
  const { chmodSync } = await import('node:fs');
  chmodSync(join(dir, '.git/hooks/pre-push'), 0o755);
  put(dir, 'a.txt', 'x\n');
  const head = save(dir, 'x');
  await assert.rejects(w.call('git.push', { seen: head }), /Nothing was sent: .*tests fail/s);
});

test('which addresses are public, and what is found in lines', () => {
  assert.ok(isNoreply('1+a@users.noreply.github.com') && isNoreply('noreply@github.com') && !isNoreply('a@github.com') && !isNoreply('a@noreply-not.example'));
  const shown = new Set(['ada@work.example']);
  assert.ok(isPublic('Ada@work.example', { github: false, shown }));
  assert.ok(!isPublic('ada@work.example', { github: true, shown }));
  const f = new Finder(['ada@home.example'], 'C:\\Users\\ada');
  f.look('const p = "C:\\\\Users\\\\ada\\\\x"', 'one');
  f.look('/c/Users/ada/x', 'two');
  f.look('C:/Users/adalbert', 'three');
  f.look('mail ada@home.example', 'four');
  f.look('https://user:${TOKEN}@host.example and https://u:hunter2secret@host.example', 'five');
  assert.deepEqual(f.warnings(), ['It holds sign-in data in an address: five.', 'It holds a path in your home folder: one, two.', 'It holds your private e-mail address: four.'].sort((a, b) => f.warnings().indexOf(a) - f.warnings().indexOf(b)));
  assert.equal(new Finder([], '/root').warnings().length, 0);
});
