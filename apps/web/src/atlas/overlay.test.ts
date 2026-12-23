// Folders and files listed on demand: run with `node --test apps/web/src/atlas/overlay.test.ts`.
// node:test is loaded by name at run time because the web type-check has no Node types.
import type { Thing } from '@atlas/protocol';
import { fixture } from './fixture.ts';
import { ancestry, Overlay, type Entry } from './overlay.ts';
import { buildScene, drawnAncestor, LayoutMemory, locate, trailOf } from './scene.ts';

const nodeTest = 'node:test', nodeAssert = 'node:assert/strict';
const { test } = (await import(nodeTest)) as { test: (name: string, fn: () => void) => void };
const assert = (await import(nodeAssert)).default as {
  equal: (a: unknown, b: unknown, msg?: string) => void;
  deepEqual: (a: unknown, b: unknown, msg?: string) => void;
  ok: (v: unknown, msg?: string) => void;
};

const NOW = Date.now();
const AREA = 'area:atlasos/modules';
const ROOT = 'C:\\Users\\Owner\\Development\\atlasos\\modules';
const entry = (name: string, dir: boolean, under = ROOT): Entry => ({ name, path: under + '\\' + name, dir, size: dir ? 0 : 1200, modified: NOW - 3600e3 });
const ids = (things: Thing[]) => new Set(things.map((t) => t.id));

test('the fixture has the area the overlay tests list', () => {
  assert.ok(fixture.things.some((t) => t.id === AREA && t.kind === 'area'));
});

test('a listing becomes folder and file things below the area, and the map draws them there', () => {
  const o = new Overlay();
  o.put(AREA, [entry('web', true), entry('server', true), entry('package.json', false)], NOW);
  const merged = o.merge(fixture.things);
  assert.equal(merged.length, fixture.things.length + 3);
  const web = merged.find((t) => t.id === 'folder:' + AREA + '/web')!;
  assert.equal(web.kind, 'folder');
  assert.equal(web.parent, AREA);
  assert.equal(web.attrs.path, ROOT + '\\web');
  const pkg = merged.find((t) => t.id === 'file:' + AREA + '/package.json')!;
  assert.equal(pkg.kind, 'file');
  assert.equal(pkg.attrs.size, 1200);
  // one level deeper: ids grow from the folder's, the parent is the folder
  o.put(web.id, [entry('src', true, ROOT + '\\web'), entry('index.html', false, ROOT + '\\web')], NOW);
  assert.equal(o.get(web.id)!.attrs.files, 2, 'a listed folder knows how much it holds');
  const src = o.get('folder:' + AREA + '/web/src')!;
  assert.equal(src.parent, web.id);
  const s = buildScene(o.merge(fixture.things), fixture.relations, new LayoutMemory(), NOW);
  const w = s.where.get(src.id);
  assert.ok(w?.k === 'kid' && w.t.id === AREA, 'drawn inside the area tile');
  assert.deepEqual(w?.k === 'kid' && w.chain, [web.id, src.id]);
  assert.equal(drawnAncestor(s, src.id), AREA);
  assert.equal(locate(s, src.id)?.mode, 'folder');
  assert.equal(locate(s, 'file:' + AREA + '/web/index.html')?.mode, 'file');
});

test('the overlay never changes the things it is given, and the server wins on the same id', () => {
  const o = new Overlay();
  const base = fixture.things.slice();
  const before = JSON.stringify(base);
  o.put(AREA, [entry('web', true)], NOW);
  o.patch(AREA, { head: 'x' });
  o.merge(base);
  assert.equal(JSON.stringify(base), before);
  const clash: Thing = { id: 'folder:' + AREA + '/web', kind: 'folder', name: 'web (server)', parent: AREA, attrs: {}, source: 'test', updatedAt: NOW };
  const merged = o.merge([...base, clash]);
  assert.equal(merged.filter((t) => t.id === clash.id).length, 1);
  assert.equal(merged.find((t) => t.id === clash.id)!.name, 'web (server)');
});

test('what was listed below a thing that left goes with it', () => {
  const o = new Overlay();
  o.put(AREA, [entry('web', true)], NOW);
  o.put('folder:' + AREA + '/web', [entry('src', true, ROOT + '\\web')], NOW);
  const merged = o.merge(fixture.things.filter((t) => t.id !== AREA));
  assert.ok(![...ids(merged)].some((id) => id.includes(AREA + '/')), 'orphans of a removed area are not drawn');
});

test('listing a folder again keeps what was listed in sub-folders that are still there', () => {
  const o = new Overlay();
  o.put(AREA, [entry('web', true), entry('old', true)], NOW);
  o.put('folder:' + AREA + '/web', [entry('src', true, ROOT + '\\web')], NOW);
  o.put('folder:' + AREA + '/old', [entry('x.txt', false, ROOT + '\\old')], NOW);
  o.put(AREA, [entry('web', true)], NOW + 1000);
  assert.ok(o.has('folder:' + AREA + '/web/src'));
  assert.ok(!o.has('folder:' + AREA + '/old'));
  assert.ok(!o.has('file:' + AREA + '/old/x.txt'));
  assert.ok(!o.listing('folder:' + AREA + '/old'));
});

test('a folder place lists its folders only', () => {
  const o = new Overlay();
  o.put('place:documents', [entry('Steuern', true), entry('notes.txt', false)], NOW, { dirsOnly: true });
  assert.deepEqual([...o.all()].map((t) => t.id), ['folder:place:documents/Steuern']);
});

test('the folders listed in a folder place become its tiles, and their contents open below them', () => {
  const things = fixture.things.filter((t) => t.parent !== 'place:media');
  const o = new Overlay();
  const under = 'D:\\Media';
  o.put('place:media', [entry('Filme', true, under), entry('Music', true, under), entry('readme.txt', false, under)], NOW, { dirsOnly: true });
  o.put('folder:place:media/Music', [entry('Alben', true, under + '\\Music')], NOW);
  const s = buildScene(o.merge(things), fixture.relations, new LayoutMemory(), NOW);
  const q = s.places.find((p) => p.id === 'place:media')!;
  assert.deepEqual(q.tiles.map((t) => t.name).sort(), ['Filme', 'Music']);
  const w = s.where.get('folder:place:media/Music/Alben');
  assert.ok(w?.k === 'kid' && w.t.id === 'folder:place:media/Music');
  assert.deepEqual(trailOf(s, locate(s, 'folder:place:media/Music/Alben'), 'folder:place:media/Music/Alben').map((c) => c.kind), ['machine', 'place', 'folder', 'folder']);
});

test('old listings are evicted, the way to the selection stays', () => {
  const o = new Overlay(50, 4);
  const many = (n: number, under: string) => Array.from({ length: n }, (_, i) => entry('f' + i, false, under));
  o.put(AREA, [entry('a', true), entry('b', true), entry('c', true)], NOW);
  const a = 'folder:' + AREA + '/a', b = 'folder:' + AREA + '/b', c = 'folder:' + AREA + '/c';
  o.put(a, many(20, ROOT + '\\a'), NOW + 1);
  o.put(b, many(20, ROOT + '\\b'), NOW + 2);
  o.put(c, many(20, ROOT + '\\c'), NOW + 3);
  // the owner is in a: it was used last and is on the way to the selection
  const sel = 'file:' + AREA + '/a/f3';
  const lookup = (id: string) => o.get(id) ?? fixture.things.find((t) => t.id === id);
  const keep = ancestry(sel, lookup);
  assert.deepEqual(keep.slice(0, 3), [sel, a, AREA]);
  o.touch(keep, NOW + 10);
  assert.ok(o.evict(keep), 'something had to go');
  assert.ok(o.size <= 50);
  assert.ok(o.has(sel) && o.has(a), 'the selection and its folder stay');
  assert.ok(o.listing(AREA) && o.listing(a));
  assert.ok(!o.listing(b), 'the listing used longest ago went first');
  assert.ok(![...o.all()].some((t) => t.parent === b), 'with everything listed in it');
});

test('a preview is merged in as a change, and stays when the folder is listed again', () => {
  const o = new Overlay();
  o.put(AREA, [entry('README.md', false)], NOW);
  const id = 'file:' + AREA + '/README.md';
  const plain = o.merge(fixture.things).find((t) => t.id === id)!;
  o.patch(id, { head: '# Modules\nline two' });
  const withHead = o.merge(fixture.things).find((t) => t.id === id)!;
  assert.equal(withHead.attrs.head, '# Modules\nline two');
  assert.ok(withHead.updatedAt !== plain.updatedAt, 'the renderer sees the thing as changed');
  o.put(AREA, [entry('README.md', false)], NOW + 5000);
  assert.equal(o.merge(fixture.things).find((t) => t.id === id)!.attrs.head, '# Modules\nline two');
  // a file that was saved anew gets a new one
  o.put(AREA, [{ ...entry('README.md', false), modified: NOW + 1, size: 99 }], NOW + 6000);
  assert.equal(o.merge(fixture.things).find((t) => t.id === id)!.attrs.head, undefined);
  // a thing of the server can carry a preview too, without being changed itself
  o.patch('file:robot-arm/src/bus/bus.c', { head: 'int x;' });
  const server = o.merge(fixture.things).find((t) => t.id === 'file:robot-arm/src/bus/bus.c')!;
  assert.equal(server.attrs.head, 'int x;');
  assert.equal(fixture.things.find((t) => t.id === server.id)!.attrs.head, undefined);
});

test('the trail runs machine › place › project › area › folders › file', () => {
  const o = new Overlay();
  o.put(AREA, [entry('web', true)], NOW);
  o.put('folder:' + AREA + '/web', [entry('main.ts', false, ROOT + '\\web')], NOW);
  const s = buildScene(o.merge(fixture.things), fixture.relations, new LayoutMemory(), NOW);
  const file = 'file:' + AREA + '/web/main.ts';
  const trail = trailOf(s, locate(s, file), file);
  assert.deepEqual(trail.map((c) => c.kind), ['machine', 'place', 'project', 'area', 'folder', 'file']);
  assert.deepEqual(trail.slice(-3).map((c) => c.name), ['modules', 'web', 'main.ts']);
  assert.equal(trail[trail.length - 1].id, file);
  // a thing the map shows at its ancestor still ends the trail
  const agent = fixture.things.find((t) => t.kind === 'agent')!;
  const ta = trailOf(s, locate(s, agent.id), agent.id);
  assert.equal(ta[ta.length - 1].id, agent.id);
  assert.equal(ta[0].kind, 'machine');
  assert.deepEqual(trailOf(s, null, null), []);
});
