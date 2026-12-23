import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupsOf } from './groups.ts';
import type { Sortable } from './groups.ts';

type R = Sortable & { id: string };
const row = (id: string, more: Partial<R> = {}): R => ({ id, group: 'Today', pinned: false, at: 1, ...more });
const names: Record<string, string> = { 'project:a': 'AtlasOS', 'project:c': 'Puzzle Game' };
const shape = (rows: R[], by: 'project' | 'day') => groupsOf(rows, by, (p) => names[p]).map((g) => `${g.title}: ${g.rows.map((r) => r.id).join(' ')}`);

const rows = [
  row('1', { project: 'project:a', at: 5 }), row('2', { project: 'project:c', at: 9, group: 'Yesterday' }), row('3', { project: 'project:a', at: 7 }), row('4', { at: 20 }),
  row('5', { project: 'project:gone', at: 3 }), row('6', { project: 'project:a', at: 8, group: 'Needs you' }), row('7', { project: 'project:c', closed: true }), row('8', { pinned: true, project: 'project:c' }),
  row('9', { project: 'project:a', group: 'Working now', at: 2, since: 1 }),
];

test('by project: the one used last first, what is working on top of its project, everything without one under General', () => {
  assert.deepEqual(shape(rows, 'project'), ['Needs you: 6', 'Pinned: 8', 'Puzzle Game: 2', 'AtlasOS: 9 3 1', 'General: 4 5', 'Closed: 7']);
});

test('by day', () => {
  assert.deepEqual(shape(rows, 'day'), ['Needs you: 6', 'Pinned: 8', 'Working now: 9', 'Today: 4 3 1 5', 'Yesterday: 2', 'Closed: 7']);
});

test('a closed run that still has a question for the owner is not hidden', () => {
  assert.deepEqual(shape([row('x', { closed: true, group: 'Needs you' })], 'project'), ['Needs you: x']);
  assert.deepEqual(shape([], 'project'), []);
});
