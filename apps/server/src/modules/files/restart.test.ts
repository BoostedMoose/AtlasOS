// Places after a restart: the index of the last run counts, and only for the folder it was made for.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, parse } from 'node:path';
import type { Thing } from '@atlas/protocol';
import { Db } from '../../kernel/db.ts';
import { Store } from '../../kernel/store.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import type { PlaceConfig } from '../../kernel/config.ts';
import { FileEngine, MIGRATIONS } from './engine.ts';
import { tempDir } from '../../testing/temp.ts';

function setup(t: TestContext) {
  const root = tempDir('atlas-files-');
  const docs = join(root, 'docs');
  mkdirSync(docs);
  for (const n of ['a.txt', 'b.txt']) writeFileSync(join(docs, n), n);
  const db = new Db(join(root, 'atlas.db'));
  db.migrate('files', MIGRATIONS);
  const mount = parse(root).root.replace(/\\$/, '');
  db.run("INSERT INTO files_state (key, value) VALUES ('drives', ?)", JSON.stringify([
    { mount, label: 'Sys', fsType: 'x', totalGb: 2, usedGb: 1, network: false },
    { mount: join(root, 'unplugged'), label: 'Stick', fsType: 'x', totalGb: 2, usedGb: 1, network: false },
  ]));
  const places: PlaceConfig[] = [{ id: 'docs', name: 'Docs', path: docs, kind: 'files', zone: 'read' }];
  const value = { machine: { id: 'ws', name: 'WS' }, places };
  const engines: FileEngine[] = [];
  t.after(async () => {
    for (const e of engines) await e.stop();
    db.raw.close();
    rmSync(root, { recursive: true, force: true });
  });
  const run = async () => {
    const store = new Store(db);
    const states: string[] = [];
    store.setBroadcast((m) => { if (m.t === 'things') for (const x of m.upsert ?? []) if (x.kind === 'place') states.push(`${x.state} ${x.attrs.files}`); });
    const engine = new FileEngine({ id: 'files', config: { value, onChange() {} }, db, store, log: { info() {}, warn() {}, error: console.error } } as unknown as ModuleContext);
    // asking the system about its drives is slow and not what is tested
    (engine as unknown as { refreshDrives(): Promise<void> }).refreshDrives = async () => {};
    engines.push(engine);
    await engine.start();
    const now = (): Thing | undefined => store.things.get('place:docs');
    const { rts } = engine as unknown as { rts: Map<string, { indexed: boolean; walking: boolean }> };
    const indexed = async () => { for (let i = 0; i < 200 && ![...rts.values()].every((r) => r.indexed && !r.walking); i++) await new Promise((r) => setTimeout(r, 10)); };
    return { store, engine, states, now, indexed };
  };
  return { root, docs, db, value, run };
}

test('a restart shows a place with its numbers, and comparing it with the disk stays quiet', async (t) => {
  const s = setup(t);
  const one = await s.run();
  assert.equal(one.states[0], 'starting 0', 'the first index is being built');
  await one.indexed();
  assert.equal(one.now()?.attrs.files, 2);
  await one.engine.stop();

  writeFileSync(join(s.docs, 'c.txt'), 'c');
  const two = await s.run();
  assert.equal(two.states[0], 'ok 2');
  assert.deepEqual(two.store.byKind('drive').map((d) => d.attrs.label), ['Sys']);
  for (let i = 0; i < 200 && two.now()?.attrs.files !== 3; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(two.states, ['ok 2', 'ok 3']);
});

test('an index made for another folder does not count, and a folder that is not there is offline from the start', async (t) => {
  const s = setup(t);
  const one = await s.run();
  await one.indexed();
  await one.engine.stop();
  const other = join(s.root, 'other');
  mkdirSync(other);
  s.value.places = [{ ...s.value.places[0], path: other }];
  const two = await s.run();
  assert.equal(two.states[0], 'starting 0');
  await two.indexed();
  await two.engine.stop();

  renameSync(other, other + '-away');
  const three = await s.run();
  assert.match(three.states[0], /^offline/);
  assert.ok(three.states.every((x) => x.startsWith('offline')));
});
