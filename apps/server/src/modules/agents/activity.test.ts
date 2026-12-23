// What the map is told about agents AtlasOS runs: events, attributes, subagents and who sent whom.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AtlasEvent, Item, Json, ServerMessage, Session, Thing } from '@atlas/protocol';
import { Actions } from '../../kernel/actions.ts';
import { Db } from '../../kernel/db.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import type { AgentRuntime, Projects, RunContext, Services } from '../../kernel/services.ts';
import { Store } from '../../kernel/store.ts';
import { tempDir } from '../../testing/temp.ts';
import { activityOf, Calm, linger, subagentId } from './activity.ts';
import agentsModule from './index.ts';

const base = tempDir('atlas-activity-');
const proj = join(base, 'proj');
mkdirSync(join(proj, 'src'), { recursive: true });
const db = new Db(join(base, 'a.db'));
const store = new Store(db);
const actions = new Actions(store);
const events: AtlasEvent[] = [];
store.on('agent.tool', (e) => events.push(e));
let puts = new Map<string, number>();
store.setBroadcast((m: ServerMessage) => { if (m.t === 'things') for (const t of m.upsert ?? []) puts.set(t.id, (puts.get(t.id) ?? 0) + 1); });
store.upsert({ id: 'core:atlas', kind: 'core', name: 'Atlas', source: 'core', attrs: {} });
const project = store.upsert({ id: 'project:proj', kind: 'project', name: 'proj', source: 'projects', attrs: { path: proj, slug: 'proj' } }) as Thing;
const services: Partial<Services> = {
  projects: { resolve: (r: string) => (r === 'proj' || r === project.id ? project : undefined), forPath: () => project, pathOf: () => proj, relationDecision: () => undefined } as unknown as Projects,
};
const stops: (() => void | Promise<void>)[] = [];
await agentsModule.setup({
  id: 'agents', db, store, actions, log: { info() {}, warn() {}, error() {} },
  config: { value: { places: [], providers: { claude: {}, codex: {}, local: {} } }, onChange() {} },
  action: (d: never) => actions.register('agents', d), call: actions.call.bind(actions),
  provide: (n: keyof Services, impl: unknown) => { (services as Record<string, unknown>)[n] = impl; }, use: (n: keyof Services) => services[n], onStop: (f: () => void) => stops.push(f),
} as unknown as ModuleContext);
const agents = services.agents as AgentRuntime;
after(async () => { for (const f of stops) await f(); });

const runs = new Map<string, { run: RunContext; end: () => void }>();
agents.registerProvider({
  id: 'claude', name: 'Fake', available: async () => ({ ok: true }),
  start: async (run) => {
    let end = () => {};
    const done = new Promise<void>((r) => { end = r; });
    runs.set(run.session.id, { run, end });
    return { send: async () => {}, interrupt: async () => {}, stop: async () => end(), done };
  },
});
const begin = async (by: 'owner' | 'core' = 'owner') => { const s = await agents.dispatch({ provider: 'claude', project: 'proj', task: 'Fix it' }, by); return { s, ...runs.get(s.id)! }; };
const thing = (id: string) => store.things.get(id);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tool = (name: string, input: Json, files?: string[]): Pick<Item, 'type' | 'tool'> => ({ type: 'tool', tool: { name, input, status: 'running', ...(files ? { files } : {}) } });

test('a call says what it is, to which file, and how much it changes; the agent shows where it stands', async () => {
  const { s, run } = await begin();
  const id = `agent:${s.id}`, file = join(proj, 'src', 'motion.c');
  assert.deepEqual([thing(id)!.attrs.cwd, thing(id)!.attrs.startedBy, thing(id)!.attrs.edits, thing(id)!.attrs.file], [proj, 'owner', 0, undefined]);
  const edit = run.emit(tool('Edit', { file_path: file, old_string: 'a', new_string: 'b\nc' }, [file]));
  const e = events.at(-1)!;
  assert.deepEqual([e.thing, e.to, e.text, e.data], [id, project.id, 'Edit motion.c', { session: s.id, tool: 'Edit', files: [file], verb: 'edit', add: 2, del: 1 }]);
  assert.ok(!JSON.stringify(e).includes('b\\nc'), 'nothing of the file itself');
  run.emit(tool('Bash', { command: 'npm test -- --token hunter2' }));
  assert.deepEqual([events.at(-1)!.text, events.at(-1)!.data!.verb, events.at(-1)!.data!.files], ['Bash npm test', 'run', []]);
  await wait(600);
  assert.deepEqual([thing(id)!.summary, thing(id)!.attrs.file, thing(id)!.attrs.edits], ['Bash npm test', file, 1]);
  // refused by the owner: no edit
  edit.tool!.status = 'denied';
  run.update(edit);
  await wait(600);
  assert.equal(thing(id)!.attrs.edits, 0);
});

test('many steps in a row are many events, but few changes of the agent; its state shows at once', async () => {
  const { s, run } = await begin();
  const id = `agent:${s.id}`;
  await wait(600);
  puts = new Map();
  const n = events.length;
  for (let i = 0; i < 40; i++) run.emit(tool('Read', {}, [join(proj, `f${i}.c`)]));
  assert.equal(events.length - n, 40);
  await wait(600);
  assert.equal(puts.get(id), 2);
  assert.equal(thing(id)!.summary, 'Read f39.c', 'the last one is not lost');
  run.emit(tool('Read', {}, [join(proj, 'x.c')]));
  run.patch({ state: 'failed', step: 'ended with an error' });
  assert.deepEqual([thing(id)!.state, thing(id)!.summary], ['bad', 'ended with an error']);
});

test('an approval says what is asked for; afterwards the agent is back at its step', async () => {
  const { s, run } = await begin();
  const input = { command: 'npm install x' };
  run.emit(tool('Bash', input));
  const answer = run.permit({ name: 'Bash', kind: 'shell', input, command: input.command });
  assert.deepEqual([thing(`agent:${s.id}`)!.state, thing(`agent:${s.id}`)!.summary], ['waiting', 'waits for approval: Bash npm install']);
  store.resolveAttention([...store.attention.values()].find((a) => a.session === s.id)!.id, 'allow');
  assert.equal((await answer).allow, true);
  assert.deepEqual([thing(`agent:${s.id}`)!.state, thing(`agent:${s.id}`)!.summary], ['running', 'Bash npm install']);
});

test('a subagent is a thing of its own, does its own steps, and goes a while after its end', async () => {
  linger.subMs = 60;
  const { s, run } = await begin();
  const start = run.emit(tool('Agent', { description: 'Check label overlap', prompt: 'secret plan' }));
  const sub = subagentId(s.id, start.id);
  assert.equal(sub, `subagent:${s.id}/${start.id}`);
  assert.deepEqual([events.at(-1)!.data!.verb, events.at(-1)!.data!.sub], ['delegate', sub], 'the call names whom it sent');
  assert.ok(!JSON.stringify(events.at(-1)).includes('secret plan'));
  const t = thing(sub)!;
  assert.deepEqual([t.kind, t.parent, t.name, t.state, t.attrs.session, t.attrs.cwd], ['subagent', `agent:${s.id}`, 'Check label overlap', 'running', s.id, proj]);
  const file = join(proj, 'labels.ts');
  run.emit({ ...tool('Read', {}, [file]), parentItem: start.id });
  assert.equal(events.at(-1)!.data!.sub, sub);
  await wait(600);
  assert.deepEqual([thing(sub)!.summary, thing(sub)!.attrs.file], ['Read labels.ts', file]);
  assert.equal(thing(`agent:${s.id}`)!.summary, 'Agent Check label overlap', 'the agent keeps its own step');
  start.tool!.status = 'ok';
  start.tool!.output = 'All fine.';
  run.update(start);
  assert.deepEqual([thing(sub)!.state, thing(sub)!.attrs.state], ['ok', 'done']);
  assert.equal(store.item(start.id)!.subagent?.state, 'done');
  assert.ok(store.item(start.id)!.subagent!.endedAt! > 0);
  await wait(100);
  assert.equal(thing(sub), undefined);
  linger.subMs = 60_000;
});

test('one in the background works on after its call returned; the agent stays at work until it is done', async () => {
  const { s, run, end } = await begin();
  const start = run.emit(tool('Agent', { description: 'Long build' }));
  const sub = subagentId(s.id, start.id), id = `agent:${s.id}`;
  Object.assign(start.tool!, { status: 'ok', output: 'Async agent launched successfully.' });
  run.update(start);
  const kept = () => store.item(start.id)!.subagent?.state;
  assert.equal(thing(sub)!.state, 'running');
  assert.deepEqual([store.item(start.id)!.tool!.status, kept()], ['ok', 'running'], 'the conversation knows that it works on');
  run.patch({ state: 'finished', step: 'done; waiting for a follow-up' });
  assert.deepEqual([thing(id)!.state, thing(id)!.attrs.state], ['running', 'finished']);
  activityOf(store).end(s.id, start.id, false);
  assert.deepEqual([thing(sub)!.state, thing(sub)!.attrs.state, thing(id)!.state], ['bad', 'failed', 'idle']);
  assert.equal(kept(), 'failed');
  run.update(start);
  assert.equal(kept(), 'failed', 'a later save of the step does not forget it');
  // sent on: it is there again, with its name
  activityOf(store).start(s.id, start.id);
  assert.equal(kept(), 'running');
  assert.deepEqual([thing(sub)!.state, thing(sub)!.name], ['running', 'Long build']);
  end();
  await wait(20);
  assert.equal(thing(sub)!.state, 'ok', 'it cannot outlive the session');
  assert.equal(kept(), 'stopped', 'but it was cut off');
  await actions.call('agent.delete', { session: s.id }, { kind: 'owner' });
  assert.deepEqual([thing(sub), thing(id)], [undefined, undefined], 'it goes with the agent');
});

test('who sent whom, and what goes on from what', async () => {
  const rel = (kind: string, to: string) => [...store.relations.values()].filter((r) => r.kind === kind && (r.to === to || r.from === to)).map((r) => [r.from, r.to, r.origin, r.attrs?.label]);
  const own = await begin(), sent = await begin('core');
  assert.deepEqual(rel('dispatched', `agent:${own.s.id}`), []);
  assert.deepEqual(rel('dispatched', `agent:${sent.s.id}`), [['core:atlas', `agent:${sent.s.id}`, 'observed', 'sent by Atlas']]);

  const n = runs.size;
  const asked = actions.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'Help me' }, { kind: 'agent', session: own.s.id });
  const child = (await asked) as { session: string };
  assert.equal(runs.size, n + 1);
  assert.deepEqual(rel('dispatched', `agent:${child.session}`), [[`agent:${own.s.id}`, `agent:${child.session}`, 'observed', 'started']]);

  own.run.patch({ state: 'finished' });
  const next = (await actions.call('agent.continue', { session: own.s.id, provider: 'claude' }, { kind: 'owner' })) as { session: string };
  assert.deepEqual(rel('continues', `agent:${next.session}`), [[`agent:${next.session}`, `agent:${own.s.id}`, 'observed', 'goes on from']]);
  assert.equal(thing(`agent:${next.session}`)!.attrs.continues, own.s.id);
  await actions.call('agent.delete', { session: own.s.id }, { kind: 'owner' });
  assert.deepEqual([rel('continues', `agent:${next.session}`), rel('dispatched', `agent:${child.session}`)], [[], []]);
});

test('a subagent that was at work when AtlasOS went down was cut off', () => {
  const s: Session = { id: 's-cut', provider: 'claude', project: project.id, cwd: proj, state: 'finished', controllable: true, title: 'Cut', startedAt: 1, updatedAt: Date.now() };
  store.saveSession(s);
  const step = (id: string, state: 'running' | 'done'): Item => ({ id, session: s.id, turn: 1, ts: 1, type: 'tool', tool: { name: 'Agent', input: {}, status: 'ok' }, subagent: { state } });
  store.saveItem(step('cut-1', 'running'));
  store.saveItem(step('cut-2', 'done'));
  store.emit('project.scanned');
  assert.deepEqual([store.item('cut-1')!.subagent!.state, store.item('cut-2')!.subagent!.state], ['stopped', 'done']);
});

test('a run that comes back after a restart knows its edits', () => {
  const s: Session = { id: 's-back', provider: 'claude', project: project.id, cwd: proj, state: 'finished', controllable: true, title: 'Back', startedAt: 1, updatedAt: Date.now() };
  const file = join(proj, 'a.c');
  store.saveSession(s);
  for (const [i, status] of (['ok', 'ok', 'error'] as const).entries()) store.saveItem({ id: `b${i}`, session: s.id, turn: 1, ts: i, type: 'tool', tool: { name: 'Edit', input: {}, status, files: [file] } });
  const n = events.length;
  store.emit('project.scanned');
  assert.deepEqual([thing('agent:s-back')!.attrs.edits, thing('agent:s-back')!.attrs.file], [2, file]);
  assert.equal(events.length, n, 'and does not tell them again');
});

test('Calm: at once, then at most once in a while, the last wish kept', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const done: string[] = [];
  const c = new Calm(40, (k) => done.push(k));
  for (let i = 0; i < 10; i++) c.ask('a');
  c.ask('b');
  assert.deepEqual(done, ['a', 'b']);
  t.mock.timers.tick(60);
  assert.deepEqual(done, ['a', 'b', 'a']);
  c.ask('a'); c.ask('a', true);
  t.mock.timers.tick(70);
  assert.deepEqual(done, ['a', 'b', 'a', 'a'], 'what is urgent goes at once and is not done twice');
  c.stop();
});
