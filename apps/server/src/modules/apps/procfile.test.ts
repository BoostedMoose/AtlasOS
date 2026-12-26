import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Json, Thing } from '@atlas/protocol';
import type { AppConfig } from '../../kernel/config.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { Db } from '../../kernel/db.ts';
import { Store } from '../../kernel/store.ts';
import { tempDir } from '../../testing/temp.ts';
import { commandIn, entryFor, iconOnDisk, portEnv, webCommand } from './procfile.ts';
import { AppSupervisor } from './supervisor.ts';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg"/>';

/** one project "Shop" on this machine, and whatever apps the settings name */
function world(apps: AppConfig[] = [], procfile = 'web: node app.mjs\n') {
  const dir = tempDir('procfile-'), shop = join(dir, 'shop');
  mkdirSync(shop);
  if (procfile) writeFileSync(join(shop, 'Procfile'), procfile);
  const thing = { id: 'project:shop', kind: 'project', name: 'Shop', attrs: { slug: 'shop', machine: 'here' } } as unknown as Thing;
  const projects = {
    find: (ref: string) => (['shop', 'project:shop'].includes(ref.toLowerCase()) ? { thing, tier: 'exact', candidates: [thing] } : 'shop'.startsWith(ref) ? { thing, tier: 'prefix', candidates: [thing] } : { candidates: [] }),
    resolve: (ref: string) => projects.find(ref).thing, pathOf: (id: string) => (id === thing.id ? shop : undefined), missing: () => false,
  };
  const value = { machine: { id: 'here', name: 'Here' }, machines: [], providers: {}, apps };
  const config = { value, file: { apps } as Record<string, Json | AppConfig[]>, set: (_: string, v: AppConfig[]) => { value.apps = v; config.file.apps = v; supervisor?.loadDefs(); } };
  const store = new Store(new Db(join(dir, 't.db')));
  const ctx = { store, config, log: { info() {}, warn() {}, error() {}, debug() {} }, dataDir: () => dir, use: (n: string) => (n === 'projects' ? projects : undefined), http: { ports: () => ({ port: 4780, httpsPort: null }) } } as unknown as ModuleContext;
  let supervisor: AppSupervisor | undefined;
  return { shop, ctx, store, value, run: () => (supervisor = new AppSupervisor(ctx)) };
}

test('the web line of a Procfile is the command; one the owner could not read is none', () => {
  assert.equal(webCommand('# shop\r\nworker: node w.js\r\nweb: node tools/serve.mjs --x "a b"\r\n'), 'node tools/serve.mjs --x "a b"');
  for (const bad of ['', 'worker: x', 'web:', 'web:\nnode x', 'web: a\u202Eb', `web: ${'x'.repeat(600)}`]) assert.equal(webCommand(bad), undefined, bad.slice(0, 20));
  assert.equal(commandIn(tempDir('none-')), undefined);
  assert.deepEqual(portEnv('http://127.0.0.1:8080/ui'), { PORT: '8080', HOST: '127.0.0.1' });
});

test('a project becomes an entry with its command, folder and a port nobody has', async () => {
  const w = world([{ id: 'shop', name: 'Other', url: 'http://127.0.0.1:4800' }]);
  const a = await entryFor(w.ctx, 'Shop');
  assert.deepEqual({ ...a, url: '' }, { id: 'shop-2', name: 'Shop', url: '', start: 'node app.mjs', cwd: w.shop, project: 'shop', procfile: true });
  assert.ok(Number(new URL(a.url!).port) > 4800);
  assert.equal((await entryFor(w.ctx, 'shop', { port: 8080 })).url, 'http://127.0.0.1:8080');
  writeFileSync(join(w.shop, 'index.html'), '');
  writeFileSync(join(w.shop, 'manifest.webmanifest'), '{"name":"The Shop of all","short_name":"My Shop"}');
  assert.equal((await entryFor(w.ctx, 'shop')).name, 'My Shop');
  assert.equal((await entryFor(w.ctx, 'shop', { name: 'Own' })).name, 'Own');
  await assert.rejects(entryFor(w.ctx, 'shop', { port: 4800 }), /belongs to another app/);
  await assert.rejects(entryFor(w.ctx, 'shop', { port: 80 }), /1024 to 65535/);
  await assert.rejects(entryFor(w.ctx, 'sho'), /no project "sho"\. Do you mean Shop/);
  w.value.apps.push(a);
  await assert.rejects(entryFor(w.ctx, 'shop'), /is an app already/);
  await assert.rejects(entryFor(world([], '').ctx, 'shop'), /has no Procfile/);
});

test('the symbol of an app that never ran comes from its page on disk, and from nowhere outside the project', () => {
  const dir = tempDir('symbol-');
  mkdirSync(join(dir, 'a', 'page'), { recursive: true });
  writeFileSync(join(dir, 'secret.svg'), SVG);
  writeFileSync(join(dir, 'a', 'index.html'), '<link rel="icon" href="data:,"><link rel="icon" href="../secret.svg">');
  assert.equal(iconOnDisk(join(dir, 'a')), undefined);
  writeFileSync(join(dir, 'a', 'page', 'index.html'), '<link rel="icon" href="/icon.svg?v=2">');
  writeFileSync(join(dir, 'a', 'page', 'icon.svg'), SVG);
  assert.equal(iconOnDisk(join(dir, 'a'))?.type, 'svg');
});

test('an app belongs to the project of the same name, also on another machine', () => {
  const w = world([{ id: 'x', name: 'Shop', url: 'http://10.0.0.9', machine: 'pi' }, { id: 'y', name: 'Sho', url: 'http://10.0.0.9:1', machine: 'pi' }]);
  w.run();
  assert.equal(w.store.things.get('app:x')?.parent, 'project:shop');
  assert.equal(w.store.things.get('app:y')?.parent, 'machine:pi');
});

test('an app from a Procfile gets its port, and a changed command waits for the owner', async () => {
  const s = createServer().listen(0, '127.0.0.1');
  await new Promise((r) => s.once('listening', r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  const w = world([{ id: 'shop', name: 'Shop', url: `http://127.0.0.1:${port}`, start: 'node app.mjs', project: 'shop', procfile: true, keepRunning: false }]);
  w.value.apps[0].cwd = w.shop;
  const script = (tag: string) => `import { writeFileSync } from 'node:fs'; writeFileSync('ran.txt', '${tag} ' + process.env.PORT + ' ' + process.env.HOST); setInterval(() => {}, 1000);`;
  writeFileSync(join(w.shop, 'app.mjs'), script('old'));
  writeFileSync(join(w.shop, 'new.mjs'), script('new'));
  const ran = async (want: string) => { for (let i = 0; i < 100; i++) { try { if (readFileSync(join(w.shop, 'ran.txt'), 'utf8') === want) return; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 50)); } assert.fail(`never ran: ${want}`); };
  const apps = w.run();
  assert.equal((await apps.start('shop', 'owner')).status, 'started');
  await ran(`old ${port} 127.0.0.1`);
  await apps.stop('shop', 'owner');

  writeFileSync(join(w.shop, 'Procfile'), 'web: node new.mjs\n');
  await assert.rejects(apps.start('shop', 'system', false), /has to confirm/);
  const no = await apps.start('shop', 'core');
  assert.equal(no.status, 'asked');
  assert.match([...w.store.attention.values()][0].detail!, /So far: node app\.mjs\nNow: node new\.mjs/);
  w.store.resolveAttention(no.question!, 'cancel');
  await assert.rejects(no.done!, /was not started/);
  assert.equal(w.value.apps[0].start, 'node app.mjs');

  const yes = await apps.start('shop', 'owner');
  w.store.resolveAttention(yes.question!, 'use');
  await yes.done;
  assert.equal(w.value.apps[0].start, 'node new.mjs');
  await ran(`new ${port} 127.0.0.1`);
  await apps.stop('shop', 'owner');
  await apps.shutdown();
});
