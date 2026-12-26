// app.test: Atlas tests a configured app by its id; only the owner may name an address of their own.
// (Lives here because modules/apps belonged to another worker when it was written; it may move next to apps/index.ts.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Actions } from '../../kernel/actions.ts';
import type { Caller } from '../../kernel/actions.ts';
import { Db } from '../../kernel/db.ts';
import type { ModuleContext, ModuleDef } from '../../kernel/module.ts';
import { Store } from '../../kernel/store.ts';
import { tempDir } from '../../testing/temp.ts';

test('app.test: url and health are the owner\'s; Atlas may test a configured app', async () => {
  let hits = 0;
  const server = createServer((req, res) => { if (req.headers['user-agent'] !== 'AtlasOS symbols') hits++; res.end('ok'); }); // asking for its symbol is no check
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const base = tempDir('atlas-apptest-');
  const db = new Db(join(base, 'a.db'));
  const store = new Store(db);
  const actions = new Actions(store);
  const stops: (() => void | Promise<void>)[] = [];
  const ctx = {
    id: 'apps', db, store, actions,
    config: { value: { machine: { id: 'ws', name: 'ws' }, machines: [], apps: [{ id: 'web', name: 'Web', url }] }, onChange: () => {} },
    log: { info() {}, warn() {}, error() {} },
    action: (def: Parameters<Actions['register']>[1]) => actions.register('apps', def),
    call: actions.call.bind(actions),
    provide: () => {},
    http: { ports: () => ({ port: 4780, httpsPort: null }), route: () => {} },
    use: () => undefined,
    dataDir: () => { const d = join(base, 'data'); mkdirSync(d, { recursive: true }); return d; },
    onStop: (fn: () => void | Promise<void>) => { stops.push(fn); },
  } as unknown as ModuleContext;
  const apps = (await import('../apps/index.ts')).default as ModuleDef;
  await apps.setup(ctx);
  const core: Caller = { kind: 'core' };
  try {
    await assert.rejects(actions.call('app.test', { url: 'http://169.254.169.254/latest/meta-data/' }, core), /Only the owner/);
    await assert.rejects(actions.call('app.test', { app: 'web', health: 'http://example.invalid/x' }, core), /Only the owner/);
    await assert.rejects(actions.call('app.test', { app: 'web', url }, { kind: 'agent' }), /Only the owner/);
    assert.equal(hits, 0, 'nothing was sent for Atlas');
    const mine = (await actions.call('app.test', { app: 'web' }, core)) as { ok: boolean };
    assert.equal(mine.ok, true);
    assert.equal(hits, 1);
    const owner = (await actions.call('app.test', { url, health: '/health' }, { kind: 'owner' })) as { ok: boolean; target: string };
    assert.equal(owner.target, `${url}/health`);
    assert.equal(hits, 2);
  } finally {
    for (const fn of stops.reverse()) await fn();
    server.close();
  }
});
