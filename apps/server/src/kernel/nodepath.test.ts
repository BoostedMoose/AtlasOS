import { test } from 'node:test';
import assert from 'node:assert/strict';
import { delimiter, join } from 'node:path';
import { withNode } from './nodepath.ts';

const node = process.platform === 'win32' ? 'node.exe' : 'node';

test('AtlasOS\'s Node comes last, and only where there is no other', () => {
  const has = (at: string) => (p: string) => p === join(at, node);
  const env = { PATH: ['a', 'b'].join(delimiter), X: '1' };
  assert.deepEqual(withNode(env, 'own', () => false), { PATH: ['a', 'b', 'own'].join(delimiter), X: '1' });
  assert.equal(withNode(env, 'own', has('b')), env, 'the owner\'s Node is used');
  assert.deepEqual(withNode({ X: '1' }, 'own', () => false), { X: '1' });
});

test('on Windows the PATH keeps its spelling', { skip: process.platform !== 'win32' }, () => {
  assert.deepEqual(withNode({ Path: 'a' }, 'own', () => false), { Path: ['a', 'own'].join(delimiter) });
});
