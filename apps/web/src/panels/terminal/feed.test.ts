import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TerminalCommand, TerminalRead } from '@atlas/protocol';
import { blocks, EMPTY, join, nextOf } from './feed.ts';

const cmd = (id: number, at: number, end?: number): TerminalCommand => ({ id, command: `c${id}`, cwd: '/w', startedAt: 1, at, ...(end !== undefined ? { end, endedAt: 2, code: 0 } : {}) });
const answer = (from: number, text: string, commands: TerminalCommand[] = [], kept = 0): TerminalRead => ({ commands, from, text, next: from + text.length, kept, rev: 1 });

test('answers join by position; one that comes twice changes nothing', () => {
  let f = join(EMPTY, answer(0, 'hello '));
  f = join(f, answer(6, 'world'));
  assert.deepEqual([f.text, nextOf(f)], ['hello world', 11]);
  assert.equal(join(f, answer(6, 'world')).text, 'hello world');
  assert.equal(join(f, answer(11, '')).text, 'hello world');
});

test('after a gap it begins anew; what the server dropped goes here too', () => {
  const f = join(join(EMPTY, answer(0, 'abc')), answer(10, 'xyz', [], 10));
  assert.deepEqual([f.from, f.text], [10, 'xyz']);
  const g = join(join(EMPTY, answer(0, 'abcdef')), answer(6, 'gh', [], 4));
  assert.deepEqual([g.from, g.text], [4, 'efgh']);
});

test('each command has its own output, and says when the beginning is missing', () => {
  const f = join(EMPTY, answer(5, 'BB-late-CCC', [cmd(1, 0, 3), cmd(2, 4, 7), cmd(3, 13)], 0));
  assert.deepEqual(blocks(f).map((b) => [b.output, b.result, b.missing, b.lost]), [['', '', 4, false], ['BB-late-', 'BB', 1, false], ['CCC', undefined, 0, false]]);
  assert.equal(blocks(join(EMPTY, answer(5, 'BB', [cmd(1, 0)], 5)))[0].lost, true);
});
