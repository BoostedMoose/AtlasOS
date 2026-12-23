import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineDiff } from './diff.ts';

test('no change, no diff', () => {
  assert.equal(lineDiff('a\nb\n', 'a\nb\n'), '');
});

test('a dropped call in a rewritten line shows as - and +', () => {
  const before = ['function f(rows) {', '  const x = 1;', '  return rows.reverse().map((r) => r.id);', '}', ''].join('\n');
  const after = ['function f(rows) {', '  const x = 1;', '  return rows.flatMap((r) => [r.id]);', '}', ''].join('\n');
  assert.equal(lineDiff(before, after, 1), [
    '@@ near line 2 @@',
    '   const x = 1;',
    '-  return rows.reverse().map((r) => r.id);',
    '+  return rows.flatMap((r) => [r.id]);',
    ' }',
  ].join('\n'));
});

test('separate changes make separate hunks; insertions keep alignment', () => {
  const a = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
  const b = [...a];
  b.splice(2, 0, 'new A');
  b[15] = 'changed';
  const d = lineDiff(a.join('\n'), b.join('\n'), 1);
  assert.equal(d.match(/^@@/gm)?.length, 2);
  assert.match(d, /^\+new A$/m);
  assert.match(d, /^-line 15$/m);
  assert.match(d, /^\+changed$/m);
});

test('a new file is all additions', () => {
  assert.equal(lineDiff('', 'x\ny\n'), '@@ near line 1 @@\n+x\n+y');
});
