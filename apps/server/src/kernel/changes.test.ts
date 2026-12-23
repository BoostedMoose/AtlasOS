import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changes, sectionsWith, withChanges } from './changes.ts';

test('what a new value would lose, add and change', () => {
  assert.equal(changes({ a: 1, list: [{ id: 'x', url: 'u' }, { id: 'y', url: 'v' }] }, { a: 2, b: true, list: [{ id: 'y', url: 'v' }] }),
    '- list › x › id: "x" is removed\n- list › x › url: "u" is removed\n~ a: 1 → 2\n+ b: true');
  assert.equal(changes({ a: 1 }, { a: 1 }), 'Nothing would change.');
  assert.match(changes({}, Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${i}`, i]))), /and 10 more changes$/);
});

test('Atlas changes single settings: the rest of the section stays, a wrong name is refused with the right ones', () => {
  const schema = { type: 'object', properties: { language: { type: 'string' }, local: { type: 'object', properties: { model: {}, port: {} } }, allow: { type: 'object', additionalProperties: { type: 'string' } } } };
  const now = { language: 'de', local: { model: 'a', port: 1 }, allow: { x: 'yes' } };
  assert.deepEqual(withChanges(schema, 'core', now, { language: 'en', local: { port: 2 } }), { language: 'en', local: { model: 'a', port: 2 }, allow: { x: 'yes' } });
  assert.deepEqual(withChanges(schema, 'core', now, { allow: { y: 'no' } }), { ...now, allow: { x: 'yes', y: 'no' } });
  assert.throws(() => withChanges(schema, 'core', now, { langage: 'en' }), /no setting "langage"\. It has: language, local, allow/);
  assert.throws(() => withChanges(schema, 'core', now, { local: { prt: 2 } }), /"local" has no setting "prt"/);
  assert.throws(() => withChanges(schema, 'core', now, 'en'), /Name the ones to change/);
  assert.equal(withChanges({ type: 'string' }, 'editor', 'code', 'vim'), 'vim');
  assert.deepEqual(sectionsWith({ properties: { core: schema, server: { properties: { port: {} } } } }, 'language'), ['core']);
});
