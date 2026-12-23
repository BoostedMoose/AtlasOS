// The trash of a Linux desktop, and deleting for good. The bin of Windows is not tried here: every run would leave
// something in the owner's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, chmodSync } from 'node:fs';
import { basename, join } from 'node:path';
import { deleteForGood, recycleUnix } from './recycle.ts';
import { tempDir } from '../../testing/temp.ts';

test('the trash keeps what it gets, with the place it came from, also twice the same name', async (t) => {
  const root = tempDir('atlas-trash-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const share = join(root, 'share');
  const from = join(root, 'a b.txt');
  const kept: string[] = [];
  for (const text of ['one', 'two']) { writeFileSync(from, text); kept.push(await recycleUnix(from, root, share)); assert.ok(!existsSync(from)); }
  assert.deepEqual(kept.map((k) => [basename(k), readFileSync(k, 'utf8')]), [['a b.txt', 'one'], ['a b.2.txt', 'two']]);
  const info = readFileSync(join(share, 'Trash', 'info', 'a b.2.txt.trashinfo'), 'utf8');
  assert.match(info, /^\[Trash Info\]\nPath=\S*a%20b\.txt\nDeletionDate=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\n$/);
  await assert.rejects(recycleUnix(from, root, share), { code: 'ENOENT' });
  assert.equal(readdirSync(join(share, 'Trash', 'info')).length, 2, 'no note is left for what did not go');
});

test('for good: read-only files go too, a link goes without what it points to', async (t) => {
  const root = tempDir('atlas-good-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'stays')); writeFileSync(join(root, 'stays', 'x'), 'x');
  mkdirSync(join(root, 'gone', 'objects'), { recursive: true });
  writeFileSync(join(root, 'gone', 'objects', 'p'), 'p'); chmodSync(join(root, 'gone', 'objects', 'p'), 0o444);
  symlinkSync(join(root, 'stays'), join(root, 'gone', 'link'), 'junction');
  await deleteForGood(join(root, 'gone'));
  assert.deepEqual(readdirSync(root), ['stays']);
  assert.ok(existsSync(join(root, 'stays', 'x')));
});
