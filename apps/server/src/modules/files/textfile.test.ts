import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { applyEdits } from '@atlas/protocol';
import { part, readText, withLineEnds, writeText } from './textfile.ts';
import { tempDir } from '../../testing/temp.ts';

test('line ends stay as they were, also mixed ones', () => {
  assert.equal(withLineEnds('a\r\nb\r\n', 'a\nx\nb\n'), 'a\r\nx\r\nb\r\n');
  assert.equal(withLineEnds('a\nb', 'a\nb\nc'), 'a\nb\nc');
  assert.equal(withLineEnds('a\r\nb\nc\r\nd\r\n', 'a\nb\nC\nd\n'), 'a\r\nb\nC\r\nd\r\n');
  assert.equal(withLineEnds('\uFEFFa\r\n', 'b\n'), '\uFEFFb\r\n');
  assert.equal(withLineEnds('', 'a\n'), 'a\n');
  assert.equal(withLineEnds('a\r\n', ''), '');
  for (const t of ['', 'a', 'a\n', 'a\r\nb', 'a\r\n\r\nb\n\n', '\n\n']) assert.equal(withLineEnds(t, t.replace(/\r\n/g, '\n')), t);
});

test('a save needs the version that was read', async () => {
  const dir = tempDir('atlas-text-');
  try {
    const f = join(dir, 'a.txt');
    await writeFile(f, 'eins\r\nzwei ü\r\n');
    const r = await readText(f);
    assert.ok('text' in r);
    assert.equal(r.text, 'eins\nzwei ü\n');
    const one = await writeText(f, 'eins\ndrei\n', r.version);
    assert.equal(one.saved, true);
    assert.equal(await readFile(f, 'utf8'), 'eins\r\ndrei\r\n');
    const two = await writeText(f, 'mine\n', r.version);
    assert.deepEqual(two, { saved: false, version: one.version });
    assert.equal(await readFile(f, 'utf8'), 'eins\r\ndrei\r\n');
    await writeFile(f, Buffer.from([0x67, 0x72, 0xfc, 0x6e])); // "grün" in Latin-1
    const old = await readText(f);
    assert.ok('text' in old && old.fixed);
    await writeFile(f, Buffer.from([1, 0, 2, 0]));
    assert.ok('reason' in await readText(f));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('a model reads whole lines in parts', () => {
  const text = 'aaa\nbbb\nccc\nddd';
  assert.deepEqual(part(text, 1, 8), { text: 'aaa\nbbb', from: 1, to: 2, lines: 4, more: true });
  assert.deepEqual(part(text, 3, 100), { text: 'ccc\nddd', from: 3, to: 4, lines: 4, more: false });
  assert.equal(part('x'.repeat(50), 1, 10).text.length, 10);
});

test('proposed edits fit exactly once', () => {
  assert.deepEqual(applyEdits('a\nb\n', [{ old: 'b', new: 'c' }]), { text: 'a\nc\n' });
  assert.deepEqual(applyEdits('a\nb', [{ old: '', new: 'c' }]), { text: 'a\nb\nc' });
  assert.deepEqual(applyEdits('$1', [{ old: '$1', new: '$&' }]), { text: '$&' });
  assert.match((applyEdits('a a', [{ old: 'a', new: 'b' }]) as { problem: string }).problem, /more than once/);
  assert.match((applyEdits('a', [{ old: 'z', new: 'b' }]) as { problem: string }).problem, /not in the file/);
  assert.match((applyEdits('a', [{ old: 'a', new: 'a' }]) as { problem: string }).problem, /change nothing/);
});
