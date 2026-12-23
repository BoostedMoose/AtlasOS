import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitModel, pickModel } from './modelname.ts';
import type { Services } from './services.ts';

const offered = [
  { id: 'opus', name: 'Opus 5.6' }, { id: 'sonnet', name: 'Sonnet 5.6' }, { id: 'haiku', name: 'Haiku 5.5' },
  { id: 'claude-opus-5-5', name: 'Opus 5.5' }, { id: 'claude-haiku-4-5-20251001', name: 'Haiku 4.5' },
];
const pick = (want: string) => { const p = pickModel(want, offered); return p && [p.model.id, p.same]; };

test('a model that is offered is found under each of its names', () => {
  assert.deepEqual(pick('opus'), ['opus', true]);
  assert.deepEqual(pick('claude-opus-5-6'), ['opus', true]);
  assert.deepEqual(pick('Opus 5.5'), ['claude-opus-5-5', true]);
  assert.deepEqual(pick('claude-haiku-4-5'), ['claude-haiku-4-5-20251001', true]);
  assert.deepEqual(pick('claude-opus-5-5[1m]'), ['claude-opus-5-5', true]);
});

test('one that is not offered becomes the current one of its family', () => {
  assert.deepEqual(pick('claude-3-5-sonnet-20241022'), ['sonnet', false]);
  assert.deepEqual(pick('claude-opus-9'), ['opus', false]);
  assert.equal(pick('gpt-4o'), undefined);
  assert.equal(pick(''), undefined);
});

test('the change is said; without a list the name goes through as it is', async () => {
  const use = (models: () => Promise<unknown>) => ((name: string) => (name === 'localModel' ? { claudeModels: models } : undefined)) as unknown as <K extends keyof Services>(n: K) => Services[K] | undefined;
  assert.deepEqual(await fitModel(use(async () => offered), 'claude', 'claude-opus-5-6'), { model: 'opus' });
  const other = await fitModel(use(async () => offered), 'claude', 'claude-3-opus');
  assert.equal(other.model, 'opus');
  assert.match(other.note!, /no model "claude-3-opus".*"opus" \(Opus 5\.6\).*Available: opus, sonnet/);
  const none = await fitModel(use(async () => offered), 'claude', 'gpt-4o');
  assert.equal(none.model, undefined);
  assert.match(none.note!, /the default is used/);
  assert.deepEqual(await fitModel(use(async () => { throw new Error('offline'); }), 'claude', 'claude-x'), { model: 'claude-x' });
});
