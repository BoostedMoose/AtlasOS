import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openedBy } from './index.ts';

test('an action message names the run or chat it started or wrote to', () => {
  assert.deepEqual(openedBy('agent.dispatch', { project: 'x' }, { session: 's1' }), { session: 's1' });
  assert.deepEqual(openedBy('agent.send', { session: 's2' }, null), { session: 's2' });
  assert.deepEqual(openedBy('chat.create', { provider: 'local' }, { id: 'c1' }), { chat: 'c1' });
  assert.deepEqual(openedBy('chat.send', { chat: 'c2', text: 'x' }), { chat: 'c2' });
  assert.equal(openedBy('agent.stop', { session: 's' }, null), undefined);
  assert.equal(openedBy('chat.create', {}, null), undefined);
});
