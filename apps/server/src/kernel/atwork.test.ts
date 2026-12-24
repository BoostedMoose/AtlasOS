import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Session } from '@atlas/protocol';
import { ActionError } from './actions.ts';
import { endedBy, endedText } from './atwork.ts';

const run = (title: string, state: string, more: Partial<Session> = {}) => ({ id: title, title, state, controllable: true, ...more }) as Session;

test('a restart is refused while agents work, names them, and goes ahead when it is meant', () => {
  const list = [run('Agent Smith', 'running', { task: 'Repair the  sign-in' }), run('Agent Brown', 'waiting'), run('Agent Jones', 'idle'), run('Terminal', 'running', { controllable: false })];
  assert.throws(() => endedBy(list, false), (e: Error) => e instanceof ActionError && /^2 agents are working .*"Agent Smith" \(Repair the sign-in\), "Agent Brown"\./.test(e.message) && !/Jones|Terminal/.test(e.message));
  const ended = endedBy(list, true);
  assert.deepEqual(ended.map((s) => s.title), ['Agent Smith', 'Agent Brown']);
  assert.match(endedText(ended), /- "Agent Smith"[^]*Send a run a message/);
  assert.deepEqual(endedBy(list.slice(2), false), []);
});
