// What a run of Claude keeps of its subagents: everything they say, think and do, under the step that started them, and
// none of it as words of the run itself. A stand-in for Claude Code speaks its protocol; no model, no login.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import type { Item, Session } from '@atlas/protocol';
import type { RunContext } from '../../kernel/services.ts';
import { tempDir } from '../../testing/temp.ts';
import { condense } from '../agents/condense.ts';
import { turnEnd } from '../agents/turn.ts';
import { agentReport } from '../core/report.ts';
import { buildReport } from '../harness/tasks.ts';
import { createProvider } from './provider.ts';
import type { ProviderDeps } from './provider.ts';

const FAKE = `
import { createInterface } from 'node:readline';
const out = (o) => process.stdout.write(JSON.stringify({ session_id: 'x', uuid: Math.random().toString(16), ...o }) + '\\n');
const says = (content, parent = null) => out({ type: 'assistant', parent_tool_use_id: parent, message: { role: 'assistant', content } });
const result = (id, content, parent = null) => out({ type: 'user', parent_tool_use_id: parent, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] } });
const text = (t) => [{ type: 'text', text: t }];
createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.type === 'control_request') return out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } });
  if (m.type !== 'user') return;
  out({ type: 'system', subtype: 'init', model: 'claude-demo', tools: [], apiKeySource: 'none' });
  says([{ type: 'tool_use', id: 't1', name: 'Agent', input: { description: 'Find the recipe', prompt: 'Look for rye bread.' } }]);
  out({ type: 'system', subtype: 'task_started', task_id: 'a1', tool_use_id: 't1', task_type: 'local_agent', description: 'Find the recipe' });
  out({ type: 'user', parent_tool_use_id: 't1', message: { role: 'user', content: text('Look for rye bread.') } });
  says([{ type: 'thinking', thinking: 'Where could it be?' }], 't1');
  result('t1', 'Async agent launched successfully.');
  says([{ type: 'tool_use', id: 's1', name: 'Agent', input: { description: 'Look deeper', prompt: 'Page 2.' } }], 't1');
  says(text('Page 2 has it.'), 's1');
  result('s1', 'Page 2 has it.', 't1');
  says(text('Decided: rye with seeds. Shall I bake it?'), 't1');
  out({ type: 'system', subtype: 'task_notification', task_id: 'a1', tool_use_id: 't1', status: 'stopped', output_file: '', summary: '' });
  says(text('The recipe is there.'));
  out({ type: 'result', subtype: 'success', is_error: false, duration_ms: 10, num_turns: 1, result: '', total_cost_usd: 0, usage: {}, modelUsage: {} });
});
`;

test('a subagent\'s words, thoughts and calls are kept under the step that started it, and speak for nobody else', async () => {
  // the SDK starts a script with the node on PATH
  process.env.PATH = `${dirname(process.execPath)}${delimiter}${process.env.PATH}`;
  const dir = tempDir('fake-claude-'), cli = join(dir, 'claude.mjs');
  writeFileSync(cli, FAKE);
  const ends: unknown[] = [];
  const provider = createProvider({
    config: { value: { providers: { claude: { enabled: true, path: cli } } }, onChange() {} }, log: { info() {}, warn() {}, error() {} },
    limits: { fromUsage() {}, fromRateLimit() {} }, own: new Set(), subagent: (_s: string, item: string, state: string) => ends.push([item, state]),
  } as unknown as ProviderDeps);
  const session: Session = { id: 's1', provider: 'claude', cwd: dir, state: 'running', controllable: true, title: 'Bake', startedAt: 1, updatedAt: 1 };
  const items = new Map<string, Item>();
  let n = 0, over = () => {};
  const turn = new Promise<void>((r) => { over = r; });
  const run = {
    session, task: 'Bake bread', prompt: 'Bake bread', cwd: dir, signal: new AbortController().signal,
    emit: (i: Partial<Item>) => { const item = { id: `i${++n}`, session: 's1', turn: 1, ts: n, ...i } as Item; items.set(item.id, item); return item; },
    update: (i: Item) => { items.set(i.id, i); },
    patch: (f: Partial<Session>) => { Object.assign(session, f); if (f.state === 'finished' || f.state === 'failed') over(); },
    permit: async () => ({ allow: true }),
  } as unknown as RunContext;
  run.emit({ type: 'user', text: 'Bake bread', from: 'owner' });
  const handle = await provider.start(run);
  await turn;
  await handle.stop();
  await handle.done;

  const all = [...items.values()], start = all.find((i) => i.tool?.name === 'Agent' && !i.parentItem)!, inner = all.find((i) => i.tool?.name === 'Agent' && i.parentItem)!;
  assert.equal((start.tool!.input as { prompt: string }).prompt, 'Look for rye bread.');
  assert.deepEqual(all.filter((i) => i.parentItem === start.id).map((i) => [i.type, i.text]), [['thinking', 'Where could it be?'], ['tool', undefined], ['assistant', 'Decided: rye with seeds. Shall I bake it?']]);
  assert.deepEqual(all.filter((i) => i.parentItem === inner.id).map((i) => [i.type, i.text]), [['assistant', 'Page 2 has it.']], 'one started by a subagent has its own');
  assert.equal(inner.tool!.output, 'Page 2 has it.');
  assert.deepEqual(all.filter((i) => !i.parentItem && i.type === 'assistant').map((i) => i.text), ['The recipe is there.']);
  assert.deepEqual(ends, [[start.id, 'stopped']]);

  // whoever reads a run for the owner, the project or the next agent
  assert.deepEqual(turnEnd(session, all), { outcome: 'done' }, 'a question of a subagent is none for the owner');
  const report = agentReport(session, all, { outcome: 'done', ms: 1 }, { de: false });
  const task = buildReport({ session, items: all, task: 'Bake bread', projectRoot: dir, projectName: 'bakery' }).markdown;
  const next = await condense(session, all, 10_000);
  for (const said of [JSON.stringify(report), next]) assert.ok(said.includes('The recipe is there.'), said);
  for (const said of [JSON.stringify(report), next, task]) assert.ok(!/rye|Page 2|Where could/.test(said), said);
});
