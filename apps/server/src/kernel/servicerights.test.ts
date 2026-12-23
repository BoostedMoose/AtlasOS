// The limits of connected services, enforced in the registry whatever the caller's module does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Json, ServiceLevel } from '@atlas/protocol';
import { Actions } from './actions.ts';
import type { Caller } from './actions.ts';
import { Db } from './db.ts';
import { SERVICE_ACTIONS, serviceRule } from './servicerights.ts';
import type { ServiceRights } from './servicerights.ts';
import { Store } from './store.ts';

const service: Caller = { kind: 'service', service: 'svc-1' };

function setup(rights: Partial<ServiceRights> | undefined) {
  const store = new Store(new Db(':memory:'));
  const actions = new Actions(store);
  const calls: { name: string; params: Record<string, Json>; caller: Caller }[] = [];
  const string = { type: 'string' as const };
  const add = (name: string, properties = {}, audience?: 'owner') => actions.register('test', {
    name, description: name, audience, params: { type: 'object', properties }, handler: (params, caller) => { calls.push({ name, params, caller }); return 'done'; },
  });
  for (const name of Object.keys(SERVICE_ACTIONS)) {
    add(name, { project: string, text: string, ...(name === 'briefing.set' ? { author: string } : {}), ...(name === 'app.test' ? { url: { ...string, description: 'x (owner only)' }, app: string } : {}) });
  }
  for (const name of ['agent.dispatch', 'agent.send', 'chat.list', 'chat.history', 'core.history', 'core.stop', 'attention.list', 'harness.get', 'mandate.list', 'sheet.put', 'proposal.add', 'file.open', 'brand.new']) add(name);
  for (const name of ['file.delete', 'config.get', 'config.set', 'gateway.create', 'gateway.keys', 'access.devices', 'attention.resolve']) add(name, {}, 'owner');
  let now = rights && { name: 'Probe', level: 'talk' as ServiceLevel, actions: [], projects: [], ...rights };
  actions.services = (id) => (id === 'svc-1' ? now : undefined);
  actions.projectId = (ref) => ({ alpha: 'project:alpha', 'project:alpha': 'project:alpha', beta: 'project:beta' })[ref];
  const may = async (name: string, params = {}) => actions.call(name, params, service).then(() => true, () => false);
  return { store, actions, calls, may, revoke: () => { now = undefined; } };
}
const allowed = async (s: ReturnType<typeof setup>, names: string[]) => { const out: string[] = []; for (const n of names) if (await s.may(n)) out.push(n); return out; };
const ALL = Object.keys(SERVICE_ACTIONS);

test('talk only: no action at all, and none is listed', async () => {
  const s = setup({});
  assert.deepEqual(await allowed(s, s.actions.list().map((a) => a.name)), []);
  assert.deepEqual(s.actions.listFor(service), []);
  assert.equal(s.calls.length, 0);
});

test('read and act open exactly the actions classified so; those with a reason need their own tick', async () => {
  const plain = (needs: string[]) => ALL.filter((n) => needs.includes(SERVICE_ACTIONS[n].needs) && !SERVICE_ACTIONS[n].single);
  const read = setup({ level: 'read' });
  assert.deepEqual(await allowed(read, read.actions.list().map((a) => a.name)), plain(['read']));
  assert.deepEqual(read.actions.listFor(service).map((a) => a.name), plain(['read']));
  const act = setup({ level: 'act' });
  assert.deepEqual(await allowed(act, act.actions.list().map((a) => a.name)), plain(['read', 'act']));
  const one = setup({ actions: ['todo.add', 'file.grep'] });
  assert.deepEqual((await allowed(one, one.actions.list().map((a) => a.name))).sort(), ['file.grep', 'todo.add']);
});

test('owner-only and unclassified actions stay closed even when a key names them', async () => {
  const names = ['file.delete', 'config.get', 'config.set', 'gateway.create', 'gateway.keys', 'access.devices', 'attention.resolve', 'chat.history', 'core.history', 'agent.dispatch', 'harness.get', 'brand.new', 'not.there', '__proto__', 'constructor', 'toString'];
  const s = setup({ level: 'act', actions: names });
  assert.deepEqual(await allowed(s, names), []);
  for (const n of names) assert.equal(serviceRule(n), undefined, n);
});

test('what the owner handed to Atlas does not pass on to a service, and nothing is put to the owner', async () => {
  const s = setup({ level: 'act', actions: ['file.delete'] });
  s.actions.grants = () => ({ 'file.delete': 'yes', 'config.set': 'ask' });
  assert.equal(await s.may('file.delete'), false);
  assert.equal(await s.may('config.set'), false);
  assert.equal(s.store.attention.size, 0, 'a refusal is not a request to the owner');
  await s.actions.call('file.delete', {}, { kind: 'core' });
  assert.equal(s.calls.length, 1, 'Atlas itself still may');
});

test('an owner-only action does not open because its name is on the list', async () => {
  const s = setup({ level: 'act' });
  s.actions.unregister('test', 'todo.add');
  s.actions.register('test', { name: 'todo.add', description: '', audience: 'owner', handler: () => 'done' });
  assert.equal(await s.may('todo.add'), false);
  assert.ok(!s.actions.listFor(service).some((a) => a.name === 'todo.add'));
});

test('a revoked key ends in the middle of an answer; an unknown or missing key opens nothing', async () => {
  const s = setup({ level: 'act' });
  assert.equal(await s.may('app.list'), true);
  s.revoke();
  assert.equal(await s.may('app.list'), false);
  for (const caller of [{ kind: 'service' }, { kind: 'service', service: 'other' }] as Caller[]) {
    await assert.rejects(s.actions.call('app.list', {}, caller), /not valid/);
    assert.deepEqual(s.actions.listFor(caller), []);
  }
  assert.deepEqual(s.actions.listFor({ kind: 'core' }), []);
});

test('a key limited to projects: only those, by any name for them, and nothing that spans projects', async () => {
  const s = setup({ level: 'act', projects: ['project:alpha'], actions: ['file.grep', 'task.list'] });
  assert.equal(await s.may('briefing.get', { project: 'beta' }), false);
  assert.equal(await s.may('briefing.get', { project: 'unknown' }), false);
  assert.equal(await s.may('todo.list'), false, 'leaving the project out must not mean all');
  assert.equal(await s.may('briefing.get', { project: 'alpha' }), true);
  assert.equal(s.calls.at(-1)!.params.project, 'project:alpha', 'the action gets the checked id');
  for (const n of ['project.list', 'file.search', 'file.list', 'file.grep', 'sheet.get', 'app.start', 'todo.done', 'reminder.list']) assert.equal(await s.may(n), false, n);
  assert.equal(await s.may('knowledge.search'), true);
  const listed = s.actions.listFor(service).find((a) => a.name === 'todo.list')!;
  assert.deepEqual(listed.params.required, ['project']);
});

test('parameters a service may not set are dropped before the action sees them, and not offered', async () => {
  const s = setup({ level: 'act', actions: ['briefing.set'] });
  await s.actions.call('briefing.set', { project: 'alpha', author: 'owner', text: 'x', made: 'up' }, service);
  assert.deepEqual(s.calls.at(-1)!.params, { project: 'alpha', text: 'x' });
  await s.actions.call('app.test', { app: 'a', url: 'http://10.0.0.1' }, service);
  assert.deepEqual(s.calls.at(-1)!.params, { app: 'a' });
  assert.deepEqual(Object.keys(s.actions.listFor(service).find((a) => a.name === 'app.test')!.params.properties), ['project', 'text', 'app']);
  assert.equal(s.calls.at(-1)!.caller.kind, 'service', 'the action knows it is not the owner or Atlas');
});

test('keys and connections cannot be handed to Atlas, and it cannot change them through the settings', async () => {
  const store = new Store(new Db(':memory:'));
  const actions = new Actions(store);
  actions.grants = () => ({ 'gateway.create': 'yes', 'config.set': 'ask' });
  actions.register('test', { name: 'gateway.create', description: '', audience: 'owner', handover: false, handler: () => 'key' });
  actions.register('test', { name: 'config.set', description: '', audience: 'owner', handler: () => 'set' });
  await assert.rejects(actions.call('gateway.create', {}, { kind: 'core' }), /owner's decision/);
  assert.ok(!actions.list('core').some((a) => a.name === 'gateway.create'));
  for (const section of ['gateway', 'connections']) await assert.rejects(actions.call('config.set', { section, value: {} }, { kind: 'core' }), /by the owner only/);
  assert.equal(store.attention.size, 0);
});
