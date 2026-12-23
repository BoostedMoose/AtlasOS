import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatEntry } from '@atlas/protocol';
import { branch, versions } from './branch.ts';

const e = (id: string, parent: string | null, role: ChatEntry['role'], ts: number): ChatEntry => ({ id, chat: 'c', parent, role, text: id, ts, done: true });
const ids = (l: ChatEntry[]) => l.map((x) => x.id);

// q1 → a1 → q2 → a2; a1 retried as b1; q1 edited as r1 → s1
const tree = [e('q1', null, 'user', 1), e('a1', 'q1', 'assistant', 2), e('q2', 'a1', 'user', 3), e('a2', 'q2', 'assistant', 4), e('b1', 'q1', 'assistant', 5), e('r1', null, 'user', 6), e('s1', 'r1', 'assistant', 7)];

test('shows the branch that ends in the leaf', () => {
  assert.deepEqual(ids(branch(tree, 'a2')), ['q1', 'a1', 'q2', 'a2']);
  assert.deepEqual(ids(branch(tree, 'b1')), ['q1', 'b1']);
});

test('without a known leaf shows the newest', () => {
  assert.deepEqual(ids(branch(tree, undefined)), ['r1', 's1']);
  assert.deepEqual(ids(branch(tree, 'gone')), ['r1', 's1']);
  assert.deepEqual(branch([], 'x'), []);
});

test('follows an entry that arrived before the chat named it as leaf', () => {
  assert.deepEqual(ids(branch(tree, 'r1')), ['r1', 's1']);
});

test('versions are siblings of the same side', () => {
  assert.deepEqual(ids(versions(tree, tree[1])), ['a1', 'b1']);
  assert.deepEqual(ids(versions(tree, tree[5])), ['q1', 'r1']);
  assert.deepEqual(ids(versions(tree, tree[3])), ['a2']);
});

test('a broken parent chain ends instead of looping', () => {
  const loop = [e('x', 'y', 'user', 1), e('y', 'x', 'assistant', 2)];
  assert.equal(branch(loop, 'y').length, 2);
});
