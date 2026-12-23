import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TABS } from './tabs.ts';

test('Atlas stands in the middle of the bottom bar, History directly left of it', () => {
  assert.deepEqual(TABS.map(([, name]) => name), ['Map', 'History', 'Atlas', 'Needs you', 'More']);
  const at = TABS.findIndex(([id]) => id === 'core');
  assert.equal(at, (TABS.length - 1) / 2);
  assert.equal(TABS[at - 1][0], 'chats'); // the panel keeps its id, only its name changed
});
