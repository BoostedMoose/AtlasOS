import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AtlasEvent } from '@atlas/protocol';
import type { ModuleContext } from '../../kernel/module.ts';
import { Db } from '../../kernel/db.ts';
import { Store } from '../../kernel/store.ts';
import { lateChildren, listProcesses } from './runner.ts';
import { AppSupervisor } from './supervisor.ts';
import { tempDir } from '../../testing/temp.ts';

/** a supervisor over real child processes: `script` decides how the app ends */
function world(script: string, keepRunning = false) {
  const dir = tempDir('apps-');
  const file = join(dir, 'app.mjs');
  writeFileSync(file, script);
  const store = new Store(new Db(join(dir, 't.db')));
  const events: AtlasEvent[] = [];
  store.on('app.', (e) => events.push(e));
  const quote = (s: string) => `"${s}"`;
  const value = {
    machine: { id: 'here', name: 'Here' }, machines: [], providers: {},
    apps: [{ id: 'demo', name: 'Demo', start: `${quote(process.execPath)} ${quote(file)}`, cwd: dir, keepRunning }],
  };
  const log = { info() {}, warn() {}, error() {}, debug() {} };
  const ctx = { store, config: { value }, log, dataDir: () => dir, use: () => undefined, http: { ports: () => ({ port: 4780, httpsPort: null }) } } as unknown as ModuleContext;
  const apps = new AppSupervisor(ctx);
  const until = async (type: string) => {
    for (let i = 0; i < 150; i++) { if (events.some((e) => e.type === type)) return; await new Promise((r) => setTimeout(r, 100)); }
    assert.fail(`no ${type}; seen: ${events.map((e) => e.type).join(', ')}`);
  };
  return { file, store, apps, events, until, types: () => events.map((e) => e.type), open: () => [...store.attention.values()] };
}

for (const keep of [false, true]) {
  test(`an app that ends with an error is reported as crashed (keepRunning ${keep})`, async () => {
    const w = world('console.log("out of memory"); setTimeout(() => process.exit(3), 300);', keep);
    await w.apps.start('demo', 'owner');
    await w.until('app.crashed');
    assert.deepEqual(w.types(), ['app.started', 'app.crashed']);
    const [n] = w.open();
    assert.equal(n.title, 'Demo crashed');
    assert.match(n.detail!, /exit code 3[\s\S]*out of memory/);
    assert.equal(n.level, 2);
    await w.apps.start('demo', 'owner');
    assert.equal(w.open().length, 0, 'gone once it runs again');
    await w.apps.shutdown();
  });
}

test('an app that ends by itself without an error only stopped', async () => {
  const w = world('setTimeout(() => process.exit(0), 200);');
  await w.apps.start('demo', 'owner');
  await w.until('app.stopped');
  assert.deepEqual(w.types(), ['app.started', 'app.stopped']);
  assert.equal(w.open().length, 0);
});

test('stopping an app on request is no crash, nor is the end of the server', async () => {
  const w = world('setInterval(() => {}, 1000);');
  await w.apps.start('demo', 'owner');
  await w.apps.stop('demo', 'owner');
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(w.types(), ['app.started', 'app.stopped']);
  await w.apps.start('demo', 'owner');
  await w.apps.shutdown();
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(!w.types().includes('app.crashed'));
  assert.equal(w.open().length, 0);
});

test('an app stopped while it is still coming up does not go on running', async () => {
  const files: string[] = [];
  for (const wait of [0, 20, 40, 60, 80, 120]) {
    const w = world('setInterval(() => {}, 1000);');
    files.push(w.file);
    await w.apps.start('demo', 'owner');
    await new Promise((r) => setTimeout(r, wait));
    if (wait % 40) await w.apps.shutdown(); else await w.apps.stop('demo', 'owner');
  }
  await new Promise((r) => setTimeout(r, 700)); // a fresh list
  const left = (await listProcesses()).filter((p) => files.some((f) => p.command?.includes(f)));
  for (const p of left) { try { process.kill(p.pid); } catch { /* gone by now */ } }
  assert.deepEqual(left.map((p) => p.command), []);
});

test('only what came up under an ended process counts as its late child', () => {
  const list = [
    { pid: 11, ppid: 10, name: 'node.exe', started: 5000 }, { pid: 12, ppid: 11, name: 'python.exe', started: 6000 },
    { pid: 13, ppid: 10, name: 'explorer.exe', started: 100 }, { pid: 14, ppid: 10, name: 'unknown.exe' }, { pid: 15, ppid: 1, name: 'other.exe', started: 7000 },
  ];
  assert.deepEqual(lateChildren([10], 4000, list), [11, 12]);
});

test('what AtlasOS runs as a part of itself stays over a restart of the server and ends when it is stopped', async () => {
  for (const restart of [false, true]) {
    const w = world('setInterval(() => {}, 1000);', true);
    w.apps.defs.get('demo')!.own = true;
    await w.apps.start('demo', 'owner');
    if (restart) w.store.emit('server.restarting', { text: 'AtlasOS restarts' });
    await w.apps.shutdown();
    assert.equal(!!w.apps.look('demo')?.command, restart, restart ? 'still known after a restart' : 'ended');
    if (restart) await w.apps.stop('demo', 'owner');
  }
});

test('an app that needs the GPU takes turns with the local model: no question where the model may sleep, else the owner decides', async () => {
  for (const yields of [true, false]) {
    const w = world('setInterval(() => {}, 1000);');
    const demo = w.apps.defs.get('demo')!;
    demo.gpu = true;
    const model = { ...demo, id: 'local-model', thing: 'app:local-model', name: 'Local model', own: true, builtin: 'local-model' as const };
    w.apps.defs.set('local-model', model);
    await w.apps.start('local-model', 'system');
    const asked: string[] = [];
    (w.apps as unknown as { ctx: { use: (n: string) => unknown } }).ctx.use = (n) => (n === 'localModel'
      ? { yields: () => yields, makeRoom: async (a: { id: string }) => { asked.push(a.id); await w.apps.stop('local-model', 'system'); } } : undefined);
    const r = await w.apps.start('demo', 'owner');
    assert.equal(r.status, yields ? 'started' : 'asked');
    if (yields) assert.match(r.message, /starts as soon as the local model/);
    else { assert.match(w.open()[0]!.detail!, /comes back by itself once Demo is stopped/); w.store.resolveAttention(r.question!, 'stop'); }
    await r.done;
    assert.deepEqual(asked, ['app:demo']);
    assert.equal(w.apps.look('demo')!.state === 'stopped', false);
    assert.equal(w.apps.look('local-model')!.state, 'stopped');
    await w.apps.stop('demo', 'owner');
    await w.apps.shutdown();
  }
});

test('an app the owner opens is shown by the browser that asked, one Atlas opens by every open browser', () => {
  const w = world('');
  const told: string[] = [];
  w.store.ui = (c) => { told.push(c.c); };
  w.apps.defs.get('demo')!.url = 'http://127.0.0.1:1/ui';
  assert.deepEqual(w.apps.open('demo', false), { url: 'http://127.0.0.1:1/ui', local: true, through: { path: '/__atlas/open/demo', port: 4780, httpsPort: null } });
  assert.deepEqual(told, []);
  w.apps.open('demo');
  assert.deepEqual(told, ['open']);
});
