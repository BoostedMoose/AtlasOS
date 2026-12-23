import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clipLine, stripAnsi, trimHead, trimMiddle } from './trim.ts';

const lines = Array.from({ length: 1000 }, (_, i) => `line ${i + 1} ${'x'.repeat(30)}`).join('\n');

test('short text is unchanged', () => {
  assert.equal(trimMiddle('abc\ndef', 100), 'abc\ndef');
});

test('keeps head and tail within the budget, cut at line boundaries', () => {
  const out = trimMiddle(lines, 2000, 0.4);
  assert.ok(out.length <= 2100, `length ${out.length}`);
  assert.ok(out.startsWith('line 1 '));
  assert.ok(out.endsWith('line 1000 ' + 'x'.repeat(30)));
  assert.match(out, /\[… \d+ lines \(\d+ characters\) omitted …\]/);
  for (const l of out.split('\n')) assert.ok(/^line \d+ x{30}$/.test(l) || l.startsWith('[…') || l === '', `broken line: ${l}`);
});

test('the tail gets the larger share by default (errors are at the end)', () => {
  const out = trimMiddle(lines, 2000);
  const [head, tail] = out.split(/\n\[….*…\]\n/);
  assert.ok(tail.length > head.length);
});

test('trimHead says how much is left out', () => {
  const out = trimHead(lines, 500, 'matches');
  assert.ok(out.length < 600);
  assert.match(out, /more lines of matches not shown/);
});

test('clipLine and stripAnsi', () => {
  assert.equal(clipLine('abcdef', 3), 'abc …[3 more chars]');
  assert.equal(stripAnsi('\x1b[31mred\x1b[0m'), 'red');
});
