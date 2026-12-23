import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Relation, Thing } from '@atlas/protocol';
import { Body, bow, curve, distance, dodge, lengthOf, leave, piece, pointAt, pullIn } from './links-geo.ts';
import { farEnd, readRels, touch, wordsFor } from './links-model.ts';
import { Links } from './links.ts';
import type { Node, NodeKind, Stage, World } from './types.ts';
import { View } from './view.ts';

const P = { x: 0, y: 0 }, Q = { x: 0, y: 0 };
const C = () => { const c = curve(); c.set([0, 0, 30, -40, 70, -40, 100, 0]); return c; };

test('a piece of a curve lies on the curve', () => {
  const c = C(), s = piece(c, 0.25, 0.75, curve());
  for (const t of [0, 0.3, 0.5, 1]) {
    pointAt(s, t, P); pointAt(c, 0.25 + t * 0.5, Q);
    assert.ok(Math.hypot(P.x - Q.x, P.y - Q.y) < 1e-9);
  }
  assert.ok(lengthOf(s) < lengthOf(c) && lengthOf(c) > 100);
});

test('distance: exact near the curve, Infinity beyond the reach', () => {
  const c = C();
  pointAt(c, 0.5, P);
  assert.ok(distance(c, P.x, P.y - 4, 6, Q) - 4 < 0.1);
  assert.ok(Math.abs(Q.x - 0.5) < 0.05);
  assert.equal(distance(c, 50, 40, 16), Infinity);
});

test('a line leaves a box at its edge and never overshoots its aim', () => {
  leave(0, 0, 50, 20, 200, 0, 3, P);
  assert.deepEqual(P, { x: 53, y: 0 });
  leave(0, 0, 50, 20, 0, -100, 0, P);
  assert.deepEqual(P, { x: 0, y: -20 });
  leave(0, 0, 50, 20, 10, 0, 5, P);
  assert.deepEqual(P, { x: 10, y: 0 });
});

test('an end off the screen is pulled in on the way to it', () => {
  const f = { l: 0, t: 0, r: 100, b: 100 };
  pullIn(1050, 50, 50, 50, f, P);
  assert.deepEqual(P, { x: 100, y: 50 });
  pullIn(60, 60, 50, 50, f, P);
  assert.deepEqual(P, { x: 60, y: 60 });
});

test('lines bow up the screen, whichever way they run', () => {
  assert.ok(bow(100, 0, 1, P).y < 0);
  assert.ok(bow(-100, 0, 1, P).y < 0);
  assert.ok(bow(0, 100, 1, P).x * bow(0, 100, -1, Q).x < 0);
  assert.ok(bow(2000, 0, 1, P).y * -2000 < 121);
});

test('dodge pushes out of a token, also from its very middle', () => {
  P.x = P.y = 0; dodge(10, 0, 0, 0, 30, { x: 0, y: -1 }, P);
  assert.deepEqual(P, { x: 20, y: 0 });
  P.x = P.y = 0; dodge(0, 0, 0, 0, 30, { x: 0, y: -0.17 }, P);
  assert.ok(Math.abs(P.y + 30) < 1e-9);
});

test('a body swings after a push, overshoots, and comes to rest', () => {
  const b = new Body(), aim = new Float64Array([0, -0.17, 0, -0.17]);
  b.set(aim);
  assert.equal(b.step(aim, 1 / 60, 400), false);
  b.drag(1, 80, 0, 400);
  assert.ok(b.o[2] < 0 && Math.abs(b.o[2]) > Math.abs(b.o[0]));
  let over = 0, n = 0;
  while (b.step(aim, 1 / 60, 400) && n++ < 600) over = Math.max(over, b.o[2]);
  assert.ok(over > 0.005, 'swings through');
  assert.ok(n > 20 && n < 150, `rest after ${n} frames`);
  assert.deepEqual([...b.o], [...aim]);
});

// ── a small world ──
const thing = (id: string, kind: string, parent?: string, state?: Thing['state']): Thing => ({ id, kind, name: id.split(':')[1], parent, attrs: {}, source: 't', updatedAt: 1, state });
const rel = (id: string, from: string, to: string, kind: string, more: Partial<Relation> = {}): Relation => ({ id, from, to, kind, origin: 'found', status: 'active', source: 't', ...more });
const THINGS = [
  thing('machine:m', 'machine'), thing('core:atlas', 'core', 'machine:m'),
  ...['a', 'b', 'c'].map((n) => thing(`project:${n}`, 'project', 'machine:m')), thing('area:a/x', 'area', 'project:a'),
  thing('agent:one', 'agent', 'project:a', 'running'), thing('agent:two', 'agent', 'project:b', 'running'),
];

function stage(things: Thing[]): { s: Stage; go: (dt?: number) => { busy: number; ambient: number; strokes: number }; anchors: Map<string, { x: number; y: number; r: number }> } {
  const view = new View();
  view.set({ x: 500, y: 300, zoom: 1, tilt: 0 }, 1000, 600, 500, 300);
  const node = (key: string, id: string | null, kind: NodeKind, parent: Node | null, x: number, y: number, w: number, h: number): Node => {
    const rect = { x, y, w, h };
    const n: Node = { key, id, thing: null, kind, name: key, path: null, parent, depth: parent ? parent.depth + 1 : 0, rect, live: { ...rect }, head: 0, kids: [], listed: true, more: 0, last: 0, frame: 1, pw: w, ph: h, open: 0, shown: 1, lift: 0, up: 0, back: 0, lit: 1 };
    parent?.kids.push(n);
    return n;
  };
  const root = node('world', null, 'world', null, 0, 0, 1000, 600), m = node('m', 'machine:m', 'machine', root, 0, 0, 1000, 600);
  const a = node('a', 'project:a', 'project', m, 50, 250, 150, 100), b = node('b', 'project:b', 'project', m, 700, 250, 150, 100), c = node('c', 'project:c', 'project', m, 400, 450, 100, 80);
  const byId = new Map([m, a, b, c].map((n) => [n.id!, n])), map = new Map(things.map((t) => [t.id, t]));
  const nodeOf = (id: string) => { let t: string | undefined = id; while (t) { const n = byId.get(t); if (n) return n; t = map.get(t)?.parent; } return null; };
  const world: World = { root, machines: [m], byKey: new Map([root, m, a, b, c].map((n) => [n.key, n])), byId, things: map, around: () => [], nodeOf };
  const count = { busy: 0, ambient: 0, strokes: 0 };
  const fake: Record<string | symbol, unknown> = { stroke: () => count.strokes++, measureText: (t: string) => ({ width: t.length * 6 }) };
  const ctx = new Proxy(fake, { get: (o, k) => (k in o ? o[k] : () => undefined), set: (o, k, v) => { o[k] = v; return true; } }) as unknown as CanvasRenderingContext2D;
  const anchors = new Map([['agent:one', { x: 80, y: 280, r: 14 }], ['agent:two', { x: 760, y: 300, r: 14 }], ['core:atlas', { x: 500, y: 40, r: 16 }]]);
  const s: Stage = {
    ctx, view, world, t: 0, dt: 0, frame: 1, phone: false, reduced: false, area: { l: 0, t: 0, r: 1000, b: 600 }, selected: null, hover: null,
    layers: { projects: true, agents: true, apps: true, memory: true, links: true, files: true },
    at: () => null, box: nodeOf, anchor: (id) => anchors.get(id) ?? null, claim: () => true, busy: () => count.busy++, ambient: () => count.ambient++, later: () => {},
  };
  return { s, anchors, go: (dt = 1 / 60) => { s.dt = dt; s.t += dt; s.frame++; for (const n of world.byKey.values()) n.frame = s.frame; count.busy = count.ambient = count.strokes = 0; layer.draw(s); return { ...count }; } };
}
let layer = new Links();
function setup(rels: Relation[], things = THINGS) {
  layer = new Links();
  (globalThis as { document?: unknown }).document ??= { createElement: () => ({ getContext: () => new Proxy({}, { get: () => () => ({ addColorStop() {} }), set: () => true }) }) };
  const w = stage(things);
  layer.data(w.s.world.things, rels, w.s.world);
  return w;
}
const lines = () => (layer as unknown as { shown: { r: { id: string }; alpha: number; c: Float64Array; warm: number; lead: unknown }[] }).shown;
const run = (w: ReturnType<typeof setup>, frames = 60) => { let last = w.go(); for (let i = 0; i < frames; i++) last = w.go(); return last; };

test('reading: own project needs no line, dismissed ones are gone, work flows from the old agent to the new', () => {
  const map = new Map(THINGS.map((t) => [t.id, t]));
  const rs = readRels([
    rel('own', 'agent:one', 'project:a', 'works_on'), rel('gone', 'project:a', 'project:b', 'uses', { status: 'dismissed' }), rel('inside', 'project:a', 'area:a/x', 'uses'),
    rel('go', 'agent:two', 'agent:one', 'continues'), rel('far', 'agent:one', 'project:b', 'works_on'), rel('maybe', 'project:a', 'project:c', 'depends', { origin: 'suggested', status: 'pending' }),
  ], map);
  assert.deepEqual(rs.map((r) => [r.id, r.look, r.a, r.open]), [['go', 'agent', 'agent:one', false], ['far', 'agent', 'agent:one', false], ['maybe', 'data', 'project:a', true]]);
  assert.equal(touch(rs[2], 'project:a'), 1);
  assert.equal(touch(rs[0], 'project:a'), 0.7);
  assert.equal(farEnd(rs[2], 'project:a', false), 'project:c');
  assert.equal(farEnd(rs[2], null, true), 'project:c');
  const w = wordsFor(rel('x', 'agent:two', 'agent:one', 'continues', { evidence: 'same folder' }), map);
  assert.deepEqual(w, { from: 'two', verb: 'goes on from', to: 'one', note: 'same folder' });
});

test('overview: agents are linked, data relations rest until somebody looks', () => {
  const w = setup([rel('sent', 'core:atlas', 'agent:one', 'dispatched'), rel('uses', 'project:a', 'project:b', 'uses'), rel('dep', 'project:b', 'project:c', 'depends')]);
  let last = run(w);
  assert.deepEqual(lines().map((l) => l.r.id), ['sent']);
  assert.equal(last.busy, 0);
  assert.equal(last.ambient, 0);
  w.s.selected = 'project:b';
  last = run(w, 90);
  assert.deepEqual(lines().filter((l) => l.alpha > 0.8).map((l) => l.r.id).sort(), ['dep', 'uses']);
  assert.ok(lines().find((l) => l.r.id === 'sent')!.alpha < 0.3);
  assert.equal(last.busy, 0, 'comes to rest');
  w.s.layers.links = false;
  assert.equal(w.go().strokes, 0);
});

test('only the links asked for: all of them are seen, whatever they join', () => {
  const w = setup([rel('sent', 'core:atlas', 'agent:one', 'dispatched'), rel('uses', 'project:a', 'project:b', 'uses'), rel('mem', 'project:b', 'project:c', 'memory')]);
  Object.assign(w.s.layers, { projects: false, agents: false, apps: false, memory: false, files: false });
  run(w);
  assert.deepEqual(lines().map((l) => l.r.id).sort(), ['mem', 'sent', 'uses']);
});

test('lines between the same two are one, and hit leads to the other end', () => {
  const w = setup([rel('one', 'project:a', 'project:b', 'uses'), rel('two', 'project:b', 'project:a', 'references'), rel('in', 'area:a/x', 'project:b', 'uses')]);
  w.s.selected = 'project:a';
  run(w, 90);
  assert.equal(new Set(lines().map((l) => l.lead)).size, 1);
  assert.equal(lines().filter((l) => l.alpha > 0.01).length, 1);
  const c = lines()[0].c;
  pointAt(c, 0.5, P);
  const hit = layer.hit(P.x, P.y + 3, false);
  assert.equal(hit?.id, 'project:b');
  w.s.hover = 'project:b';
  run(w, 60);
  assert.equal(lines().filter((l) => l.alpha > 0.5).length, 3, 'spread under the pointer');
  assert.equal(layer.hit(500, 590, false), null);
});

test('an event wakes a line that rests, and lets it rest again', () => {
  const w = setup([rel('uses', 'project:a', 'project:b', 'uses')]);
  run(w);
  assert.equal(lines().length, 0);
  layer.event({ id: 1, ts: 1, type: 'agent.tool', thing: 'agent:one', to: 'project:b' });
  assert.ok(run(w, 20).busy > 0);
  assert.equal(lines().length, 1);
  const last = run(w, 60 * 9);
  assert.equal(lines().length, 0);
  assert.equal(last.busy + last.ambient, 0);
});

test('something that goes between two things without a relation gets a line for a while', () => {
  const w = setup([rel('uses', 'project:a', 'project:b', 'uses')]);
  run(w);
  layer.event({ id: 1, ts: 1, type: 'core.action', thing: 'core:atlas', to: 'project:c' });
  run(w, 30);
  assert.equal(lines().length, 1);
  run(w, 60 * 5);
  assert.equal(lines().length, 0);
});

test('a new relation draws itself once, a removed one goes back; less motion: at once', () => {
  const first = [rel('sent', 'core:atlas', 'agent:one', 'dispatched')], next = [...first, rel('go', 'agent:two', 'agent:one', 'continues')];
  const w = setup(first);
  run(w);
  layer.data(w.s.world.things, next, w.s.world);
  const grow = () => (layer as unknown as { links: Map<string, { grow: number }> }).links.get('go')?.grow;
  run(w, 10);
  assert.ok(grow()! > 0 && grow()! < 1);
  run(w, 60);
  assert.equal(grow(), 1);
  layer.data(w.s.world.things, first, w.s.world);
  run(w, 10);
  assert.ok(grow()! < 1);
  run(w, 40);
  assert.equal(grow(), undefined);
  w.s.reduced = true;
  layer.data(w.s.world.things, next, w.s.world);
  assert.equal(w.go().busy, 0);
  assert.equal(grow(), 1);
});

test('the body swings when an agent flies, not when the camera moves', () => {
  const w = setup([rel('sent', 'core:atlas', 'agent:one', 'dispatched')]);
  run(w);
  const body = () => (layer as unknown as { links: Map<string, { body: Body }> }).links.get('sent')!.body.o[2];
  const calm = body();
  // the camera slides: everything moves by the same amount on the screen
  for (let i = 0; i < 10; i++) { w.s.view.cam.x += 6; w.s.view.set(w.s.view.cam, 1000, 600, 500, 300); for (const a of w.anchors.values()) a.x -= 6; w.go(); }
  assert.ok(Math.abs(body() - calm) < 0.02);
  for (let i = 0; i < 10; i++) { w.anchors.get('agent:one')!.x += 20; w.go(); }
  assert.ok(Math.abs(body() - calm) > 0.03);
  assert.equal(run(w, 200).busy, 0);
});

test('200 relations: under a millisecond per frame', () => {
  const n = 40, things = [...THINGS, ...Array.from({ length: n }, (_, i) => thing(`agent:x${i}`, 'agent', i % 2 ? 'project:a' : 'project:b', 'running'))];
  const w = setup(Array.from({ length: 200 }, (_, i) => rel(`r${i}`, i % 3 ? `agent:x${i % n}` : 'project:a', i % 3 ? `agent:x${(i * 7 + 1 + Math.floor(i / n)) % n}` : 'project:b', i % 3 ? 'handoff' : 'uses')), things);
  for (let i = 0; i < n; i++) w.anchors.set(`agent:x${i}`, { x: 60 + (i % 10) * 90, y: 60 + Math.floor(i / 10) * 130, r: 14 });
  w.s.selected = 'project:a';
  run(w, 300);
  // the middle frame: other work on the machine must not decide this
  const took: number[] = [];
  for (let i = 0; i < 300; i++) { for (const a of w.anchors.values()) a.x += Math.sin(i / 9) * 2; const t = performance.now(); w.go(); took.push(performance.now() - t); }
  const ms = took.sort((x, y) => x - y)[150];
  assert.ok(ms < 1, `${ms.toFixed(2)} ms`);
  assert.ok(lines().length >= 20, 'relations of one pair do not crowd out the others');
  console.log(`200 relations: ${ms.toFixed(3)} ms per frame, ${lines().length} lines`);
});
