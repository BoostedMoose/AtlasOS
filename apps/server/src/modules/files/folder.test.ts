import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, parse } from 'node:path';
import { listFolder } from './folder.ts';
import { hangingCalls, timed } from './probe.ts';
import { tempDir } from '../../testing/temp.ts';

const names = (r: { entries: { name: string }[] }) => r.entries.map((e) => e.name);
const link = (to: string, at: string) => symlinkSync(to, at, 'junction');

test('folders first, then files by name, with size and date; hidden only when asked for', async () => {
  const dir = tempDir('folder-');
  for (const d of ['src', 'Docs', '.git']) mkdirSync(join(dir, d));
  for (const f of ['b10.txt', 'b9.txt', '.env', 'desktop.ini']) writeFileSync(join(dir, f), 'four');
  const r = await listFolder(dir, { ms: 5000 });
  assert.deepEqual(names(r), ['Docs', 'src', 'b9.txt', 'b10.txt']);
  assert.deepEqual([r.path, r.total, r.truncated], [dir, 4, false]);
  assert.deepEqual([r.entries[0].dir, r.entries[0].size, r.entries[2].dir, r.entries[2].size], [true, 0, false, 4]);
  assert.ok(Math.abs(r.entries[2].modified - Date.now()) < 60_000);
  assert.equal(r.entries[2].path, join(dir, 'b9.txt'));
  const all = await listFolder(dir, { ms: 5000, hidden: true });
  assert.deepEqual(all.entries.filter((e) => e.hidden).map((e) => e.name), ['.git', '.env']);
});

test('thousands of entries: quick, cut off with the folders kept', async () => {
  const dir = tempDir('folder-');
  for (let i = 0; i < 3000; i++) writeFileSync(join(dir, `a${i}`), '');
  for (let i = 0; i < 30; i++) mkdirSync(join(dir, `z${i}`));
  const t0 = Date.now();
  const r = await listFolder(dir, { ms: 5000, max: 100 });
  assert.ok(Date.now() - t0 < 2000);
  assert.deepEqual([r.entries.length, r.total, r.truncated, r.entries.filter((e) => e.dir).length], [100, 3030, true, 30]);
});

test('a link to a folder opens, one that leads back does not', async () => {
  const dir = tempDir('folder-');
  const other = tempDir('folder-');
  mkdirSync(join(dir, 'sub'));
  mkdirSync(join(other, 'deep'));
  link(other, join(dir, 'other'));
  link(dir, join(dir, 'sub', 'up'));
  link(dir, join(other, 'deep', 'back'));
  link(join(dir, 'gone'), join(dir, 'broken'));
  const at = async (...p: string[]) => Object.fromEntries((await listFolder(join(dir, ...p), { ms: 5000 })).entries.map((e) => [e.name, e.dir]));
  assert.deepEqual(await at(), { other: true, sub: true, broken: false });
  assert.deepEqual(await at('sub'), { up: false });
  assert.deepEqual(await at('other', 'deep'), { back: false }, 'two links that lead to each other');
});

test('what belongs to AtlasOS is neither listed nor opened, also not through a link', async () => {
  const dir = tempDir('folder-');
  const data = join(dir, 'data');
  mkdirSync(join(data, 'access'), { recursive: true });
  mkdirSync(join(dir, 'data2'));
  link(data, join(dir, 'way'));
  const opts = { ms: 5000, closed: [data] };
  assert.deepEqual(names(await listFolder(dir, opts)), ['data2']);
  for (const p of [data, join(data, 'access'), join(dir, 'way')]) await assert.rejects(listFolder(p, opts), /belongs to AtlasOS/);
});

test('the data folder is closed by every way that leads to it', async (t) => {
  const dir = realpathSync.native(tempDir('folder-'));
  const data = join(dir, 'data');
  mkdirSync(join(data, 'access'), { recursive: true });
  mkdirSync(join(dir, 'more', 'data'), { recursive: true });
  // the settings name it through a link
  const way = join(tempDir('folder-'), 'way');
  link(dir, way);
  const closed = [join(way, 'data')];
  for (const p of [data, join(data, 'access'), join(way, 'data', 'access')]) await assert.rejects(listFolder(p, { ms: 5000, closed }), /belongs to AtlasOS/);
  for (const p of [dir, way]) assert.deepEqual(names(await listFolder(p, { ms: 5000, closed })), ['more']);
  assert.deepEqual(names(await listFolder(join(dir, 'more'), { ms: 5000, closed })), ['data'], 'another folder of that name stays');

  const { root } = parse(dir);
  const share = `\\\\localhost\\${root[0]}$\\${dir.slice(root.length)}`;
  try { statSync(share); } catch { return t.diagnostic('no administrative share here'); }
  for (const p of [join(share, 'data'), join(share, 'data', 'access')]) await assert.rejects(listFolder(p, { ms: 5000, closed }), /belongs to AtlasOS/);
  assert.deepEqual(names(await listFolder(share, { ms: 5000, closed })), ['more']);
});

test('while something hangs no link is followed, and with two hanging calls no folder is asked at all', async () => {
  const dir = tempDir('folder-');
  mkdirSync(join(dir, 'sub'));
  link(tempDir('folder-'), join(dir, 'way'));
  const back: (() => void)[] = [];
  const hang = () => timed(new Promise<void>((r) => { back.push(r); }), 1).catch(() => {});
  await hang();
  assert.deepEqual((await listFolder(dir, { ms: 5000 })).entries.map((e) => [e.name, e.dir]), [['sub', true], ['way', false]]);
  await hang();
  await assert.rejects(listFolder(dir, { ms: 5000 }), /has not answered yet/);
  for (const b of back) b();
  await new Promise((r) => setImmediate(r));
  assert.equal(hangingCalls(), 0);
  assert.equal((await listFolder(dir, { ms: 5000 })).entries[1].dir, true);
});

test('system folders are left out at the root of a drive only', async () => {
  const dir = tempDir('folder-');
  for (const d of ['$RECYCLE.BIN', 'System Volume Information', 'Recovery', 'lost+found', 'etc', 'proc', 'sys', 'dev', 'home']) mkdirSync(join(dir, d));
  assert.deepEqual(names(await listFolder(dir, { ms: 5000, hidden: true, mounts: [dir] })), ['etc', 'home']);
  assert.equal((await listFolder(dir, { ms: 5000 })).total, 9);
});

test('a missing folder and a file are errors; without time left there are still names', async () => {
  const dir = tempDir('folder-');
  writeFileSync(join(dir, 'a.txt'), 'x');
  await assert.rejects(listFolder(join(dir, 'no'), { ms: 5000 }), { code: 'ENOENT' });
  await assert.rejects(listFolder(join(dir, 'a.txt'), { ms: 5000 }));
  const r = await listFolder(dir, { ms: 0 });
  assert.deepEqual([names(r), r.entries[0].modified], [['a.txt'], 0]);
});
