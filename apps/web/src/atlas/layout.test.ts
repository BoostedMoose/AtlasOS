// Layout checks for the Atlas scene: run with `node --test apps/web/src/atlas/layout.test.ts`.
// node:test is loaded by name at run time because the web type-check has no Node types.
import type { Thing } from '@atlas/protocol';
import { fixture } from './fixture.ts';
import { realFixture } from './fixture-real.ts';
import { placeLabels, pri, PRI, splitName, type Label } from './labels.ts';
import { buildScene, drawnAncestor, LABEL_LANE, LayoutMemory, LM_INSET, LM_REACH, LM_SLOT, PS, type Scene } from './scene.ts';
import { shortName } from './util.ts';

const nodeTest = 'node:test', nodeAssert = 'node:assert/strict';
const { test } = (await import(nodeTest)) as { test: (name: string, fn: () => void) => void };
const assert = (await import(nodeAssert)).default as {
  equal: (a: unknown, b: unknown, msg?: string) => void;
  deepEqual: (a: unknown, b: unknown, msg?: string) => void;
  ok: (v: unknown, msg?: string) => void;
};

const NOW = Date.now();
const spots = (s: Scene) => Object.fromEntries([
  ...s.machines.map((m) => [m.id, [m.x0, m.z0, m.x1, m.z1]]),
  ...s.places.map((q) => [q.id, [q.x0, q.z0, q.x1, q.z1]]),
  ...s.plots.map((p) => [p.id, [p.x, p.z]]),
  ...s.tiles.map((t) => [t.id, [t.x0, t.z0, t.x1, t.z1]]),
  ...s.landmarks.map((l) => [l.id, [l.x, l.z]]),
]);
const project = (slug: string): Thing[] => [
  { id: 'project:' + slug, kind: 'project', name: slug, parent: 'place:development', attrs: {}, source: 'test', updatedAt: NOW },
  { id: `area:${slug}/src`, kind: 'area', name: 'src', parent: 'project:' + slug, attrs: {}, source: 'test', updatedAt: NOW },
];

test('every thing of the fixture is drawn or has a drawn ancestor', () => {
  const s = buildScene(fixture.things, fixture.relations, new LayoutMemory(), NOW);
  for (const t of fixture.things) assert.ok(drawnAncestor(s, t.id), 'not on the map: ' + t.id);
});

test('the layout comes from the data alone', () => {
  const a = buildScene(fixture.things, fixture.relations, new LayoutMemory(), NOW);
  const b = buildScene(fixture.things.slice().reverse(), fixture.relations, new LayoutMemory(), NOW);
  assert.deepEqual(spots(a), spots(b));
});

test('a new project does not move the others, and neither does a removal', () => {
  const mem = new LayoutMemory();
  const before = spots(buildScene(fixture.things, fixture.relations, mem, NOW));
  // "aaa" sorts first: it must take a free slot, not push everything along
  const grown = spots(buildScene([...fixture.things, ...project('aaa-new')], fixture.relations, mem, NOW));
  for (const id of Object.keys(before)) if (id.startsWith('project:') || id.startsWith('machine:')) assert.deepEqual(grown[id], before[id], 'moved: ' + id);
  assert.ok(grown['project:aaa-new'], 'the new project is placed');
  const shrunk = spots(buildScene(fixture.things.filter((t) => t.id !== 'project:recipe-book' && t.parent !== 'project:recipe-book'), fixture.relations, mem, NOW));
  for (const id of Object.keys(before)) if (id.startsWith('project:') && id !== 'project:recipe-book') assert.deepEqual(shrunk[id], before[id], 'moved: ' + id);
});

test('a thing with an unknown parent still appears', () => {
  const lost: Thing = { id: 'project:orphan', kind: 'project', name: 'orphan', parent: 'place:gone', attrs: {}, source: 'test', updatedAt: NOW };
  const stray: Thing = { id: 'agent:stray', kind: 'agent', name: 'stray', parent: 'project:nowhere', attrs: {}, source: 'test', updatedAt: NOW, state: 'running' };
  const s = buildScene([...fixture.things, lost, stray], fixture.relations, new LayoutMemory(), NOW);
  assert.equal(s.where.get('project:orphan')?.k, 'plot');
  assert.equal(s.where.get('agent:stray')?.k, 'agent');
});

test('relations keep their origin and status', () => {
  const s = buildScene(fixture.things, fixture.relations, new LayoutMemory(), NOW);
  for (const r of fixture.relations) {
    // both ends inside one drawn thing (two files of one area): drawn only when that area is open
    if (drawnAncestor(s, r.from) === drawnAncestor(s, r.to)) continue;
    const l = s.links.find((x) => x.rel.id === r.id);
    assert.ok(l, 'no link for ' + r.id);
    assert.equal(l!.rel.origin, r.origin);
    assert.equal(l!.rel.status, r.status);
  }
});

test('an empty estate builds', () => {
  const s = buildScene([], [], new LayoutMemory(), NOW);
  assert.equal(s.plots.length, 0);
});

// ── order of plots ──

const H = 3600e3;
const site: Thing[] = [
  { id: 'machine:m', kind: 'machine', name: 'M', attrs: { local: true }, source: 'test', updatedAt: NOW },
  { id: 'drive:m-c', kind: 'drive', name: 'C', parent: 'machine:m', attrs: { mount: 'C:' }, source: 'test', updatedAt: NOW },
  { id: 'place:dev', kind: 'place', name: 'Dev', parent: 'drive:m-c', attrs: { kind: 'projects' }, source: 'test', updatedAt: NOW },
];
const proj = (slug: string, ago: number): Thing => ({ id: 'project:' + slug, kind: 'project', name: slug, parent: 'place:dev', attrs: { lastActivity: NOW - ago }, source: 'test', updatedAt: NOW - ago });
const agent = (slug: string, on: string, state: Thing['state']): Thing => ({ id: 'agent:' + slug, kind: 'agent', name: slug, parent: 'project:' + on, attrs: {}, source: 'test', updatedAt: NOW, state });
const busy = [
  ...site,
  proj('a-old', 300 * H), proj('b-recent', 2 * H), proj('c-running', 100 * H), proj('d-waiting', 200 * H), proj('e-older', 400 * H),
  agent('x', 'c-running', 'running'), agent('y', 'd-waiting', 'waiting'), agent('z', 'a-old', 'idle'),
];
/** plot ids in reading order: row by row, left to right */
const reading = (s: Scene) => s.plots.slice().sort((a, b) => a.row - b.row || a.col - b.col).map((p) => p.id.slice(8));

test('plots are ordered by what needs the owner, then running agents, then recent activity', () => {
  const s = buildScene(busy, [], new LayoutMemory(), NOW);
  assert.deepEqual(reading(s), ['d-waiting', 'c-running', 'b-recent', 'a-old', 'e-older']);
});

test('a change of state moves no plot; a new layout orders again', () => {
  const mem = new LayoutMemory();
  const before = spots(buildScene(busy, [], mem, NOW));
  // the waiting agent is answered and works on; an old project gets an agent that waits; activity changes
  const later = busy.map((t) =>
    t.id === 'agent:y' ? { ...t, state: 'running' as const }
    : t.id === 'agent:z' ? { ...t, state: 'waiting' as const }
    : t.id === 'project:e-older' ? { ...t, attrs: { lastActivity: NOW } } : t);
  const after = spots(buildScene(later, [], mem, NOW));
  for (const id of Object.keys(before)) if (id.startsWith('project:')) assert.deepEqual(after[id], before[id], 'moved: ' + id);
  // a fresh memory (a browser that has not shown the map yet) lays the place out by the state of now
  assert.equal(reading(buildScene(later, [], new LayoutMemory(), NOW))[0], 'a-old');
});

test('a new project takes a free slot after the others, whatever its state', () => {
  const mem = new LayoutMemory();
  const before = spots(buildScene(busy, [], mem, NOW));
  const grown = buildScene([...busy, proj('f-new', 0), agent('w', 'f-new', 'waiting')], [], mem, NOW);
  for (const id of Object.keys(before)) if (id.startsWith('project:')) assert.deepEqual(spots(grown)[id], before[id], 'moved: ' + id);
  assert.equal(reading(grown).at(-1), 'f-new');
});

// ── the next page ──

/** what a page leaves behind for the next one */
const nextPage = (mem: LayoutMemory, s: Scene) => LayoutMemory.load(mem.save((id) => s.things.has(id)));

test('a new page finds everything where it was, whatever happened in between', () => {
  for (const things of [fixture.things, realFixture.things, busy]) {
    const mem = new LayoutMemory();
    const s = buildScene(things, [], mem, NOW);
    // other states, other activity, another order of arrival
    const later = things.map((t, i) => ({ ...t, attrs: { ...t.attrs, lastActivity: NOW - i * H } })).reverse();
    assert.deepEqual(spots(buildScene(later, [], nextPage(mem, s), NOW)), spots(s));
  }
});

test('what left the map between two pages is not drawn, and the rest stays', () => {
  const mem = new LayoutMemory();
  const s = buildScene(busy, [], mem, NOW);
  const s2 = buildScene(busy.filter((t) => t.id !== 'project:b-recent'), [], nextPage(mem, s), NOW);
  assert.ok(!s2.where.has('project:b-recent'));
  for (const p of s2.plots) assert.deepEqual(spots(s2)[p.id], spots(s)[p.id], 'moved: ' + p.id);
});

test('a remembered layout that cannot be read is ignored', () => {
  const fresh = spots(buildScene(busy, [], new LayoutMemory(), NOW));
  const bad = [null, '', '{', '[]', '{"v":0}', '{"v":1}', '{"v":1,"orders":{"machines":5},"grids":{}}', '{"v":1,"orders":{},"grids":{"plots:place:dev":{"cols":0,"at":{}}}}',
    '{"v":1,"orders":{},"grids":{"plots:place:dev":{"cols":3,"at":{"project:a-old":1,"project:b-recent":1}}}}'];
  for (const text of bad) assert.deepEqual(spots(buildScene(busy, [], LayoutMemory.load(text), NOW)), fresh, String(text));
});

// ── room for labels and landmarks ──

for (const [name, data] of [['fixture', fixture], ['real estate', realFixture]] as const) {
  test(`the landmark row has its own room below the plots' labels (${name})`, () => {
    const s = buildScene(data.things, data.relations, new LayoutMemory(), NOW);
    for (const m of s.machines) {
      const front = m.places.filter((q) => q.kind === 'projects');
      for (const q of front) for (const p of q.plots) {
        assert.ok(p.z + PS / 2 + LABEL_LANE <= q.z1 + 0.5, 'no label lane under ' + p.id);
        assert.ok(p.z - PS / 2 - q.z0 >= 44, 'no room for the place name above ' + p.id);
      }
      for (const l of m.landmarks) {
        for (const q of front) assert.ok(l.z - LM_REACH >= q.z1, `${l.id} reaches into ${q.id}`);
        assert.ok(l.x - LM_INSET >= m.x0 && l.x + LM_INSET + l.room <= m.x1 + 0.5, l.id + ' leaves its machine');
        if (m.pad) assert.ok(l.x - LM_INSET >= m.pad.x1, l.id + ' stands on the No project pad');
        for (const o of m.landmarks) if (o !== l && o.z === l.z) assert.ok(Math.abs(o.x - l.x) >= LM_SLOT - 0.5, `${l.id} and ${o.id} share a slot`);
      }
    }
  });
}

test('things whose parent is not known yet stay on a machine, plainly', () => {
  const s = buildScene(realFixture.things.filter((t) => t.id !== 'project:homeserver.sample-03'), realFixture.relations, new LayoutMemory(), NOW);
  assert.ok(s.machines.every((m) => !m.neutral), 'a neutral region was made although machines exist');
  // sessions without a project rest on the local machine's No project pad
  const ws = s.machines.find((m) => m.id === 'machine:workstation')!;
  assert.ok(ws.pad && ws.loose.length === 2);
  // agents of a project on a share that has not been scanned: a placeholder on the machine its id names
  const ph = s.where.get('project:homeserver.sample-03');
  assert.ok(ph?.k === 'plot' && ph.p.machine.id === 'machine:homeserver' && ph.p.name === 'sample-03' && ph.p.place.name === 'not scanned yet');
  for (const t of realFixture.things) assert.ok(drawnAncestor(s, t.id), 'not on the map: ' + t.id);
});

test('long names are shortened sensibly', () => {
  assert.deepEqual(shortName('Demo4-35B-A3B-UD-Q4_K_M-instruction', 'model'), { name: 'Demo4-35B-A3B', qual: 'Q4_K_M · instruction' });
  assert.deepEqual(shortName('D:\\LLM\\x\\Demo4-35B-A3B-UD-Q4_K_M-instruction-00001-of-00002.gguf', 'model').name, 'Demo4-35B-A3B');
  assert.deepEqual(shortName('Demo 7B', 'model'), { name: 'Demo 7B', qual: '' });
  assert.deepEqual(shortName('Wikipedia (English, no pictures)', 'knowledge'), { name: 'Wikipedia', qual: 'English, no pictures' });
  assert.deepEqual(shortName('Image Studio', 'app'), { name: 'Image Studio', qual: '' });
});

// ── labels ──

const mono = (s: string) => s.length * 7;
const label = (t1: string, x: number, y: number, p: number, extra: Partial<Label> = {}): Label =>
  ({ primary: true, pri: p, x, y, a: 1, t1, f1: '12px sans', h1: 15, c1: '#fff', t2: 'second line', f2: '11px mono', h2: 14, ...extra });
const AREA = { l: 0, r: 1000, t: 0, b: 800 };
const overlap = (a: { x: number; y: number; w: number; h: number }, b: typeof a) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

test('labels never overprint: the more important one keeps its place, the other moves or gives way', () => {
  // five labels on one spot, each with a single place to go
  const one = { tries: [[0, 0]] };
  const q = [
    label('rest', 100, 100, pri({}, 90), one),
    label('running', 100, 100, pri({ running: true }, 10), one),
    label('frame', 100, 100, PRI.frame, one),
    label('waiting', 100, 100, pri({ waiting: true }, 10), one),
    label('selected', 100, 100, pri({ sel: true }, 0), one),
  ];
  const out = placeLabels(q, AREA, [], [], mono);
  assert.deepEqual(out.map((p) => p.t1), ['selected']);
  // with room to move, everyone is placed, in order of importance, and no two overlap
  const out2 = placeLabels(q.map((L) => ({ ...L, tries: undefined })), AREA, [], [], mono);
  assert.deepEqual(out2.map((p) => p.t1), ['selected', 'waiting', 'running', 'frame', 'rest']);
  assert.equal(out2[0].x, 100);
  for (const a of out2) for (const b of out2) if (a !== b) assert.ok(!overlap(a.r, b.r), a.t1 + ' overprints ' + b.t1);
});

test('a name wider than its slot breaks onto a second line instead of being cut off', () => {
  assert.deepEqual(splitName(mono, 'Local model', 60, ''), ['Local', 'model']);
  assert.deepEqual(splitName(mono, 'Demo4-35B-A3B', 70, ''), ['Demo4-35B-', 'A3B']);
  assert.deepEqual(splitName(mono, 'Image Studio', 30, ''), ['Image Studio', '']);
  assert.deepEqual(splitName(mono, 'Ollama', 100, ''), ['Ollama', '']);
});

test('labels keep off marks drawn on the canvas and out of raised layers', () => {
  const pin = { x: 90, y: 90, w: 200, h: 40 };
  const out = placeLabels([label('plot', 100, 100, 80, { tries: [[0, 0], [0, 50]] })], AREA, [pin], [], mono);
  assert.equal(out.length, 1);
  assert.ok(!overlap(out[0].r, pin));
  const cover = { x: 0, y: 0, w: 1000, h: 800, lv: 1 };
  assert.equal(placeLabels([label('below', 100, 100, 80)], AREA, [], [cover], mono).length, 0);
  assert.equal(placeLabels([label('raised', 100, 100, 80, { lv: 1 })], AREA, [], [cover], mono).length, 1);
});
