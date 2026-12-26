// A run pauses at its limits and at the subscription limit, works on a plan without changing anything, and puts questions
// to the owner; only the owner lets it go on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AgentAnswer, AttentionItem, Json, Mandate, RunLimits, Session } from '@atlas/protocol';
import { isFree, limitWords } from '@atlas/protocol';
import { Actions } from '../../kernel/actions.ts';
import type { Caller } from '../../kernel/actions.ts';
import { Db } from '../../kernel/db.ts';
import type { ModuleContext, ModuleDef } from '../../kernel/module.ts';
import { Store } from '../../kernel/store.ts';
import type { AgentProvider, AgentRuntime, PolicyDecision, RunContext, Services, ToolRequest } from '../../kernel/services.ts';
import { tempDir } from '../../testing/temp.ts';
import { clock, newPortion, pauseText, reached, readLimits, resetDue, RESET_MARGIN_MS } from './pause.ts';
import { isPlanFile, planRefuses } from './plan.ts';

const base = tempDir('atlas-pause-');
const proj = join(base, 'proj');
mkdirSync(proj, { recursive: true });
const owner: Caller = { kind: 'owner' };
const core: Caller = { kind: 'core' };
const soon = () => new Promise((r) => setTimeout(r, 5));

interface Opts { limits?: RunLimits; continueAfterReset?: boolean; mandate?: boolean; free?: boolean; decide?: (t: ToolRequest, s: Session) => PolicyDecision['decision']; db?: Db }
async function world(o: Opts = {}) {
  const db = o.db ?? new Db(join(tempDir('atlas-pause-db-'), 'a.db'));
  const store = new Store(db);
  const actions = new Actions(store);
  const services: Partial<Services> = {};
  const stops: (() => void | Promise<void>)[] = [];
  const parked: string[] = [], saved: [string, Json][] = [];
  store.upsert({ id: 'project:proj', kind: 'project', name: 'proj', source: 'projects', attrs: { path: proj }, updatedAt: 0 } as never);
  services.projects = { resolve: (r: string) => store.things.get(r === 'proj' ? 'project:proj' : r), forPath: () => undefined, pathOf: () => proj, relationDecision: () => undefined } as never;
  services.policy = {
    decide: ({ tool, session }: { tool: ToolRequest; session: Session }) => ({ decision: o.decide?.(tool, session) ?? 'allow', reason: 'said the policy' }),
    zoneOf: () => 'work', park: (_s: string, q: string) => { parked.push(q); }, mandateOf: () => (o.mandate ? ({ id: 'm1', state: 'active', scope: { project: 'proj' } } as Mandate) : undefined),
  } as never;
  const agents = { limits: { steps: 0, minutes: 0, costUsd: 0, tokens: 0, ...o.limits }, continueAfterReset: !!o.continueAfterReset, withHooks: ['project:other'] };
  const ctx = {
    id: 'agents', db, store, actions,
    config: { value: { places: [], providers: { claude: {}, codex: {}, local: {} }, agents, limits: {}, machine: { id: 'ws', name: 'ws' } }, file: { agents: { continueAfterReset: true } }, onChange() {}, set: (k: string, v: Json) => { saved.push([k, v]); } },
    log: { info() {}, warn() {}, error() {} },
    action: (def: Parameters<Actions['register']>[1]) => actions.register('agents', def),
    call: actions.call.bind(actions), provide: (n: string, impl: unknown) => { (services as Record<string, unknown>)[n] = impl; }, use: (n: keyof Services) => services[n],
    dataDir: () => base, onStop: (fn: () => void) => { stops.push(fn); },
  } as unknown as ModuleContext;
  await ((await import('./index.ts')).default as ModuleDef).setup(ctx);
  const runtime = services.agents as AgentRuntime;
  const runs: RunContext[] = [], sent: string[] = [], plans: boolean[] = [], efforts: unknown[] = [];
  let interrupts = 0;
  const provider = (id: string, options: AgentProvider['options']): AgentProvider => ({
    id, name: id, options, available: async () => ({ ok: true }),
    start: async (run) => {
      runs.push(run);
      return {
        send: async (t) => { sent.push(t); }, stop: async () => {}, done: new Promise<void>(() => {}),
        interrupt: async () => { interrupts++; run.patch({ state: 'idle', step: 'interrupted' }); },
        setPlan: async (on) => { plans.push(on); }, setEffort: async (e) => { efforts.push(e); },
      };
    },
  });
  runtime.registerProvider(provider('claude', { effort: ['low', 'high'], plan: true, compact: true }));
  runtime.registerProvider(provider('codex', { effort: ['low'] }));
  const start = async (extra: Record<string, Json> = {}) => {
    const { session } = await actions.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'bake bread', ...extra }, owner) as { session: string };
    if (o.free) store.sessions.get(session)!.free = { since: 1 };
    return { id: session, s: () => store.sessions.get(session)!, run: runs.at(-1)! };
  };
  return {
    store, db, runs, sent, plans, efforts, parked, saved, start, interrupts: () => interrupts,
    call: (n: string, p: Record<string, Json>, c: Caller = owner) => actions.call(n, p, c),
    open: () => [...store.attention.values()] as AttentionItem[], stop: async () => { for (const f of stops) await f(); },
  };
}
/** one tool call as a provider makes it */
async function step(run: RunContext, tool: Partial<ToolRequest> & { name: string } = { name: 'Read', kind: 'read' }) {
  const item = run.emit({ type: 'tool', tool: { name: tool.name, status: 'running' } });
  const v = await run.permit({ kind: 'read', input: {}, ...tool });
  item.tool!.status = v.allow ? 'ok' : 'denied';
  run.update(item);
  return v;
}

test('limits: each counts from the owner\'s last message, 0 is none, tokens only where no cost is named', () => {
  const at = (s: Partial<Session>, d: RunLimits) => reached(s as Session, d);
  const p = { steps: 0, ms: 0, costUsd: 0, tokens: 0 };
  assert.equal(at({ portion: { ...p, steps: 10 } }, { steps: 10 }), undefined, 'the last step it may do is done');
  assert.equal(at({ portion: { ...p, steps: 11 } }, { steps: 10 }), 'steps');
  assert.equal(at({ portion: { ...p, steps: 99 } }, { steps: 0 }), undefined);
  assert.equal(at({ portion: { ...p, steps: 99 }, limits: { steps: 0 } }, { steps: 10 }), undefined, 'its own limit goes first');
  assert.equal(at({ portion: { ...p, ms: 60_000 } }, { minutes: 1 }), 'minutes');
  assert.equal(at({ usage: { costUsd: 7 }, portion: { ...p, costUsd: 3 } }, { costUsd: 5 }), undefined);
  assert.equal(at({ usage: { costUsd: 8 }, portion: { ...p, costUsd: 3 } }, { costUsd: 5 }), 'costUsd');
  assert.equal(at({ usage: { costUsd: 1, inputTokens: 1e9 } }, { costUsd: 5, tokens: 10 }), undefined);
  assert.equal(at({ usage: { inputTokens: 8, outputTokens: 2 } }, { costUsd: 5, tokens: 10 }), 'tokens');
  assert.deepEqual(newPortion({ usage: { costUsd: 2, inputTokens: 5, outputTokens: 1 } }), { steps: 0, ms: 0, costUsd: 2, tokens: 6 });
  assert.equal(reached({}, undefined), undefined);
});

test('limits in words, and what cannot be one', () => {
  assert.deepEqual([limitWords('steps', 1000), limitWords('minutes', 1), limitWords('costUsd', 2.5), limitWords('tokens', 1e8)], ['1000 steps', '1 minute', '$2.50', '100M tokens']);
  assert.match(pauseText({ why: 'steps', at: 0 }, { steps: 5 }), /limit of 5 steps since your last message/);
  assert.match(clock(Date.now() + 3 * 86_400_000), /, \d\d:\d\d$/);
  assert.deepEqual(readLimits({ steps: 0, costUsd: 2.5 }), { steps: 0, costUsd: 2.5 });
  assert.equal(readLimits(undefined), undefined);
  for (const bad of [{ steps: -1 }, { steps: '9' }, { turns: 4 }, 'none', [1]]) assert.throws(() => readLimits(bad));
  const p = { why: 'subscription' as const, at: 0, until: 1000 };
  assert.equal(resetDue(p, 1000), false);
  assert.equal(resetDue(p, 1000 + RESET_MARGIN_MS), true);
  assert.equal(resetDue({ ...p, told: true }, 1e12), false);
  assert.equal(resetDue({ why: 'subscription', at: 0 }, 1e12), false);
});

test('at its limit a run does not take the next step, pauses, and the owner lets it go on with one tap', async () => {
  const w = await world({ limits: { steps: 2 } });
  try {
    const a = await w.start();
    assert.equal((await step(a.run)).allow, true);
    assert.equal((await step(a.run)).allow, true);
    assert.equal(a.s().state, 'running');
    const third = await step(a.run);
    assert.equal(third.allow, false);
    assert.match(third.reason!, /pauses this run/);
    assert.equal(w.interrupts(), 1);
    assert.equal(a.s().state, 'idle');
    assert.equal(a.s().paused?.why, 'steps');
    assert.equal(isFree(a.s()), false, 'nobody is offered it for other work');
    const [item] = w.open();
    assert.deepEqual([item.level, item.session, item.options.map((o) => o.id)], [1, a.id, ['go', 'ok']]);
    assert.match(item.detail!, /limit of 2 steps/);
    await assert.rejects(w.call('agent.send', { session: a.id, text: 'go on' }, core), /Only the owner lets it go on/);
    await assert.rejects(w.call('agent.goOn', { session: a.id }, core));
    await w.call('attention.resolve', { id: item.id, option: 'go' });
    await soon();
    assert.deepEqual(w.sent, ['Go on where you stopped.']);
    assert.equal(a.s().paused, undefined);
    assert.equal(a.s().state, 'running');
    assert.equal((await step(a.run)).allow, true, 'another portion');
    await assert.rejects(w.call('agent.goOn', { session: a.id }), /not paused/);
  } finally { await w.stop(); }
});

test('a tool that runs may end before the run pauses; its own limits replace the settings', async () => {
  const w = await world({ limits: { costUsd: 1 } });
  try {
    const a = await w.start({ limits: { costUsd: 5 } });
    const build = a.run.emit({ type: 'tool', tool: { name: 'Bash', status: 'running' } });
    a.run.patch({ usage: { costUsd: 4 } });
    assert.equal(a.s().paused, undefined);
    a.run.patch({ usage: { costUsd: 6 } });
    assert.equal(w.interrupts(), 0, 'the build is not cut off');
    build.tool!.status = 'ok';
    a.run.update(build);
    assert.equal(a.s().paused?.why, 'costUsd');
    await assert.rejects(w.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'x', limits: { steps: -4 } }), /from 0/);
  } finally { await w.stop(); }
});

test('the owner pauses a run: the step that runs may end, nothing new starts, and it goes on where it stopped', async () => {
  const w = await world();
  try {
    const a = await w.start();
    const build = a.run.emit({ type: 'tool', tool: { name: 'Bash', status: 'running' } });
    assert.deepEqual(await w.call('agent.pause', { session: a.id }), { now: false });
    assert.equal(w.interrupts(), 0, 'the build is not cut off');
    assert.match((await step(a.run)).reason!, /the owner pauses this run/);
    build.tool!.status = 'ok';
    a.run.update(build);
    assert.equal(w.interrupts(), 1);
    assert.deepEqual([a.s().state, a.s().paused?.why, a.s().step], ['idle', 'owner', 'paused by you']);
    assert.equal(w.open().length, 0, 'the owner knows: they did it');
    assert.equal(isFree(a.s()), false, 'nobody is offered it for other work');
    await assert.rejects(w.call('agent.send', { session: a.id, text: 'go on' }, core), /Only the owner lets it go on/);
    await assert.rejects(w.call('agent.pause', { session: a.id }), /not working/);
    await w.call('agent.goOn', { session: a.id });
    assert.match(w.sent[0], /pause is over/);
    assert.deepEqual([a.s().state, a.s().paused], ['running', undefined]);
    assert.equal((await step(a.run)).allow, true);
    assert.deepEqual(await w.call('agent.pause', { session: a.id }), { now: true }, 'between two steps it stops at once');
  } finally { await w.stop(); }
});

test('pausing: asked twice it cuts the step off, an open approval is refused, writing takes it back', async () => {
  const w = await world({ decide: (t) => (t.kind === 'shell' ? 'ask' : 'allow') });
  try {
    const a = await w.start();
    const waits = step(a.run, { name: 'Bash', kind: 'shell', command: 'git push' });
    await soon();
    assert.equal(w.open().length, 1);
    await w.call('agent.pause', { session: a.id });
    assert.match((await waits).reason!, /the owner pauses this run/);
    assert.equal(w.open().length, 0);
    assert.equal(a.s().paused?.why, 'owner');
    await w.call('agent.goOn', { session: a.id });

    a.run.emit({ type: 'tool', tool: { name: 'Bash', status: 'running' } });
    await w.call('agent.pause', { session: a.id });
    await w.call('agent.send', { session: a.id, text: 'no, go on' });
    assert.equal((await a.run.permit({ name: 'Read', kind: 'read', input: {} })).allow, true);
    assert.deepEqual(await w.call('agent.pause', { session: a.id }), { now: false });
    assert.deepEqual(await w.call('agent.pause', { session: a.id }), { now: true });
    assert.equal(w.interrupts(), 2);
  } finally { await w.stop(); }
  const m = await world({ mandate: true });
  try { const b = await m.start(); await assert.rejects(m.call('agent.pause', { session: b.id }), /mandate/); } finally { await m.stop(); }
});

test('a run under a mandate has the mandate\'s budget and no other', async () => {
  const w = await world({ limits: { steps: 1 }, mandate: true });
  try {
    const a = await w.start();
    for (let i = 0; i < 4; i++) assert.equal((await step(a.run)).allow, true);
    a.run.patch({ state: 'idle', step: 'limit', paused: { why: 'subscription', at: Date.now() } });
    assert.equal(a.s().state, 'failed', 'its time does not wait for a reset');
    assert.equal(a.s().paused, undefined);
  } finally { await w.stop(); }
});

test('the subscription limit is no failure: told when it resets, and it can go on by itself', async () => {
  const w = await world();
  try {
    const until = Date.now() + 3_600_000;
    const a = await w.start();
    a.run.patch({ state: 'idle', paused: { why: 'subscription', at: Date.now(), until } });
    assert.equal(a.s().state, 'idle');
    assert.match(a.s().step!, /paused until \d\d:\d\d/);
    const [item] = w.open();
    assert.deepEqual([item.level, item.options.map((o) => o.id)], [2, ['auto', 'ok']]);
    await w.call('attention.resolve', { id: item.id, option: 'auto' });
    await soon();
    assert.equal(a.s().paused?.auto, true);
    await w.call('agent.goOn', { session: a.id });
    assert.match(w.sent[0], /subscription limit has reset/);
  } finally { await w.stop(); }
  // the owner's standing choice; without it the question comes when the limit has reset
  for (const [continueAfterReset, ids] of [[true, ['ok']], [false, ['go', 'ok']]] as const) {
    const v = await world({ continueAfterReset });
    try {
      const b = await v.start();
      b.run.patch({ state: 'idle', paused: { why: 'subscription', at: Date.now(), ...(continueAfterReset ? { until: Date.now() + 3_600_000 } : {}) } });
      assert.deepEqual(v.open()[0].options.map((o) => o.id), ids);
    } finally { await v.stop(); }
  }
});

test('after a restart the button of a paused run still works', async () => {
  const w = await world({ limits: { steps: 1 } });
  const a = await w.start();
  await step(a.run);
  await step(a.run);
  assert.equal(w.open().length, 1);
  await w.stop();
  const again = await world({ db: w.db });
  try {
    const [item] = again.open();
    assert.equal(again.store.sessions.get(a.id)?.paused?.why, 'steps');
    again.store.sessions.get(a.id)!.nativeId = 'n1';
    await again.call('attention.resolve', { id: item.id, option: 'go' });
    await soon();
    assert.equal(again.runs[0].prompt, 'Go on where you stopped.');
    assert.equal(again.runs[0].resume, 'n1');
  } finally { await again.stop(); }
});

test('while it plans, a run looks and changes nothing, whatever the policy would allow; its own plan file aside', () => {
  const sh = (command: string) => planRefuses({ name: 'Bash', kind: 'shell', input: {}, command }, proj);
  assert.equal(sh('git status'), undefined);
  assert.equal(sh('ls -la && cat a.txt'), undefined);
  for (const c of ['npm install', 'echo x > a.txt', 'rm a.txt', 'git commit -m x', 'sh ./unknown.sh', '']) assert.ok(sh(c), c);
  const edit = (...files: string[]) => ({ name: 'Write', kind: 'edit' as const, input: {}, files });
  const plans = join(homedir(), '.claude', 'plans');
  assert.ok(planRefuses(edit(join(proj, 'a.ts')), proj));
  assert.ok(planRefuses(edit(), proj));
  assert.equal(planRefuses(edit(join(plans, 'bread.md')), proj), undefined);
  for (const f of [join(plans, '..', 'settings.json'), join(plans, 'x', 'a.md'), join(plans, 'run.ps1')]) assert.equal(isPlanFile(edit(f)), false, f);
  assert.equal(isPlanFile(edit(join(plans, 'a.md'), join(proj, 'b.md'))), false);
  assert.equal(planRefuses({ name: 'WebFetch', kind: 'network', input: {} }, proj), undefined, 'the policy decides about the rest');
});

test('a plan: nothing changes until the owner approves it, and what they write is a message to the agent', async () => {
  const seen: (boolean | undefined)[] = [];
  const w = await world({ free: true, decide: (t, s) => { if (t.kind === 'other') seen.push(!!s.free); return t.name === 'Forbidden' ? 'deny' : 'allow'; } });
  try {
    const a = await w.start({ plan: true });
    assert.equal(a.s().plan, true);
    const write = { name: 'Write', kind: 'edit' as const, files: [join(proj, 'a.ts')] };
    assert.match((await step(a.run, write)).reason!, /works on a plan/);
    await step(a.run, { name: 'mcp__shop__order', kind: 'other' });
    assert.deepEqual(seen, [false], 'an unknown tool is judged as without a free hand');
    assert.equal((await step(a.run, { name: 'Forbidden', kind: 'other' })).allow, false, 'the policy\'s no stays');

    const asks = () => a.run.consult!({ type: 'plan', plan: '1. Mix\n2. Bake' });
    let said = asks();
    assert.equal(a.s().state, 'waiting');
    let [item] = w.open();
    assert.deepEqual([item.kind, item.detail, item.options.map((o) => o.id)], ['question', '1. Mix\n2. Bake', ['approve', 'keep']]);
    await assert.rejects(w.call('agent.answer', { id: item.id, option: 'approve' }, core));
    await w.call('agent.answer', { id: item.id, option: 'keep', text: 'use rye' });
    assert.deepEqual(await said, { approved: false, text: 'use rye' });
    assert.equal(w.store.items(a.id).at(-1)?.text, 'use rye');
    assert.equal(a.s().plan, true);

    // written into the text field instead of the card
    said = asks();
    await w.call('agent.send', { session: a.id, text: 'and seeds' });
    assert.deepEqual(await said, { approved: false, text: 'and seeds' });
    assert.deepEqual(w.sent, []);

    said = asks();
    [item] = w.open();
    await w.call('agent.answer', { id: item.id, option: 'approve' });
    assert.deepEqual(await said, { approved: true });
    assert.equal(a.s().plan, undefined);
    assert.equal((await step(a.run, write)).allow, true, 'normal rules again');

    await w.call('agent.send', { session: a.id, text: 'plan the next one', plan: true });
    assert.equal(a.s().plan, true);
    await w.call('agent.send', { session: a.id, text: 'just do it', plan: false }, { kind: 'system' });
    assert.equal(a.s().plan, true, 'only the owner takes it back');
    await w.call('agent.send', { session: a.id, text: 'just do it', plan: false });
    assert.equal(a.s().plan, undefined);
    assert.deepEqual(w.plans, [true, false]);
    await assert.rejects(w.call('agent.dispatch', { project: 'proj', provider: 'codex', task: 'x', plan: true }), /cannot work on a plan/);
    await assert.rejects(w.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'x', plan: true, mandate: { minutes: 5 } }), /Choose one/);
  } finally { await w.stop(); }
});

test('questions: an option by tap, a text of one\'s own, several at once, or no answer', async () => {
  const w = await world();
  try {
    const a = await w.start();
    const flour = { question: 'Which flour?', options: [{ label: 'Rye', description: 'dark' }, { label: 'Wheat' }] };
    const ask = (...questions: (typeof flour & { multiSelect?: boolean })[]) => { const said = a.run.consult!({ type: 'questions', questions }); return { said, item: w.open()[0] }; };
    let q = ask(flour);
    assert.equal(a.s().step, 'waits for your answer');
    assert.match(q.item.detail!, /Which flour\?\n- Rye: dark/);
    await w.call('attention.resolve', { id: q.item.id, option: 'o0' });
    assert.deepEqual(await q.said, { answers: { 'Which flour?': 'Rye' } } satisfies AgentAnswer);
    assert.equal(a.s().state, 'running');
    q = ask(flour, { question: 'Toppings?', options: [{ label: 'Seeds' }, { label: 'Nuts' }] as never, multiSelect: true });
    assert.deepEqual(q.item.options.map((o) => o.id), ['none']);
    await assert.rejects(w.call('agent.answer', { id: q.item.id, answers: { 'Which flour?': 'Spelt' } }), /"Toppings\?" has no answer/);
    await w.call('agent.answer', { id: q.item.id, answers: { 'Which flour?': 'Spelt', 'Toppings?': 'Seeds, Nuts' } });
    assert.deepEqual(await q.said, { answers: { 'Which flour?': 'Spelt', 'Toppings?': 'Seeds, Nuts' } });
    q = ask(flour);
    await w.call('attention.resolve', { id: q.item.id, option: 'none' });
    assert.match((await q.said).refused!, /chose not to answer/);
    q = ask(flour);
    await w.call('agent.interrupt', { session: a.id });
    assert.match((await q.said).refused!, /interrupted/);
    await assert.rejects(w.call('agent.answer', { id: q.item.id, answers: {} }), /no longer open/);
  } finally { await w.stop(); }
});

test('under a mandate nobody is asked: the question is parked and the agent is told', async () => {
  const w = await world({ mandate: true });
  try {
    const a = await w.start();
    const said = await a.run.consult!({ type: 'questions', questions: [{ question: 'Which flour?', options: [{ label: 'Rye' }] }] });
    assert.match(said.refused!, /Nobody can be asked: this run works under a mandate/);
    assert.deepEqual(w.parked, ['Which flour?\n- Rye']);
    assert.equal(w.open().length, 0);
  } finally { await w.stop(); }
});

test('effort, compacting, commands and hooks of a session', async () => {
  const w = await world();
  try {
    const a = await w.start({ model: 'opus' });
    await w.call('agent.model', { session: a.id, effort: 'high' });
    assert.deepEqual([a.s().effort, a.s().model, w.efforts], ['high', 'opus', ['high']]);
    await assert.rejects(w.call('agent.model', { session: a.id, effort: 'huge' }), /effort levels: low, high/);
    await w.call('agent.model', { session: a.id, effort: '' });
    assert.equal(a.s().effort, undefined);

    await assert.rejects(w.call('agent.compact', { session: a.id }), /still working/);
    a.run.patch({ state: 'finished' });
    await w.call('agent.compact', { session: a.id });
    assert.deepEqual(w.sent, ['/compact']);
    assert.notEqual(a.s().asked, '/compact');

    const none = await w.call('agent.extras', { session: a.id }) as { commands: Json[]; hooks: boolean };
    assert.deepEqual([none.commands, none.hooks], [[], false]);
    a.run.extras!({ at: 1, commands: [{ name: 'review', kind: 'skill' }], servers: [] });
    assert.equal((await w.call('agent.extras', { session: a.id }) as { commands: Json[] }).commands.length, 1);
    await w.call('agent.hooks', { project: 'project:proj', on: true });
    assert.deepEqual(w.saved, [['agents', { continueAfterReset: true, withHooks: ['project:other', 'project:proj'] }]]);
    await assert.rejects(w.call('agent.hooks', { project: 'project:proj', on: false }, core));
  } finally { await w.stop(); }
});
