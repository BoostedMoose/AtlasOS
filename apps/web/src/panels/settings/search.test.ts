import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findSettings, SETTINGS } from './search.ts';

const first = (q: string) => findSettings(q)[0]?.card;

test('common words lead to the card that holds the setting', () => {
  assert.equal(first('password'), 'access.password');
  assert.equal(first('passwort'), 'access.password');
  assert.equal(first('port'), 'access.connection');
  assert.equal(first('https'), 'access.connection');
  assert.equal(first('language'), 'core.answers');
  assert.deepEqual(findSettings('reasoning').map((s) => s.card), ['agents.device', 'core.answers']);
  assert.equal(first('wikipedia'), 'knowledge.list');
  assert.equal(first('push'), 'notifications.device');
  assert.equal(first('quiet'), 'notifications.quiet');
  assert.equal(first('ruhezeit'), 'notifications.quiet');
  assert.equal(first('agent finished'), 'notifications.finished');
  assert.ok(findSettings('model').some((s) => s.card === 'models.local'));
  assert.equal(first('gpu'), 'models.local');
  assert.equal(first('speicherplatz'), 'storage.usage');
  assert.equal(first('aufbewahrung'), 'storage.keep');
  assert.equal(first('mcp server'), 'connections.services');
  assert.equal(first('api key'), 'connections.keys');
  assert.equal(findSettings('model', (page) => (page === 'models' ? 'Models' : ''))[0]?.page, 'models');
});

test('every typed word must fit, and nothing typed finds nothing', () => {
  assert.equal(first('atlas language'), 'core.answers');
  assert.deepEqual(findSettings('password wikipedia'), []);
  assert.deepEqual(findSettings('  '), []);
});

test('each entry can be found by its own name', () => {
  for (const s of SETTINGS) assert.ok(findSettings(s.name).includes(s), s.name);
});
