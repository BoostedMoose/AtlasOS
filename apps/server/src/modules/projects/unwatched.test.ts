// A project folder can be moved or deleted although AtlasOS watches its .git folder, which Windows refuses otherwise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { join } from 'node:path';
import type { FSWatcher } from 'chokidar';
import { Db } from '../../kernel/db.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { Store } from '../../kernel/store.ts';
import { Engine } from './engine.ts';
import { tempDir } from '../../testing/temp.ts';

test('watching pauses for a move and goes on afterwards, also when the move fails', async (t) => {
  const root = tempDir('atlas-unwatched-');
  const dev = join(root, 'dev');
  for (const p of ['one', 'two']) { mkdirSync(join(dev, p, '.git'), { recursive: true }); writeFileSync(join(dev, p, '.git', 'HEAD'), 'ref: x'); }
  const db = new Db(join(root, 'a.db'));
  const value = { machine: { id: 'ws', name: 'WS' }, machines: [], places: [{ id: 'dev', name: 'Dev', path: dev, kind: 'projects', zone: 'work' }], apps: [], git: 'git-not-used', limits: { briefingSectionChars: 8000 } };
  const engine = new Engine({ id: 'projects', config: { value, onChange() {} }, db, store: new Store(db), log: { info() {}, warn() {}, error() {} }, use: () => undefined } as unknown as ModuleContext);
  t.after(async () => { await engine.stop(); db.raw.close(); rmSync(root, { recursive: true, force: true }); });
  const inside = engine as unknown as { setupWatchers(): void; watchers: Map<string, FSWatcher> };
  const ready = () => new Promise<void>((r) => inside.watchers.get('dev')!.once('ready', () => r()));
  inside.setupWatchers();
  await ready();
  const first = inside.watchers.get('dev');

  await engine.unwatched(join(dev, 'one'), () => rename(join(dev, 'one'), join(root, 'gone')));
  assert.ok(existsSync(join(root, 'gone', '.git', 'HEAD')) && !existsSync(join(dev, 'one')));
  assert.ok(inside.watchers.get('dev') && inside.watchers.get('dev') !== first, 'watched again');
  await ready();
  const seen = new Promise<string>((r) => inside.watchers.get('dev')!.once('all', (_e, p) => r(p)));
  writeFileSync(join(dev, 'two', '.git', 'HEAD'), 'ref: y');
  assert.match(await seen, /two/);

  await assert.rejects(engine.unwatched(join(dev, 'two'), async () => { throw new Error('no'); }), /no/);
  assert.ok(inside.watchers.get('dev'));
  const now = inside.watchers.get('dev');
  assert.equal(await engine.unwatched(join(root, 'gone'), async () => 7), 7);
  assert.equal(inside.watchers.get('dev'), now, 'a path outside the place leaves its watcher alone');
});
