import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Item, ItemType } from '@atlas/protocol';
import { atWork, inOrder, pulse, splitRun, SUB_STATES } from './subagents.ts';

let n = 0;
const item = (id: string, type: ItemType, more: Partial<Item> = {}): Item => ({ id, session: 's', turn: 1, ts: ++n * 1000, type, ...more });
const agent = (id: string, input: Record<string, string>, status: 'running' | 'ok' | 'error' | 'denied' = 'ok', more: Partial<Item> = {}, output?: string): Item =>
  item(id, 'tool', { tool: { name: 'Agent', input, status, ...(output ? { output } : {}) }, ...more });
const LAUNCHED = 'Async agent launched successfully.\nagentId: a1';

test('what a subagent says, thinks and does is its transcript, never the main conversation', () => {
  const { main, subs } = splitRun([
    item('u', 'user', { text: 'Bake bread' }),
    agent('a', { description: 'Find a recipe', subagent_type: 'Explore', prompt: 'Look for rye.\nBe brief.' }, 'ok', {}, 'Rye it is.\nagentId: a77 (for the main agent)\n<usage>tokens: 9</usage>'),
    item('a1', 'thinking', { text: 'Hm', parentItem: 'a' }),
    item('a2', 'tool', { tool: { name: 'Grep', status: 'ok' }, parentItem: 'a' }),
    item('a3', 'assistant', { text: 'Rye it is.', parentItem: 'a' }),
    item('m', 'assistant', { text: 'Done.' }),
  ], false);
  assert.deepEqual(main.map((i) => i.id), ['u', 'a', 'm']);
  const s = subs.get('a')!;
  assert.deepEqual([subs.size, s.name, s.kind, s.prompt, s.state], [1, 'Find a recipe', 'Explore', 'Look for rye.\nBe brief.', 'done']);
  assert.deepEqual(s.steps.map((i) => i.id), ['a1', 'a2', 'a3']);
  assert.equal(s.answer, undefined, 'its last message is the answer already');
});

test('the answer is shown when no message of the subagent holds it, without the note for the main agent', () => {
  const { subs } = splitRun([agent('a', { description: 'Look' }, 'ok', {}, 'Three places.\n\nagentId: a77\n<usage>1</usage>')], false);
  assert.equal(subs.get('a')!.answer, 'Three places.');
});

test('steps whose start is unknown stay out of the main conversation, too', () => {
  const { main, subs } = splitRun([item('x', 'assistant', { text: 'mine', parentItem: 'gone' }), item('m', 'assistant', { text: 'main' })], true);
  assert.deepEqual(main.map((i) => i.id), ['m']);
  assert.deepEqual([subs.get('gone')!.state, subs.get('gone')!.steps.length], ['running', 1]);
});

test('states: a call that returned is no end in the background; what never reported its end was cut off', () => {
  const states = (works: boolean, ...items: Item[]) => [...splitRun(items, works).subs.values()].map((s) => s.state);
  const bg = agent('b', {}, 'ok', { subagent: { state: 'running' } }, LAUNCHED);
  assert.deepEqual(states(true, bg), ['running']);
  assert.deepEqual(states(false, bg), ['stopped']);
  assert.equal(splitRun([bg], true).subs.get('b')!.answer, undefined, 'the launch note is no answer');
  assert.deepEqual(states(true, agent('b', {}, 'ok', { subagent: { state: 'failed', endedAt: 5 } }, LAUNCHED), agent('c', {}, 'error'), agent('d', {}, 'running')), ['failed', 'failed', 'running']);
  assert.deepEqual(states(true, agent('e', {}, 'running', { subagent: { state: 'stopped' } })), ['stopped'], 'left over from before a restart');
  assert.deepEqual(states(true, agent('f', {}, 'ok', {}, LAUNCHED)), ['ended'], 'recorded before the end was kept');
  assert.deepEqual(states(true, agent('g', {}, 'denied')), [], 'one that was refused never was');
  assert.ok(Object.values(SUB_STATES).every((s) => s.word));
});

test('one started by a subagent is listed, and stands as a step in the transcript of the other', () => {
  const { main, subs } = splitRun([agent('a', { description: 'Outer' }), agent('b', { description: 'Inner' }, 'ok', { parentItem: 'a' }), item('b1', 'assistant', { text: 'deep', parentItem: 'b' })], false);
  assert.deepEqual(main.map((i) => i.id), ['a']);
  assert.deepEqual([subs.get('a')!.steps.map((i) => i.id), subs.get('b')!.parent, subs.get('b')!.steps.map((i) => i.id)], [['b'], 'a', ['b1']]);
});

test('Codex: a subagent has its path as name; other tools are none', () => {
  const start = item('c', 'tool', { tool: { name: 'agent.started', input: { agent: '/root/read_datasheet', model: null }, status: 'ok' }, subagent: { state: 'done', endedAt: 1 } });
  const { subs } = splitRun([start, item('w', 'tool', { tool: { name: 'agent.wait', input: { prompt: null }, status: 'ok' } }), item('t', 'tool', { tool: { name: 'TaskUpdate', status: 'ok' } })], false);
  assert.deepEqual([...subs.values()].map((s) => [s.name, s.state]), [['read datasheet', 'done']]);
});

test('the overview: who works first, then the newest', () => {
  const { subs } = splitRun([agent('old', {}, 'running'), agent('mid', {}), agent('new', {})], true);
  assert.deepEqual(inOrder(subs.values()).map((s) => s.id), ['old', 'new', 'mid']);
});

test('what is at work is the oldest step of this turn that still runs, also behind newer ones', () => {
  const bash = (id: string, status: 'running' | 'ok', turn = 2) => item(id, 'tool', { turn, tool: { name: 'Bash', status } });
  assert.equal(atWork([]), undefined);
  assert.equal(atWork([bash('a', 'ok'), item('t', 'thinking', { turn: 2 })]), undefined);
  assert.equal(atWork([bash('a', 'ok'), bash('b', 'running'), bash('c', 'running'), bash('d', 'ok')])?.id, 'b');
  assert.equal(atWork([bash('old', 'running', 1), item('u', 'user', { turn: 2 })]), undefined, 'cut off in an earlier turn');
});

test('a run at work always says so, also between a text and the next call', () => {
  const step = (id: string, type: Item['type'], tool?: 'ok' | 'running') => item(id, type, { ts: 5, ...(tool ? { tool: { name: 'Bash', status: tool } } : {}) });
  assert.equal(pulse([], true), undefined);
  assert.deepEqual(pulse([step('u', 'user')], true), { key: 'u', since: 5, thinking: true });
  assert.deepEqual(pulse([step('u', 'user')], false), { key: 'u', since: 5, thinking: false });
  assert.deepEqual(pulse([step('t', 'thinking')], true), { key: 't', since: 5, thinking: true });
  assert.deepEqual(pulse([step('a', 'assistant')], true), { key: 'a', since: 5, thinking: false });
  assert.deepEqual(pulse([step('b', 'tool', 'running')], true), { key: 'b', since: 5, thinking: false });
  assert.deepEqual(pulse([step('b', 'tool', 'ok')], true), { key: 'bok', since: undefined, thinking: true });
});
