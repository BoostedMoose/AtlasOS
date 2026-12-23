// What the map learns about Claude Code sessions started elsewhere, with hooks and without: their steps, and their
// subagents, which write files of their own and often work on while the session waits.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { AtlasEvent } from '@atlas/protocol';
import { Db } from '../../kernel/db.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import type { Services } from '../../kernel/services.ts';
import { Store } from '../../kernel/store.ts';
import { tempDir } from '../../testing/temp.ts';
import { activityOf } from '../agents/activity.ts';
import agentsModule from '../agents/index.ts';
import { Observer, observedId } from './observer.ts';
import { parseLine } from './transcript.ts';

const cwd = resolve('/dev-demo');
const stops: (() => void | Promise<void>)[] = [];
after(async () => { for (const f of stops) await f(); });
let count = 0;

async function world() {
  const uuid = `0a1b2c3d-1111-4222-8333-${String(++count).padStart(12, '0')}`;
  const dir = tempDir('subagents-'), root = join(dir, 'projects'), file = join(root, 'p', `${uuid}.jsonl`), subs = join(root, 'p', uuid, 'subagents');
  mkdirSync(subs, { recursive: true });
  const db = new Db(join(dir, 'a.db')), store = new Store(db);
  const services: Partial<Services> = {};
  const ctx = (id: string) => ({
    id, db, store, config: { value: { places: [], providers: {} }, onChange() {} }, log: { info() {}, warn: (...a: unknown[]) => assert.fail(a.join(' ')), error() {} },
    action() {}, provide: (n: keyof Services, impl: unknown) => { (services as Record<string, unknown>)[n] = impl; }, use: (n: keyof Services) => services[n], onStop: (f: () => void) => stops.push(f),
  }) as unknown as ModuleContext;
  await agentsModule.setup(ctx('agents'));
  const events: AtlasEvent[] = [];
  store.on('agent.tool', (e) => events.push(e));
  let n = 0;
  const write = (to: string, o: object) => {
    appendFileSync(to, `${JSON.stringify({ uuid: `u${++n}`, sessionId: uuid, cwd, entrypoint: 'cli', timestamp: new Date().toISOString(), ...o })}\n`);
    utimesSync(to, new Date(), new Date(Date.now() + n)); // two writes within one tick are two
  };
  const main = (type: string, content: unknown) => write(file, { type, message: { role: type, content } });
  const call = (id: string, name: string, input: object) => main('assistant', [{ type: 'tool_use', id, name, input }]);
  const result = (id: string, content: string, is_error = false) => main('user', [{ type: 'tool_result', tool_use_id: id, content, is_error }]);
  const sub = (agent: string, call: string, description: string) => {
    writeFileSync(join(subs, `agent-${agent}.meta.json`), JSON.stringify({ agentType: 'general-purpose', description, toolUseId: call }));
    const to = join(subs, `agent-${agent}.jsonl`);
    return {
      says: (text: string) => write(to, { type: 'assistant', isSidechain: true, message: { role: 'assistant', content: [{ type: 'text', text }] } }),
      call: (id: string, name: string, input: object) => write(to, { type: 'assistant', isSidechain: true, message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } }),
      result: (id: string, content: string) => write(to, { type: 'user', isSidechain: true, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] } }),
      silent: (ms: number) => utimesSync(to, new Date(), new Date(Date.now() - ms)),
    };
  };
  const over = (task: string, id: string, status = 'completed') => write(file, {
    type: 'queue-operation', operation: 'enqueue',
    content: `<task-notification>\n<task-id>${task}</task-id>\n<tool-use-id>${id}</tool-use-id>\n<output-file>C:\\x.output</output-file>\n<status>${status}</status>\n<summary>says <status>failed</status></summary>\n</task-notification>`,
  });
  writeFileSync(file, '');
  main('user', 'Build it');
  const o = new Observer(ctx('claude'), root, new Set());
  const session = observedId(uuid);
  return {
    store, o, events, main, call, result, sub, over, session,
    scan: () => o.scan(false),
    hook: (name: string, over: Record<string, unknown> = {}) => o.hook({ hook_event_name: name, session_id: uuid, transcript_path: file, cwd, ...over }),
    agent: () => store.things.get(`agent:${session}`),
    helper: (id: string) => store.things.get(`subagent:${session}/${session}-${id}`),
  };
}
const LAUNCH = 'Async agent launched successfully.';
const pause = () => new Promise((r) => setTimeout(r, 600));

test('without hooks the transcript tells every step, with files and lines', async () => {
  const w = await world();
  w.scan();
  w.call('t1', 'Edit', { file_path: 'src/motion.c', old_string: 'a', new_string: 'a\nb' });
  w.scan();
  assert.deepEqual(w.events.map((e) => [e.text, e.data]), [['Edit motion.c', { session: w.session, tool: 'Edit', files: [join(cwd, 'src', 'motion.c')], verb: 'edit', add: 1, del: 0 }]]);
  await pause();
  assert.deepEqual([w.agent()!.summary, w.agent()!.attrs.edits, w.agent()!.attrs.file, w.agent()!.attrs.cwd, w.agent()!.attrs.startedBy], ['Edit motion.c', 1, join(cwd, 'src', 'motion.c'), cwd, 'owner']);
  w.result('t1', 'String to replace not found', true);
  w.scan();
  await pause();
  assert.equal(w.agent()!.attrs.edits, 0, 'an edit that failed is none');
});

test('with hooks a step is told once', async () => {
  const w = await world();
  w.scan();
  w.hook('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test -- --token hunter2' }, tool_use_id: 't1' });
  w.call('t1', 'Bash', { command: 'npm test -- --token hunter2' });
  w.scan();
  assert.deepEqual(w.events.map((e) => e.text), ['Bash npm test']);
  assert.ok(!JSON.stringify([w.events, w.agent()]).includes('hunter2'));
});

test('subagents in the background: at work while their session waits, over when Claude Code says so', async () => {
  const w = await world();
  w.scan();
  w.call('t1', 'Agent', { description: 'Map: engine', prompt: 'long' });
  w.call('t2', 'Agent', { description: 'Map: links', prompt: 'long' });
  w.scan();
  assert.deepEqual(w.events.map((e) => e.data!.sub), ['t1', 't2'].map((t) => `subagent:${w.session}/${w.session}-${t}`));
  const a = w.sub('aaa1', 't1', 'Map: engine'), b = w.sub('bbb2', 't2', 'Map: links');
  w.result('t1', LAUNCH);
  w.result('t2', LAUNCH);
  a.call('s1', 'Write', { file_path: 'engine.ts', content: 'a\nb' });
  b.call('s2', 'Grep', { pattern: 'anchor' });
  w.hook('Stop');
  w.scan();
  const last = w.events.slice(-2).map((e) => [e.thing, e.text, e.data!.sub, e.data!.add]);
  assert.deepEqual(last, [
    [`agent:${w.session}`, 'Write engine.ts', `subagent:${w.session}/${w.session}-t1`, 2], [`agent:${w.session}`, 'Grep dev-demo', `subagent:${w.session}/${w.session}-t2`, undefined],
  ]);
  await pause();
  assert.deepEqual([w.helper('t1')!.name, w.helper('t1')!.state, w.helper('t1')!.summary, w.helper('t1')!.parent], ['Map: engine', 'running', 'Write engine.ts', `agent:${w.session}`]);
  assert.deepEqual([w.agent()!.state, w.agent()!.summary, w.agent()!.attrs.edits], ['running', '2 subagents at work', 1]);

  w.over('aaa1', 't1');
  w.over('bbb2', 't2', 'failed');
  w.scan();
  assert.deepEqual([w.helper('t1')!.attrs.state, w.helper('t2')!.attrs.state], ['done', 'failed']);
  w.scan();
  assert.equal(w.agent()!.state, 'idle');
});

test('opened in the browser, the steps say which subagents work and how the others ended, and hold what they said', async () => {
  const w = await world();
  w.scan();
  for (const [t, name] of [['t1', 'At work'], ['t2', 'Over'], ['t3', 'Stopped']]) { w.call(t, 'Agent', { description: name }); w.result(t, LAUNCH); }
  w.sub('a1', 't1', 'At work').says('Still looking.');
  w.sub('a2', 't2', 'Over').says('Found it.');
  w.over('a2', 't2', 'failed');
  w.over('a3', 't3', 'stopped');
  w.scan();
  w.o.watch(w.session);
  const step = (id: string) => w.store.item(`${w.session}-${id}`)!;
  assert.deepEqual(['t1', 't2', 't3'].map((t) => step(t).subagent?.state), ['running', 'failed', 'stopped']);
  const said = () => w.store.items(w.session).filter((i) => i.type === 'assistant').map((i) => [i.text, i.parentItem]);
  assert.deepEqual(said(), [['Still looking.', step('t1').id], ['Found it.', step('t2').id]]);
  w.over('a1', 't1');
  w.scan();
  assert.equal(step('t1').subagent?.state, 'done', 'while it is watched');
});

test('a subagent the session waits for ends with its call; one started by a subagent is there, too', async () => {
  const w = await world();
  w.scan();
  w.call('t1', 'Task', { description: 'Look around' });
  w.scan();
  const a = w.sub('aaa1', 't1', 'Look around');
  a.call('s1', 'Agent', { description: 'Deeper' });
  w.scan();
  assert.deepEqual([w.helper('s1')!.name, w.helper('s1')!.parent], ['Deeper', `agent:${w.session}`]);
  a.result('s1', 'Found it.');
  w.result('t1', 'Report');
  w.scan();
  assert.deepEqual([w.helper('s1')!.attrs.state, w.helper('t1')!.attrs.state], ['done', 'done']);
});

test('hooks of a subagent are its own steps; what the session waits for stays', async () => {
  const w = await world();
  w.scan();
  w.hook('PreToolUse', { tool_name: 'Agent', tool_input: { description: 'Helper' }, tool_use_id: 't1' });
  w.sub('aaa1', 't1', 'Helper').call('s1', 'Read', { file_path: 'a.ts' });
  w.hook('PreToolUse', { tool_name: 'Read', tool_input: { file_path: 'a.ts' }, tool_use_id: 's1', agent_id: 'aaa1' });
  assert.deepEqual([w.events.length, w.events.at(-1)!.data!.sub], [2, `subagent:${w.session}/${w.session}-t1`]);
  await pause();
  assert.equal(w.agent()!.summary, 'Agent Helper');
  w.hook('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Which?' }] }, tool_use_id: 't2' });
  w.hook('PreToolUse', { tool_name: 'Read', tool_input: { file_path: 'b.ts' }, tool_use_id: 's2', agent_id: 'aaa1' });
  assert.equal(w.agent()!.state, 'waiting');
  w.hook('SessionEnd');
  assert.equal(w.helper('t1')!.attrs.state, 'done');
});

test('AtlasOS starts while they work: they are found from their files; ended and silent ones are not', async () => {
  const w = await world();
  for (const [t, name] of [['t1', 'At work'], ['t2', 'Over'], ['t3', 'Gone']]) { w.call(t, 'Agent', { description: name }); w.result(t, LAUNCH); }
  w.sub('a1', 't1', 'At work').call('s1', 'Edit', { file_path: 'x.ts', old_string: 'a', new_string: 'b' });
  w.sub('a2', 't2', 'Over').call('s2', 'Read', { file_path: 'y.ts' });
  w.over('a2', 't2');
  const gone = w.sub('a3', 't3', 'Gone');
  gone.call('s3', 'Read', { file_path: 'z.ts' });
  gone.silent(11 * 60_000);
  w.o.scan(true);
  assert.equal(w.events.length, 0, 'what happened before is no news');
  assert.deepEqual([w.helper('t1')?.name, w.helper('t2'), w.helper('t3')], ['At work', undefined, undefined]);
  await pause();
  assert.deepEqual([w.helper('t1')!.summary, w.agent()!.attrs.edits], ['Edit x.ts', 1]);
});

test('a subagent nobody hears of again does not keep its session at work for good', async (t) => {
  const real = Date.now;
  t.after(() => { Date.now = real; });
  // without a result, on another machine, and after a sleep so long that the transcript is not listed any more
  for (const [output, hours] of [[undefined, 2], ['Remote agent launched successfully.', 2], [undefined, 5 * 24]] as const) {
    const w = await world();
    w.scan();
    w.hook('PreToolUse', { tool_name: 'Agent', tool_input: { description: 'Lost' }, tool_use_id: 't1' });
    w.call('t1', 'Agent', { description: 'Lost' });
    if (output) w.result('t1', output);
    w.hook('Stop');
    w.scan();
    const state = () => { const s = w.store.sessions.get(w.session)!; return [s.state, s.step, activityOf(w.store).working(w.session)]; };
    assert.deepEqual(state(), ['running', '1 subagent at work', 1]);
    Date.now = () => real() + 50 * 60_000;
    w.scan();
    assert.equal(state()[0], 'running', 'a long silence alone is no end');
    Date.now = () => real() + hours * 3600_000;
    w.scan();
    assert.deepEqual(state(), ['idle', 'idle', 0], `${output} after ${hours} h`);
    Date.now = real;
  }
});

test('a note about the end of a task is read from its head only', () => {
  const [s] = parseLine(JSON.stringify({ type: 'user', uuid: 'x', timestamp: '2026-12-23T00:00:00Z', message: { role: 'user', content: '<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n<summary><status>failed</status></summary></task-notification>' } }), {});
  assert.deepEqual(s, { kind: 'ended', task: 'a1', ts: Date.parse('2026-12-23T00:00:00Z'), ok: true });
});
