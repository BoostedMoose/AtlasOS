import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LoopGuard, stableKey } from './guard.ts';

const edit = { path: 'a.ts', old_text: 'x', new_text: 'y' };

test('key ignores argument order', () => {
  assert.equal(stableKey('t', { a: 1, b: 2 }), stableKey('t', { b: 2, a: 1 }));
});

test('second identical failure gets a hint, third is blocked', () => {
  const g = new LoopGuard();
  assert.equal(g.check('edit_file', edit).block, undefined);
  assert.equal(g.record('edit_file', edit, false, 'old_text was not found'), undefined);
  assert.equal(g.check('edit_file', edit).block, undefined);
  assert.match(g.record('edit_file', edit, false, 'old_text was not found') ?? '', /exactly this call before/);
  assert.match(g.check('edit_file', edit).block ?? '', /already failed 2 times/);
});

test('a different call is not blocked', () => {
  const g = new LoopGuard();
  g.record('edit_file', edit, false, 'nope');
  g.record('edit_file', edit, false, 'nope');
  assert.equal(g.check('edit_file', { ...edit, old_text: 'z' }).block, undefined);
});

test('a successful file change resets the count (re-running tests after an edit is fine)', () => {
  const g = new LoopGuard();
  const cmd = { command: 'npm test' };
  g.record('run_command', cmd, false, 'exit code 1 FAIL');
  g.record('run_command', cmd, false, 'exit code 1 FAIL');
  assert.ok(g.check('run_command', cmd).block);
  g.record('edit_file', edit, true, 'Edited', true);
  assert.equal(g.check('run_command', cmd).block, undefined);
});

test('durations do not make identical failures look different', () => {
  const g = new LoopGuard();
  const cmd = { command: 'npm test' };
  g.record('run_command', cmd, false, 'exit code 1, 2.3 s\nFAIL');
  assert.ok(g.record('run_command', cmd, false, 'exit code 1, 4.1 s\nFAIL'));
});

test('many failures in a row get a rethink hint', () => {
  const g = new LoopGuard();
  for (let i = 0; i < 3; i++) g.record('read_file', { path: `f${i}` }, false, 'missing');
  assert.match(g.record('read_file', { path: 'f9' }, false, 'missing') ?? '', /in a row have failed/);
});

test('repeating the same successful read is pointed out', () => {
  const g = new LoopGuard();
  const a = { path: 'a.ts' };
  assert.equal(g.record('read_file', a, true, 'content'), undefined);
  assert.equal(g.record('read_file', a, true, 'content'), undefined);
  assert.match(g.record('read_file', a, true, 'content') ?? '', /already made this exact call/);
});
