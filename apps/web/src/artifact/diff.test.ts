import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffLines, folded } from './diff.ts';
import { highlight } from './highlight.ts';

const short = (a: string, b: string) => diffLines(a, b).map((l) => (l.kind === 'same' ? ' ' : l.kind === 'old' ? '-' : '+') + l.text).join('|');

test('old and new, line by line', () => {
  assert.equal(short('a\nb\nc', 'a\nx\nc'), ' a|-b|+x| c');
  assert.equal(short('a\nb', 'a\nb'), ' a| b');
  assert.equal(short('a\nb\nc\nd', 'b\nc\nx\nd'), '-a| b| c|+x| d');
  assert.equal(short('', 'a'), '-|+a');
  assert.deepEqual(diffLines('a\nb\nc', 'a\nc')[2], { kind: 'same', text: 'c', a: 3, b: 2 });
  // both texts can be put together again from the lines
  const A = 'q\nw\ne\nr\nt\nz\nu', B = 'w\ne\nX\nt\nu\nq';
  const l = diffLines(A, B);
  assert.equal(l.filter((x) => x.kind !== 'new').map((x) => x.text).join('\n'), A);
  assert.equal(l.filter((x) => x.kind !== 'old').map((x) => x.text).join('\n'), B);
});

test('unchanged parts are folded', () => {
  const a = Array.from({ length: 20 }, (_, i) => `l${i}`);
  const f = folded(diffLines(a.join('\n'), a.with(10, 'neu').join('\n')));
  assert.deepEqual([f[0], f.at(-1)].map((g) => [g!.kind, g!.text]), [['gap', '7 unchanged lines'], ['gap', '6 unchanged lines']]);
  assert.equal(f.length, 3 + 2 + 3 + 2);
});

test('coloured code keeps the text and escapes it', () => {
  const plain = (h: string) => h.replace(/<\/?span[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  for (const [ext, code] of [['ts', 'const a = "<b>" // x & y\n/* z'], ['py', "def f():\n  '''a'''  # b < c\n"], ['sql', "SELECT 'x' -- y"], ['zzz', '<script>'], ['html', '<!-- a --><b c="d">'], ['json', '{"a": 1}']]) {
    const h = highlight(code, ext);
    assert.equal(plain(h), code, ext);
    assert.ok(!/[<>]/.test(h.replace(/<\/?span[^>]*>/g, '')));
  }
  assert.match(highlight('return 1', 'ts'), /hk">return<.*hn">1</);
});
