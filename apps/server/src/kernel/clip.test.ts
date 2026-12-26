import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clip } from './clip.ts';

test('clip: cuts at a line and counts the lines that are missing', () => {
  assert.equal(clip('short', 10), 'short');
  assert.equal(clip('aaaa\nbbbb\ncccc\ndddd\n', 11), 'aaaa\nbbbb\n… (2 more lines)');
  assert.equal(clip('aaaa\nbbbb\ncccc', 9), 'aaaa\nbbbb\n… (1 more line)');
});

test('clip: a long line is cut inside, and what is left of a single one counts in characters', () => {
  assert.equal(clip('x'.repeat(25), 10), `${'x'.repeat(10)}\n… (15 more characters)`);
  assert.equal(clip(`a\n${'x'.repeat(20)}\nb`, 10), `a\n${'x'.repeat(8)}\n… (2 more lines)`);
});
