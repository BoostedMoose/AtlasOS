// The loop against a scripted model: tool calls, bad arguments, denials, the nudge, idle and resume.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Item, Json, Session } from '@atlas/protocol';
import type { ChatMessage, ChatResult, LocalModel, RunContext, ToolRequest } from '../../kernel/services.ts';
import { LocalSession, answerOpenCalls, splitThinking } from './agent.ts';
import { detectShell } from './shell.ts';
import { tempDir } from '../../testing/temp.ts';

type Step = Partial<ChatResult> & { calls?: [string, Record<string, Json>, string?][] };

function fakeModel(script: Step[], seen: ChatMessage[][]): LocalModel {
  let n = 0;
  return {
    available: () => true,
    async chat(req) {
      seen.push(req.messages.map((m) => ({ ...m })));
      const s = script[n++];
      if (!s) return new Promise(() => {}) as never;
      return {
        content: s.content ?? '',
        reasoning: s.reasoning,
        toolCalls: (s.calls ?? []).map(([name, args, error], i) => ({ id: `t${n}_${i}`, name, arguments: error ? {} : args, raw: error ? '{"path": "a.ts", ' : JSON.stringify(args), error })),
        usage: { promptTokens: 1000, completionTokens: 50 },
        finishReason: s.finishReason,
      };
    },
    utility: async () => null,
  };
}

function fakeRun(cwd: string, decide: (t: ToolRequest) => boolean, resume?: string) {
  const items: Item[] = [];
  const asked: ToolRequest[] = [];
  const session: Session = { id: 's-test', provider: 'local', cwd, title: 't', state: 'running', controllable: true, startedAt: 0, updatedAt: 0 };
  const run: RunContext = {
    session, task: 'Fix add() in a.ts', prompt: 'Fix add() in a.ts', cwd, resume, signal: new AbortController().signal,
    emit: (i) => { const item = { id: i.id ?? `i${items.length}`, session: 's-test', turn: 1, ts: Date.now(), type: i.type, text: i.text, tool: i.tool } as Item; items.push(item); return item; },
    update: () => {},
    patch: (f) => Object.assign(session, f),
    permit: async (t) => { asked.push(t); return decide(t) ? { allow: true } : { allow: false, reason: 'The owner denied this.' }; },
  };
  return { run, items, asked, session };
}

const waitFor = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 10)); }
};

function setup() {
  const cwd = tempDir('localagent-');
  writeFileSync(join(cwd, 'a.ts'), 'export function add(a: number, b: number) {\r\n  return a - b;\r\n}\r\n');
  return { cwd, dir: tempDir('localagent-data-') };
}

const deps = (model: LocalModel, dir: string) => ({
  model: () => model, dir, contextTokens: 32768, shell: detectShell(), env: process.env, log: { info() {}, warn() {}, error() {} },
});

test('reads, recovers from bad arguments, edits, is held to a check, finishes', async () => {
  const { cwd, dir } = setup();
  const seen: ChatMessage[][] = [];
  const model = fakeModel([
    { reasoning: 'look first', calls: [['read_file', { path: 'a.ts' }]] },
    { calls: [['edit_file', {}, 'Unexpected end of JSON input']] },
    { content: 'Fixing.', calls: [['edit_file', { path: 'a.ts', old_text: '  return a - b;', new_text: '  return a + b;' }]] },
    { calls: [['finish', { summary: 'done' }]] },
    { calls: [['run_command', { command: 'echo checked' }]] },
    { calls: [['finish', { summary: 'Fixed add() in a.ts; echo ran.' }]] },
  ], seen);
  const { run, items, asked } = fakeRun(cwd, () => true);
  const s = new LocalSession(run, deps(model, dir));
  const handle = s.handle();
  s.begin();
  await handle.done;

  assert.equal(readFileSync(join(cwd, 'a.ts'), 'utf8'), 'export function add(a: number, b: number) {\r\n  return a + b;\r\n}\r\n', 'edited, CRLF kept');
  assert.deepEqual(asked.map((a) => a.kind), ['read', 'edit', 'shell']);
  assert.ok(asked[0].files?.[0].endsWith('a.ts') && asked[0].files[0].startsWith(cwd));
  assert.equal(asked[2].command, 'echo checked');
  const tools = items.filter((i) => i.type === 'tool');
  assert.deepEqual(tools.map((t) => `${t.tool!.name}:${t.tool!.status}`), ['read_file:ok', 'edit_file:error', 'edit_file:ok', 'finish:error', 'run_command:ok', 'finish:ok']);
  assert.ok(items.some((i) => i.type === 'thinking' && i.text === 'look first'));
  assert.ok(items.some((i) => i.type === 'assistant' && i.text === 'Fixing.'));
  assert.equal(items.at(-1)!.type, 'result');
  assert.equal(items.at(-1)!.text, 'Fixed add() in a.ts; echo ran.');

  const toolMsgs = seen[2].filter((m) => m.role === 'tool');
  assert.match(toolMsgs[1].content, /^Error: The call could not be read/);
  const review = seen[4].filter((m) => m.role === 'tool').at(-1)!.content;
  assert.match(review, /ran no check/);
  assert.match(review, /--- a\.ts\n@@ near line 1 @@\n export function add\(a: number, b: number\) \{\n-  return a - b;\n\+  return a \+ b;\n \}/);
  const saved = JSON.parse(readFileSync(join(dir, 's-test.json'), 'utf8'));
  assert.ok(saved.entries.length > 8);
});

test('a denial is told to the model as such', async () => {
  const { cwd, dir } = setup();
  const seen: ChatMessage[][] = [];
  const model = fakeModel([
    { calls: [['write_file', { path: '../outside.txt', content: 'x' }]] },
    { calls: [['finish', { summary: 'Could not write outside the project.' }]] },
  ], seen);
  const { run, asked } = fakeRun(cwd, (t) => t.kind === 'read');
  const s = new LocalSession(run, deps(model, dir));
  const handle = s.handle();
  s.begin();
  await handle.done;
  assert.equal(asked[0].kind, 'edit');
  assert.ok(!asked[0].files![0].startsWith(cwd), 'a path outside the project is passed to permit, not refused');
  assert.match(seen[1].at(-1)!.content, /^Permission denied: The owner denied this\. Do not retry/);
});

test('an answer without a tool gets one nudge, then the session waits; send continues it', async () => {
  const { cwd, dir } = setup();
  const seen: ChatMessage[][] = [];
  const model = fakeModel([
    { content: 'I looked at it.' },
    { content: 'Still thinking about it.' },
    { calls: [['finish', { summary: 'ok' }]] },
  ], seen);
  const { run, items, session } = fakeRun(cwd, () => true);
  const s = new LocalSession(run, deps(model, dir));
  const handle = s.handle();
  s.begin();
  await waitFor(() => session.state === 'idle');
  assert.equal(seen.length, 2);
  assert.match(seen[1].at(-1)!.content, /without calling a tool/);
  assert.ok(items.some((i) => i.type === 'system' && /Reminded/.test(i.text ?? '')));
  await handle.send('Please finish.');
  await handle.done;
  assert.equal(seen[2].at(-1)!.content, 'Please finish.');
});

test('a question to the owner goes idle without a nudge', async () => {
  const { cwd, dir } = setup();
  const seen: ChatMessage[][] = [];
  const model = fakeModel([{ content: 'Should add() also accept strings?' }], seen);
  const { run, session } = fakeRun(cwd, () => true);
  const s = new LocalSession(run, deps(model, dir));
  s.begin();
  await waitFor(() => session.state === 'idle');
  assert.equal(seen.length, 1);
  await s.handle().stop();
  assert.equal(session.state, 'stopped');
});

test('a saved session is resumed with its conversation', async () => {
  const { cwd, dir } = setup();
  const seen: ChatMessage[][] = [];
  const first = new LocalSession(fakeRun(cwd, () => true).run, deps(fakeModel([{ calls: [['read_file', { path: 'a.ts' }]] }, { calls: [['finish', { summary: 'read it' }]] }], seen), dir));
  first.begin();
  await first.handle().done;
  const again: ChatMessage[][] = [];
  const { run } = fakeRun(cwd, () => true, 's-test');
  run.prompt = 'Now also add a sub() function.';
  const second = new LocalSession(run, deps(fakeModel([{ calls: [['finish', { summary: 'ok' }]] }], again), dir));
  second.begin();
  await second.handle().done;
  const msgs = again[0];
  assert.equal(msgs[1].content, 'Fix add() in a.ts');
  assert.ok(msgs.some((m) => m.role === 'tool' && /a\.ts \(3 lines\)/.test(m.content)));
  assert.equal(msgs.at(-1)!.content, 'Now also add a sub() function.');
});

test('waits for a model that comes back; pauses with a plain message when it does not', async () => {
  const { cwd, dir } = setup();
  const seen: ChatMessage[][] = [];
  const model = fakeModel([{ calls: [['finish', { summary: 'ok' }]] }], seen);
  let up = false;
  const flaky: LocalModel = { ...model, available: () => up, info: () => ({ baseUrl: '', model: '', contextTokens: 0, up, reason: 'Nothing answers at the model server.' }) };
  const a = fakeRun(cwd, () => true);
  const s = new LocalSession(a.run, { ...deps(flaky, dir), modelWaitMs: 2000 });
  s.begin();
  await waitFor(() => a.session.step === 'waiting for the local model');
  up = true;
  await s.handle().done;
  assert.equal(seen.length, 1);

  up = false;
  const b = fakeRun(cwd, () => true);
  const t = new LocalSession(b.run, { ...deps(flaky, dir), modelWaitMs: 200 });
  t.begin();
  await waitFor(() => b.session.state === 'idle');
  assert.match(b.items.at(-1)!.text ?? '', /not available: Nothing answers/);
});

test('a call cut off at the output limit is not run, even if its arguments parse', async () => {
  const { cwd, dir } = setup();
  const seen: ChatMessage[][] = [];
  const model = fakeModel([
    { finishReason: 'length', calls: [['read_file', { path: 'a.ts' }], ['write_file', { path: 'big.md', content: '# half a doc' }]] },
    { calls: [['write_file', { path: 'big.md', content: '# part 1' }]] },
    { calls: [['write_file', { path: 'big.md', content: '# part 2', append: true }]] },
    { calls: [['finish', { summary: 'wrote it in parts' }]] },
  ], seen);
  const { run, items } = fakeRun(cwd, () => true);
  const s = new LocalSession(run, deps(model, dir));
  s.begin();
  await s.handle().done;
  const tools = items.filter((i) => i.type === 'tool').map((i) => `${i.tool!.name}:${i.tool!.status}`);
  assert.deepEqual(tools, ['read_file:ok', 'write_file:error', 'write_file:ok', 'write_file:ok', 'finish:ok']);
  assert.match(seen[1].at(-1)!.content, /^Error: Not run: your answer was cut off/);
  assert.match(seen[1].find((m) => m.tool_calls?.some((c) => c.function.name === 'write_file'))!.tool_calls![1].function.arguments, /_cut_off/);
  assert.equal(readFileSync(join(cwd, 'big.md'), 'utf8'), '# part 1\n# part 2\n');
});

test('calls left open by a stop are answered when the session is restored', () => {
  const open = answerOpenCalls([
    { msg: { role: 'system', content: 's' } },
    { msg: { role: 'user', content: 't' } },
    { msg: { role: 'assistant', content: '', tool_calls: [{ id: 'a', type: 'function', function: { name: 'read_file', arguments: '{}' } }, { id: 'b', type: 'function', function: { name: 'run_command', arguments: '{}' } }] } },
    { msg: { role: 'tool', tool_call_id: 'a', content: 'ok' } },
  ]);
  assert.deepEqual(open.map((e) => `${e.msg.role}:${e.msg.tool_call_id ?? ''}`), ['system:', 'user:', 'assistant:', 'tool:a', 'tool:b']);
  assert.match(open[4].msg.content, /stopped before this call finished/);
});

test('thinking in tags is separated from the text', () => {
  assert.deepEqual(splitThinking({ content: '<think>hmm</think> Hello' }), { text: 'Hello', thinking: 'hmm' });
  assert.deepEqual(splitThinking({ content: 'Hi', reasoning: 'r' }), { text: 'Hi', thinking: 'r' });
});

test('reasoning and text show while the model writes, and are not doubled at the end', async () => {
  const { cwd, dir } = setup();
  const r = fakeRun(cwd, () => true);
  r.run.think = true;
  let calls = 0;
  const model: LocalModel = {
    available: () => true, utility: async () => null,
    async chat(req) {
      if (calls++) return new Promise(() => {}) as never;
      assert.equal(req.think, true);
      req.onThinking?.('looking');
      assert.deepEqual(r.items.filter((i) => i.type === 'thinking').map((i) => i.text), ['looking'], 'visible at once');
      req.onThinking?.(' closer');
      req.onDelta?.('All ');
      req.onDelta?.('fine.');
      return { content: 'All fine.', reasoning: 'looking closer', toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 } };
    },
  };
  const s = new LocalSession(r.run, deps(model, dir));
  const handle = s.handle();
  s.begin();
  await waitFor(() => r.items.some((i) => i.type === 'assistant' && i.text === 'All fine.'));
  assert.deepEqual(r.items.filter((i) => i.type === 'thinking').map((i) => i.text), ['looking closer']);
  assert.equal(r.items.filter((i) => i.type === 'assistant' && i.text === 'All fine.').length, 1);
  await handle.stop();
});
