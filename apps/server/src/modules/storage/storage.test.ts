// What goes by itself after its time and what stays, over a real database and data folder.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { Item, Session } from '@atlas/protocol';
import type { ModuleContext } from '../../kernel/module.ts';
import type { Services } from '../../kernel/services.ts';
import { tempDir } from '../../testing/temp.ts';

const base = tempDir('storage-');
process.env.ATLAS_DATA = join(base, 'data');
mkdirSync(join(base, 'data', 'attachments'), { recursive: true });
// the kernel reads its data folder on import
const { Db } = await import('../../kernel/db.ts');
const { Store } = await import('../../kernel/store.ts');
const { Actions } = await import('../../kernel/actions.ts');
const { checkStorage } = await import('../../kernel/config.ts');
const { AttachmentStore } = await import('../attachments/store.ts');
const { folderSize, testLeftovers } = await import('./folders.ts');
const db = new Db();
const store = new Store(db);
const actions = new Actions(store);
const files = new AttachmentStore(db, join(base, 'data', 'attachments'));
store.onSessionGone((id) => files.release(`session:${id}`));
const value = { storage: { observedDays: 30, ownDays: 90 }, providers: { local: { file: '' } } };
const services: Partial<Services> = { attachments: files };
const stops: (() => void | Promise<void>)[] = [];
await (await import('./index.ts')).default.setup({
  id: 'storage', db, store, actions, config: { value }, log: { info() {}, warn(...a: unknown[]) { throw new Error(a.join(' ')); }, error() {} }, action: (d: never) => actions.register('storage', d),
  provide: (n: string, s: unknown) => { (services as Record<string, unknown>)[n] = s; }, use: (n: keyof Services) => services[n], onStop: (f: () => void) => stops.push(f),
} as unknown as ModuleContext);
after(async () => { for (const f of stops) await f(); });

const owner = { kind: 'owner' as const };
const DAY = 86_400_000;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);

/** a run that last did something `days` ago, with steps and a picture */
async function run(id: string, days: number, controllable: boolean, state: Session['state'] = 'finished') {
  const at = Date.now() - days * DAY;
  store.saveSession({ id, provider: 'claude', cwd: base, title: id, state, controllable, startedAt: at, updatedAt: at }, at);
  store.saveItem({ id: `${id}-1`, session: id, turn: 1, ts: at, type: 'assistant', text: 'x'.repeat(5000) } as Item);
  return (await files.picture(Buffer.concat([PNG, Buffer.from(id)]), 'shot.png', `session:${id}`))!;
}
const clean = async () => (await actions.call('storage.clean', {}, owner)) as { removed: { id: string; count: number }[]; freed: number };

test('steps and pictures go after 30 days for runs from outside and 90 for own ones; the entry stays', async () => {
  const pics = { oldOut: await run('oldOut', 31, false), newOut: await run('newOut', 29, false), midOwn: await run('midOwn', 31, true), oldOwn: await run('oldOwn', 91, true), live: await run('live', 91, true, 'running') };
  const r = await clean();
  assert.deepEqual(r.removed, [{ id: 'runs', name: 'Runs of your agents', count: 1 }, { id: 'observed', name: 'Runs seen from outside', count: 1 }]);
  await new Promise((x) => setTimeout(x, 50));
  for (const id of ['oldOut', 'oldOwn'] as const) {
    assert.deepEqual([store.items(id).length, !!store.sessions.get(id)?.forgotten, files.get(pics[id].id), existsSync(files.file(pics[id].id))], [0, true, undefined, false], id);
  }
  for (const id of ['newOut', 'midOwn', 'live'] as const) assert.deepEqual([store.items(id).length, store.sessions.get(id)?.forgotten, !!files.get(pics[id].id)], [1, undefined, true], id);
  assert.deepEqual((await clean()).removed, [], 'nothing left to do');
  // its entry keeps its age, also over a restart
  const again = new Store(db).sessions.get('oldOut')!;
  assert.ok(again.forgotten && again.updatedAt < Date.now() - 30 * DAY);
  // looked at again, an outside run is read from its transcript once more, and goes with the next check
  store.saveItem({ id: 'again', session: 'oldOut', turn: 1, ts: 1, type: 'assistant', text: 'x' } as Item);
  assert.equal((await clean()).removed[0]?.count, 1);
  assert.equal(store.items('oldOut').length, 0);
});

test('0 keeps everything, and a typing error does not delete early', async () => {
  value.storage = { observedDays: 0, ownDays: 0 };
  await run('ancient', 3000, false);
  await run('ancientOwn', 3000, true);
  assert.deepEqual((await clean()).removed, []);
  value.storage = { observedDays: 30, ownDays: 90 };
  const d = { observedDays: 30, ownDays: 90 };
  assert.deepEqual(checkStorage({ observedDays: 0, ownDays: 400 }, d), { value: { observedDays: 0, ownDays: 400 }, issues: [] });
  for (const bad of [-1, 0.5, '7', null, 99_999]) {
    const c = checkStorage({ ownDays: bad }, d);
    assert.deepEqual([c.value.ownDays, c.issues.length], [90, 1], String(bad));
  }
});

test('settled questions go, open ones stay, and the file gives its space back', async () => {
  store.notice('open');
  const done = store.notice('done');
  store.resolveAttention(done.id, 'ok');
  db.run('UPDATE attention SET created = ?', Date.now() - 100 * DAY);
  const big = Date.now() - 200 * DAY;
  store.saveSession({ id: 'big', provider: 'claude', cwd: base, title: 'big', state: 'finished', controllable: true, startedAt: big, updatedAt: big }, big);
  db.tx(() => { for (let i = 0; i < 60; i++) store.saveItem({ id: `b${i}`, session: 'big', turn: 1, ts: i, type: 'assistant', text: 'y'.repeat(60_000) } as Item); });
  const r = await clean();
  assert.ok(r.removed.some((x) => x.id === 'questions' && x.count === 1));
  assert.ok(r.freed > 2 * 1024 * 1024, `freed ${r.freed}`);
  assert.equal(db.all("SELECT id FROM attention WHERE state = 'open'").length, 1);
});

test('usage names every part; links are not followed; only folders of ended test runs count as leftovers', async () => {
  const u = (await actions.call('storage.usage', {}, { kind: 'core' })) as { parts: { id: string; bytes: number; count: number | null }[]; data: { bytes: number }; keep: unknown };
  assert.ok(u.parts.find((p) => p.id === 'runs')!.bytes > 5000);
  assert.ok(u.data.bytes > 0);
  assert.deepEqual(u.keep, { observedDays: 30, ownDays: 90 });
  await assert.rejects(actions.call('storage.clean', {}, { kind: 'core' }), /owner/i);

  const dir = join(base, 'size');
  mkdirSync(join(dir, 'sub'), { recursive: true });
  writeFileSync(join(dir, 'a'), 'aaaa');
  writeFileSync(join(dir, 'sub', 'b'), 'bb');
  symlinkSync(join(base, 'data'), join(dir, 'link'), 'junction');
  assert.deepEqual(await folderSize(dir), { bytes: 6, count: 2 });
  assert.deepEqual(await folderSize(join(dir, 'none')), { bytes: 0, count: 0 });
  for (const n of [`atlas-test-${process.pid}-abcdef`, 'atlas-test-999999999-abcdef', 'atlas-test-x', 'other']) mkdirSync(join(dir, n));
  assert.deepEqual(testLeftovers(dir), [join(dir, 'atlas-test-999999999-abcdef')]);
});
