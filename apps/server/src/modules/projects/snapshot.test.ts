// The map after a restart: what is still there comes back at once and unchanged, what is gone is never shown.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ServerMessage } from '@atlas/protocol';
import { Db } from '../../kernel/db.ts';
import { Store } from '../../kernel/store.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import type { PlaceConfig } from '../../kernel/config.ts';
import { Engine } from './engine.ts';
import { isMounted, mountOf } from './util.ts';
import { tempDir } from '../../testing/temp.ts';

type Files = Record<string, string>;
const write = (root: string, files: Files) => {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
};

/** An estate on disk and the database, which outlive the server; run() is one start of the server up to where it answers. */
function estate(t: TestContext) {
  const root = tempDir('atlas-restart-');
  const dev = join(root, 'dev');
  const far = join(root, 'far');
  write(dev, {
    'app/package.json': JSON.stringify({ name: 'app', dependencies: { 'ui-kit': '1' } }),
    'app/src/main.ts': 'export const x = 1;\n',
    'app/docs/notes.md': `see ${join(dev, 'tool').replace(/\\/g, '/')}/run.py\n`,
    'kit/package.json': JSON.stringify({ name: 'ui-kit' }),
    'kit/lib/index.ts': 'export {};\n',
    'tool/run.py': 'print(1)\n',
    'plain/bin/x.sh': 'echo\n',
    'plain/etc/x.conf': 'a=1\n',
    'tool/.atlas/atlas.json': JSON.stringify({ areas: [{ name: 'Runner', paths: ['run.py'] }, { name: 'Docs' }], links: [{ to: 'kit', kind: 'uses' }] }),
  });
  write(far, { 'remote/src/a.c': 'int a;\n' });
  const db = new Db(join(root, 'atlas.db'));
  const places: PlaceConfig[] = [
    { id: 'dev', name: 'Dev', path: dev, kind: 'projects', zone: 'read' },
    { id: 'far', name: 'Far', path: far, kind: 'projects', zone: 'read', machine: 'box' },
  ];
  const value = { machine: { id: 'ws', name: 'WS' }, machines: [{ id: 'box', name: 'Box' }], places, apps: [], git: 'git-not-used', limits: { briefingSectionChars: 8000 } };
  const engines: Engine[] = [];
  t.after(async () => {
    for (const e of engines) await e.stop();
    db.raw.close();
    rmSync(root, { recursive: true, force: true });
  });
  const run = async (prepare?: (e: Engine) => void) => {
    const store = new Store(db);
    /** everything that would have reached a browser, and what the snapshot of a new page holds */
    const sent: ServerMessage[] = [];
    store.setBroadcast((m) => sent.push(m));
    const log = { info() {}, warn() {}, error(...a: unknown[]) { throw new Error(a.join(' ')); } };
    const engine = new Engine({ id: 'projects', config: { value, onChange() {} }, db, store, log, use: () => undefined } as unknown as ModuleContext);
    engines.push(engine);
    prepare?.(engine);
    await engine.restore();
    const shown = () => [...new Set(sent.flatMap((m) => ((m.t === 'things' || m.t === 'relations') && m.upsert ? m.upsert.map((x) => x.id) : [])))].sort();
    const clean = () => JSON.parse(JSON.stringify([...store.things.values(), ...store.relations.values()].map((x) => ({ ...x, updatedAt: 0 })).sort((a, b) => (a.id < b.id ? -1 : 1)))) as { id: string; state?: string }[];
    return { store, sent, engine, shown, clean };
  };
  /** a first run that scans everything and stops */
  const first = async () => {
    const r = await run();
    assert.deepEqual(r.shown(), [], 'nothing is known on the very first start');
    await r.engine.rescanAll('start');
    await r.engine.stop();
    return r;
  };
  return { root, dev, far, db, value, run, first };
}

test('a restart shows the same map before any scan, and the scan after it changes nothing', async (t) => {
  const e = estate(t);
  const one = await e.first();
  const before = one.clean();
  for (const id of ['project:app', 'project:box.remote', 'area:app/src', 'area:tool/runner', 'depends:project:app>project:kit:found', 'references:project:app>project:tool:found', 'uses:project:tool>project:kit:declared']) {
    assert.ok(before.some((x) => x.id === id), `the test estate lacks ${id}`);
  }
  const two = await e.run();
  assert.deepEqual(two.clean(), before);
  two.sent.length = 0;
  await two.engine.rescanAll('start');
  assert.deepEqual(two.sent.filter((m) => m.t === 'things' || m.t === 'relations'), []);
});

test('what was deleted, moved or renamed while the server was off never reaches a browser', async (t) => {
  const e = estate(t);
  await e.first();
  rmSync(join(e.dev, 'kit'), { recursive: true });
  renameSync(join(e.dev, 'app', 'src'), join(e.dev, 'app', 'source'));
  rmSync(join(e.dev, 'plain', 'bin', 'x.sh')); // the folder stays, empty
  writeFileSync(join(e.dev, 'tool', '.atlas', 'atlas.json'), JSON.stringify({ areas: [{ name: 'Runner', paths: ['run.py'] }] }));
  const { shown, engine } = await e.run();
  const ids = shown();
  assert.ok(ids.includes('project:app') && ids.includes('area:app/docs') && ids.includes('area:tool/runner') && ids.includes('area:plain/etc'));
  assert.deepEqual(ids.filter((id) => /kit|area:app\/src|area:tool\/docs|area:plain\/bin/.test(id)), []);
  assert.equal(engine.missing('project:kit'), true);
  await engine.rescanAll('start');
  assert.ok(shown().includes('area:app/source'), 'what is new comes with the scan');
  assert.deepEqual(shown().filter((id) => /kit/.test(id)), []);
});

test('a project deleted while the first scan is still to come is told as missing after it', async (t) => {
  const e = estate(t);
  await e.first();
  const { engine, store } = await e.run();
  const told: boolean[] = [];
  engine.scanned.add(() => { told.push(engine.missing('project:kit')); });
  assert.equal(engine.missing('project:kit'), false);
  rmSync(join(e.dev, 'kit'), { recursive: true });
  await engine.rescanAll('start');
  assert.equal(told.at(-1), true);
  assert.ok(!store.things.has('project:kit'));
});

test('a relation goes with the file or the line it rests on', async (t) => {
  const e = estate(t);
  await e.first();
  rmSync(join(e.dev, 'app', 'docs', 'notes.md'));
  writeFileSync(join(e.dev, 'app', 'package.json'), JSON.stringify({ name: 'app' }));
  const { shown } = await e.run();
  assert.deepEqual(shown().filter((id) => id.includes('>')), ['uses:project:tool>project:kit:declared']);

  // the other end: a package that is called something else now is no longer what the dependency means
  const f = estate(t);
  await f.first();
  writeFileSync(join(f.dev, 'kit', 'package.json'), JSON.stringify({ name: 'renamed-kit' }));
  assert.ok(!(await f.run()).shown().includes('depends:project:app>project:kit:found'));
});

test('a place or machine that left the settings, or points elsewhere now, brings nothing back', async (t) => {
  const e = estate(t);
  await e.first();
  e.value.places = e.value.places.filter((p) => p.id !== 'far');
  e.value.machines = [];
  const two = await e.run();
  assert.deepEqual(two.shown().filter((id) => /box|remote/.test(id)), []);
  assert.equal(two.engine.missing('project:box.remote'), true);

  const other = join(e.root, 'other');
  write(other, { 'app/readme.md': 'another app\n' });
  e.value.places = [{ ...e.value.places[0], path: other }];
  assert.deepEqual((await e.run()).shown(), []);
  assert.equal(e.db.all('SELECT id FROM projects_state').length, 0);
});

test('a place whose folder is gone loses its projects; one whose drive is not there keeps them as offline', async (t) => {
  const e = estate(t);
  await e.first();
  renameSync(e.dev, join(e.root, 'dev-moved'));
  const gone = await e.run();
  assert.deepEqual(gone.shown().filter((id) => !/box|machine/.test(id)), []);
  assert.equal(e.db.all("SELECT id FROM projects_state WHERE place = 'dev'").length, 0);

  // the same missing folder, but the volume it lay on is not there either
  const f = estate(t);
  await f.first();
  f.db.run("UPDATE projects_place SET mount = ? WHERE id = 'dev'", join(f.root, 'not-mounted'));
  renameSync(f.dev, join(f.root, 'unplugged'));
  const off = await f.run();
  const app = off.clean().find((x) => x.id === 'project:app');
  assert.equal(app?.state, 'offline');
  assert.equal(off.clean().find((x) => x.id === 'area:tool/runner')?.state, 'offline', 'declared areas are known offline too');
  assert.equal(off.engine.missing('project:whatever'), false, 'nothing can be said about it');
  // the drive comes back
  renameSync(join(f.root, 'unplugged'), f.dev);
  await off.engine.rescanAll('start');
  assert.equal(off.clean().find((x) => x.id === 'project:app')?.state, 'ok');
});

test('a machine that does not answer holds up the start only briefly, and its late answer changes nothing', async (t) => {
  const e = estate(t);
  await e.first();
  const t0 = Date.now();
  let answer: (folders: string[]) => void = () => {};
  const r = await e.run((engine) => {
    const slow = engine as unknown as { listFolders(p: PlaceConfig): Promise<string[]> };
    const list = slow.listFolders.bind(engine);
    slow.listFolders = (p) => (p.machine ? new Promise((res) => { answer = res; }) : list(p));
  });
  assert.ok(Date.now() - t0 < 4000, `${Date.now() - t0} ms`);
  const state = () => r.clean().find((x) => x.id === 'project:box.remote')?.state;
  assert.equal(state(), 'offline');
  assert.equal(r.clean().find((x) => x.id === 'project:app')?.state, 'ok');
  answer([]);
  await new Promise((res) => setTimeout(res, 50));
  assert.equal(state(), 'offline');
});

test('rows that cannot be used are dropped and their projects scanned as new ones', async (t) => {
  const e = estate(t);
  await e.first();
  e.db.run("UPDATE projects_state SET json = '{\"key\":' WHERE id = 'project:app'");
  e.db.run("UPDATE projects_state SET version = version + 1 WHERE id = 'project:tool'");
  e.db.run("UPDATE projects_state SET json = json_remove(json, '$.files') WHERE id = 'project:box.remote'");
  const r = await e.run();
  assert.deepEqual(r.shown().filter((id) => id.startsWith('project:')), ['project:kit', 'project:plain']);
  await r.engine.rescanAll('start');
  assert.deepEqual(r.shown().filter((id) => /^project:[^>]*$/.test(id)), ['project:app', 'project:box.remote', 'project:kit', 'project:plain', 'project:tool']);
});

test('the volume of a folder is found by device', async () => {
  const mount = await mountOf(tmpdir());
  assert.ok(tmpdir().toLowerCase().startsWith(mount.toLowerCase()));
  assert.equal(await isMounted(mount), true);
  // an ordinary folder is what an unused mount point looks like
  const dir = tempDir('atlas-mount-');
  assert.equal(await isMounted(dir), false);
  assert.equal(await isMounted(join(dir, 'none')), false);
  rmSync(dir, { recursive: true });
});
