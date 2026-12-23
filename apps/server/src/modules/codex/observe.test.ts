// Codex sessions started elsewhere, read from their rollout files: what they do, and the helpers they start.
import { after, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, utimesSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { AtlasEvent } from '@atlas/protocol';
import { Db } from '../../kernel/db.ts';
import type { ModuleContext, ModuleDef } from '../../kernel/module.ts';
import type { Services } from '../../kernel/services.ts';
import { Store } from '../../kernel/store.ts';
import { tempDir } from '../../testing/temp.ts';
import { activityOf } from '../agents/activity.ts';
import agentsModule from '../agents/index.ts';
import codexModule from './index.ts';
import { dayFolders } from './rollout.ts';

const home = tempDir('codex-home-');
process.env.CODEX_HOME = home;
const [today] = dayFolders(join(home, 'sessions'), Date.now(), 0);
mkdirSync(today, { recursive: true });
const cwd = resolve('/dev-demo');
const db = new Db(join(tempDir('codex-db-'), 'a.db')), store = new Store(db);
const services: Partial<Services> = {}, stops: (() => void | Promise<void>)[] = [];
const ctx = (id: string) => ({
  id, db, store, config: { value: { places: [], providers: { codex: { enabled: false, path: 'codex-not-installed' } } }, onChange() {} },
  log: { info() {}, warn: (...a: unknown[]) => assert.fail(a.join(' ')), error() {} }, action() {}, dataDir: () => home,
  provide: (n: keyof Services, impl: unknown) => { (services as Record<string, unknown>)[n] = impl; }, use: (n: keyof Services) => services[n], onStop: (f: () => void) => stops.push(f),
}) as unknown as ModuleContext;
after(async () => { for (const f of stops) await f(); });

const events: AtlasEvent[] = [];
store.on('agent.tool', (e) => events.push(e));
let n = 0;
function rollout(id: string, source: unknown = 'cli', extra: object = {}) {
  const file = join(today, `rollout-${id}.jsonl`);
  const write = (type: string, payload: object) => {
    appendFileSync(file, `${JSON.stringify({ timestamp: new Date().toISOString(), ordinal: ++n, type, payload })}\n`);
    utimesSync(file, new Date(), new Date(Date.now() + n));
  };
  write('session_meta', { id, timestamp: new Date().toISOString(), cwd, originator: 'codex_cli', source, ...extra });
  write('event_msg', { type: 'task_started' });
  return { done: (item: object) => write('event_msg', { type: 'item_completed', item }), end: () => write('event_msg', { type: 'task_complete' }), write };
}

test('steps, files and lines of a session, and its helper as a thing of its own', async () => {
  mock.timers.enable({ apis: ['setInterval'] });
  const main = rollout('main-1');
  main.done({ type: 'UserMessage', id: 'u', content: [{ type: 'text', text: 'Fix the bus' }] });
  main.done({ type: 'CommandExecution', id: 'c0', command: 'npm run old', cwd, status: 'completed', exit_code: 0 });
  await agentsModule.setup(ctx('agents'));
  await codexModule.setup(ctx('codex'));
  await (codexModule as ModuleDef).ready!(ctx('codex'));
  const agent = () => store.things.get('agent:codex-main-1')!;
  assert.deepEqual([agent().state, agent().summary, agent().attrs.cwd, agent().attrs.startedBy, events.length], ['running', 'Run npm run', cwd, 'owner', 0]);

  main.done({ type: 'CommandExecution', id: 'c1', command: ['bash', '-lc', 'npm test -- --token hunter2'], cwd, status: 'completed', exit_code: 0 });
  main.done({ type: 'FileChange', id: 'f1', status: 'completed', changes: { [join(cwd, 'can.c')]: { type: 'update', unified_diff: '@@ -1 +1,2 @@\n-a\n+b\n+c' }, 'new.c': { type: 'add', content: 'x\ny\n' } } });
  main.done({ type: 'FileChange', id: 'f2', status: 'failed', changes: { 'no.c': { type: 'add', content: 'x' } } });
  mock.timers.tick(3000);
  assert.deepEqual(events.map((e) => [e.text, e.data!.verb, e.data!.files, e.data!.add, e.data!.del]), [
    ['Run npm test', 'run', [], undefined, undefined], ['Edit can.c', 'edit', [join(cwd, 'can.c'), join(cwd, 'new.c')], 4, 1], ['Edit no.c', 'edit', [join(cwd, 'no.c')], 1, 0],
  ]);
  assert.ok(!JSON.stringify([events, agent()]).includes('hunter2'));

  const helper = rollout('help-1', { subagent: { thread_spawn: { parent_thread_id: 'main-1', depth: 1, agent_path: '/root/read_datasheet' } } });
  const guard = rollout('guard-1', { subagent: { other: 'guardian' } }, { parent_thread_id: 'main-1' });
  guard.done({ type: 'CommandExecution', id: 'g', command: 'ls', cwd, status: 'completed', exit_code: 0 });
  mock.timers.tick(3000);
  helper.done({ type: 'CommandExecution', id: 'c9', command: 'rg baud', cwd, status: 'completed', exit_code: 0 });
  mock.timers.tick(3000);
  await new Promise((r) => setTimeout(r, 600));
  const sub = store.things.get('subagent:codex-main-1/help-1')!;
  assert.deepEqual([sub.name, sub.parent, sub.state, sub.summary, sub.attrs.cwd], ['read datasheet', 'agent:codex-main-1', 'running', 'Run rg', cwd]);
  assert.deepEqual([events.length, events.at(-1)!.thing, events.at(-1)!.data!.sub], [4, 'agent:codex-main-1', 'subagent:codex-main-1/help-1']);
  assert.equal(agent().attrs.edits, 1);
  assert.deepEqual([...store.things.keys()].filter((k) => /guard|help/.test(k)), ['subagent:codex-main-1/help-1'], 'a review is no helper, and a helper no agent');
  helper.end();
  mock.timers.tick(3000);
  assert.equal(store.things.get('subagent:codex-main-1/help-1')!.attrs.state, 'done');

  // the computer sleeps while they work: their files are too old to be listed afterwards
  const lost = rollout('help-2', { subagent: { thread_spawn: { parent_thread_id: 'main-1', depth: 1, agent_path: '/root/lost' } } });
  lost.done({ type: 'CommandExecution', id: 'c10', command: 'ls', cwd, status: 'completed', exit_code: 0 });
  mock.timers.tick(3000);
  assert.equal(store.things.get('subagent:codex-main-1/help-2')!.attrs.state, 'running');
  const real = Date.now;
  Date.now = () => real() + 2 * 24 * 3600_000;
  try { mock.timers.tick(3000); } finally { Date.now = real; }
  assert.deepEqual([activityOf(store).working('codex-main-1'), store.sessions.get('codex-main-1')!.state], [0, 'idle']);
  mock.timers.reset();
});
