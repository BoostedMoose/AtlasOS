import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { dayFolders, readGrowth, readThreadNames, recentRollouts, RolloutParser } from './rollout.ts';
import type { RolloutChange, TrackedFile } from './rollout.ts';
import { tempDir } from '../../testing/temp.ts';

const ID = '01a00000-1111-7222-8333-444455556666';
const line = (o: object) => JSON.stringify(o) + '\n';
const meta = (extra: object = {}) => line({
  timestamp: '2026-11-27T21:38:45.785Z', ordinal: 0, type: 'session_meta',
  payload: { session_id: ID, id: ID, timestamp: '2026-11-27T21:38:01.099Z', cwd: 'P:\\dev\\proj', originator: 'codex_vscode', source: 'vscode', thread_source: 'user', ...extra },
});

const modern = [
  meta(),
  line({ timestamp: '2026-11-27T21:38:45.786Z', ordinal: 1, type: 'event_msg', payload: { type: 'task_started', turn_id: 't1' } }),
  line({ timestamp: '2026-11-27T21:38:46.679Z', ordinal: 2, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>…' }] } }),
  line({ timestamp: '2026-11-27T21:38:46.680Z', ordinal: 3, type: 'turn_context', payload: { turn_id: 't1', model: 'gpt-6-luna', approval_policy: 'on-request' } }),
  line({ timestamp: '2026-11-27T21:38:46.713Z', ordinal: 4, type: 'event_msg', payload: { type: 'item_completed', thread_id: ID, item: { type: 'UserMessage', id: 'item-1', content: [{ type: 'text', text: 'Check the repo', text_elements: [] }] } } }),
  line({ timestamp: '2026-11-27T21:38:49.796Z', ordinal: 5, type: 'event_msg', payload: { type: 'item_completed', item: { type: 'Reasoning', id: 'rs_1', summary_text: [], raw_content: [] } } }),
  line({ timestamp: '2026-11-27T21:38:51.520Z', ordinal: 6, type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'item-2', content: [{ type: 'Text', text: 'Reading notes first.' }], phase: 'commentary' } } }),
  'this is not json\n',
  line({ timestamp: '2026-11-27T21:38:54.805Z', ordinal: 8, type: 'response_item', payload: { type: 'custom_tool_call', call_id: 'call_a', name: 'exec', input: 'await tools.exec_command({cmd:"rg --files"})' } }),
  line({ timestamp: '2026-11-27T21:38:59.252Z', ordinal: 9, type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'call_a', output: [{ type: 'input_text', text: 'Script completed\n' }, { type: 'input_text', text: 'a.md' }] } }),
  line({ timestamp: '2026-11-27T21:39:00.000Z', ordinal: 10, type: 'event_msg', payload: { type: 'item_completed', item: { type: 'FileChange', id: 'exec-1', changes: { 'P:\\dev\\proj\\docs\\a.md': { type: 'add', content: '#' } }, status: 'failed', stderr: 'Failed to write file' } } }),
  line({ timestamp: '2026-11-27T21:39:01.000Z', ordinal: 11, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 100, output_tokens: 20 } } } }),
  line({ timestamp: '2026-11-27T21:39:02.000Z', ordinal: 12, type: 'event_msg', payload: { type: 'task_complete', turn_id: 't1' } }),
].join('');

const items = (cs: RolloutChange[]) => cs.filter((c): c is Extract<RolloutChange, { kind: 'item' }> => c.kind === 'item').map((c) => c.item);

test('a current rollout becomes meta, items, turn state and usage', () => {
  const p = new RolloutParser();
  const cs = p.feed(modern);
  assert.equal(p.meta?.id, ID);
  assert.equal(p.meta?.cwd, 'P:\\dev\\proj');
  assert.equal(p.meta?.subagent, false);
  assert.equal(p.meta?.originator, 'codex_vscode');
  assert.equal(p.bad, 1);
  assert.equal(p.open, false);
  const it = items(cs);
  assert.deepEqual(it.map((i) => [i.type, i.text ?? i.tool?.name]), [
    ['user', 'Check the repo'],
    ['assistant', 'Reading notes first.'],
    ['tool', 'exec'],
    ['tool', 'exec'],
    ['tool', 'apply_patch'],
  ]);
  const [, , call, done, patch] = it;
  assert.equal(call.id, done.id, 'the output updates the call item');
  assert.equal(call.tool?.status, 'running');
  assert.equal(done.tool?.status, 'ok');
  assert.match(done.tool?.output ?? '', /a\.md/);
  assert.equal(patch.tool?.status, 'error');
  assert.deepEqual(patch.tool?.files, ['P:\\dev\\proj\\docs\\a.md']);
  assert.ok(it.every((i) => i.turn === 1));
  assert.deepEqual(cs.find((c) => c.kind === 'usage'), { kind: 'usage', inputTokens: 100, outputTokens: 20 });
  assert.deepEqual(cs.find((c) => c.kind === 'model'), { kind: 'model', model: 'gpt-6-luna' });
});

test('lines split across reads are joined, ids are stable', () => {
  const p = new RolloutParser();
  const out: RolloutChange[] = [];
  for (let i = 0; i < modern.length; i += 37) out.push(...p.feed(modern.slice(i, i + 37)));
  const whole = items(new RolloutParser().feed(modern));
  assert.deepEqual(items(out).map((i) => i.id), whole.map((i) => i.id));
  assert.ok(whole[0].id.startsWith(`cx-${ID}-`));
});

test('an open turn is reported as open', () => {
  const p = new RolloutParser();
  p.feed(modern.split('\n').slice(0, 7).join('\n') + '\n');
  assert.equal(p.open, true);
});

test('sub-agent and guardian sessions are marked', () => {
  const a = new RolloutParser();
  a.feed(meta({ source: { subagent: { other: 'guardian' } }, parent_thread_id: 'x', thread_source: 'guardian_review' }));
  assert.equal(a.meta?.subagent, true);
});

test('older rollouts (event_msg user_message, exec_command_end) still read', () => {
  const p = new RolloutParser();
  const cs = p.feed([
    meta(),
    line({ timestamp: '2025-01-01T00:00:00Z', type: 'event_msg', payload: { type: 'user_message', message: 'fix it' } }),
    line({ timestamp: '2025-01-01T00:00:01Z', type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: '{"command":["ls"]}', call_id: 'c1' } }),
    line({ timestamp: '2025-01-01T00:00:02Z', type: 'event_msg', payload: { type: 'exec_command_end', call_id: 'c1', command: ['ls'], exit_code: 2, aggregated_output: 'nope' } }),
    line({ timestamp: '2025-01-01T00:00:03Z', type: 'event_msg', payload: { type: 'agent_message', message: 'done' } }),
  ].join(''));
  const it = items(cs);
  assert.deepEqual(it.map((i) => i.type), ['user', 'tool', 'tool', 'assistant']);
  assert.equal(it[1].id, it[2].id);
  assert.equal(it[2].tool?.status, 'error');
  assert.deepEqual(it[2].tool?.input, { command: ['ls'] });
});

test('files are read incrementally, rewritten files start over, long files from their tail', () => {
  const dir = tempDir('atlas-rollout-');
  try {
    const file = join(dir, 'rollout-x.jsonl');
    const half = modern.indexOf('\n', modern.length / 2) + 1;
    writeFileSync(file, modern.slice(0, half) + '{"partial');
    const t: TrackedFile = { path: file, offset: 0, parser: new RolloutParser(), decoder: new StringDecoder('utf8'), skip: false };
    const first = readGrowth(t, statSync(file).size);
    assert.ok(items(first).length >= 1);
    appendFileSync(file, ' broken\n' + modern.slice(half));
    const second = readGrowth(t, statSync(file).size);
    assert.equal(t.offset, statSync(file).size);
    assert.equal(t.parser.bad, 2, 'the broken line and the stray line are skipped');
    assert.deepEqual(items([...first, ...second]).map((i) => i.id).filter((v, i, a) => a.indexOf(v) === i), items(new RolloutParser().feed(modern)).map((i) => i.id).filter((v, i, a) => a.indexOf(v) === i));
    assert.deepEqual(readGrowth(t, statSync(file).size), []);

    writeFileSync(file, meta());
    readGrowth(t, statSync(file).size);
    assert.equal(t.offset, statSync(file).size);

    const big = join(dir, 'rollout-big.jsonl');
    const filler = line({ timestamp: '2026-11-27T21:40:00Z', type: 'response_item', payload: { type: 'reasoning', encrypted_content: 'x'.repeat(4000) } });
    writeFileSync(big, meta() + filler.repeat(700) + line({ timestamp: '2026-11-27T21:41:00Z', ordinal: 99999, type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'last', content: [{ type: 'Text', text: 'tail' }] } } }));
    const tb: TrackedFile = { path: big, offset: 0, parser: new RolloutParser(), decoder: new StringDecoder('utf8'), skip: false };
    const got = readGrowth(tb, statSync(big).size);
    assert.equal(tb.parser.meta?.id, ID);
    assert.deepEqual(items(got).map((i) => i.text), ['tail']);
    assert.equal(tb.parser.bad, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('recent rollouts are found in day folders, newest first', () => {
  const root = tempDir('atlas-sessions-');
  try {
    const now = Date.now();
    const [today] = dayFolders(root, now, 0);
    mkdirSync(today, { recursive: true });
    writeFileSync(join(today, 'rollout-a.jsonl'), meta());
    writeFileSync(join(today, 'rollout-b.jsonl'), meta());
    writeFileSync(join(today, 'other.txt'), 'x');
    const old = (now - 3 * 86_400_000) / 1000;
    utimesSync(join(today, 'rollout-a.jsonl'), old, old);
    const found = recentRollouts(root, now, 86_400_000, 10);
    assert.deepEqual(found.map((f) => f.path), [join(today, 'rollout-b.jsonl')]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('thread names: last entry wins, bad lines skipped', () => {
  const dir = tempDir('atlas-index-');
  try {
    const f = join(dir, 'session_index.jsonl');
    writeFileSync(f, line({ id: 'a', thread_name: 'One' }) + 'garbage\n' + line({ id: 'a', thread_name: 'Two' }) + line({ id: 'b', thread_name: '' }));
    const names = readThreadNames(f);
    assert.equal(names.get('a'), 'Two');
    assert.equal(names.has('b'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
