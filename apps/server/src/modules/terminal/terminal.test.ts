// Who may use the terminal, and what the owner is asked. The registry, the store and the shells are real.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Json, TerminalInfo, TerminalList, TerminalRead, TerminalRun, TerminalTasks, Thing } from '@atlas/protocol';
import { Actions } from '../../kernel/actions.ts';
import type { ActionDef, Caller, CoreLevel } from '../../kernel/actions.ts';
import { Db } from '../../kernel/db.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { SERVICE_ACTIONS } from '../../kernel/servicerights.ts';
import { Store } from '../../kernel/store.ts';
import { tempDir } from '../../testing/temp.ts';
import def from './index.ts';

const stops: (() => void | Promise<void>)[] = [];
after(async () => { for (const s of stops) await s(); });

const DESK: Caller = { kind: 'owner', device: 'desk' }, PHONE: Caller = { kind: 'owner', device: 'phone' };

async function setup(grants: Record<string, CoreLevel> = {}) {
  const dir = realpathSync.native(tempDir());
  const store = new Store(new Db(':memory:'));
  const actions = new Actions(store);
  actions.grants = () => grants;
  actions.services = () => ({ name: 'Probe', level: 'act', actions: actions.list().map((a) => a.name), projects: [] });
  const value = { terminal: { enabled: true as unknown } };
  const changed: (() => void)[] = [], stop: (() => void | Promise<void>)[] = [];
  const project = { id: 'project:demo', kind: 'project', name: 'Demo' } as Thing;
  const projects = { resolve: (r: string) => (/demo/i.test(r) ? project : undefined), pathOf: () => dir, forPath: (p: string) => (resolve(p).startsWith(dir) ? project : undefined) };
  const ctx = {
    id: 'terminal', store, actions, action: (d: ActionDef) => actions.register('terminal', d), call: actions.call.bind(actions),
    config: { value, onChange: (fn: () => void) => changed.push(fn) }, use: (n: string) => (n === 'projects' ? projects : undefined),
    onStop: (fn: () => void | Promise<void>) => { stop.push(fn); }, log: console,
  } as unknown as ModuleContext;
  actions.register('access', { name: 'access.devices', description: 'd', audience: 'owner', handler: () => [{ id: 'desk', label: 'Firefox on Linux' }] });
  await def.setup(ctx);
  stops.push(...stop);
  const call = <T>(name: string, params: Record<string, Json> = {}, as: Caller = DESK) => actions.call(`terminal.${name}`, params, as) as Promise<unknown> as Promise<T>;
  const finished = async (id: string) => {
    let r = await call<TerminalRead>('read', { id });
    while (r.info?.running) r = await call('read', { id, from: 0, rev: r.rev, wait: 5000 });
    return call<TerminalRead>('read', { id, from: 0 });
  };
  return { dir, store, actions, call, finished, stop: () => Promise.all(stop.map((s) => s())), set: (enabled: unknown) => { value.terminal.enabled = enabled; for (const fn of changed) fn(); } };
}

const MINE = ['terminal.close', 'terminal.input', 'terminal.interrupt', 'terminal.list', 'terminal.open', 'terminal.read', 'terminal.run', 'terminal.tasks'];

test('Atlas, agents, services and the server are refused every terminal action, whatever the settings say', async () => {
  // the owner's settings hand every one of them to Atlas: that must change nothing
  const s = await setup(Object.fromEntries(MINE.map((n) => [n, 'yes' as const])));
  const names = s.actions.list().map((a) => a.name).filter((n) => n.startsWith('terminal.')).sort();
  assert.deepEqual(names, MINE);
  const { id } = await s.call<TerminalInfo>('open', { cwd: s.dir });
  const mark = join(s.dir, 'mark.txt');
  const params: Record<string, Json> = { id, cwd: s.dir, command: `echo x > "${mark}"`, text: 'x', confirm: true };
  const strangers: [string, Caller][] = [
    ['Atlas', { kind: 'core' }],
    ['Atlas in its conversation, which may ask for one time', { kind: 'core', mayAsk: true }],
    ['Atlas with a device', { kind: 'core', mayAsk: true, device: 'desk', confirmed: true }],
    ['Atlas with rights handed to it', { kind: 'owner', via: 'core', device: 'desk', confirmed: true }],
    ['an agent', { kind: 'agent', session: 'run-1' }],
    ['a service with a key for everything', { kind: 'service', service: 'svc-1' }],
    ['the server itself', { kind: 'system' }],
    ['the owner without a signed-in device', { kind: 'owner' }],
  ];
  for (const [who, caller] of strangers) {
    for (const name of names) {
      if (name === 'terminal.list' && who === 'the server itself') { await assert.rejects(s.actions.call(name, params, caller), /owner's alone/); continue; }
      await assert.rejects(s.actions.call(name, params, caller), /owner|not open to connected services/, `${name} by ${who}`);
    }
  }
  assert.equal(s.store.attention.size, 0, 'nobody was even asked');
  assert.equal(existsSync(mark), false);
  const list = await s.call<TerminalList>('list');
  assert.deepEqual(list.terminals.map((t) => t.id), [id], 'nothing was opened or ended');
  await s.stop();
});

test('no terminal action is in any list handed to Atlas, to services, or offered for a handover', async () => {
  const s = await setup(Object.fromEntries(MINE.map((n) => [n, 'ask' as const])));
  const mine = (list: { name: string }[]) => list.filter((a) => a.name.startsWith('terminal'));
  assert.deepEqual(mine(s.actions.list('core')), [], 'the tools of Atlas');
  assert.deepEqual(mine(s.actions.onceList()), [], 'what Atlas may put to the owner for one time');
  assert.deepEqual(mine(s.actions.listFor({ kind: 'service', service: 'svc-1' })), []);
  assert.deepEqual(Object.keys(SERVICE_ACTIONS).filter((n) => n.startsWith('terminal')), []);
  for (const a of mine(s.actions.list()) as { name: string; audience?: string; handover?: boolean; once?: boolean }[]) {
    assert.deepEqual([a.audience, a.handover, a.once], ['owner', false, undefined], a.name);
    assert.equal(s.actions.grant(a.name), undefined);
  }
});

test('a command that deletes is named first and runs only after the yes; others run at once', async () => {
  const s = await setup();
  const { id } = await s.call<TerminalInfo>('open', { project: 'demo' });
  const file = join(s.dir, 'notes.txt');
  writeFileSync(file, 'x');
  const asked = await s.call<TerminalRun>('run', { id, command: 'rm notes.txt' });
  assert.ok('confirm' in asked && /deletes files/.test(asked.confirm[0]), JSON.stringify(asked));
  assert.ok(existsSync(file));
  assert.deepEqual((await s.call<TerminalRead>('read', { id })).commands, [], 'a question leaves no trace in the history');
  assert.ok('confirm' in await s.call<TerminalRun>('run', { id, command: 'git push' }));
  assert.ok('started' in await s.call<TerminalRun>('run', { id, command: 'echo fine' }));
  await s.finished(id);
  assert.ok('started' in await s.call<TerminalRun>('run', { id, command: 'rm notes.txt', confirm: true }));
  await s.finished(id);
  assert.equal(existsSync(file), false);
  await assert.rejects(s.call('run', { id, command: '  ' }), /needs "command"|Type a command/);
  await assert.rejects(s.call('run', { id, command: 'x'.repeat(9000) }), /8000 characters/);
});

test('the event log gets the program, the device and the project, never the command', async () => {
  const s = await setup();
  const { id } = await s.call<TerminalInfo>('open', { cwd: s.dir });
  await s.call('run', { id, command: 'echo hunter2 --password hunter2' });
  const r = await s.finished(id);
  assert.match(r.commands[0].command, /hunter2/);
  const events = s.store.recentEvents().filter((e) => e.type.startsWith('terminal.'));
  assert.deepEqual(events.map((e) => [e.type, e.text, e.thing, e.data?.device]), [
    ['terminal.opened', `Terminal opened, ${(await s.call<TerminalList>('list')).shells[0].name} (from Firefox on Linux)`, 'project:demo', 'desk'],
    ['terminal.run', 'echo (from Firefox on Linux)', 'project:demo', 'desk'],
  ]);
  assert.ok(events.every((e) => e.ts > 0));
  assert.ok(!JSON.stringify(s.store.recentEvents()).includes('hunter2'));
});

test('all devices of the owner see a terminal; one that is signed out takes its own with it', async () => {
  const s = await setup();
  const mine = await s.call<TerminalInfo>('open', { cwd: s.dir }, PHONE);
  const other = await s.call<TerminalInfo>('open', { cwd: s.dir }, DESK);
  assert.equal((await s.call<TerminalList>('list', {}, DESK)).terminals.length, 2);
  writeFileSync(join(s.dir, 'wait.cjs'), 'console.log("up"); setInterval(() => {}, 1000)');
  await s.call('run', { id: other.id, command: `${process.platform === 'win32' ? '& ' : ''}"${process.execPath}" wait.cjs` }, PHONE);
  let seen = await s.call<TerminalRead>('read', { id: other.id }, PHONE);
  while (!seen.text.includes('up')) seen = await s.call('read', { id: other.id, from: 0, rev: seen.rev, wait: 5000 }, PHONE);
  const waits = assert.rejects(s.call('read', { id: other.id, from: seen.next, rev: seen.rev, wait: 20_000 }, PHONE), /sign in/);
  s.store.emit('access.device.revoked', { data: { device: 'phone' } });
  await waits;
  const r = await s.finished(other.id);
  assert.equal(r.commands[0].stopped, true, 'the command the phone had started');
  assert.deepEqual((await s.call<TerminalList>('list')).terminals.map((t) => t.id), [other.id]);
  assert.equal((await s.call<TerminalRead>('read', { id: mine.id })).gone, true);
});

test('switched off: open terminals end and none can be opened; anything but true counts as off', async () => {
  const s = await setup();
  const { id } = await s.call<TerminalInfo>('open', { cwd: s.dir });
  for (const off of [false, 'yes', undefined]) {
    s.set(off);
    await assert.rejects(s.call('open', { cwd: s.dir }), /switched off/);
    await assert.rejects(s.call('run', { id, command: 'echo x' }), /switched off/);
    assert.deepEqual({ ...(await s.call<TerminalList>('list')), shells: [] }, { enabled: false, limit: 8, shells: [], terminals: [] });
    await assert.rejects(s.actions.call('terminal.list', {}, { kind: 'core' }), /owner/);
  }
});

test('limits, wrong folders, tasks, and the end of the server', async () => {
  const s = await setup();
  await assert.rejects(s.call('open', { cwd: 'relative' }), /full path/);
  await assert.rejects(s.call('open', { cwd: join(s.dir, 'nope') }), /does not exist/);
  await assert.rejects(s.call('open', { project: 'other' }), /no project/);
  writeFileSync(join(s.dir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
  const { id } = await s.call<TerminalInfo>('open', { project: 'Demo' });
  for (const p of [{ project: 'demo' }, { id }] as Record<string, Json>[]) assert.deepEqual((await s.call<TerminalTasks>('tasks', p)).tasks.map((t) => t.command), ['npm run test']);
  // asked for all at once, as an impatient thumb does
  const more = await Promise.allSettled(Array.from({ length: 9 }, () => s.call('open', { cwd: s.dir })));
  assert.equal(more.filter((m) => m.status === 'fulfilled').length, 7);
  await s.call('close', { id });
  await assert.rejects(s.call('run', { id, command: 'echo x' }), /has ended/);
  await s.stop();
  assert.deepEqual((await s.call<TerminalList>('list')).terminals, []);
});
