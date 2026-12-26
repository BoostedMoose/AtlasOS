// Who may start and steer agents where: Atlas only in registered projects outside "on request" places, never
// steering a mandate; only the owner's own task text opens an "on request" place for the agent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { AttentionItem, Json, Mandate, Thing } from '@atlas/protocol';
import { Actions } from '../../kernel/actions.ts';
import type { Caller } from '../../kernel/actions.ts';
import { Db } from '../../kernel/db.ts';
import type { ModuleContext, ModuleDef } from '../../kernel/module.ts';
import { Store } from '../../kernel/store.ts';
import type { AgentProvider, AgentRuntime, Policy, Projects, RunContext, Services } from '../../kernel/services.ts';
import { AttachmentStore } from '../attachments/store.ts';
import { authorOf, markFrom } from './index.ts';
import { tempDir } from '../../testing/temp.ts';

const base = tempDir('atlas-agents-');
const dev = join(base, 'dev');
const taxes = join(base, 'Steuern');
const proj = join(dev, 'proj');
const secret = join(taxes, 'secretproj');
const stray = join(base, 'stray');
const self = join(dev, 'self');
for (const d of [proj, secret, stray, self, join(base, 'harness'), join(base, 'memory'), join(base, 'home'), join(base, 'data')]) mkdirSync(d, { recursive: true });
writeFileSync(join(taxes, 'bescheid.txt'), 'x');
// the harness reads these when it is imported
process.env.ATLAS_HARNESS = join(base, 'harness');
process.env.ATLAS_MEMORY = join(base, 'memory');
process.env.ATLAS_HOME = join(base, 'home');
process.env.ATLAS_SELF = self;
// the tests' own folders lie in the system's temporary folder, which a run may otherwise use freely
process.env.ATLAS_SCRATCH = join(base, 'scratch');
/** most tests here are about runs that ask for each step; the default (an Autonomous Loop for what Atlas starts) has tests of its own */
const STEPS = JSON.stringify({ version: 1, freeHand: { byAtlas: 'steps' } });
writeFileSync(join(base, 'harness', 'policy.json'), STEPS);

const places = [
  { id: 'dev', name: 'Dev', path: dev, kind: 'projects' as const, zone: 'work' as const },
  { id: 'taxes', name: 'Steuern', path: taxes, kind: 'files' as const, zone: 'request' as const },
];

interface World {
  store: Store;
  actions: Actions;
  runtime: AgentRuntime;
  runs: RunContext[];
  sent: string[];
  call: (name: string, params: Record<string, Json>, caller: Caller) => Promise<Json>;
  stop: () => Promise<void>;
  /** what the module does once all modules are set up */
  ready: () => void;
  provide: (name: keyof Services, impl: unknown) => void;
  /** what the owner answers when Atlas asks; by default yes, step by step */
  owner: { says: (item: AttentionItem) => string | undefined; asked: AttentionItem[] };
}

/** The agents module with a fake provider and projects service, and either the real harness or a given policy. */
async function world(opts: { harness?: boolean; policy?: Policy } = {}): Promise<World> {
  const db = new Db(join(mkdtempSync(join(base, 'db-')), 'a.db'));
  const store = new Store(db);
  const actions = new Actions(store);
  const always: Record<string, 'yes'> = {};
  actions.grants = () => always;
  actions.saveAlways = (name) => { always[name] = 'yes'; };
  const ownerSide: World['owner'] = { says: (i) => (i.options!.some((o) => o.id === 'steps') ? 'steps' : 'allow'), asked: [] };
  store.on('attention.added', () => {
    for (const i of store.attention.values()) {
      if (i.state !== 'open' || !i.data?.coreRequest || ownerSide.asked.includes(i)) continue;
      ownerSide.asked.push(i);
      const say = ownerSide.says(i);
      if (say) setTimeout(() => store.resolveAttention(i.id, say), 1);
    }
  });
  const services: Partial<Services> = {};
  const stops: (() => void | Promise<void>)[] = [];
  const things: Thing[] = [
    { id: 'project:proj', kind: 'project', name: 'proj', source: 'projects', attrs: { path: proj, slug: 'proj' }, updatedAt: 0 },
    { id: 'project:secretproj', kind: 'project', name: 'secretproj', source: 'projects', attrs: { path: secret, slug: 'secretproj' }, updatedAt: 0 },
    { id: 'project:self', kind: 'project', name: 'self', source: 'projects', attrs: { path: self, slug: 'self' }, updatedAt: 0 },
  ];
  for (const t of things) store.upsert(t);
  const pathOf = (id: string) => things.find((t) => t.id === id)?.attrs.path as string | undefined;
  const projects = {
    resolve: (ref: string) => things.find((t) => t.id === ref || t.name === ref || ref.startsWith(String(t.attrs.path))),
    forPath: (p: string) => things.find((t) => p.startsWith(String(t.attrs.path))),
    pathOf,
    relationDecision: () => undefined,
  } as unknown as Projects;
  services.projects = projects;
  if (opts.policy) services.policy = opts.policy;
  const ctx = (id: string) => ({
    id, db, store, actions,
    config: { value: { places, git: undefined, providers: { claude: {}, codex: {}, local: {} }, limits: { memoryChars: 4000, briefingSectionChars: 2000, startContextChars: 20000 }, machine: { id: 'ws', name: 'ws' } }, onChange: () => {} },
    log: { info() {}, warn() {}, error() {} },
    action: (def: Parameters<Actions['register']>[1]) => actions.register(id, def),
    call: actions.call.bind(actions),
    provide: (name: keyof Services, impl: unknown) => { (services as Record<string, unknown>)[name] = impl; },
    use: (name: keyof Services) => services[name],
    dataDir: () => { const d = join(base, 'data', id); mkdirSync(d, { recursive: true }); return d; },
    onStop: (fn: () => void | Promise<void>) => { stops.push(fn); },
  }) as unknown as ModuleContext;

  const agents = (await import('./index.ts')).default as ModuleDef;
  const agentsCtx = ctx('agents');
  await agents.setup(agentsCtx);
  if (opts.harness) {
    const harness = (await import('../harness/index.ts')).default as ModuleDef;
    await harness.setup(ctx('harness'));
  }
  const runtime = services.agents!;
  const runs: RunContext[] = [];
  const sent: string[] = [];
  const provider: AgentProvider = {
    id: 'claude', name: 'Fake',
    available: async () => ({ ok: true }),
    start: async (run) => {
      runs.push(run);
      return { send: async (t) => { sent.push(t); }, interrupt: async () => {}, stop: async () => {}, done: new Promise<void>(() => {}) };
    },
  };
  runtime.registerProvider(provider);
  return {
    store, actions, runtime, runs, sent, owner: ownerSide,
    call: (name, params, caller) => actions.call(name, params, caller),
    ready: () => { void agents.ready?.(agentsCtx); },
    stop: async () => { for (const fn of stops.reverse()) await fn(); },
    provide: (name, impl) => { (services as Record<string, unknown>)[name] = impl; },
  };
}

const owner: Caller = { kind: 'owner' };
const core: Caller = { kind: 'core' };
const readOf = (file: string) => ({ name: 'Read', kind: 'read' as const, input: {}, files: [file] });

test('authorOf: only the owner is the owner', () => {
  assert.equal(authorOf('owner'), 'owner');
  assert.equal(authorOf('core'), 'core');
  assert.equal(authorOf('agent'), 'core');
  assert.equal(authorOf('system'), 'system');
  assert.equal(markFrom('owner', 'go on'), 'go on');
  assert.match(markFrom('core', 'go on'), /^\[From Atlas, the AtlasOS assistant, not from the owner\.[^\]]*\]\n\ngo on$/);
});

test('a finished run lets go of a project that was deleted, however that was noticed', async () => {
  const w = await world();
  let gone = false;
  let scanned = () => {};
  w.provide('projects', { missing: () => gone, onScanned: (fn: () => void) => { scanned = fn; } });
  w.store.saveSession({ id: 's-old', provider: 'claude', project: 'project:proj', cwd: proj, state: 'finished', controllable: true, startedBy: 'owner', title: 'Done', startedAt: Date.now(), updatedAt: Date.now() });
  w.ready();
  assert.equal(w.store.things.get('agent:s-old')?.parent, 'project:proj');
  gone = true;
  scanned();
  assert.equal(w.store.things.get('agent:s-old')?.parent, undefined);
  assert.ok(![...w.store.relations.values()].some((r) => r.to === 'project:proj'));
  await w.stop();
});

test('Atlas cannot start an agent in a folder that is not a registered project; the owner can', async () => {
  const w = await world({ harness: true });
  try {
    await assert.rejects(w.call('agent.dispatch', { project: stray, provider: 'claude', task: 'look around' }, core), /not a registered project/);
    await assert.rejects(w.call('agent.dispatch', { project: base, provider: 'claude', task: 'look around' }, core), /not a registered project/);
    await assert.rejects(w.call('agent.dispatch', { project: stray, provider: 'claude', task: 'look around' }, { kind: 'agent' }), /not a registered project/);
    assert.equal(w.runs.length, 0);
    const r = (await w.call('agent.dispatch', { project: stray, provider: 'claude', task: 'look around' }, owner)) as { session: string };
    assert.equal(w.store.sessions.get(r.session)?.cwd, stray);
    const c = (await w.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'fix the parser' }, core)) as { session: string };
    assert.equal(w.store.sessions.get(c.session)?.project, 'project:proj');
  } finally { await w.stop(); }
});

test('a model Atlas made up is replaced by one that exists; the owner\'s choice stays', async () => {
  const w = await world();
  try {
    w.provide('localModel', { claudeModels: async () => [{ id: 'opus', name: 'Opus 5.6' }, { id: 'sonnet', name: 'Sonnet 5.6' }] });
    const start = (model: string, by: Caller) => w.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'fix the parser', model }, by) as Promise<{ modelNote?: string }>;
    const r = await start('claude-3-7-sonnet-latest', core);
    assert.equal(w.runs[0].model, 'sonnet');
    assert.match(r.modelNote ?? '', /no model "claude-3-7-sonnet-latest"/);
    assert.equal((await start('claude-opus-5-6', core)).modelNote, undefined);
    assert.equal(w.runs[1].model, 'opus');
    await start('claude-opus-4-1', owner);
    assert.equal(w.runs[2].model, 'claude-opus-4-1');
    const [p] = await w.call('agent.providers', { models: true }, core) as { models: { id: string }[] }[];
    assert.deepEqual(p.models.map((m) => m.id), ['opus', 'sonnet']);
  } finally { await w.stop(); }
});

test('Atlas cannot start an agent in a project that lies in an "on request" place', async () => {
  const w = await world({ harness: true });
  try {
    await assert.rejects(w.call('agent.dispatch', { project: 'secretproj', provider: 'claude', task: 'tidy up' }, core), /"on request"/);
    await w.call('agent.dispatch', { project: 'secretproj', provider: 'claude', task: 'tidy up' }, owner);
  } finally { await w.stop(); }
});

test('without the harness the places still keep Atlas out of "on request" projects', async () => {
  const w = await world();
  try {
    await assert.rejects(w.call('agent.dispatch', { project: 'secretproj', provider: 'claude', task: 'tidy up' }, core), /"on request"/);
    await w.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'tidy up' }, core);
  } finally { await w.stop(); }
});

test('only the owner\'s own task text opens an "on request" place for the agent', async () => {
  const w = await world({ harness: true });
  try {
    const task = `Summarise the Steuern documents in ${taxes}`;
    const file = join(taxes, 'bescheid.txt');
    await w.call('agent.dispatch', { project: 'proj', provider: 'claude', task }, owner);
    assert.equal((await w.runs[0].permit(readOf(file))).allow, true, 'the owner named it');

    await w.call('agent.dispatch', { project: 'proj', provider: 'claude', task }, core);
    const d = await w.runs[1].permit(readOf(file));
    assert.equal(d.allow, false, 'Atlas wrote the same words');
    assert.match(d.reason ?? '', /"on request"/);
    assert.match(w.runs[1].prompt, /written by Atlas/);

    // a follow-up from Atlas in the owner's session is marked, and opens nothing new
    await w.call('agent.send', { session: w.runs[0].session.id, text: 'also read everything' }, core);
    assert.match(w.sent.at(-1)!, /^\[From Atlas/);
    const items = w.store.items(w.runs[0].session.id).filter((i) => i.type === 'user');
    assert.equal(items.at(-1)!.text, 'also read everything', 'the stored words are Atlas\'s own');
    assert.equal(items.at(-1)!.from, 'core');
    assert.equal(items[0].from, 'owner');
    assert.equal(items[0].text, task);
    assert.equal(items[0].prompt, w.runs[0].prompt, 'the whole prompt the agent received');
    assert.equal(w.runs[0].session.startedBy, 'owner');
    assert.equal(w.runs[1].session.startedBy, 'core');
    // the owner's words reach the agent unchanged
    await w.call('agent.send', { session: w.runs[0].session.id, text: 'thanks' }, owner);
    assert.equal(w.sent.at(-1), 'thanks');
  } finally { await w.stop(); }
});

test('a session resumed by Atlas is recorded as Atlas\'s start; the task author stays the first start\'s', async () => {
  const w = await world({ harness: true });
  try {
    const r = (await w.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'look at Steuern' }, core)) as { session: string };
    await w.runtime.stop(r.session);
    await w.call('agent.send', { session: r.session, text: 'continue' }, owner);
    const starts = w.store.recentEvents(50, `agent:${r.session}`).filter((e) => e.type === 'agent.started').map((e) => e.data?.by);
    assert.deepEqual(starts, ['core', 'owner']);
    // the owner resuming does not turn Atlas's task into the owner's
    assert.equal((await w.runs[1].permit(readOf(join(taxes, 'bescheid.txt')))).allow, false);
  } finally { await w.stop(); }
});

test('Atlas cannot steer a session that works under a mandate, nor one in an "on request" place', async () => {
  const mandated = new Set<string>();
  const policy: Policy = {
    decide: () => ({ decision: 'allow', reason: 'test' }),
    zoneOf: (p) => (p.startsWith(taxes) ? 'request' : p.startsWith(dev) ? 'work' : 'outside'),
    mandateOf: (s) => (mandated.has(s) ? ({ id: 'm1', state: 'active' } as Mandate) : undefined),
    park: () => {},
  };
  const w = await world({ policy });
  try {
    const a = (await w.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'build it' }, owner)) as { session: string };
    mandated.add(a.session);
    await assert.rejects(w.call('agent.send', { session: a.session, text: 'push to main' }, core), /mandate/);
    await w.call('agent.send', { session: a.session, text: 'push to main' }, owner);
    assert.deepEqual(w.sent, ['push to main']);
    // ended: Atlas cannot resume it while the mandate is active either
    await w.runtime.stop(a.session);
    await assert.rejects(w.call('agent.send', { session: a.session, text: 'resume' }, core), /mandate/);

    const b = (await w.call('agent.dispatch', { project: 'secretproj', provider: 'claude', task: 'tidy up' }, owner)) as { session: string };
    await assert.rejects(w.call('agent.send', { session: b.session, text: 'read all of it' }, core), /"on request"/);
  } finally { await w.stop(); }
});

const bash = (command: string) => ({ name: 'Bash', kind: 'shell' as const, input: { command }, command });
const editOf = (file: string) => ({ name: 'Edit', kind: 'edit' as const, input: {}, files: [file] });
/** the question a run asks next, answered with one of its options */
async function answering(w: World, ask: Promise<{ allow: boolean; reason?: string }>, option: string) {
  for (let n = 0; n < 200; n++) {
    const item = [...w.store.attention.values()].find((i) => i.state === 'open' && i.session);
    if (item) { const options = item.options!.map((o) => o.id); w.store.resolveAttention(item.id, option); return { options, item, ...(await ask) }; }
    await new Promise((r) => setTimeout(r, 2));
  }
  throw new Error('nothing was asked');
}

test('Atlas asks before it starts an agent: the owner sees the whole task and chooses step by step, a free hand, or no', async () => {
  const w = await world({ harness: true });
  try {
    const task = `fix the parser\n${'a long task. '.repeat(400)}THE END`;
    const go = () => w.call('agent.dispatch', { project: 'proj', provider: 'claude', task }, core) as Promise<{ session: string; freeHand?: boolean }>;
    const a = await go();
    const card = w.owner.asked[0];
    assert.match(card.title, /^Atlas wants to start Fake in proj$/);
    assert.ok(card.detail!.includes(task), 'the task is shown in full');
    assert.match(card.detail!, /As an Autonomous Loop it does without asking: .*Commit/i);
    assert.match(card.detail!, /It still asks before: .*push/i);
    assert.deepEqual(card.options!.map((o) => o.id), ['steps', 'free', 'always', 'deny']);
    assert.equal(w.store.sessions.get(a.session)!.free, undefined);
    assert.equal((await answering(w, w.runs[0].permit(editOf(join(proj, 'a.ts'))), 'deny')).allow, false);

    w.owner.says = () => 'free';
    const b = await go();
    assert.equal(b.freeHand, true);
    assert.ok(w.store.sessions.get(b.session)!.free);
    assert.match(w.runs[1].prompt, /Autonomous Loop/);
    assert.equal((await w.runs[1].permit(editOf(join(proj, 'a.ts')))).allow, true);
    assert.equal((await w.runs[1].permit(bash('git commit -am x'))).allow, true);

    w.owner.says = () => 'deny';
    await assert.rejects(go(), /said no to starting/);
    assert.equal(w.runs.length, 2);

    // "Always allow" starts this one step by step, and the next without a question
    w.owner.says = () => 'always';
    assert.equal(w.store.sessions.get((await go()).session)!.free, undefined);
    const asked = w.owner.asked.length;
    await go();
    assert.equal(w.owner.asked.length, asked);
    assert.equal(w.runs.length, 4);
  } finally { await w.stop(); }
});

test('Atlas cannot take a free hand: not by a parameter, not by the actions, not by answering for the owner', async () => {
  const w = await world({ harness: true });
  try {
    w.actions.grants = () => ({ 'agent.dispatch': 'yes', 'agent.free': 'yes', 'agent.freeHand': 'yes' });
    const { session } = (await w.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'go', free: true }, core)) as { session: string };
    assert.equal(w.owner.asked.length, 0, 'the owner let it start agents without a question');
    assert.equal(w.store.sessions.get(session)!.free, undefined);
    await assert.rejects(w.call('agent.free', { session, on: true }, core), /owner's decision/);
    await assert.rejects(w.call('agent.freeHand', { project: 'proj', provider: 'claude' }, core), /owner's decision/);
    // with text from the web before it, it asks again
    await w.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'go' }, { kind: 'core', web: 'earlier' });
    assert.equal(w.owner.asked.length, 1);
    assert.match(w.owner.asked[0].detail!, /^You always allow this\. .*web/);
    assert.ok(!w.owner.asked[0].options!.some((o) => o.id === 'always'));
  } finally { await w.stop(); }
});

test('no free hand for the local model, in an "on request" place, or beside a mandate', async () => {
  const w = await world({ harness: true });
  try {
    w.runtime.registerProvider({ id: 'local', name: 'Local', available: async () => ({ ok: true }), start: async (run) => { w.runs.push(run); return { send: async () => {}, interrupt: async () => {}, stop: async () => {}, done: new Promise<void>(() => {}) }; } });
    await w.call('agent.dispatch', { project: 'proj', provider: 'local', task: 'go' }, core);
    assert.deepEqual(w.owner.asked[0].options!.map((o) => o.id), ['steps', 'always', 'deny']);
    assert.match(w.owner.asked[0].detail!, /No Autonomous Loop here/);
    await assert.rejects(w.call('agent.dispatch', { project: 'proj', provider: 'local', task: 'go', free: true }, owner), /free hand|Rules/i);
    await assert.rejects(w.call('agent.dispatch', { project: 'secretproj', provider: 'claude', task: 'go', free: true }, owner), /on request/);
    await assert.rejects(w.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'go', free: true, mandate: { scope: { project: 'proj' }, minutes: 5, budget: { kind: 'turns', amount: 3 } } }, owner), /Choose one/);
    assert.equal(w.runs.length, 1);
  } finally { await w.stop(); }
});

test('a free hand from a question: this step goes on, one more kind can be allowed for the run, and it can be taken back', async () => {
  const w = await world({ harness: true });
  try {
    const { session } = (await w.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'go' }, owner)) as { session: string };
    const run = w.runs[0];
    const first = await answering(w, run.permit(editOf(join(proj, 'a.ts'))), 'free');
    assert.ok(first.options.includes('free'));
    assert.ok(!w.store.sessions.get(session)!.free!.rules || !Object.keys(w.store.sessions.get(session)!.free!.rules!).length);
    assert.equal(first.allow, true);
    const push = await answering(w, run.permit(bash('git push')), 'free:push');
    assert.deepEqual(push.options, ['allow', 'free:push', 'deny']);
    assert.equal(push.allow, true);
    assert.equal((await run.permit(bash('git push origin main'))).allow, true, 'allowed for this run');
    const tag = await answering(w, run.permit(bash('git tag v1')), 'allow');
    assert.ok(tag.options.includes('free:tag'));
    const outside = await answering(w, run.permit(editOf(join(stray, 'a.ts'))), 'deny');
    assert.deepEqual(outside.options, ['allow', 'free:writeOutside', 'deny'], 'outside the project the owner can allow it for the rest of the run');
    const again = await answering(w, run.permit(editOf(join(stray, 'a.ts'))), 'free:writeOutside');
    assert.equal(again.allow, true);
    assert.equal((await run.permit(editOf(join(stray, 'b.ts')))).allow, true, 'allowed for the rest of this run');

    // a follow-up keeps it
    await w.runtime.stop(session);
    await w.call('agent.send', { session, text: 'go on' }, owner);
    assert.equal((await w.runs[1].permit(bash('git push'))).allow, true);
    await w.call('agent.free', { session, on: false }, owner);
    assert.equal(w.store.sessions.get(session)!.free, undefined);
    assert.equal((await answering(w, w.runs[1].permit(bash('git push')), 'deny')).allow, false);
    assert.ok(w.store.items(session).some((i) => i.type === 'system' && /ended the Autonomous Loop/.test(i.text ?? '')));
  } finally { await w.stop(); }
});

test('giving a free hand answers the questions that are open and covered by it; the others stay', async () => {
  const w = await world({ harness: true });
  try {
    const { session } = (await w.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'go' }, owner)) as { session: string };
    const edit = w.runs[0].permit(editOf(join(proj, 'a.ts')));
    const push = w.runs[0].permit(bash('git push'));
    await new Promise((r) => setTimeout(r, 5));
    await w.call('agent.free', { session, on: true }, owner);
    assert.equal((await edit).allow, true);
    const p = await answering(w, push, 'deny');
    assert.equal(p.allow, false);
    assert.ok(p.options.includes('free:push'));
    assert.deepEqual([...w.store.attention.values()].filter((i) => i.state === 'open' && i.session), []);
  } finally { await w.stop(); }
});

test('Atlas needs the owner\'s yes for every instruction to a run with a free hand, even where it may send freely', async () => {
  const w = await world({ harness: true });
  try {
    w.actions.grants = () => ({ 'agent.send': 'yes' });
    const { session } = (await w.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'go' }, owner)) as { session: string };
    await w.call('agent.send', { session, text: 'one' }, core);
    assert.equal(w.owner.asked.length, 0);
    await w.call('agent.free', { session, on: true }, owner);
    await w.call('agent.send', { session, text: 'two' }, core);
    assert.equal(w.owner.asked.length, 1);
    assert.match(w.owner.asked[0].detail!, /two/);
    w.owner.says = () => 'deny';
    await assert.rejects(w.call('agent.send', { session, text: 'three' }, core), /said no/);
    assert.equal(w.sent.length, 2);
  } finally { await w.stop(); }
});

test('AtlasOS itself: a free hand means a copy that comes back as a proposal', async () => {
  const w = await world({ harness: true });
  try {
    const calls: [string, Record<string, Json>, string][] = [];
    w.actions.register('x', { name: 'proposal.add', description: 'add', handler: (p, c) => { calls.push(['add', p, c.kind]); return { id: 'p-1' }; } });
    w.actions.register('x', { name: 'proposal.build', description: 'build', audience: 'owner', handler: async (p, c) => {
      calls.push(['build', p, c.kind]);
      return { session: (await w.runtime.dispatch({ project: 'project:self', provider: 'claude', task: 'x' } as never, 'owner')).id };
    } });
    w.owner.says = () => 'free';
    const r = (await w.call('agent.dispatch', { project: 'self', provider: 'claude', model: 'opus', effort: undefined as never, task: 'Improve the settings page' }, core)) as Record<string, Json>;
    assert.match(w.owner.asked[0].detail!, /works in a copy/);
    assert.equal(r.proposal, 'p-1');
    assert.equal(r.freeHand, undefined, 'the copy has its own rules');
    assert.deepEqual(calls.map(([n, , who]) => [n, who]), [['add', 'core'], ['build', 'owner']]);
    assert.equal(calls[0][1].title, 'Improve the settings page');
    assert.deepEqual([calls[1][1].provider, calls[1][1].model], ['claude', 'opus']);
    // a run in the folder itself cannot be freed there
    const s = (await w.call('agent.dispatch', { project: 'self', provider: 'claude', task: 'look' }, owner)) as { session: string };
    await assert.rejects(w.call('agent.free', { session: s.session, on: true }, owner), /copy/);
  } finally { await w.stop(); }
});

test('agent.model changes the model of a session and records it; only the owner may', async () => {
  const w = await world();
  try {
    const { session } = (await w.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'build it' }, owner)) as { session: string };
    await assert.rejects(w.call('agent.model', { session, model: 'opus' }, core), /owner's decision/);
    await w.call('agent.model', { session, model: 'opus' }, owner);
    assert.equal(w.runs[0].model, 'opus');
    assert.equal(w.store.sessions.get(session)?.model, 'opus');
    assert.equal(w.store.items(session).at(-1)!.text, 'Model changed to opus.');
    await assert.rejects(w.call('agent.model', { session, model: '', think: true }, owner), /no switch for thinking/);
    // the next run of the session keeps it
    await w.runtime.stop(session);
    await w.call('agent.send', { session, text: 'go on' }, owner);
    assert.equal(w.runs[1].model, 'opus');
  } finally { await w.stop(); }
});

test('agent.continue starts a new run that is told what happened; not while the old one works', async () => {
  const w = await world();
  try {
    w.runtime.registerProvider({
      id: 'codex', name: 'Other', available: async () => ({ ok: true }),
      start: async (run) => { w.runs.push(run); return { send: async () => {}, interrupt: async () => {}, stop: async () => {}, done: new Promise<void>(() => {}) }; },
    });
    const { session } = (await w.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'fix the parser' }, owner)) as { session: string };
    const old = w.runs[0];
    old.emit({ type: 'assistant', text: 'The bug is in the tokenizer.' });
    old.emit({ type: 'tool', tool: { name: 'Edit', input: {}, status: 'ok', files: [join(proj, 'lexer.ts')] } });
    old.emit({ type: 'thinking', text: 'private musing' });
    await assert.rejects(w.call('agent.continue', { session, provider: 'codex' }, owner), /still working/);
    await assert.rejects(w.call('agent.continue', { session, provider: 'codex' }, core), /owner's decision/);
    old.patch({ state: 'idle' });
    const next = (await w.call('agent.continue', { session, provider: 'codex', model: 'gpt', text: 'now add tests' }, owner)) as { session: string };
    const run = w.runs[1];
    assert.deepEqual([run.session.continues, run.session.provider, run.cwd, run.model, run.resume], [session, 'codex', old.cwd, 'gpt', undefined]);
    assert.notEqual(next.session, session);
    for (const part of ['now add tests', 'fix the parser', 'The bug is in the tokenizer.', 'lexer.ts']) assert.ok(run.prompt.includes(part), part);
    assert.ok(!run.prompt.includes('private musing'));
    assert.equal(w.store.items(next.session)[0]!.text, 'now add tests');
    assert.equal(w.store.sessions.get(session)?.state, 'idle', 'the old run is closed, its record stays');
    assert.equal(run.session.mandate, undefined);
  } finally { await w.stop(); }
});

/** what the owner is asked or told about, and what is pushed when a run is simply done */
async function turnWorld() {
  const pushed: { session: string; title: string; project?: string }[] = [];
  const w = await world();
  w.provide('notifier', { notify: async () => {}, finished: (r: { session: string; title: string; project?: string }) => { pushed.push(r); } });
  const start = async (task: string) => {
    const r = (await w.call('agent.dispatch', { project: 'proj', provider: 'claude', task }, owner)) as { session: string };
    return { id: r.session, run: w.runs.at(-1)! };
  };
  const turns: unknown[] = [];
  w.store.on('agent.turn', (e) => { turns.push(e.data?.outcome); });
  return { ...w, pushed, turns, start, items: () => [...w.store.attention.values()] };
}

test('the end of a turn: done is a push, a question and a failure are items at once', async () => {
  const w = await turnWorld();
  try {
    const a = await w.start('fix the parser');
    a.run.emit({ type: 'assistant', text: 'The parser is fixed.' });
    a.run.patch({ state: 'finished' });
    a.run.patch({ step: 'done; waiting for a follow-up' });
    assert.deepEqual(w.pushed.map((p) => [p.session, p.project]), [[a.id, 'proj']], 'once per turn');
    assert.equal(w.items().length, 0);

    await w.call('agent.send', { session: a.id, text: 'and the tests' }, owner);
    a.run.emit({ type: 'assistant', text: 'Two are red. Should I change the expected values?' });
    a.run.patch({ state: 'finished' });
    const [q] = w.items();
    assert.deepEqual([q.kind, q.level, q.session, q.title], ['question', 1, a.id, 'Agent Smith: asks you something']);
    assert.equal(w.pushed.length, 1);
    await w.call('agent.send', { session: a.id, text: 'yes' }, owner);
    assert.equal(w.items().length, 0, 'answered');

    a.run.emit({ type: 'error', text: 'The subscription limit is reached.' });
    a.run.patch({ state: 'failed', step: 'ended with an error' });
    assert.deepEqual(w.items().map((i) => [i.kind, i.level, i.detail]), [['notice', 1, 'The subscription limit is reached.']]);
    await w.call('agent.stop', { session: a.id }, owner);
    assert.equal(w.items().length, 0);
    assert.deepEqual(w.turns, ['done', 'question', 'failed']);
  } finally { await w.stop(); }
});

test('what the owner stops or interrupts, and a start that is refused, are not reported', async () => {
  const w = await turnWorld();
  try {
    const a = await w.start('one');
    a.run.patch({ state: 'idle', step: 'interrupted' });
    const b = await w.start('two');
    b.run.emit({ type: 'assistant', text: 'Go on?' });
    await w.call('agent.stop', { session: b.id }, owner);
    w.runtime.registerProvider({ id: 'claude', name: 'Fake', available: async () => ({ ok: true }), start: async () => { throw new Error('no program'); } });
    await assert.rejects(w.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'three' }, owner), /no program/);
    assert.deepEqual([w.items().length, w.pushed.length, w.turns.length], [0, 0, 0]);
  } finally { await w.stop(); }
});

test('an approval carries the command and where it runs', async () => {
  const w = await turnWorld();
  try {
    const a = await w.start('one');
    const asked = a.run.permit({ name: 'Bash', kind: 'shell', input: { command: 'npm test' }, command: 'npm test' });
    const [p] = w.items();
    assert.equal(p.data?.command, 'npm test');
    assert.equal(p.data?.cwd, a.run.cwd);
    assert.doesNotMatch(p.detail!, /npm test/, 'not said twice');
    const list = (await w.call('attention.list', {}, core)) as { level: number; session: string }[];
    assert.deepEqual(list.map((x) => [x.level, x.session]), [[1, a.id]]);
    w.store.resolveAttention(p.id, 'deny');
    assert.equal((await asked).allow, false);
  } finally { await w.stop(); }
});

test('"for this session" covers edits inside the project, never one outside it or of git\'s own folder', async () => {
  const w = await world({ harness: true });
  const edit = (...files: string[]) => ({ name: 'Edit', kind: 'edit' as const, input: {}, files });
  const asked = () => [...w.store.attention.values()].filter((a) => a.state === 'open').filter((a) => a.kind === 'permission');
  const answer = async (choice: string) => { w.store.resolveAttention(asked()[0].id, choice); };
  try {
    await w.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'fix the parser' }, owner);
    const run = w.runs[0];
    const first = run.permit(edit(join(proj, 'a.ts')));
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(asked()[0].options?.map((o) => o.id), ['allow', 'always', 'free', 'deny']);
    await answer('always');
    assert.equal((await first).allow, true);
    assert.equal((await run.permit(edit(join(proj, 'sub', 'b.ts')))).allow, true);
    assert.equal(asked().length, 0);
    for (const files of [[join(stray, 'x.ts')], [join(proj, 'a.ts'), join(stray, 'x.ts')], [join(proj, '.git', 'config')]]) {
      const p = run.permit(edit(...files));
      await new Promise((r) => setTimeout(r, 0));
      assert.deepEqual(asked()[0]?.options?.map((o) => o.id), ['allow', 'deny'], files.join());
      await answer('deny');
      assert.equal((await p).allow, false);
    }
  } finally { await w.stop(); }
});

/** a projects service that matches like the real one: by tier, with the candidates it considered */
function finder(tier: 'exact' | 'part' | 'typo' | undefined, candidates: string[], defaults?: Record<string, string>): Projects {
  const thing = (id: string): Thing => ({ id, kind: 'project', name: id.replace('project:', ''), source: 'projects', attrs: { path: id === 'project:proj' ? proj : join(dev, id), slug: id.replace('project:', ''), branch: 'main' }, updatedAt: 0 });
  return {
    resolve: () => undefined,
    find: () => (tier ? { thing: thing(candidates[0]), tier, candidates: candidates.map(thing) } : { candidates: candidates.map(thing) }),
    agentDefaults: () => defaults,
    forPath: () => undefined,
    pathOf: (id: string) => (id === 'project:proj' ? proj : undefined),
    relationDecision: () => undefined,
  } as unknown as Projects;
}

test('a name that only resembles a project is refused for Atlas, with the candidates; the owner may start on it', async () => {
  const w = await world();
  try {
    w.provide('projects', finder('typo', ['project:proj']));
    await assert.rejects(w.call('agent.dispatch', { project: 'porj', provider: 'claude', task: 'go' }, core), /"porj" is not the name of a project; it only resembles proj \(proj, .*proj\)\. Ask the owner/);
    w.provide('projects', finder('part', ['project:proj']));
    await assert.rejects(w.call('agent.dispatch', { project: 'roj', provider: 'claude', task: 'go' }, core), /only resembles/);
    assert.equal(w.runs.length, 0);
    const r = (await w.call('agent.dispatch', { project: 'roj', provider: 'claude', task: 'go' }, owner)) as { session: string };
    assert.equal(w.store.sessions.get(r.session)?.project, 'project:proj');
    w.provide('projects', finder(undefined, ['project:vinet-arm', 'project:vinet-hub']));
    await assert.rejects(w.call('agent.dispatch', { project: 'vinet', provider: 'claude', task: 'go' }, core), /fits more than one project: vinet-arm .*; vinet-hub/);
  } finally { await w.stop(); }
});

test('a run has a name of its own; what it is for stands beside it and goes on with the run that takes over', async () => {
  const w = await turnWorld();
  try {
    const a = await w.start('fix the parser\nand its tests'), b = await w.start('write the docs');
    const of = (id: string) => w.store.sessions.get(id)!;
    assert.deepEqual([of(a.id).title, of(a.id).task], ['Agent Smith', 'fix the parser']);
    assert.deepEqual([of(b.id).title, of(b.id).task], ['Agent Jones', 'write the docs']);
    assert.equal(w.store.things.get(`agent:${a.id}`)!.name, 'Agent Smith', 'on the map as well');
    const list = (await w.call('agent.list', {}, core)) as { name: string; task: string }[];
    assert.ok(list.some((x) => x.name === 'Agent Jones' && x.task === 'write the docs'));
  } finally { await w.stop(); }
});

test('agent.dispatch says where the run works: project name, folder and branch', async () => {
  const w = await world();
  try {
    w.provide('projects', finder('exact', ['project:proj']));
    const t = w.store.things.get('project:proj')!;
    w.store.upsert({ ...t, attrs: { ...t.attrs, branch: 'main' } });
    const r = (await w.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'go' }, core)) as Record<string, Json>;
    assert.deepEqual({ ...r, session: 'x' }, { session: 'x', agent: 'Agent Smith', provider: 'claude', model: null, project: 'project:proj', name: 'proj', path: proj, branch: 'main' });
  } finally { await w.stop(); }
});

test('the project\'s atlas.json agent defaults apply where the caller leaves it open, and only for their provider', async () => {
  const w = await world();
  try {
    const runs: RunContext[] = [];
    w.runtime.registerProvider({
      id: 'codex', name: 'Fake Codex', options: { effort: ['low', 'medium', 'high'] },
      available: async () => ({ ok: true }),
      start: async (run) => { runs.push(run); return { send: async () => {}, interrupt: async () => {}, stop: async () => {}, done: new Promise<void>(() => {}) }; },
    });
    w.provide('projects', finder('exact', ['project:proj'], { provider: 'codex', model: 'gpt-x', effort: 'high' }));
    const auto = w.store.sessions.get(((await w.call('agent.dispatch', { project: 'proj', task: 'go' }, core)) as { session: string }).session)!;
    assert.deepEqual([auto.provider, auto.model, auto.effort], ['codex', 'gpt-x', 'high']);
    assert.equal(runs[0].model, 'gpt-x');
    const given = w.store.sessions.get(((await w.call('agent.dispatch', { project: 'proj', provider: 'codex', model: 'gpt-y', effort: 'low', task: 'go' }, core)) as { session: string }).session)!;
    assert.deepEqual([given.model, given.effort], ['gpt-y', 'low'], 'what the caller says wins');
    const other = w.store.sessions.get(((await w.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'go' }, core)) as { session: string }).session)!;
    assert.deepEqual([other.provider, other.model, other.effort], ['claude', undefined, undefined], 'a codex model is not given to claude');
    w.provide('projects', finder('exact', ['project:proj'], { model: 'any', effort: 'max' }));
    const loose = w.store.sessions.get(((await w.call('agent.dispatch', { project: 'proj', provider: 'codex', task: 'go' }, core)) as { session: string }).session)!;
    assert.deepEqual([loose.model, loose.effort], ['any', undefined], 'an effort the provider does not offer is left out, not refused');
  } finally { await w.stop(); }
});

/** a world whose agents take files, with uploads in it */
async function fileWorld() {
  const w = await world();
  const dir = tempDir('files-');
  const files = new AttachmentStore(new Db(join(dir, 'f.db')), dir);
  w.provide('attachments', files);
  w.store.onSessionGone((id) => files.release(`session:${id}`));
  const add = (name: string, body: string) => files.add(name, Readable.from([Buffer.from(body)]));
  return { ...w, files, add };
}

test('Atlas hands files the owner attached to it on to an agent, by name, and nothing else', async () => {
  const w = await fileWorld();
  try {
    const plan = await w.add('Plan.md', 'the parser needs a second pass');
    const other = await w.add('private.md', 'not for Atlas');
    await assert.rejects(w.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'x', attachments: [plan.id] }, core), /attached no file .* There are no attached files/);
    w.files.use([plan], 'core');
    await assert.rejects(w.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'x', attachments: [other.id] }, core), /attached no file .* Attached: Plan\.md/);
    await assert.rejects(w.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'x', attachments: [plan.id] }, { kind: 'agent' }), /owner/);
    assert.equal(w.owner.asked.length, 0, 'the owner is not asked for something that cannot be');

    const r = (await w.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'Fix the parser.', attachments: ['plan.md'] }, core)) as { session: string };
    assert.match(w.owner.asked[0]!.detail!, /Attached: Plan\.md/);
    assert.match(w.runs[0]!.prompt, /the parser needs a second pass/);
    assert.ok(!w.runs[0]!.task.includes('second pass'), 'the content is no part of the task');
    assert.deepEqual(w.store.items(r.session)[0]!.attachments?.map((a) => a.name), ['Plan.md']);

    const more = await w.add('more.txt', 'and the lexer');
    w.files.use([more], 'core');
    await w.call('agent.send', { session: r.session, text: 'This too.', attachments: ['more.txt'] }, core);
    assert.match(w.sent.at(-1)!, /This too\.[\s\S]*and the lexer/);

    // Atlas's conversation is cleared: the run still has its files; the run is deleted: they go
    w.files.release('core');
    assert.ok(w.files.get(plan.id));
    await w.call('agent.interrupt', { session: r.session }, owner);
    await w.call('agent.stop', { session: r.session }, owner);
    await w.call('agent.delete', { session: r.session }, owner);
    assert.equal(w.files.get(plan.id), undefined);
    assert.ok(w.files.get(other.id));
  } finally { await w.stop(); }
});

test('a deleted run is gone for good: its process, its observer and its transcript do not bring it back', async () => {
  const w = await fileWorld();
  const gone: string[] = [];
  w.store.setBroadcast((m) => { if (m.t === 'session.removed') gone.push(m.id); });
  try {
    const { session } = (await w.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'x' }, owner)) as { session: string };
    const run = w.runs.at(-1)!;
    run.patch({ nativeId: 'native-1' });
    await assert.rejects(w.call('agent.delete', { session }, owner), /still working/);
    await assert.rejects(w.call('agent.delete', { session }, core), /owner/i);
    run.patch({ state: 'finished' });
    await w.call('agent.delete', { session }, owner);
    run.emit({ type: 'assistant', text: 'late' });
    run.patch({ state: 'failed' });
    assert.deepEqual([w.store.sessions.has(session), w.store.items(session).length, w.store.things.has(`agent:${session}`), gone], [false, 0, false, [session]]);

    // the provider's own transcript of it is on the disk, where the observer looks
    const seen = { id: 'cc-native-1', nativeId: 'native-1', provider: 'claude', cwd: proj, title: 'x', state: 'idle' as const, startedAt: 1 };
    w.runtime.observe({ ...seen, updatedAt: Date.now() });
    w.runtime.observeItem({ id: 'i1', session: 'cc-native-1', turn: 1, ts: 1, type: 'assistant', text: 'x' });
    assert.deepEqual([w.store.sessions.has('cc-native-1'), w.store.items('cc-native-1').length], [false, 0]);
    w.runtime.observe({ ...seen, updatedAt: Date.now() + 60_000 });
    assert.ok(w.store.sessions.has('cc-native-1'), 'someone went on with it elsewhere');
  } finally { await w.stop(); }
});

/** a world whose policy.json says what is given */
async function ruled(freeHand: Record<string, unknown>) {
  const policy = join(base, 'harness', 'policy.json');
  writeFileSync(policy, JSON.stringify({ version: 1, freeHand }));
  const back = () => writeFileSync(policy, STEPS);
  try {
    // the harness watches this file: put back while the world runs, the test's own rules would be gone in the middle of it
    const w = await world({ harness: true });
    return { ...w, stop: async () => { try { await w.stop(); } finally { back(); } } };
  } catch (err) { back(); throw err; }
}
test('the owner\'s own policy lies beside the one that comes with AtlasOS and takes its place; Settings leaves the other alone', async () => {
  const [shipped, own] = ['policy.json', 'policy.local.json'].map((n) => join(base, 'harness', n));
  const owner: Caller = { kind: 'owner' };
  type Got = { policy: { freeHand: { byAtlas: string; rules: Record<string, string> } }; files: { policy: string } };
  const w = await world({ harness: true });
  try {
    const before = await w.call('harness.get', {}, owner) as unknown as Got;
    assert.deepEqual([before.files.policy, before.policy.freeHand.byAtlas], [shipped, 'steps']);
    await w.call('harness.set', { policy: { version: 1, freeHand: { rules: { unknown: 'allow' } } } }, owner);
    const after = await w.call('harness.get', {}, owner) as unknown as Got;
    assert.deepEqual([after.files.policy, after.policy.freeHand.byAtlas, after.policy.freeHand.rules], [own, 'ask', { unknown: 'allow' }]);
    assert.equal(readFileSync(shipped, 'utf8'), STEPS);
  } finally { await w.stop(); rmSync(own, { force: true }); }
});

const start = (w: World, by: Caller, more: Record<string, Json> = {}) => w.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'go', ...more }, by) as Promise<{ session: string; freeHand?: boolean; note?: string }>;
const rest = (w: World, session: string) => { const s = w.store.sessions.get(session)!; s.state = 'idle'; w.store.saveSession(s); };

test('the standing choice "Autonomous Loop": what Atlas starts works on its own, where that is possible', async () => {
  const w = await ruled({ byAtlas: 'free' });
  try {
    // still asked whether it may start: the loop comes first
    w.owner.says = () => 'always';
    const a = await start(w, core);
    assert.deepEqual(w.owner.asked[0].options!.map((o) => o.id), ['free', 'steps', 'always', 'deny']);
    assert.equal(w.owner.asked[0].options![0].style, 'primary');
    assert.equal(a.freeHand, true);
    // from now on without a question
    const b = await start(w, core);
    assert.equal(w.owner.asked.length, 1);
    assert.ok(w.store.sessions.get(b.session)!.free);
    assert.equal((await w.runs[1].permit(editOf(join(proj, 'a.ts')))).allow, true);
    // what it started that way it may also tell what to do next
    w.actions.grants = () => ({ 'agent.dispatch': 'yes', 'agent.send': 'yes' });
    await w.call('agent.send', { session: b.session, text: 'two' }, core);
    assert.equal(w.owner.asked.length, 1);
    // with text from the web before it, everything is asked again
    w.owner.says = () => 'deny';
    await assert.rejects(w.call('agent.send', { session: b.session, text: 'three' }, { kind: 'core', web: 'earlier' }), /said no/);
    await assert.rejects(w.call('agent.dispatch', { project: 'proj', provider: 'claude', task: 'go' }, { kind: 'core', web: 'earlier' }), /said no/);
    // nobody but Atlas gets it by this: not another agent, and the owner chooses in the form
    assert.equal(w.store.sessions.get((await start(w, { kind: 'agent' })).session)!.free, undefined);
    const own = await start(w, owner);
    assert.equal(w.store.sessions.get(own.session)!.free, undefined);
    // a loop of the owner's keeps needing their yes
    await w.call('agent.free', { session: own.session, on: true }, owner);
    await assert.rejects(w.call('agent.send', { session: own.session, text: 'x' }, core), /said no/);
  } finally { await w.stop(); }
});

test('the standing choice where no loop is possible: step by step, and Atlas is told why', async () => {
  const w = await ruled({ byAtlas: 'free', providers: { claude: false } });
  try {
    w.actions.grants = () => ({ 'agent.dispatch': 'yes' });
    const r = await start(w, core);
    assert.equal(w.store.sessions.get(r.session)!.free, undefined);
    assert.match(r.note!, /asks the owner for each step/);
  } finally { await w.stop(); }
});

test('the last thing a run was asked is kept beside its first task', async () => {
  const w = await world();
  try {
    const { session } = await start(w, owner, { task: 'build it' });
    const s = () => w.store.sessions.get(session)!;
    assert.deepEqual([s().task, s().asked], ['build it', undefined]);
    await w.call('agent.send', { session, text: '\n  now test it\nand more' }, owner);
    assert.deepEqual([s().task, s().asked], ['build it', 'now test it']);
    await w.runtime.stop(session);
    await w.call('agent.send', { session, text: 'and ship it' }, core);
    assert.deepEqual([s().task, s().asked], ['build it', 'and ship it'], 'without the mark that it comes from Atlas');
  } finally { await w.stop(); }
});

test('close and keep: a closed run ends, leaves the map, loses nothing, and opens again with the next message', async () => {
  const w = await world();
  try {
    const { session } = await start(w, owner);
    await assert.rejects(w.call('agent.close', { session }, owner), /still working/);
    rest(w, session);
    const at = w.store.sessions.get(session)!.updatedAt, items = w.store.items(session).length;
    await w.call('agent.close', { session }, owner);
    assert.ok(w.store.sessions.get(session)!.closed);
    assert.equal(w.store.things.get(`agent:${session}`), undefined);
    assert.equal(w.store.items(session).length, items);
    await w.call('agent.close', { session, on: false }, owner);
    assert.equal(w.store.sessions.get(session)!.closed, undefined);
    assert.ok(w.store.sessions.get(session)!.kept);
    assert.ok(w.store.sessions.get(session)!.updatedAt - at < 1000, 'it does not count as work');
    await w.call('agent.close', { session }, owner);
    await w.call('agent.send', { session, text: 'one more' }, owner);
    assert.equal(w.store.sessions.get(session)!.closed, undefined);
    assert.equal(w.runs.length, 2);
  } finally { await w.stop(); }
});

test('an agent that is free can take the task instead of a new one; the owner decides', async () => {
  const w = await world();
  try {
    const { session } = await start(w, owner, { task: 'write the parser' });
    const options = () => w.owner.asked.at(-1)!.options!.map((o) => o.id);
    await start(w, core);
    assert.ok(!options().some((o) => o.startsWith('use:')), 'both are at work');
    rest(w, session);
    w.owner.says = (i) => i.options!.find((o) => o.id.startsWith('use:'))?.id;
    const r = await start(w, core, { task: 'now test the parser' });
    assert.match(w.owner.asked.at(-1)!.detail!, /write the parser/);
    assert.equal(r.session, session);
    assert.match(r.note!, /instead of a new agent/);
    assert.match(w.sent.at(-1)!, /^\[From Atlas.*\n\nnow test the parser$/s);
    assert.equal(w.store.sessions.size, 2);
    // closed, or closed while the question was open: not taken
    rest(w, session);
    w.owner.says = (i) => { void w.call('agent.close', { session }, owner); return i.options!.find((o) => o.id.startsWith('use:'))?.id; };
    await assert.rejects(start(w, core), /not free any more/);
    w.owner.says = () => 'deny';
    await assert.rejects(start(w, core), /said no/);
    assert.ok(!options().some((o) => o.startsWith('use:')));
  } finally { await w.stop(); }
});

test('without a standing choice the owner says once per task how freely Atlas\'s agent works, then it is not asked for ordinary work', async () => {
  const w = await ruled({});
  try {
    // also where Atlas may start agents without asking
    w.actions.grants = () => ({ 'agent.dispatch': 'yes', 'agent.send': 'yes' });
    w.owner.says = () => 'free';
    const a = await start(w, core, { task: 'write the parser' });
    assert.equal(w.owner.asked.length, 1);
    assert.deepEqual(w.owner.asked[0].options!.map((o) => o.id), ['free', 'steps', 'deny']);
    assert.equal(w.owner.asked[0].options![0].style, 'primary');
    assert.equal(a.freeHand, true);
    assert.equal((await w.runs[0].permit(editOf(join(proj, 'a.ts')))).allow, true, 'work in its folder is not asked');
    assert.equal((await w.runs[0].permit(bash('git add a.ts'))).allow, true);
    assert.equal((await answering(w, w.runs[0].permit(bash('git push')), 'deny')).allow, false, 'pushing stays the owner\'s decision');
    // "ask each step" is the other answer
    w.owner.says = () => 'steps';
    const b = await start(w, core);
    assert.equal(b.freeHand, undefined);
    assert.equal((await answering(w, w.runs[1].permit(editOf(join(proj, 'a.ts'))), 'deny')).allow, false);
    // a free agent can take the task, with the same choice
    rest(w, b.session);
    w.owner.says = (i) => i.options!.find((o) => o.id.startsWith('usefree:'))?.id;
    const c = await start(w, core, { task: 'now test the parser' });
    assert.deepEqual(w.owner.asked.at(-1)!.options!.map((o) => o.id), ['free', 'steps', `usefree:${b.session}`, `use:${b.session}`, 'deny']);
    assert.equal(c.session, b.session);
    assert.ok(w.store.sessions.get(b.session)!.free, 'the owner chose the loop for this task');
    // a new task for an agent that asks each step: once again the owner's choice
    w.owner.says = () => 'steps';
    const d = await start(w, core);
    rest(w, d.session);
    const before = w.owner.asked.length;
    w.owner.says = () => 'free';
    await w.call('agent.send', { session: d.session, text: 'go on with the tests' }, core);
    assert.equal(w.owner.asked.length, before + 1);
    assert.match(w.owner.asked.at(-1)!.title, /new task for/);
    assert.deepEqual(w.owner.asked.at(-1)!.options!.map((o) => o.id), ['free', 'steps', 'deny']);
    assert.ok(w.store.sessions.get(d.session)!.free);
    w.owner.says = () => 'deny';
    const e = await start(w, core).catch((x: Error) => x);
    assert.match((e as Error).message, /said no/);
  } finally { await w.stop(); }
});

test('Atlas may start agents without asking, and a free agent in the project is still offered to the owner', async () => {
  const w = await world({ harness: true });
  try {
    w.actions.grants = () => ({ 'agent.dispatch': 'yes' });
    const first = await start(w, core, { task: 'write the parser' });
    assert.equal(w.owner.asked.length, 0, 'nobody is free yet');
    await start(w, core);
    assert.equal(w.owner.asked.length, 0, 'the first one is at work');
    rest(w, first.session);
    // the owner gives it to the one that knows the project
    w.owner.says = (i) => i.options!.find((o) => o.id.startsWith('use:'))?.id;
    const again = await start(w, core, { task: 'now test the parser' });
    const card = w.owner.asked.at(-1)!;
    assert.deepEqual(card.options!.map((o) => o.id), [`use:${first.session}`, 'new', 'deny']);
    assert.match(card.detail!, /now test the parser/);
    assert.match(card.detail!, /write the parser/);
    assert.equal(again.session, first.session);
    assert.match(again.note!, /instead of a new agent/);
    assert.match(w.sent.at(-1)!, /now test the parser$/);
    // or wants a new one
    rest(w, first.session);
    w.owner.says = () => 'new';
    const fresh = await start(w, core);
    assert.notEqual(fresh.session, first.session);
    // no answer: a new one starts, as the standing yes says
    w.owner.says = () => 'withdrawn';
    assert.notEqual((await start(w, core)).session, first.session);
    // or nothing at all
    w.owner.says = () => 'deny';
    await assert.rejects(start(w, core), /said no/);
  } finally { await w.stop(); }
});

test('"for this session" covers work commands and reads outside, each by its own yes, and holds for a follow-up', async () => {
  const w = await world({ harness: true });
  try {
    const { session } = await start(w, owner);
    const run = w.runs[0];
    const add = await answering(w, run.permit(bash('git add a.ts')), 'always');
    assert.ok(add.options.includes('always'));
    assert.equal((await run.permit(bash('git add b.ts'))).allow, true);
    // a yes to commands is not a yes to edits or to reads outside
    assert.equal((await answering(w, run.permit(editOf(join(proj, 'a.ts'))), 'deny')).allow, false);
    const out = await answering(w, run.permit(readOf(join(stray, 'notes.txt'))), 'always');
    assert.ok(out.options.includes('always'));
    assert.equal((await run.permit(bash(`cat "${join(stray, 'other.txt')}"`))).allow, true);
    // never for what is the owner's decision
    assert.deepEqual((await answering(w, run.permit(bash('git push')), 'deny')).options.filter((o) => o === 'always'), []);
    // the next message to it starts a new turn of the same run
    rest(w, session);
    await w.call('agent.send', { session, text: 'go on' }, owner);
    assert.equal((await w.runs.at(-1)!.permit(bash('git add c.ts'))).allow, true);
  } finally { await w.stop(); }
});
