import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Db } from './db.ts';
import { Store } from './store.ts';
import { Actions, requestTitle } from './actions.ts';
import type { Caller, Grant } from './actions.ts';

function setup(grants: Record<string, Grant | 'no'>) {
  const store = new Store(new Db(':memory:'));
  const actions = new Actions(store);
  actions.grants = () => grants;
  const calls: string[] = [];
  for (const name of ['file.delete', 'config.set', 'attention.resolve']) {
    actions.register('test', {
      name, description: `does ${name}`, audience: 'owner',
      handler: (p, caller) => {
        calls.push(`${name} as ${caller.kind}${caller.via ? ' via ' + caller.via : ''}`);
        if (name === 'attention.resolve') store.resolveAttention(String(p.id), String(p.option));
      },
    });
  }
  return { store, actions, calls };
}
const openRequest = (store: Store) => [...store.attention.values()].find((a) => a.state === 'open' && a.data?.coreRequest);

test('an owner-only action is refused to Atlas unless it was handed over', async () => {
  const { actions, calls } = setup({});
  await assert.rejects(actions.call('file.delete', {}, { kind: 'core' }), /owner's decision/);
  assert.deepEqual(calls, []);
  assert.ok(!actions.list('core').some((a) => a.name === 'file.delete'));
});

test('"yes" lets Atlas do it with the owner\'s rights and lists it as a tool', async () => {
  const { actions, calls } = setup({ 'file.delete': 'yes' });
  await actions.call('file.delete', {}, { kind: 'core' });
  assert.deepEqual(calls, ['file.delete as owner via core']);
  assert.ok(actions.list('core').some((a) => a.name === 'file.delete'));
  await assert.rejects(actions.call('file.delete', {}, { kind: 'agent' }), /owner's decision/);
});

test('"ask" waits for the owner: allow runs it, deny does not', async () => {
  const { actions, calls, store } = setup({ 'file.delete': 'ask' });
  const run = actions.call('file.delete', { path: 'x' }, { kind: 'core' });
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(calls, []);
  store.resolveAttention(openRequest(store)!.id, 'allow');
  await run;
  assert.deepEqual(calls, ['file.delete as owner via core']);

  const second = actions.call('file.delete', {}, { kind: 'core' });
  await new Promise((r) => setTimeout(r, 5));
  store.resolveAttention(openRequest(store)!.id, 'deny');
  await assert.rejects(second, /said no/);
  assert.equal(calls.length, 1);
});

test('Atlas\'s request is a sentence, shows the values first and says when it runs out', async () => {
  assert.equal(requestTitle('file.delete', 'Delete a file or folder of a place: it is moved to a trash folder.'), 'Atlas wants to delete a file or folder of a place');
  assert.equal(requestTitle('server.restart', 'Restart the AtlasOS server (owner only), e.g. after …'), 'Atlas wants to restart the AtlasOS server');
  assert.equal(requestTitle('x.y', 'Public key a device needs.'), 'Atlas wants to use "x.y"');
  const { actions, store } = setup({ 'file.delete': 'ask' });
  const run = actions.call('file.delete', { path: 'C:/x.txt' }, { kind: 'core' });
  await new Promise((r) => setTimeout(r, 5));
  const item = openRequest(store)!;
  assert.equal(item.detail!.split('\n')[0], 'path: C:/x.txt');
  assert.ok(item.expiresAt! > Date.now());
  store.resolveAttention(item.id, 'deny');
  await assert.rejects(run);
});

test('settings, rules and sign-in always ask, even when set to "yes"', async () => {
  const { actions, calls, store } = setup({ 'config.set': 'yes' });
  assert.equal(actions.grant('config.set'), 'ask');
  const run = actions.call('config.set', {}, { kind: 'core' });
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(calls, []);
  store.resolveAttention(openRequest(store)!.id, 'allow');
  await run;
});

test('Atlas cannot answer its own request to the owner', async () => {
  const { actions, store } = setup({ 'file.delete': 'ask', 'attention.resolve': 'yes' });
  const run = actions.call('file.delete', {}, { kind: 'core' });
  await new Promise((r) => setTimeout(r, 5));
  const id = openRequest(store)!.id;
  await assert.rejects(actions.call('attention.resolve', { id, option: 'allow' }, { kind: 'core' }), /only the owner/);
  store.resolveAttention(id, 'deny');
  await assert.rejects(run);
});

test('what is open to Atlas can ask first, be free or be switched off; an action may ask by itself', async () => {
  const grants: Record<string, 'ask' | 'yes' | 'no'> = {};
  const { actions, calls, store } = setup(grants);
  actions.register('test', { name: 'app.start', description: 'Start an app', asks: true, handler: (_p, c) => { calls.push(`start${c.confirmed ? ' confirmed' : ''}`); } });
  actions.register('test', { name: 'app.list', description: 'List apps', handler: () => { calls.push('list'); } });
  actions.register('test', { name: 'agent.go', description: 'Start an agent', asks: true, asksItself: true, handler: (_p, c) => { calls.push(`go${c.ask ? ' ask' : ''}`); } });
  const go = async (name: string, option?: string, caller: Partial<Caller> = {}) => {
    calls.length = 0;
    const run = actions.call(name, {}, { kind: 'core', ...caller });
    run.catch(() => {});
    await new Promise((r) => setTimeout(r, 5));
    const item = openRequest(store);
    assert.equal(!!item, !!option, `${name}: a question`);
    if (item) store.resolveAttention(item.id, option!);
    await run;
    return calls.join();
  };
  assert.deepEqual([actions.coreLevel('app.start'), actions.coreLevel('app.list')], ['ask', 'yes']);
  assert.equal(await go('app.start', 'allow'), 'start confirmed');
  await assert.rejects(go('app.start', 'deny'), /said no/);
  assert.equal(await go('app.list'), 'list');
  assert.equal(await go('agent.go'), 'go ask');
  assert.equal(await go('app.start', undefined, { kind: 'owner' }), 'start');
  grants['app.start'] = 'yes'; grants['agent.go'] = 'yes'; grants['app.list'] = 'ask';
  assert.equal(await go('app.start'), 'start');
  assert.equal(await go('app.start', 'allow', { web: 'earlier' }), 'start confirmed', 'a page may have asked for it');
  assert.equal(await go('agent.go'), 'go');
  assert.equal(await go('app.list', 'allow'), 'list');
  grants['app.list'] = 'no';
  assert.ok(!actions.list('core').some((a) => a.name === 'app.list'));
  await assert.rejects(go('app.list'), /switched "app.list" off/);
  assert.equal(await go('app.list', undefined, { kind: 'owner' }), 'list');
});

test('"Always allow" saves itself, and is offered only where it would end the asking', async () => {
  const grants: Record<string, 'ask' | 'yes' | 'no'> = { 'file.delete': 'ask', 'config.set': 'ask', 'file.rename': 'ask' };
  const { actions, store } = setup(grants);
  actions.register('test', { name: 'app.start', description: 'Start an app', asks: true, handler: () => {} });
  for (const name of ['config.set', 'file.rename']) if (!actions.has(name)) actions.register('test', { name, description: 'Change it', audience: 'owner', handler: () => {} });
  const ask = async (name: string, option: string, caller: Partial<Caller> = {}) => {
    const run = actions.call(name, {}, { kind: 'core', ...caller });
    run.catch(() => {});
    await new Promise((r) => setTimeout(r, 5));
    const item = openRequest(store);
    if (item) store.resolveAttention(item.id, option);
    await run;
    return item?.options.map((o) => o.id);
  };
  assert.deepEqual(await ask('app.start', 'allow'), ['allow', 'deny'], 'nothing could save it');
  actions.saveAlways = (name) => { grants[name] = 'yes'; };
  assert.deepEqual(await ask('app.start', 'always'), ['allow', 'always', 'deny']);
  assert.equal(grants['app.start'], 'yes');
  assert.equal(await ask('app.start', 'allow'), undefined, 'no question any more');
  assert.deepEqual(await ask('app.start', 'allow', { web: 'earlier' }), ['allow', 'deny'], 'web text is the reason, not the setting');
  assert.deepEqual(await ask('file.rename', 'always'), ['allow', 'always', 'deny']);
  assert.equal(grants['file.rename'], 'yes');
  for (const name of ['file.delete', 'config.set']) assert.deepEqual(await ask(name, 'allow'), ['allow', 'deny'], name);
});

test('a run\'s free hand is never answered by Atlas, even when it may answer approvals', async () => {
  const { actions, store } = setup({ 'attention.resolve': 'yes' });
  const { item, answer } = store.ask({ kind: 'permission', session: 's', title: 'x', options: [{ id: 'allow', label: 'Allow' }, { id: 'free', label: 'Free' }, { id: 'free:push', label: 'Push' }] });
  for (const option of ['free', 'free:push']) await assert.rejects(actions.call('attention.resolve', { id: item.id, option }, { kind: 'core' }), /Only the owner/);
  await actions.call('attention.resolve', { id: item.id, option: 'allow' }, { kind: 'core' });
  assert.equal(await answer, 'allow');
});

test('text from the web before Atlas turns a free hand into a question', async () => {
  const { actions, calls, store } = setup({ 'file.delete': 'yes' });
  actions.register('test', { name: 'home.light', description: 'Switch a light', audience: 'owner', grant: () => 'yes', handler: () => { calls.push('light'); } });
  const asks = async (name: string, web: 'now' | 'earlier') => {
    const run = actions.call(name, {}, { kind: 'core', web });
    await new Promise((r) => setTimeout(r, 5));
    const item = openRequest(store);
    if (item) store.resolveAttention(item.id, 'allow');
    await run;
    return !!item;
  };
  assert.equal(await asks('file.delete', 'now'), true);
  assert.equal(await asks('file.delete', 'earlier'), true);
  assert.equal(await asks('home.light', 'now'), true);
  assert.equal(await asks('home.light', 'earlier'), false);
});

test('what is the owner\'s alone goes to the owner for one time when Atlas is asked for it', async () => {
  const grants: Record<string, Grant | 'no'> = {};
  const { actions, calls, store } = setup(grants);
  actions.saveAlways = (name) => { grants[name] = 'yes'; };
  actions.register('test', { name: 'keys.make', description: 'Make a key', audience: 'owner', handover: false, handler: () => {} });
  actions.register('test', { name: 'home.light', description: 'Switch a light', audience: 'owner', grant: () => undefined, handler: () => {} });
  let seen: Caller | undefined;
  actions.register('test', {
    name: 'file.move', description: 'Move a file', audience: 'owner', preview: (p) => { if (p.path === 'gone') throw new Error('That file does not exist.'); return 'File: a.txt'; },
    handler: (_p, c) => { seen = c; },
  });
  const ask = async (name: string, option: string, caller: Partial<Caller> = {}, params = {}) => {
    const run = actions.call(name, params, { kind: 'core', mayAsk: true, ...caller });
    run.catch(() => {});
    await new Promise((r) => setTimeout(r, 5));
    const item = openRequest(store);
    if (item) store.resolveAttention(item.id, option);
    await run;
    return item;
  };
  const item = await ask('file.delete', 'allow');
  assert.deepEqual(item!.options.map((o) => [o.id, o.label]), [['allow', 'Allow once'], ['deny', 'Decline']]);
  assert.deepEqual(calls, ['file.delete as owner via core']);
  assert.deepEqual(grants, {}, 'nothing is kept');
  assert.ok(await ask('file.delete', 'allow'), 'the next time asks again');
  // a second question of an action has its own words and no "Always allow"
  const second = actions.confirm('file.delete', 'Delete a file for good', { path: 'a', forever: true }, undefined, { yes: 'Delete for good', no: 'Keep it' });
  const open = openRequest(store)!;
  assert.deepEqual(open.options.map((o) => [o.id, o.label]), [['allow', 'Delete for good'], ['deny', 'Keep it']]);
  store.resolveAttention(open.id, 'deny');
  await assert.rejects(second, /said no/);
  await assert.rejects(ask('file.delete', 'deny'), /said no/);
  assert.match((await ask('file.move', 'allow', {}, { path: 'a.txt' }))!.detail!, /^File: a\.txt/);
  assert.deepEqual([seen!.kind, seen!.via, seen!.confirmed], ['owner', 'core', true]);
  assert.match((await ask('file.move', 'allow', { web: 'now' }))!.detail!, /^Atlas has read text from the web/);
  // refused before the owner is asked for nothing
  const before = store.attention.size;
  await assert.rejects(ask('file.move', 'allow', {}, { path: 'gone' }), /does not exist/);
  for (const name of ['attention.resolve', 'keys.make', 'home.light']) await assert.rejects(ask(name, 'allow'), /owner's decision/, name);
  grants['file.delete'] = 'no';
  await assert.rejects(ask('file.delete', 'allow'), /owner's decision/, 'the owner keeps it');
  await assert.rejects(ask('file.move', 'allow', { kind: 'agent' }), /owner's decision/, 'a working agent cannot ask this way');
  assert.equal(store.attention.size, before);
  assert.deepEqual(actions.onceList().map((a) => a.name), ['config.set', 'file.move']);
});
