import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DiffRow, FileDiff, Json } from '@atlas/protocol';
import { columns, editOf, extOf, LARGE, openAtFirst, sides, unified } from './diffrows.ts';

const r = (type: DiffRow['type'], text: string): DiffRow => ({ type, text });
const words = (cells: ReturnType<typeof unified>) => cells.map((c) => (!c ? '-' : 'row' in c ? c.row.text : `[${c.head}]`));

test('side by side: what replaced each other shares a line, the rest leaves a gap', () => {
  const hunks = [{ oldStart: 4, newStart: 4, lines: [r('context', 'a'), r('del', 'b'), r('del', 'c'), r('add', 'B'), r('context', 'd'), r('add', 'e')] }];
  const [left, right] = sides(hunks);
  assert.deepEqual(words(left), ['[Line 4]', 'a', 'b', 'c', 'd', '-']);
  assert.deepEqual(words(right), ['[]', 'a', 'B', '-', 'd', 'e']);
  // two changes that follow each other without a line between stay two
  const [l2, r2] = sides([{ oldStart: 1, newStart: 1, lines: [r('del', '1'), r('add', 'x'), r('del', '2'), r('add', 'y')] }]);
  assert.deepEqual([words(l2), words(r2)], [['1', '2'], ['x', 'y']]);
});

test('a hunk has a head unless the file is all there is', () => {
  assert.deepEqual(words(unified([{ oldStart: 0, newStart: 1, lines: [r('add', 'x')] }])), ['x']);
  assert.deepEqual(words(unified([{ oldStart: 9, newStart: 0, header: 'void f()', lines: [r('del', 'x')] }])), ['[Line 9  void f()]', 'x']);
});

test('the width counts tabs', () => {
  assert.equal(columns([{ row: r('add', '\tab') }, { row: r('add', 'x\ty') }, null, { head: 'abc' }]), 6);
});

test('long files are folded, and many files on a phone are a list', () => {
  const file = (path: string, n: number): FileDiff => ({ path, state: 'modified', added: n, deleted: 0, hunks: [{ oldStart: 1, newStart: 1, lines: Array.from({ length: n }, () => r('add', 'x')) }] });
  assert.deepEqual([...openAtFirst([file('a', 3), file('b', LARGE + 1), file('c', 5)], true)], ['a', 'c']);
  const many = Array.from({ length: 7 }, (_, i) => file(String(i), 2));
  assert.equal(openAtFirst(many, true).size, 0);
  assert.equal(openAtFirst(many, false).size, 7);
});

test('the edit steps of the different agents', () => {
  const e = editOf({ file_path: 'src\\bus\\motion.c', old_string: 'a\nold\nz\n', new_string: 'a\nnew\nmore\nz\n' })!;
  assert.deepEqual([e.path, e.added, e.deleted, e.hunks.length], ['src/bus/motion.c', 2, 1, 1]);
  assert.deepEqual(e.hunks[0].lines.map((l) => `${l.type} ${l.text}`), ['context a', 'del old', 'add new', 'add more', 'context z']);
  assert.equal(e.hunks[0].lines[0].old, undefined, 'where it stood in the file is not known');
  assert.equal(editOf({ path: 'a.py', old_text: 'x', new_text: '' })!.deleted, 1);
  assert.equal(editOf({ path: 'a.py', old_text: 'x', new_text: '' })!.added, 0);
  assert.match(editOf({ file_path: 'a', old_string: 'x', new_string: 'y', replace_all: true })!.note!, /every place/);
  const m = editOf({ file_path: 'a', edits: [{ old_string: '1', new_string: '2' }, { old_string: '3', new_string: '4' }] })!;
  assert.deepEqual([m.added, m.deleted, m.hunks.length], [2, 2, 2]);
  const w = editOf({ path: 'new.txt', content: 'one\r\ntwo\r\n' })!;
  assert.deepEqual([w.added, w.deleted, w.hunks[0].lines.map((l) => [l.new, l.text])], [2, 0, [[1, 'one'], [2, 'two']]]);
});

test('other inputs stay as they are', () => {
  const others: (Json | undefined)[] = [undefined, null, 'x', [], { command: 'ls' }, { file_path: 'a' }, { file_path: 'a', edits: [] }, { file_path: 'a', edits: [{ old_string: 'x' }] }, { files: ['a'], changes: [{ add: 1, del: 0 }] }];
  for (const input of others) assert.equal(editOf(input), undefined);
});

test('the kind of a file', () => { assert.deepEqual([extOf('a/b.test.ts'), extOf('x/Makefile'), extOf('.gitignore')], ['ts', 'makefile', 'gitignore']); });
