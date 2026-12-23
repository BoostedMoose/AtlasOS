import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CodexAnswer, isolatedThread } from './chat.ts';

test('the thread of a chat asks for no tools, no environment and no saving', () => {
  const t = isolatedThread('C:/empty', '', 'gpt');
  assert.deepEqual([t.isolatedDynamicTools, t.dynamicTools, t.environments, t.ephemeral, t.sandbox, t.approvalPolicy], [true, [], [], true, 'read-only', 'untrusted']);
  assert.ok(t.baseInstructions && t.developerInstructions, 'both are needed, or Codex refuses the isolated thread');
});

test('tools of the caller go in as the only ones; Codex\'s own search stays off', () => {
  const t = isolatedThread('C:/empty', '', 'gpt', [{ type: 'function', function: { name: 'web_search', description: 'd', parameters: { type: 'object' } } }]);
  assert.deepEqual(t.dynamicTools, [{ type: 'function', name: 'web_search', description: 'd', inputSchema: { type: 'object' } }]);
  assert.deepEqual([t.isolatedDynamicTools, t.config.web_search, t.environments], [true, 'disabled', []]);
  assert.match(t.developerInstructions, /only tools are web_search/);
  const a = new CodexAnswer(undefined, undefined, ['web_search']);
  assert.equal(a.push('item/started', { item: { type: 'dynamicToolCall', id: 'x', tool: 'web_search' } }), undefined);
  assert.match(a.push('item/started', { item: { type: 'dynamicToolCall', id: 'x', tool: 'other' } })!.error!, /does not have/);
  assert.match(a.push('item/started', { item: { type: 'webSearch', id: 'x' } })!.error!, /does not have/);
});

test('text and reasoning summaries stream; parts are separated; finished items are not doubled', () => {
  const text: string[] = [], thoughts: string[] = [];
  const a = new CodexAnswer((t) => text.push(t), (t) => thoughts.push(t));
  a.push('turn/started', { turn: { id: 't1' } });
  a.push('item/started', { item: { type: 'reasoning', id: 'r' } });
  a.push('item/reasoning/summaryTextDelta', { itemId: 'r', summaryIndex: 0, delta: 'one' });
  a.push('item/reasoning/summaryTextDelta', { itemId: 'r', summaryIndex: 1, delta: 'two' });
  a.push('item/completed', { item: { type: 'reasoning', id: 'r', summary: ['one', 'two'] } });
  a.push('item/agentMessage/delta', { itemId: 'm', delta: 'Hal' });
  a.push('item/agentMessage/delta', { itemId: 'm', delta: 'lo' });
  a.push('item/completed', { item: { type: 'agentMessage', id: 'm', text: 'Hallo' } });
  a.push('item/completed', { item: { type: 'agentMessage', id: 'n', text: 'not streamed' } });
  assert.deepEqual(a.push('turn/completed', { turn: { id: 't1', status: 'completed' } }), { done: true });
  assert.equal(a.turnId, 't1');
  assert.deepEqual(a.result().reasoning, 'one\n\ntwo');
  assert.equal(a.result().content, 'Hallo\n\nnot streamed');
  assert.equal(text.join(''), 'Hallo\n\nnot streamed');
  assert.equal(thoughts.join(''), 'one\n\ntwo');
});

test('any tool step ends the answer', () => {
  const a = new CodexAnswer();
  assert.match(a.push('item/started', { item: { type: 'commandExecution', id: 'x' } })!.error!, /tried to use a tool/);
  assert.match(a.push('item/started', { item: { type: 'dynamicToolCall', id: 'x', tool: 'web_search' } })!.error!, /does not have/);
  assert.equal(a.push('item/started', { item: { type: 'agentMessage', id: 'y' } }), undefined);
});
