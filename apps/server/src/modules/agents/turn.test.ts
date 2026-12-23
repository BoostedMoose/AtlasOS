import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Item } from '@atlas/protocol';
import { closingQuestion, turnEnd } from './turn.ts';

let n = 0;
const item = (type: Item['type'], text: string, over: Partial<Item> = {}): Item => ({ id: `i${++n}`, session: 's', turn: 1, ts: n, type, text, ...over });

test('a text that ends with a question is one, with the options below it', () => {
  assert.equal(closingQuestion('All tests pass.\n\nThe table is unused now. Should I drop it?'), 'The table is unused now. Should I drop it?');
  assert.equal(closingQuestion('Two ways.\n\nWhich one do you want?\n\n1. Keep the file\n2. Split it\n'), 'Which one do you want?\n\n1. Keep the file\n2. Split it');
  assert.equal(closingQuestion('Soll ich das **jetzt umstellen?**'), 'Soll ich das **jetzt umstellen?**');
  assert.equal(closingQuestion('Why did it fail? The path was wrong. Fixed.'), undefined);
  assert.equal(closingQuestion('Changed:\n- a.ts\n- b.ts'), undefined);
  assert.equal(closingQuestion(''), undefined);
  assert.equal(closingQuestion(undefined), undefined);
  assert.ok(closingQuestion(`${'x'.repeat(5000)}?`)!.length <= 701);
});

test('how a turn ended', () => {
  assert.deepEqual(turnEnd({ state: 'failed', step: 'ended with an error' }, [item('assistant', 'Hm?'), item('error', 'The subscription limit is reached.')]), { outcome: 'failed', reason: 'The subscription limit is reached.' });
  assert.deepEqual(turnEnd({ state: 'failed', step: 'exit code 1' }, []), { outcome: 'failed', reason: 'exit code 1' });
  assert.deepEqual(turnEnd({ state: 'finished' }, [item('assistant', 'Drop it?'), item('result', 'Task finished: 3 steps, 12s.')]), { outcome: 'question', text: 'Drop it?' });
  assert.deepEqual(turnEnd({ state: 'finished' }, [item('assistant', 'Which file?'), item('result', 'Done: the parser is fixed.')]), { outcome: 'done' });
  assert.deepEqual(turnEnd({ state: 'idle', step: 'waiting for the owner' }, [item('error', 'The local model is not available: stopped.')]), { outcome: 'stuck', reason: 'The local model is not available: stopped.' });
  assert.equal(turnEnd({ state: 'idle', step: 'waiting for the owner' }, [item('system', 'Paused after 60 steps. Send "continue" to let it go on.')])?.outcome, 'stuck');
});

test('what the owner did themselves is not reported, and a subagent does not speak for the session', () => {
  assert.equal(turnEnd({ state: 'stopped' }, [item('assistant', 'Go on?')]), undefined);
  assert.equal(turnEnd({ state: 'idle', step: 'interrupted' }, [item('assistant', 'Go on?')]), undefined);
  assert.equal(turnEnd({ state: 'idle', step: 'waiting for the owner' }, [item('assistant', 'Go on?'), item('system', 'Interrupted. Send a message to continue.')]), undefined);
  assert.deepEqual(turnEnd({ state: 'finished' }, [item('assistant', 'All done.'), item('assistant', 'Shall I look deeper?', { parentItem: 'i1' })]), { outcome: 'done' });
});
