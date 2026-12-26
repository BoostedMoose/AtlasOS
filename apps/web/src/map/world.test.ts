// The boxes of the map: run with `node --test apps/web/src/map/world.test.ts`.
// node:test is loaded by name at run time because the web type-check has no Node types.
import type { Json, Thing } from '@atlas/protocol';
import { fixture } from '../atlas/fixture.ts';
import { realFixture } from '../atlas/fixture-real.ts';
import { demoEstate, demoList } from './demo.ts';
import type { Node, Rect, World } from './types.ts';
import { buildWorld } from './world.ts';
import { childId, Listings, pathOf } from './world-listing.ts';

const nodeTest = 'node:test', nodeAssert = 'node:assert/strict';
const { test } = (await import(nodeTest)) as { test: (name: string, fn: () => void) => void };
const assert = (await import(nodeAssert)).default as {
  equal: (a: unknown, b: unknown, msg?: string) => void;
  deepEqual: (a: unknown, b: unknown, msg?: string) => void;
  ok: (v: unknown, msg?: string) => void;
};

const DEV = 'C:\\Users\\Owner\\Development';
const thing = (id: string, kind: string, name: string, parent?: string, attrs: Record<string, Json> = {}): Thing => ({ id, kind, name, parent, attrs, source: 'test', updatedAt: 1 });
const opts = (tall = false, memory = new Map<string, unknown>(), now = Date.now()) => ({ tall, memory, now });
const boxes = (w: World) => [...w.byKey.values()];

/** opens every box that can be opened, `rounds` levels deep, as the shell does */
function listed(base: Thing[], rounds: number, o = opts(), most = 400): { things: Thing[]; world: World; lists: Listings } {
  const lists = new Listings(), of = new Map(base.map((t) => [t.id, t]));
  let things = base, world = buildWorld(things, o);
  for (let i = 0; i < rounds; i++) {
    let n = 0;
    for (const b of world.byId.values()) {
      const t = b.thing, path = pathOf(t ?? undefined);
      if (b.listed || !t || path === null || t.id !== b.id || n++ > most) continue;
      lists.put(t, path, demoList(path), 1, (id) => of.get(id));
    }
    things = lists.merge(base);
    world = buildWorld(things, o);
  }
  return { things, world, lists };
}

const EPS = 1e-6;
const overlap = (a: Rect, b: Rect) => a.x + a.w > b.x + EPS && b.x + b.w > a.x + EPS && a.y + a.h > b.y + EPS && b.y + b.h > a.y + EPS;
function sound(w: World, what: string) {
  for (const n of boxes(w)) {
    const r = n.rect, e = r.w * 1e-6;
    assert.ok(r.w > 0 && r.h > 0 && Number.isFinite(r.x + r.y + r.w + r.h), `${what}: ${n.key} has a size`);
    for (const k of n.kids) {
      assert.ok(k.parent === n && k.depth === n.depth + 1, `${what}: ${k.key} knows its parent`);
      assert.ok(k.rect.x >= r.x - e && k.rect.x + k.rect.w <= r.x + r.w + e && k.rect.y + k.rect.h <= r.y + r.h + e, `${what}: ${k.key} lies in ${n.key}`);
      assert.ok(k.rect.y >= r.y + n.head - e, `${what}: ${k.key} lies below the head of ${n.key}`);
    }
    for (let i = 0; i < n.kids.length; i++) for (let j = i + 1; j < n.kids.length; j++) {
      const a = n.kids[i].rect, b = n.kids[j].rect, s = 1 / r.w;
      if (overlap({ x: a.x * s, y: a.y * s, w: a.w * s, h: a.h * s }, { x: b.x * s, y: b.y * s, w: b.w * s, h: b.h * s })) assert.ok(false, `${what}: ${n.kids[i].key} and ${n.kids[j].key} overlap`);
    }
  }
}
const places = (w: World) => new Map(boxes(w).map((n) => [n.key, { ...n.rect }]));

for (const [name, things] of [['mock', fixture.things], ['real', realFixture.things], ['demo', demoEstate.things]] as const) {
  for (const tall of [false, true]) {
    test(`${name}, ${tall ? 'tall' : 'wide'}: boxes lie in their parents, below the head, and never on each other`, () => {
      sound(buildWorld(things.slice(), opts(tall)), name);
      sound(listed(things.slice(), 2, opts(tall)).world, name + ' listed');
    });
  }
  test(`${name}: everything has a box or lies in one`, () => {
    const w = buildWorld(things.slice(), opts());
    const own = new Set(['machine', 'drive', 'pin', 'place', 'project', 'area', 'folder', 'file']);
    for (const t of things) {
      if (own.has(t.kind)) assert.ok(w.byId.has(t.id), `${t.id} has a box`);
      else if (t.parent) assert.ok(w.nodeOf(t.id), `${t.id} lies somewhere`);
      if (own.has(t.kind) && typeof t.attrs.path === 'string') assert.equal(w.around(t.attrs.path)[0]?.path, w.byId.get(t.id)!.path, `${t.id} is found by its path`);
    }
    assert.ok(!boxes(w).some((n) => ['agent', 'subagent', 'core', 'app', 'model', 'knowledge'].includes(n.thing?.kind ?? '')), 'who works on the map is no box, nor are apps and models');
  });
}

test('a pin stands large on its machine and lies on its drive once more, with the same contents', () => {
  const { world: w } = listed(demoEstate.things, 5);
  const all = w.around(DEV + '\\atlasos\\web\\atlas\\labels.ts').filter((n) => n.path!.endsWith('/labels.ts'));
  assert.equal(all.length, 2, 'the file is drawn in the pin and on the drive');
  const way = (n: Node | null): string[] => { const out: string[] = []; for (let c = n; c; c = c.parent) out.unshift(c.name); return out; };
  assert.deepEqual(way(all[0]), ['', 'Workstation', 'Development', 'AtlasOS', 'web', 'atlas', 'labels.ts']);
  assert.deepEqual(way(all[1]), ['', 'Workstation', 'System (C:)', 'Users', 'Owner', 'Development', 'AtlasOS', 'web', 'atlas', 'labels.ts']);
  assert.equal(w.byId.get('project:atlasos')!.parent!.kind, 'pin');
  const pin = w.byId.get('pin:development')!, copy = w.around(DEV)[1];
  assert.equal(pin.id, 'place:development');
  assert.equal(copy.id, pin.id);
  assert.deepEqual(copy.kids.map((k) => k.path).sort(), pin.kids.map((k) => k.path).sort());
  assert.ok(pin.rect.w * pin.rect.h > 200 * copy.rect.w * copy.rect.h);
});

test('around: deepest first, whatever the case of a Windows path, and the nearest folder for what nobody listed', () => {
  const w = buildWorld(demoEstate.things, opts());
  assert.equal(w.around('c:/users/OWNER/development/atlasos/web/atlas/new/deep.ts')[0].id, 'area:atlasos/web/atlas');
  const deep = w.around(DEV + '\\atlasos\\web').map((n) => n.path!.length);
  assert.deepEqual(deep, deep.slice().sort((a, b) => b - a));
  assert.equal(w.around('/mnt/nas/projects/puzzle-game/x')[0].id, 'project:puzzle-game');
  assert.equal(w.around('/mnt/nas/Projects')[0].id, 'drive:homeserver-nas', 'Linux tells cases apart');
  assert.equal(w.around('/etc/hosts')[0].id, 'drive:homeserver-root');
  assert.equal(w.around('X:\\nowhere').length, 0);
});

test('a folder on the way has the id it gets once its parent is listed', () => {
  const w = buildWorld(demoEstate.things, opts()), users = w.around('C:\\Users')[0];
  assert.equal(users.id, childId('drive:workstation-c', 'Users', true));
  assert.equal(users.listed, false);
  const before = boxes(w).filter((n) => n.path === 'c:/users').map((n) => n.key);
  const after = listed(demoEstate.things, 1).world.around('C:\\Users')[0];
  assert.equal(after.id, users.id);
  assert.deepEqual([after.key], before);
});

test('a share that is a drive too is one folder', () => {
  const things = [thing('machine:pc', 'machine', 'PC'), thing('drive:p', 'drive', 'Archive', 'machine:pc', { mount: 'P:', remote: '\\\\nas\\archive' }), thing('place:b', 'place', 'Plans', 'machine:pc', { path: '\\\\NAS\\archive\\plans', kind: 'files' })];
  const w = buildWorld(things, opts());
  assert.equal(w.byId.get('place:b')!.parent!.id, 'drive:p');
  assert.equal(w.around('p:\\plans\\a.txt')[0].id, 'place:b');
  assert.equal(w.around('\\\\nas\\Archive\\plans\\a.txt')[0].id, 'place:b');
});

test('a project in a project, and one no place holds', () => {
  const things = [
    thing('machine:pc', 'machine', 'PC'), thing('drive:c', 'drive', 'System', 'machine:pc', { mount: 'C:' }),
    thing('place:dev', 'place', 'Dev', 'drive:c', { path: 'C:\\dev', kind: 'projects' }), thing('pin:dev', 'pin', 'Dev', 'drive:c', { path: 'C:\\dev', target: 'place:dev' }),
    thing('project:mono', 'project', 'mono', 'place:dev', { path: 'C:\\dev\\mono' }), thing('area:mono/packages', 'area', 'packages', 'project:mono', { path: 'C:\\dev\\mono\\packages' }),
    thing('project:ui', 'project', 'ui', 'place:dev', { path: 'C:\\dev\\mono\\packages\\ui' }), thing('project:lost', 'project', 'lost', 'machine:pc', { path: 'Z:\\lost' }), thing('project:bare', 'project', 'bare', 'machine:pc'),
  ];
  const w = buildWorld(things, opts());
  assert.equal(w.byId.get('project:ui')!.parent!.id, 'area:mono/packages');
  for (const id of ['project:lost', 'project:bare']) assert.equal(w.byId.get(id)!.parent!.name, 'Other projects');
  sound(w, 'nested');
});

test('an app stands for its machine or its project; a drive without a path keeps its card', () => {
  const w = buildWorld([
    thing('machine:m', 'machine', 'm', undefined, { local: true }), thing('drive:x', 'drive', 'x', 'machine:m', {}), thing('app:one', 'app', 'one', 'machine:m'),
    thing('place:a', 'place', 'a', 'machine:m', { path: '/a', kind: 'projects' }), thing('project:b', 'project', 'b', 'place:a', { path: '/a/b' }), thing('app:two', 'app', 'two', 'project:b'),
  ], opts());
  assert.equal(w.nodeOf('app:one')?.id, 'machine:m');
  assert.equal(w.nodeOf('app:two')?.id, 'project:b');
  assert.equal(w.byId.get('drive:x')?.kind, 'drive');
  sound(w, 'apps');
});

test('an estate without machines, drives or pins, and none at all', () => {
  sound(buildWorld([], opts()), 'empty');
  const w = buildWorld([thing('place:a', 'place', 'a', undefined, { path: '/a', kind: 'projects' }), thing('project:b', 'project', 'b', 'place:a', { path: '/a/b' }), thing('app:x', 'app', 'x')], opts());
  for (const id of ['place:a', 'project:b']) assert.ok(w.byId.has(id), id);
  sound(w, 'bare');
});

test('an agent more, or another state, moves nothing', () => {
  const o = opts(), a = buildWorld(demoEstate.things, o), was = places(a);
  const agent = thing('agent:new', 'agent', 'new', 'project:trip-planner', { startedAt: 1 });
  const b = buildWorld([...demoEstate.things, agent], o);
  assert.deepEqual(places(b), was);
  assert.equal(b.nodeOf('agent:new')!.id, 'project:trip-planner', 'the new agent is known');
  const c = buildWorld(demoEstate.things.map((t) => (t.kind === 'project' ? { ...t, attrs: { ...t.attrs, lastActivity: o.now } } : t)), o);
  assert.deepEqual(places(c), was, 'activity changes no size on the same day');
});

test('one file more: nobody changes places', () => {
  const o = opts(), dir = 'folder:drive:c/x';
  const file = (name: string): Thing => ({ ...thing(`file:drive:c/x/${name}`, 'file', name, dir, { path: 'C:\\x\\' + name }), source: 'overlay' });
  const base = [thing('machine:pc', 'machine', 'PC'), thing('drive:c', 'drive', 'C', 'machine:pc', { mount: 'C:' }), { ...thing(dir, 'folder', 'x', 'drive:c', { path: 'C:\\x', listed: 1 }), source: 'overlay' }];
  const names = Array.from({ length: 15 }, (_, i) => `n${String(i).padStart(2, '0')}.ts`);
  const cell = (w: World) => { const n = w.byId.get(dir)!; return new Map(n.kids.map((k) => [k.name, [Math.round((k.rect.x - n.rect.x) / n.rect.w * 50), k.rect.y] as const])); };
  let w = buildWorld([...base, ...names.map(file)], o);
  assert.deepEqual(w.byId.get(dir)!.kids.map((k) => k.name), names, 'in the order of their names');
  let was = cell(w);
  const seat = (m: Map<string, readonly [number, number]>) => [...m].sort((a, b) => a[1][1] - b[1][1] || a[1][0] - b[1][0]).map(([n]) => n);
  const order = seat(was);
  for (const extra of ['a.ts', 'n07b.ts', 'zz.ts']) {
    names.push(extra);
    w = buildWorld([...base, ...names.map(file)], o);
    const now = seat(cell(w));
    assert.deepEqual(now.filter((n) => order.includes(n)), order, `${extra}: the others keep their order`);
    sound(w, extra);
  }
  was = cell(w);
  w = buildWorld([...base, ...names.filter((n) => n !== 'n03.ts').map(file)], o);
  const left = cell(w);
  for (const [n, at] of left) assert.deepEqual(at, was.get(n), `${n} stays when another file goes`);
});

test('a crowded folder draws 60 boxes, the last of them for the rest', () => {
  const { world: w } = listed(demoEstate.things, 3), crowded = boxes(w).filter((n) => n.kids.some((k) => k.kind === 'more'));
  assert.ok(crowded.length > 0);
  for (const n of crowded) {
    const more = n.kids.find((k) => k.kind === 'more')!;
    assert.ok(n.kids.length <= 60 && more.more > 0 && more.id === null);
    assert.equal(w.around(more.path!)[0].kind, 'more', 'what is not drawn is found at the rest');
  }
});

test('wide fits a desktop, tall is a column', () => {
  const wide = buildWorld(demoEstate.things, opts()), tall = buildWorld(demoEstate.things, opts(true));
  assert.ok(wide.root.rect.w / wide.root.rect.h > 1.3);
  assert.equal(wide.machines[0].rect.y, wide.machines[1].rect.y);
  assert.ok(tall.machines[1].rect.y > tall.machines[0].rect.y + tall.machines[0].rect.h);
  assert.equal(tall.machines[0].rect.w, tall.root.rect.w);
});

test('twelve projects fill their region, in boxes of a good shape', () => {
  for (const n of [1, 2, 3, 5, 7, 8, 11, 12, 16, 24]) for (const tall of [false, true]) {
    const things = [thing('machine:pc', 'machine', 'PC'), thing('drive:c', 'drive', 'C', 'machine:pc', { mount: 'C:' }), thing('pin:d', 'pin', 'd', 'drive:c', { path: 'C:\\d' })];
    const now = Date.now();
    for (let i = 0; i < n; i++) things.push(thing(`project:${i}`, 'project', `p${i}`, 'machine:pc', { path: `C:\\d\\p${i}`, lastActivity: now - i * 86400e3 }));
    const w = buildWorld(things, opts(tall)), pin = w.byId.get('pin:d')!, area = (r: Rect) => r.w * r.h;
    const filled = pin.kids.reduce((s, k) => s + area(k.rect), 0) / (pin.rect.w * (pin.rect.h - pin.head));
    assert.ok(filled > 0.78, `${n}, tall ${tall}: ${filled.toFixed(2)} of the region is used`);
    if (n > 3) for (const k of pin.kids) { const a = k.rect.w / k.rect.h; assert.ok(a > 0.6 && a < 3.4, `${n}, tall ${tall}: ${k.name} is ${a.toFixed(2)}`); }
  }
});

test('3000 boxes are built in good time', () => {
  const o = opts();
  let run = { things: demoEstate.things.slice(), world: buildWorld(demoEstate.things, o) };
  for (let r = 1; r < 9 && run.world.byKey.size < 3000; r++) run = listed(demoEstate.things, r, o, 120);
  assert.ok(run.world.byKey.size >= 3000, `${run.world.byKey.size} boxes`);
  const times: number[] = [];
  // the best of many: other work on this machine must not fail the test
  for (let i = 0; i < 40; i++) { const next = run.things.slice(); next[2] = { ...next[2] }; const t = performance.now(); buildWorld(next, o); times.push(performance.now() - t); }
  assert.ok(Math.min(...times) < 8 * (run.world.byKey.size / 3000), `${Math.min(...times).toFixed(1)} ms for ${run.world.byKey.size} boxes`);
});
