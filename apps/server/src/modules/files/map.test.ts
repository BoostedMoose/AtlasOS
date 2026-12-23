// What the map gets from this module: all drives with their machine, the pins, and the paths of changed files.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { AtlasEvent, Json } from '@atlas/protocol';
import { Actions } from '../../kernel/actions.ts';
import { checkMap } from '../../kernel/config.ts';
import type { Config, PlaceConfig } from '../../kernel/config.ts';
import { Db } from '../../kernel/db.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { Store } from '../../kernel/store.ts';
import { tempDir } from '../../testing/temp.ts';
import type { DriveInfo } from './drives.ts';
import { FileEngine, MIGRATIONS } from './engine.ts';
import files from './index.ts';
import { Pins } from './pins.ts';

const WIN = process.platform === 'win32';
const ROOT = WIN ? 'C:' : '/';
const SHARE = WIN ? 'Y:' : '/mnt/board';
const REMOTE = WIN ? '\\\\192.168.1.5\\Board' : '192.168.1.5:/board';
const onShare = (...p: string[]) => (WIN ? `Y:\\${p.join('\\')}` : `/mnt/board/${p.join('/')}`);
const drive = (mount: string, more: Partial<DriveInfo> = {}): DriveInfo => ({ mount, label: '', fsType: 'x', totalGb: 10, usedGb: 5, network: false, state: 'ok', ...more });
const place = (id: string, path: string, more: Partial<PlaceConfig> = {}): PlaceConfig => ({ id, name: id, path, kind: 'projects', zone: 'work', ...more });

function setup(t: TestContext, places: PlaceConfig[], drives: DriveInfo[], map?: unknown) {
  const db = new Db(join(tempDir('map-'), 'atlas.db'));
  db.migrate('files', MIGRATIONS);
  const store = new Store(db);
  const listeners: ((c: Config, changed: string[]) => void)[] = [];
  const config = {
    value: { machine: { id: 'ws', name: 'WS' }, machines: [{ id: 'board', name: 'Board', host: '192.168.1.5' }], places, map: checkMap(map).value } as unknown as Config,
    file: { editor: 'x', ...(map ? { map } : {}) } as Record<string, unknown>,
    issues: [] as { key: string }[],
    onChange(fn: (c: Config, changed: string[]) => void) { listeners.push(fn); },
    set(section: string, value: Json) {
      this.file = { ...this.file, [section]: value };
      this.value = { ...this.value, map: checkMap(value).value };
      for (const l of listeners) l(this.value, [section]);
    },
  };
  const ctx = { id: 'files', config, db, store, use: () => undefined, log: { info() {}, warn() {}, error: console.error } } as unknown as ModuleContext;
  const engine = new FileEngine(ctx, () => (f) => f.includes('private'));
  const inside = engine as unknown as { refreshDrives(): Promise<void>; drives: DriveInfo[]; look(): Promise<void>; noteChange(rt: unknown, path: string): void };
  let now = drives;
  inside.refreshDrives = async () => { inside.drives = now; };
  const pins = new Pins(ctx, engine);
  engine.onShown = () => pins.publish();
  t.after(() => engine.stop());
  return {
    store, config, engine, inside, pins,
    plug: async (next: DriveInfo[]) => { now = next; await inside.look(); },
    start: async () => {
      await engine.start();
      // the first time, the places wait for the drives in the background
      for (let i = 0; i < 300 && store.byKind('place').length < places.length; i++) await new Promise((r) => setTimeout(r, 10));
    },
  };
}
const parents = (store: Store, kind: string) => Object.fromEntries(store.byKind(kind).map((x) => [x.id, x.parent]));
const idOf = (mount: string) => `drive:ws-${mount.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'x'}`;

test('all drives are on the map; a share belongs to the machine behind it, and its places hang on it', async (t) => {
  const local = tempDir('map-');
  const s = setup(t, [
    place('dev', local), place('board-dev', onShare('dev'), { machine: 'board' }), place('odd', tempDir('map-'), { machine: 'board' }),
  ], [drive(ROOT), drive(SHARE, { network: true, remote: REMOTE, state: 'offline' }), drive(WIN ? 'N:' : '/mnt/nas', { network: true, remote: WIN ? '\\\\nas\\x' : 'nas:/x', state: 'unknown' })]);
  await s.start();
  assert.deepEqual(parents(s.store, 'drive'), { [idOf(ROOT)]: 'machine:ws', [idOf(SHARE)]: 'machine:board', [idOf(WIN ? 'N:' : '/mnt/nas')]: 'machine:ws' });
  const share = s.store.things.get(idOf(SHARE))!;
  assert.deepEqual([share.state, share.attrs.network, share.attrs.remote], ['offline', true, REMOTE]);
  assert.equal('network' in s.store.things.get(idOf(ROOT))!.attrs, false);
  assert.equal(s.store.byKind('drive').find((d) => d.parent === 'machine:ws' && d.attrs.network)?.state, undefined, 'no answer yet is no state');
  assert.deepEqual(parents(s.store, 'place'), { 'place:dev': idOf(ROOT), 'place:board-dev': idOf(SHARE), 'place:odd': 'machine:board' });

  // another machine now: the share is this one's again
  s.config.value.machines = [];
  s.engine.refresh();
  assert.equal(s.store.things.get(idOf(SHARE))?.parent, 'machine:ws');
  assert.equal(s.store.things.get('place:board-dev')?.parent, 'machine:board');
});

test('the start does not wait for a place on a share: it is shown at once, its state follows', async (t) => {
  const s = setup(t, [place('dev', tempDir('map-')), place('far', onShare('dev'))], [drive(ROOT), drive(SHARE, { network: true, remote: REMOTE })]);
  await s.start();
  await s.engine.stop();
  // the drives are known from here on, as at a restart
  const engine = new FileEngine((s.engine as unknown as { ctx: ModuleContext }).ctx);
  t.after(() => engine.stop());
  s.store.remove('place:far');
  let answer: (ok: boolean) => void = () => {};
  Object.assign(engine, { refreshDrives: async () => {}, savedDrives: async () => s.inside.drives, answers: () => new Promise<boolean>((r) => { answer = r; }) });
  await engine.start();
  const far = () => s.store.things.get('place:far');
  assert.deepEqual([far()?.parent, far()?.state], [idOf(SHARE), undefined]);
  for (let i = 0; i < 100 && !far()?.state; i++) { answer(false); await new Promise((r) => setTimeout(r, 10)); }
  assert.equal(far()?.state, 'offline');
});

test('a stick comes and goes; the drive of a place stays as offline', { skip: !WIN }, async (t) => {
  const s = setup(t, [place('films', 'Q:\\films', { kind: 'files' })], [drive('C:'), drive('Q:')]);
  await s.start();
  await s.plug([drive('C:'), drive('Q:'), drive('U:')]);
  assert.equal(s.store.byKind('drive').length, 3);
  await s.plug([drive('C:')]);
  assert.deepEqual(s.store.byKind('drive').map((d) => `${d.attrs.mount} ${d.state}`), ['C: ok', 'Q: offline']);
  assert.equal(s.store.things.get('place:films')?.parent, 'drive:ws-q');
});

test('a place and a pin whose folder goes away are offline, and are watched again when it is back', async (t) => {
  const base = tempDir('map-');
  const dev = join(base, 'dev'), loose = join(base, 'loose');
  mkdirSync(join(dev, 'kit'), { recursive: true });
  mkdirSync(loose);
  writeFileSync(join(dev, 'kit', 'a.txt'), 'a');
  const s = setup(t, [place('dev', dev)], [drive(ROOT)], { pins: [{ path: dev }, { path: loose }] });
  await s.start();
  const rt = () => (s.engine as unknown as { rts: Map<string, { watcher?: object; walking: boolean; files: number }> }).rts.get('dev')!;
  const until = async (ok: () => boolean) => { for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(ok()); };
  const states = () => [s.store.things.get('place:dev')?.state, ...s.store.byKind('pin').map((p) => p.state)];
  await until(() => states()[0] === 'ok' && !rt().walking && !!rt().watcher);
  await s.inside.look();
  assert.deepEqual(states(), ['ok', 'ok', 'ok']);
  const first = rt().watcher;
  // Windows does not let a watched folder be renamed: what matters is what the next look finds
  s.config.value.places[0].path = join(base, 'away');
  renameSync(loose, loose + '2');
  await s.inside.look();
  s.config.value.places[0].path = dev;
  s.engine.refresh();
  assert.deepEqual([states(), rt().watcher, rt().files], [['offline', 'offline', 'offline'], undefined, 1]);
  renameSync(loose + '2', loose);
  await s.inside.look();
  await until(() => states()[0] === 'ok' && !!rt().watcher && !rt().walking);
  assert.notEqual(rt().watcher, first);
  assert.deepEqual(states(), ['ok', 'ok', 'ok']);
});

test('a pin on a stick that is gone hangs on that stick, which is offline', { skip: !WIN }, async (t) => {
  const s = setup(t, [], [drive('C:'), drive('U:')], { pins: [{ path: 'U:\\films' }] });
  await s.start();
  await s.inside.look();
  const pin = () => s.store.byKind('pin')[0];
  await s.plug([drive('C:')]);
  assert.deepEqual([pin().parent, pin().state, s.store.things.get('drive:ws-u')?.state], ['drive:ws-u', 'offline', 'offline']);
});

test('pins: by default the places with projects; unpinning one writes the list, other settings stay', async (t) => {
  const dev = tempDir('map-');
  const loose = tempDir('Loose');
  const s = setup(t, [place('dev', dev, { name: 'Development' }), place('docs', tempDir('map-'), { kind: 'files' }), place('board-dev', onShare('dev'), { machine: 'board' })],
    [drive(ROOT), drive(SHARE, { network: true, remote: REMOTE, state: 'offline' })]);
  await s.start();
  const shown = () => s.store.byKind('pin').sort((a, b) => Number(a.attrs.order) - Number(b.attrs.order)).map((p) => p.id);
  assert.deepEqual(shown(), ['pin:dev', 'pin:board-dev']);
  const first = s.store.things.get('pin:dev')!;
  assert.deepEqual([first.name, first.parent, first.attrs], ['Development', idOf(ROOT), { path: dev, order: 0, target: 'place:dev' }]);
  assert.deepEqual([s.store.things.get('pin:board-dev')?.parent, s.store.things.get('pin:board-dev')?.state], [idOf(SHARE), 'offline']);

  s.pins.unpin(dev);
  assert.deepEqual(s.config.file, { editor: 'x', map: { pins: [{ path: onShare('dev') }] } });
  assert.deepEqual(shown(), ['pin:board-dev']);
  assert.throws(() => s.pins.unpin(dev), /not pinned/);

  const id = await s.pins.pin(loose);
  assert.match(id, /^pin:loose.*-[0-9a-f]{6}$/);
  assert.deepEqual(shown(), ['pin:board-dev', id]);
  assert.equal(s.store.things.get(id)?.attrs.target, undefined);
  assert.equal(await s.pins.pin(loose, 'Films'), id);
  assert.equal(s.store.things.get(id)?.name, 'Films');
  assert.equal((s.config.file.map as { pins: unknown[] }).pins.length, 2);

  s.pins.unpin(loose);
  s.pins.unpin(onShare('dev'));
  assert.deepEqual([shown(), s.config.file.map], [[], { pins: [] }], 'an empty list is a choice, not the default');
});

test('pins: a project is the target of its folder; what cannot be pinned is refused and nothing is written', async (t) => {
  const dev = tempDir('map-');
  mkdirSync(join(dev, 'kit'));
  writeFileSync(join(dev, 'a.txt'), '');
  const s = setup(t, [place('dev', dev)], [drive(ROOT)], { pins: [{ path: join(dev, 'kit') }] });
  await s.start();
  const only = () => s.store.byKind('pin')[0];
  assert.equal(only().attrs.target, undefined);
  s.store.upsert({ id: 'project:kit', kind: 'project', name: 'The Kit', source: 'projects', attrs: { path: join(dev, 'kit') } });
  s.pins.publish();
  assert.deepEqual([only().attrs.target, only().name], ['project:kit', 'The Kit']);
  const before = JSON.stringify(s.config.file);
  await assert.rejects(s.pins.pin(join(dev, 'a.txt')), /is a file/);
  await assert.rejects(s.pins.pin(join(dev, 'none')), /does not exist/);
  s.config.issues.push({ key: 'settings:file' });
  assert.throws(() => s.pins.unpin(join(dev, 'kit')), /settings file/);
  assert.equal(JSON.stringify(s.config.file), before);
});

test('file.changed names up to 20 files, none from a closed folder', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dev = resolve('dev');
  const s = setup(t, [], []);
  const events: AtlasEvent[] = [];
  s.store.on('file.changed', (e) => { events.push(e); });
  const rt = { cfg: place('dev', dev) };
  const change = (...p: string[]) => s.inside.noteChange(rt, join(dev, ...p));
  change('kit', 'private', 'tax.txt');
  for (let i = 0; i < 30; i++) { change('kit', `f${i}`); change('kit', `f${i}`); }
  change('other', 'private', 'x');
  t.mock.timers.tick(4000);
  const [kit, other] = events.map((e) => e.data as { count: number; paths?: string[] });
  assert.equal(kit.count, 61);
  assert.equal(kit.paths?.length, 19);
  assert.equal(kit.paths?.[0], join(dev, 'kit', 'f0'));
  assert.deepEqual(other, { count: 1, place: 'dev' });
});

test('fs.list, map.pin and map.unpin are the owner\'s; fs.list never reaches Atlas', async () => {
  const db = new Db(join(tempDir('map-'), 'atlas.db'));
  const actions = new Actions(new Store(db));
  actions.grants = () => ({ 'fs.list': 'yes' });
  const value = { machine: { id: 'ws', name: 'WS' }, machines: [], places: [], map: {} };
  await files.setup({
    id: 'files', db, store: new Store(db), actions, config: { value, onChange() {} }, http: { route() {} }, use: () => undefined,
    action: (d: Parameters<Actions['register']>[1]) => actions.register('files', d), onStop() {}, log: console,
  } as unknown as ModuleContext);
  const dir = tempDir('map-');
  writeFileSync(join(dir, 'a.txt'), 'abc');
  const r = await actions.call('fs.list', { path: dir }, { kind: 'owner' }) as { entries: { name: string; size: number }[] };
  assert.deepEqual(r.entries.map((e) => [e.name, e.size]), [['a.txt', 3]]);
  for (const kind of ['core', 'agent', 'service'] as const) await assert.rejects(actions.call('fs.list', { path: dir }, { kind, mayAsk: true }));
  assert.equal(actions.grant('fs.list'), undefined);
  assert.equal(actions.offersOnce('fs.list'), false);
  await assert.rejects(actions.call('map.pin', { path: dir }, { kind: 'agent' }), /owner/);
  for (const path of ['relative', '\\\\.\\C:', join(dir, 'a.txt'), join(dir, 'none')]) await assert.rejects(actions.call('fs.list', { path }, { kind: 'owner' }), (e: Error) => e.constructor.name === 'ActionError');
});
