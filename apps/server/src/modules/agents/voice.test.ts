import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Item } from '@atlas/protocol';
import { TAIL, voiceOf } from './voice.ts';

const item = (over: Partial<Item>): Item => ({ id: 'i1', session: 's1', turn: 1, ts: 1, type: 'assistant', ...over });

test('a reply that is being written is told with its end and its length', () => {
  const text = 'a'.repeat(400) + ' the end';
  const v = voiceOf(item({ text }), 5)!;
  assert.deepEqual({ thing: v.thing, phase: v.phase, n: v.n, ts: v.ts }, { thing: 'agent:s1', phase: 'write', n: text.length, ts: 5 });
  assert.equal(v.text.length, TAIL);
  assert.ok(v.text.endsWith(' the end'));
});

test('reasoning is thinking, and a subagent speaks for itself', () => {
  const v = voiceOf(item({ type: 'thinking', text: 'hm', parentItem: 'i0' }))!;
  assert.equal(v.phase, 'think');
  assert.equal(v.thing, 'subagent:s1/i0');
});

test('tools, the owner and empty text say nothing', () => {
  assert.equal(voiceOf(item({ type: 'tool', text: 'x', tool: { name: 'Read', status: 'running' } })), undefined);
  assert.equal(voiceOf(item({ type: 'user', text: 'do it' })), undefined);
  assert.equal(voiceOf(item({ text: '  \n' })), undefined);
});
