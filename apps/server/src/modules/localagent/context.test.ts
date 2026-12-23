import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TokenCounter, compact, entriesChars, groups, shortenArguments } from './context.ts';
import type { Entry, Limits } from './context.ts';

const limits: Limits = { promptTokens: 10_000, high: 0.8, low: 0.5, keepRecent: 3 };

function conversation(steps: number, resultChars = 3000): Entry[] {
  const es: Entry[] = [
    { msg: { role: 'system', content: 'SYSTEM PROMPT' } },
    { msg: { role: 'user', content: 'TASK: fix the bug' } },
  ];
  for (let i = 0; i < steps; i++) {
    if (i === 2) es.push({ msg: { role: 'user', content: 'Owner: also keep the old API' }, meta: { owner: true } });
    es.push({
      msg: { role: 'assistant', content: `Step ${i}: reading`, tool_calls: [{ id: `c${i}`, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: `f${i}.ts`, extra: 'y'.repeat(i === 1 ? 900 : 5) }) } }] },
    });
    es.push({ msg: { role: 'tool', tool_call_id: `c${i}`, content: `f${i}.ts (100 lines)\n` + 'z'.repeat(resultChars) }, meta: { tool: 'read_file', brief: `read_file f${i}.ts`, ok: true } });
  }
  return es;
}

const counter = () => new TokenCounter(3);
const tokens = (es: Entry[]) => Math.ceil(entriesChars(es) / 3);

function assertPaired(es: Entry[]) {
  for (let i = 0; i < es.length; i++) {
    const m = es[i].msg;
    if (m.role !== 'tool') continue;
    let j = i - 1;
    while (j >= 0 && es[j].msg.role === 'tool') j--;
    assert.equal(es[j].msg.role, 'assistant', `tool result at ${i} has no call before it`);
    assert.ok(es[j].msg.tool_calls?.some((c) => c.id === m.tool_call_id), `tool result ${m.tool_call_id} does not answer the call before it`);
  }
}

test('under the high mark nothing changes', () => {
  const es = conversation(3, 500);
  const r = compact({ entries: es, fixedChars: 0, counter: counter(), limits });
  assert.equal(r.changed, false);
  assert.equal(r.entries, es);
});

test('compaction gets under the low mark, keeps system, task and recent steps whole', () => {
  const es = conversation(12);
  assert.ok(tokens(es) > limits.promptTokens * limits.high);
  const r = compact({ entries: es, fixedChars: 0, counter: counter(), limits, plan: '[x] read\n[ ] fix', changed: ['src/a.ts'] });
  assert.ok(r.changed);
  assert.ok(r.after <= limits.promptTokens * limits.low, `after ${r.after}`);
  assert.equal(r.entries[0].msg.content, 'SYSTEM PROMPT');
  assert.equal(r.entries[1].msg.content, 'TASK: fix the bug');
  const tail = r.entries.slice(-6);
  assert.deepEqual(tail, es.slice(-6), 'the last three steps are untouched');
  assertPaired(r.entries);
});

test('folded steps leave notes with the owner\'s words, the plan and changed files', () => {
  const r = compact({ entries: conversation(60, 600), fixedChars: 0, counter: counter(), limits, plan: '[x] read\n[ ] fix', changed: ['src/a.ts'] });
  const notes = r.entries[2];
  assert.ok(notes.meta?.notes);
  assert.match(notes.msg.content, /The owner wrote: Owner: also keep the old API/);
  assert.match(notes.msg.content, /read_file f0\.ts: ok/);
  assert.match(notes.msg.content, /\[ \] fix/);
  assert.match(notes.msg.content, /src\/a\.ts/);
});

test('a second compaction extends the existing notes instead of adding another', () => {
  const first = compact({ entries: conversation(60, 600), fixedChars: 0, counter: counter(), limits });
  const more = [...first.entries, ...conversation(60, 600).slice(2).map((e) => ({ ...e, msg: { ...e.msg, tool_call_id: e.msg.tool_call_id && 'n' + e.msg.tool_call_id, tool_calls: e.msg.tool_calls?.map((c) => ({ ...c, id: 'n' + c.id })) } }))];
  const second = compact({ entries: more, fixedChars: 0, counter: counter(), limits });
  assert.equal(second.entries.filter((e) => e.meta?.notes).length, 1);
  assert.match(second.entries[2].msg.content, /read_file f0\.ts: ok/);
  assertPaired(second.entries);
});

test('stubbing alone is used when it is enough', () => {
  const big = { ...limits, promptTokens: 20_000 };
  const es = conversation(11, 5000);
  const r = compact({ entries: es, fixedChars: 0, counter: counter(), limits: big });
  assert.ok(r.stubbed > 0);
  assert.equal(r.folded, 0);
  assert.match(r.entries[3].msg.content, /Old result removed to save context\. read_file f0\.ts: ok/);
});

test('one huge recent result is cut so the request still fits', () => {
  const es = conversation(2, 500);
  es.push({ msg: { role: 'assistant', content: '', tool_calls: [{ id: 'big', type: 'function', function: { name: 'run_command', arguments: '{"command":"npm test"}' } }] } });
  es.push({ msg: { role: 'tool', tool_call_id: 'big', content: 'q'.repeat(60_000) }, meta: { tool: 'run_command', ok: false } });
  const r = compact({ entries: es, fixedChars: 0, counter: counter(), limits });
  assert.ok(r.after <= limits.promptTokens, `after ${r.after}`);
  assert.equal(r.entries[1].msg.content, 'TASK: fix the bug');
});

test('big recent steps: fewer are protected so the result still gets under the low mark', () => {
  const es = conversation(6, 600);
  for (let i = 0; i < 4; i++) {
    es.push({ msg: { role: 'assistant', content: '', tool_calls: [{ id: `r${i}`, type: 'function', function: { name: 'read_file', arguments: `{"path":"big${i}.ts"}` } }] } });
    es.push({ msg: { role: 'tool', tool_call_id: `r${i}`, content: 'b'.repeat(5500) }, meta: { tool: 'read_file', brief: `read_file big${i}.ts`, ok: true } });
  }
  const r = compact({ entries: es, fixedChars: 0, counter: counter(), limits });
  assert.ok(r.before > limits.promptTokens * limits.high);
  assert.ok(r.after <= limits.promptTokens * limits.low, `after ${r.after}`);
  assert.equal(r.entries.at(-1)!.msg.content, 'b'.repeat(5500), 'the newest result stays whole');
  assert.equal(r.entries.filter((e) => e.msg.content === 'b'.repeat(5500)).length, 2, 'only the last two big results are kept');
  assertPaired(r.entries);
});

test('the floor stops a compaction from repeating on every step', () => {
  const es = conversation(12);
  const first = compact({ entries: es, fixedChars: 0, counter: counter(), limits });
  const floor = first.after + limits.promptTokens * 0.15;
  const grown = [...first.entries, { msg: { role: 'user' as const, content: 'x'.repeat(3000) } }];
  const again = compact({ entries: grown, fixedChars: 0, counter: counter(), limits: { ...limits, high: 0.3 }, floor });
  assert.equal(again.changed, false);
});

test('fixed characters (tool schemas) count towards the size', () => {
  const es = conversation(3, 500);
  const r = compact({ entries: es, fixedChars: 30_000, counter: counter(), limits });
  assert.equal(r.changed, true);
});

test('long arguments of old calls are shortened but stay valid JSON', () => {
  const raw = JSON.stringify({ path: 'a.ts', content: 'c'.repeat(5000) });
  const out = shortenArguments(raw);
  assert.ok(out.length < 400);
  assert.equal(JSON.parse(out).path, 'a.ts');
  assert.equal(shortenArguments('{"path":"a"}'), '{"path":"a"}');
});

test('groups keep a call with its results', () => {
  const gs = groups(conversation(3, 10));
  assert.deepEqual(gs.map((g) => g.map((e) => e.msg.role).join('+')), ['assistant+tool', 'assistant+tool', 'user', 'assistant+tool']);
});

test('token counter calibrates towards the server count', () => {
  const c = new TokenCounter(3.2);
  c.calibrate(40_000, 10_000);
  assert.ok(c.charsPerToken > 3.2 && c.charsPerToken < 4);
  c.calibrate(100, 10); // too small to trust
  c.calibrate(40_000, 1_000); // implausible
  assert.ok(c.charsPerToken < 4);
});
