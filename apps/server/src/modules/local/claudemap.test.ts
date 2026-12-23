import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatMessage } from '../../kernel/services.ts';
import { continuation, extractJson, renderPrompt, StepAssembler } from './claudemap.ts';

const call = (id: string, name: string, args: unknown) => ({ id, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } });

test('renderPrompt: system apart, earlier turns as a transcript, the last owner message as the prompt', () => {
  const msgs: ChatMessage[] = [
    { role: 'system', content: 'You are Atlas.' },
    { role: 'user', content: 'Start ComfyUI' },
    { role: 'assistant', content: '', tool_calls: [call('t1', 'app_start', { app: 'comfyui' })] },
    { role: 'tool', tool_call_id: 't1', content: '{"ok":true}' },
    { role: 'assistant', content: 'ComfyUI läuft.' },
    { role: 'user', content: '[Live state]\nNow: …\n\n[Owner]\nWhat runs?' },
  ];
  const { system, prompt } = renderPrompt(msgs);
  assert.equal(system, 'You are Atlas.');
  assert.match(prompt, /<earlier_conversation>\nOwner: Start ComfyUI\n  Atlas called app_start \{"app":"comfyui"\}\n    result: \{"ok":true\}\nAtlas: ComfyUI läuft.\n<\/earlier_conversation>/);
  assert.ok(prompt.endsWith('[Owner]\nWhat runs?'));
  assert.doesNotMatch(prompt, /already_done/);
});

test('renderPrompt: a fresh turn in the middle of a run lists what was already done', () => {
  const msgs: ChatMessage[] = [
    { role: 'system', content: 'S' },
    { role: 'user', content: 'Add a todo and remind me' },
    { role: 'assistant', content: 'Mache ich.', tool_calls: [call('a', 'todo_add', { text: 'Milch' })] },
    { role: 'tool', tool_call_id: 'a', content: '{"id":"td1"}' },
  ];
  const { prompt } = renderPrompt(msgs);
  assert.ok(prompt.startsWith('Add a todo and remind me'));
  assert.match(prompt, /<already_done_for_this_message>\nAtlas: Mache ich\.\n  Atlas called todo_add \{"text":"Milch"\}\n    result: \{"id":"td1"\}/);
  assert.match(prompt, /do not repeat calls/);
});

test('renderPrompt: long tool results in history are cut', () => {
  const msgs: ChatMessage[] = [
    { role: 'user', content: 'list' },
    { role: 'assistant', content: '', tool_calls: [call('x', 'file_list', {})] },
    { role: 'tool', tool_call_id: 'x', content: 'y'.repeat(2000) },
    { role: 'assistant', content: 'done' },
    { role: 'user', content: 'next' },
  ];
  const { system, prompt } = renderPrompt(msgs);
  assert.equal(system, '');
  assert.match(prompt, /… \(1600 more characters\)/);
});

/** the events Claude Code passes on for one streamed message */
function stream(asm: StepAssembler, events: unknown[]) {
  return events.map((e) => asm.push(e));
}

test('StepAssembler: text and tool calls from stream events, prefix stripped, usage summed', () => {
  const deltas: string[] = [];
  const asm = new StepAssembler((d) => deltas.push(d), 'mcp__atlas__');
  const done = stream(asm, [
    { type: 'message_start', message: { usage: { input_tokens: 12, cache_read_input_tokens: 3000, cache_creation_input_tokens: 100, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Ich starte ' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'die App.' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'mcp__atlas__app_start', input: {} } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"app":' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '"comfyui"}' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_2', name: 'mcp__atlas__todo_list', input: {} } },
    { type: 'content_block_stop', index: 2 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 42 } },
    { type: 'message_stop' },
  ]);
  assert.deepEqual(done.map((d, i) => (d ? i : -1)).filter((i) => i >= 0), [12]);
  assert.equal(deltas.join(''), 'Ich starte die App.');
  const r = asm.result();
  assert.equal(r.content, 'Ich starte die App.');
  assert.equal(r.finishReason, 'tool_calls');
  assert.deepEqual(r.toolCalls.map((c) => [c.id, c.name, c.arguments, c.error]), [
    ['toolu_1', 'app_start', { app: 'comfyui' }, undefined],
    ['toolu_2', 'todo_list', {}, undefined],
  ]);
  assert.deepEqual(r.usage, { promptTokens: 3112, completionTokens: 42, cachedTokens: 3000 });
});

test('StepAssembler: two text blocks are separated; end_turn is stop; bad JSON becomes a call error', () => {
  const deltas: string[] = [];
  const asm = new StepAssembler((d) => deltas.push(d), 'mcp__atlas__');
  stream(asm, [
    { type: 'message_start', message: { usage: { input_tokens: 5 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'Erstens.' } },
    { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 't', name: 'other_tool', input: {} } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"a":' } },
    { type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: 'Zweitens.' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } },
  ]);
  assert.equal(asm.finished, false);
  assert.equal(asm.push({ type: 'message_stop' }), true);
  const r = asm.result();
  assert.equal(r.content, 'Erstens.\n\nZweitens.');
  assert.equal(deltas.join(''), 'Erstens.\n\nZweitens.');
  assert.equal(r.finishReason, 'stop');
  assert.equal(r.toolCalls[0]!.name, 'other_tool');
  assert.deepEqual(r.toolCalls[0]!.arguments, {});
  assert.match(r.toolCalls[0]!.error!, /could not be read/);
});

test('StepAssembler: max_tokens maps to length', () => {
  const asm = new StepAssembler();
  stream(asm, [{ type: 'message_delta', delta: { stop_reason: 'max_tokens' } }, { type: 'message_stop' }]);
  assert.equal(asm.result().finishReason, 'length');
});

const base: ChatMessage[] = [
  { role: 'system', content: 'S' },
  { role: 'user', content: 'do two things' },
];

test('continuation: the next request answers the pending calls', () => {
  const next: ChatMessage[] = [
    ...base,
    { role: 'assistant', content: 'ok', tool_calls: [call('a', 'x', {}), call('b', 'y', { n: 1 })] },
    { role: 'tool', tool_call_id: 'a', content: '{"ok":true}' },
    { role: 'tool', tool_call_id: 'b', content: '{"error":"no"}' },
  ];
  const c = continuation(base, ['a', 'b'], JSON.parse(JSON.stringify(next)));
  assert.ok(c);
  assert.deepEqual([...c.results.entries()], [['a', '{"ok":true}'], ['b', '{"error":"no"}']]);
  assert.equal(c.note, undefined);
});

test('continuation: a trailing owner-side note travels with the results; a missing result becomes an error', () => {
  const next: ChatMessage[] = [
    ...base,
    { role: 'assistant', content: '', tool_calls: [call('a', 'x', {}), call('b', 'y', {})] },
    { role: 'tool', tool_call_id: 'a', content: 'r' },
    { role: 'user', content: '(No more tools.)' },
  ];
  const c = continuation(base, ['b', 'a'], next);
  assert.ok(c);
  assert.equal(c.note, '(No more tools.)');
  assert.match(c.results.get('b')!, /not run/);
});

test('continuation: anything else starts a new turn', () => {
  const answered: ChatMessage[] = [...base, { role: 'assistant', content: '', tool_calls: [call('a', 'x', {})] }, { role: 'tool', tool_call_id: 'a', content: 'r' }];
  assert.equal(continuation(base, [], answered), undefined, 'nothing pending');
  assert.equal(continuation(base, ['z'], answered), undefined, 'other call ids');
  const changed = JSON.parse(JSON.stringify(answered));
  changed[1].content = 'different owner message';
  assert.equal(continuation(base, ['a'], changed), undefined, 'history differs');
  assert.equal(continuation(base, ['a'], [...base, { role: 'user', content: 'new message' }]), undefined, 'a new owner message');
  assert.equal(continuation(base, ['a'], base), undefined, 'nothing new');
});

test('extractJson: plain, fenced and wrapped', () => {
  assert.equal(extractJson('{"a":1}'), '{"a":1}');
  assert.equal(extractJson('```json\n{"a":[1,2]}\n```'), '{"a":[1,2]}');
  assert.equal(extractJson('Here you go: {"b":"x"} — done'), '{"b":"x"}');
  assert.equal(extractJson('no json here'), null);
});

test('StepAssembler: the summary of the reasoning streams apart from the text', () => {
  const text: string[] = [], thoughts: string[] = [];
  const asm = new StepAssembler((t) => text.push(t), 'mcp__atlas__', (t) => thoughts.push(t));
  asm.push({ type: 'message_start', message: { usage: { input_tokens: 1, output_tokens: 1 } } } as never);
  asm.push({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } } as never);
  asm.push({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'weigh it' } } as never);
  asm.push({ type: 'content_block_stop', index: 0 } as never);
  asm.push({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } } as never);
  asm.push({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Go.' } } as never);
  assert.equal(thoughts.join(''), 'weigh it');
  assert.equal(text.join(''), 'Go.');
  assert.equal(asm.result().reasoning, 'weigh it');
  assert.equal(asm.result().content, 'Go.');
});

test('renderPrompt: another name for the assistant in a chat', () => {
  const { prompt } = renderPrompt([{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }], 'Assistant');
  assert.match(prompt, /Assistant: b/);
  assert.doesNotMatch(prompt, /Atlas/);
});
