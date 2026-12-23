import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from '../../kernel/config.ts';
import { Db } from '../../kernel/db.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { Store } from '../../kernel/store.ts';
import { launchOf } from './managed.ts';
import { createOwn } from './own.ts';
import type { Installed } from './runtime.ts';
import { tempDir } from '../../testing/temp.ts';

type Local = Config['providers']['local'];
const tick = () => new Promise((r) => setTimeout(r, 20));

function world(over: Partial<Local> = {}, opts: { installed?: boolean; answers?: boolean; gpu?: string; offline?: boolean } = {}) {
  const dir = tempDir('own-');
  const file = join(dir, 'm.gguf');
  writeFileSync(file, 'x');
  const local = { enabled: true, baseUrl: 'http://127.0.0.1:9931', model: '', file, autostart: true, args: '', start: '', contextTokens: 4096, ...over } as Local;
  const store = new Store(new Db(join(dir, 't.db')));
  const calls: string[] = [];
  const llama: Installed = { path: join(dir, 'llama-server'), dir, tag: 'b20', backend: 'cuda' };
  let installed = opts.installed ? llama : undefined;
  const app: { state: 'stopped' | 'running'; command?: string } = { state: 'stopped' };
  let changed: (c: Config, keys: string[]) => void = () => {};
  const supervisor = {
    start: async (id: string) => { calls.push(`start ${id}`); app.state = 'running'; app.command = launchOf(local, llama.path).command; },
    stop: async () => {}, gpuHolder: () => undefined, settled: async () => {}, reload: () => { calls.push('reload'); }, look: () => app,
  };
  const ctx = {
    store, log: { info() {}, warn() {}, error() {} }, onStop: () => {}, use: () => supervisor,
    config: { value: { providers: { local } }, onChange: (f: typeof changed) => { changed = f; } },
  } as unknown as ModuleContext;
  const own = createOwn(ctx, {
    answers: async () => !!opts.answers, gpuTaken: () => opts.gpu, find: () => installed,
    fetch: async () => { calls.push('fetch'); if (opts.offline) throw new Error('No connection.'); return (installed = llama); },
  });
  return { own, calls, app, local, store, save: async () => { changed({} as Config, ['providers']); await tick(); } };
}

test('a missing llama.cpp is fetched and the model started, without anybody asking', async () => {
  const w = world();
  assert.match(w.own.why()!, /not installed/);
  await w.own.begin();
  assert.deepEqual(w.calls, ['fetch', 'reload', 'start local-model']);
  assert.equal(w.own.why(), undefined);
  assert.equal(w.own.status().outdated, null);
});

test('it is not started when something answers there, another app has the GPU, or the owner does not want it', async () => {
  for (const w of [world({}, { installed: true, answers: true }), world({}, { installed: true, gpu: 'ComfyUI' }), world({ autostart: false }, { installed: true }), world({ enabled: false }), world({ file: '' })]) {
    await w.own.begin();
    assert.deepEqual(w.calls, []);
  }
});

test('without a connection the owner gets one notice, which goes once it worked', async () => {
  const opts = { offline: true };
  const w = world({}, opts);
  await w.own.begin();
  await w.own.begin();
  const open = [...w.store.attention.values()];
  assert.equal(open.length, 1);
  assert.match(open[0].detail!, /No connection/);
  assert.equal(w.own.status().installing, false);
  opts.offline = false;
  await w.own.install();
  await tick();
  assert.equal(w.store.attention.size, 0);
  assert.equal(w.calls.at(-1), 'start local-model');
});

test('a model stopped by hand stays stopped when other settings change; another file starts it', async () => {
  const w = world({}, { installed: true });
  await w.own.begin();
  w.app.state = 'stopped';
  w.local.contextTokens = 8192;
  await w.save();
  assert.equal(w.calls.length, 1);
  w.local.file = join(w.local.file, '..', 'm2.gguf');
  writeFileSync(w.local.file, 'x');
  await w.save();
  assert.equal(w.calls.length, 2);
});

test('a running model that no longer fits the settings, or was started elsewhere, is reported', async () => {
  const w = world({}, { installed: true });
  await w.own.begin();
  w.local.contextTokens = 8192;
  assert.equal(w.own.status().outdated, 'settings');
  w.app.command = undefined;
  assert.equal(w.own.status().outdated, 'outside');
});
