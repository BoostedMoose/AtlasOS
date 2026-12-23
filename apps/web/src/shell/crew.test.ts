import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AttentionItem, Relation, Thing } from '@atlas/protocol';
import { crewOf, steady } from './crew.ts';

const NOW = 1_000_000;
const thing = (id: string, kind: string, more: Partial<Thing> = {}): Thing => ({ id, kind, name: id.split(':')[1], attrs: {}, source: 't', updatedAt: NOW, ...more });
const agent = (id: string, state: Thing['state'], updatedAt = NOW, more: Partial<Thing> = {}) =>
  thing(`agent:${id}`, 'agent', { state, updatedAt, parent: 'project:p', summary: 'Edit a.ts', ...more, attrs: { session: id, provider: 'claude', startedAt: updatedAt - 500, ...more.attrs } });
const world = (...list: Thing[]) => Object.fromEntries([thing('project:p', 'project', { name: 'Parser' }), ...list].map((t) => [t.id, t]));
const item = (session: string, more: Partial<AttentionItem> = {}): AttentionItem => ({ id: `i-${session}`, kind: 'question', title: '?', session, options: [], state: 'open', createdAt: NOW, ...more });
const ids = (l: { id: string }[]) => l.map((m) => m.id.slice(6)).join(' ');

test('live agents only: those that wait first, then the latest activity', () => {
  const things = world(agent('old', 'running', 10), agent('done', 'idle', 90), agent('new', 'running', 50), agent('asks', 'waiting', 5), agent('bad', 'bad', 95));
  assert.equal(ids(crewOf(things, {}, [], NOW)), 'asks new old');
});

test('an agent whose last turn ended with a question waits for the owner; a notice does not count', () => {
  const things = world(agent('a', 'idle'), agent('b', 'idle'), agent('c', 'running'));
  const crew = crewOf(things, {}, [item('a'), item('b', { kind: 'notice', level: 1 })], NOW);
  assert.equal(ids(crew), 'a c');
  assert.equal(crew[0].state, 'waiting');
  assert.equal(ids(crewOf(things, {}, [item('a', { snoozedUntil: NOW + 5 })], NOW)), 'c');
});

test('says where it works, who sent it and how many help it', () => {
  const sent: Relation = { id: 'r', from: 'core:atlas', to: 'agent:a', kind: 'dispatched', origin: 'observed', source: 't' };
  const things = world(agent('a', 'running'), agent('loose', 'running', 5, { parent: undefined, attrs: { cwd: 'D:\\Media\\Photos\\' } }), thing('core:atlas', 'core'),
    thing('subagent:a/1', 'subagent', { parent: 'agent:a', state: 'running' }), thing('subagent:a/2', 'subagent', { parent: 'agent:a', state: 'idle' }));
  const [a, loose] = crewOf(things, { r: sent }, [], NOW);
  assert.equal(a.project, 'Parser');
  assert.equal(a.parent, 'core:atlas');
  assert.equal(a.subs, 1);
  assert.equal(loose.project, 'Photos');
  assert.equal(loose.parent, undefined);
  assert.notEqual(a.rgb, loose.rgb);
});

test('activity alone does not change the order; an agent that begins to wait does', () => {
  const before = crewOf(world(agent('a', 'running', 20), agent('b', 'running', 10)), {}, [], NOW);
  const busy = steady(crewOf(world(agent('a', 'running', 20), agent('b', 'running', 30)), {}, [], NOW), before);
  assert.equal(ids(busy), 'a b');
  assert.equal(ids(steady(crewOf(world(agent('a', 'running', 20), agent('b', 'waiting', 30)), {}, [], NOW), busy)), 'b a');
});
