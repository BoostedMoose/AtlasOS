// Steps that grow while the model writes, for every provider.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Item } from '@atlas/protocol';
import { canStopThinking, thinkingOptions } from '../claude/chat.ts';
import { LiveBlocks } from '../claude/stream.ts';
import { LiveItem } from './live.ts';

function run() {
  const items: Item[] = [];
  let updates = 0;
  return {
    items, get updates() { return updates; },
    emit: (i: Partial<Item>) => { const item = { id: `i${items.length}`, session: 's', turn: 1, ts: 0, type: 'system', ...i } as Item; items.push(item); return item; },
    update: () => { updates++; },
  };
}

test('a step appears with its first words and is settled in place', () => {
  const r = run();
  const l = new LiveItem(r, 'thinking');
  l.push(' ');
  assert.equal(r.items.length, 0);
  l.push('let me');
  l.push(' see');
  l.finish('let me see.');
  assert.deepEqual(r.items.map((i) => [i.type, i.text]), [['thinking', 'let me see.']]);
  assert.equal(r.updates, 1);
  new LiveItem(r, 'assistant').finish('   ');
  assert.equal(r.items.length, 1, 'nothing written, nothing shown');
});

test('Claude\'s partial messages become steps; the whole message settles them without doubling', () => {
  const r = run();
  const b = new LiveBlocks(r);
  b.event({ type: 'message_start' });
  assert.equal(b.event({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }), 'thinking');
  b.event({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hmm' } });
  b.settle('thinking', 'hmm');
  b.event({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } });
  b.event({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Do' } });
  b.settle('assistant', 'Done');
  b.settle('thinking', '');
  assert.deepEqual(r.items.map((i) => [i.type, i.text]), [['thinking', 'hmm'], ['assistant', 'Done']]);
});

test('thinking on asks for the readable summary; off only where the model allows it', () => {
  assert.deepEqual((thinkingOptions('claude-opus-5-6', true) as any).thinking, { type: 'adaptive', display: 'summarized' });
  assert.equal((thinkingOptions('claude-haiku-4-5-20251001', true) as any).thinking.type, 'enabled', 'the 4.5 generation knows no adaptive thinking');
  assert.equal(canStopThinking('haiku'), true);
  for (const m of ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-opus-5-5', 'claude-fable-5-2']) {
    assert.equal(canStopThinking(m), false, m);
    assert.notEqual((thinkingOptions(m, false) as any).thinking?.type, 'disabled', m);
  }
});
