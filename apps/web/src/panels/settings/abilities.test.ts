import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groupLevel, groupOf, withLevel } from './abilities.ts';

const list = [{ name: 'app.start', asks: true as const }, { name: 'app.stop', asks: true as const }, { name: 'app.list' }];

test('every ability has a group, unknown ones the last', () => {
  assert.equal(groupOf('app.start').id, 'apps');
  assert.equal(groupOf('briefing.set').id, 'projects');
  assert.equal(groupOf('something.new').id, 'rest');
});

test('a group is switched as a whole and back, other entries stay', () => {
  const other = { 'agent.dispatch': 'yes' as const };
  assert.equal(groupLevel(list, other), 'ask');
  const free = withLevel(list, 'yes', other);
  assert.deepEqual(free, { ...other, 'app.start': 'yes', 'app.stop': 'yes' });
  assert.equal(groupLevel(list, free), 'yes');
  const off = withLevel(list, 'no', free);
  assert.equal(groupLevel(list, off), 'no');
  assert.deepEqual(withLevel(list, 'ask', off), other, 'asking is the usual: nothing is left in the file');
});

test('single abilities make a group mixed; one that looks things up can ask too', () => {
  assert.equal(groupLevel(list, { 'app.start': 'yes' }), undefined);
  assert.deepEqual(withLevel([list[2]], 'ask', {}, true), { 'app.list': 'ask' });
  assert.equal(groupLevel([{ name: 'web.search' }], {}), 'yes');
});
