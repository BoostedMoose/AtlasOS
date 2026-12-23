import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChatAssembler, sseData, TagFilter } from './stream.ts';

async function* bytes(parts: string[]) {
  const enc = new TextEncoder();
  for (const p of parts) yield enc.encode(p);
}

const collect = async (parts: string[]) => {
  const out: string[] = [];
  for await (const d of sseData(bytes(parts))) out.push(d);
  return out;
};

test('SSE: events split across chunks, CRLF, comments, [DONE]', async () => {
  const out = await collect(['data: {"a"', ':1}\r\n\r\n: keep-alive\n\ndata: {"b":2}\n', '\ndata: [DONE]\n\ndata: {"c":3}\n\n']);
  assert.deepEqual(out, ['{"a":1}', '{"b":2}']);
});

test('SSE: last event without blank line, multi-byte characters split', async () => {
  const enc = new TextEncoder().encode('data: {"t":"über"}\n');
  const a = enc.slice(0, 14);
  const b = enc.slice(14);
  const out: string[] = [];
  async function* gen() { yield a; yield b; }
  for await (const d of sseData(gen())) out.push(d);
  assert.deepEqual(out, ['{"t":"über"}']);
});

const chunk = (delta: object, finish: string | null = null) => ({ choices: [{ index: 0, delta, finish_reason: finish }] });

test('tool calls assembled from deltas, two calls, usage and timings', () => {
  const deltas: string[] = [];
  const asm = new ChatAssembler((t) => deltas.push(t));
  asm.push(chunk({ role: 'assistant', content: null }));
  asm.push(chunk({ reasoning_content: 'The owner wants ' }));
  asm.push(chunk({ reasoning_content: 'two things.' }));
  asm.push(chunk({ content: 'Mache ich.' }));
  asm.push(chunk({ tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'reminder_set', arguments: '{' } }] }));
  asm.push(chunk({ tool_calls: [{ index: 0, function: { arguments: '"when":"2026-12-22T09:00",' } }] }));
  asm.push(chunk({ tool_calls: [{ index: 0, function: { arguments: '"text":"Footprint"}' } }] }));
  asm.push(chunk({ tool_calls: [{ index: 1, id: 'c2', type: 'function', function: { name: 'app_start', arguments: '{"app":' } }] }));
  asm.push(chunk({ tool_calls: [{ index: 1, function: { arguments: '"comfyui"}' } }] }));
  asm.push(chunk({}, 'tool_calls'));
  asm.push({ choices: [], usage: { prompt_tokens: 269, completion_tokens: 92 }, timings: { predicted_per_second: 11.1, prompt_per_second: 120, cache_n: 0 } });
  const r = asm.result();
  assert.equal(r.content, 'Mache ich.');
  assert.deepEqual(deltas, ['Mache ich.']);
  assert.equal(r.reasoning, 'The owner wants two things.');
  assert.equal(r.finishReason, 'tool_calls');
  assert.equal(r.toolCalls.length, 2);
  assert.deepEqual(r.toolCalls[0], { id: 'c1', name: 'reminder_set', arguments: { when: '2026-12-22T09:00', text: 'Footprint' }, raw: '{"when":"2026-12-22T09:00","text":"Footprint"}' });
  assert.deepEqual(r.toolCalls[1].arguments, { app: 'comfyui' });
  assert.deepEqual(r.usage, { promptTokens: 269, completionTokens: 92, cachedTokens: undefined });
  assert.equal(r.timings?.predictedPerSec, 11.1);
});

test('broken tool arguments come back with an error, not a throw', () => {
  const asm = new ChatAssembler();
  asm.push(chunk({ tool_calls: [{ index: 0, id: 'x', function: { name: 'agent_dispatch', arguments: '{"project":"vinet-arm","task":"fix the te' } }] }));
  asm.push(chunk({}, 'length'));
  const r = asm.result();
  assert.equal(r.toolCalls.length, 1);
  assert.match(r.toolCalls[0].error ?? '', /cut off/);
  assert.equal(r.finishReason, 'length');
});

test('<think> in the content is reasoning, also when split across deltas', () => {
  const deltas: string[] = [];
  const asm = new ChatAssembler((t) => deltas.push(t));
  for (const piece of ['<thi', 'nk>let me', ' see</th', 'ink>\n\nHallo ', '<b>Welt</b>']) asm.push(chunk({ content: piece }));
  const r = asm.result();
  assert.equal(r.reasoning, 'let me see');
  assert.equal(r.content, 'Hallo <b>Welt</b>');
  assert.equal(deltas.join(''), '\n\nHallo <b>Welt</b>');
});

test('reasoning without an opening tag (template opened it)', () => {
  const f = new TagFilter();
  f.push('I should list the agents.</think>Es laufen zwei Agenten.');
  f.finish();
  assert.equal(f.reasoning, 'I should list the agents.');
  assert.equal(f.visible, 'Es laufen zwei Agenten.');
});

test('<tool_call> blocks written as text become tool calls', () => {
  const asm = new ChatAssembler();
  for (const piece of ['Ich schaue nach.\n<tool', '_call>\n{"name": "agent_list", "arguments": {"all": true}}\n</tool_call>']) asm.push(chunk({ content: piece }));
  const r = asm.result();
  assert.equal(r.content, 'Ich schaue nach.');
  assert.equal(r.toolCalls.length, 1);
  assert.equal(r.toolCalls[0].name, 'agent_list');
  assert.deepEqual(r.toolCalls[0].arguments, { all: true });
});

test('a server error inside the stream throws', () => {
  const asm = new ChatAssembler();
  assert.throws(() => asm.push({ error: { message: 'boom' } }), /boom/);
});

test('non-streamed message is accepted too', () => {
  const asm = new ChatAssembler();
  asm.push({ choices: [{ message: { content: 'ok', tool_calls: [{ id: 'a', function: { name: 'x', arguments: { a: 1 } } }] }, finish_reason: 'stop' }] });
  const r = asm.result();
  assert.equal(r.content, 'ok');
  assert.deepEqual(r.toolCalls[0].arguments, { a: 1 });
});

test('reasoning streams on its own channel, from the separate field and from <think> tags', () => {
  for (const chunks of [[chunk({ reasoning_content: 'a b' }), chunk({ content: 'Yes.' })], [chunk({ content: '<think>a' }), chunk({ content: ' b</think>Yes.' })]]) {
    const text: string[] = [], thoughts: string[] = [];
    const asm = new ChatAssembler((t) => text.push(t), (t) => thoughts.push(t));
    for (const c of chunks) asm.push(c);
    asm.push(chunk({}, 'stop'));
    const r = asm.result();
    assert.equal(r.reasoning?.trim(), 'a b');
    assert.equal(thoughts.join('').trim(), 'a b');
    assert.equal(r.content.trim(), 'Yes.');
    assert.equal(text.join('').trim(), 'Yes.');
  }
});
