import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Relation, Thing } from '@atlas/protocol';
import { Body, bow, curve, distance, dodge, lengthOf, leave, piece, pointAt, pullIn } from './links-geo.ts';
import { farEnd, lookOf, readRels, touch, wordsFor } from './links-model.ts';
import { Links } from './links.ts';
import { ALL_LINES, because, decide, isShown, linesFrom, LINE_TYPES, most, roomShare, skip, STYLE } from './links-rules.ts';
import type { Case, Why } from './links-rules.ts';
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

// ── the rules: which, when, how, why (links-rules.ts) ──
const CASE: Case = {
  look: 'data', open: false, app: false, passing: false, hover: 0, chosen: 0, wide: false, looking: false, room: 0, weight: 0.6, warm: 0,
  layers: { links: true, projects: true, agents: true, apps: true }, types: ALL_LINES,
};
const rule = (c: Partial<Case>) => decide({ ...CASE, ...c });
const why = (c: Partial<Case>) => rule(c).why;

test('rules: which relations make a line, and what kind', () => {
  const known = (id: string) => id !== 'x', inside = (a: string, b: string) => a === 'kid' && b === 'home';
  assert.equal(skip({ from: 'a', to: 'b', status: 'dismissed' }, known, inside), 'dismissed');
  assert.equal(skip({ from: 'a', to: 'a' }, known, inside), 'self');
  assert.equal(skip({ from: 'a', to: 'x' }, known, inside), 'unknown');
  assert.equal(skip({ from: 'home', to: 'kid' }, known, inside), 'within');
  assert.equal(skip({ from: 'a', to: 'b', status: 'pending' }, known, inside), null);
  assert.equal(lookOf('dispatched', true, true), 'agent');
  assert.equal(lookOf('works_on', true, false), 'agent');
  assert.equal(lookOf('handoff', false, false), 'work');
  assert.equal(lookOf('depends', false, false), 'data');
  assert.equal(lookOf('uses', true, false), 'data', 'an agent that uses something is no agent line');
  assert.equal(lookOf('cochange', false, false), 'tie');
  assert.equal(lookOf('something_new', false, false), 'data', 'a kind nobody knows is drawn as "uses or needs"');
});

test('rules: a relation between projects rests in the overview, and each way of waking it has its name', () => {
  assert.deepEqual(rule({}), { level: 0, lit: 0, why: 'rests', dimmed: false });
  assert.equal(why({ hover: 1, looking: true }), 'hover');
  assert.equal(why({ chosen: 1, looking: true }), 'chosen');
  assert.equal(why({ chosen: 0.7, looking: true }), 'chosen', 'what is selected holds an end');
  assert.equal(why({ hover: 1, chosen: 1, looking: true }), 'chosen', 'the selection stays, the pointer moves on: it is the reason that is told');
  assert.equal(why({ hover: 1, chosen: 0.7, looking: true }), 'hover');
  assert.equal(why({ room: 1 }), 'inside');
  assert.equal(why({ warm: 1 }), 'happened');
  assert.equal(why({ layers: { links: true, projects: false, agents: true, apps: false } }), 'alone');
  assert.equal(why({ passing: true }), 'passing');
  // the order of clearness: looked at > happened > alone > inside
  const levels = [rule({ hover: 1 }), rule({ warm: 1 }), rule({ layers: { ...CASE.layers, projects: false } }), rule({ room: 1 })].map((v) => v.level);
  assert.deepEqual([...levels].sort((x, y) => y - x), levels);
  assert.equal(rule({ chosen: 1 }).lit, 1);
  assert.equal(rule({ chosen: 0.7 }).lit, 1);
  assert.equal(rule({ chosen: 0.7, wide: true }).lit, 0.4, 'a selected drive means nothing in particular');
});

test('rules: an agent line is always there, as awake as its agent', () => {
  const a = (state?: string) => rule({ look: 'agent', state });
  assert.deepEqual([a('running').why, a('starting').why, a('waiting').why, a('idle').why, a().why], ['working', 'working', 'waiting', 'trace', 'trace']);
  assert.ok(a('running').level > a('waiting').level && a('waiting').level > a('idle').level && a('idle').level > 0.02);
  // of an agent that works in what is looked at one soft line is enough
  const guest = rule({ look: 'agent', state: 'running', chosen: 0.7, looking: true });
  assert.equal(guest.why, 'chosen');
  assert.ok(guest.level <= 0.5 && guest.lit < 1);
});

test('rules: what hides a line, in this order: the layer, the legend, the layers of its ends', () => {
  const off = { links: false, projects: true, agents: true, apps: true };
  assert.equal(why({ layers: off, hover: 1, types: { ...ALL_LINES, data: false } }), 'off');
  assert.equal(why({ types: { ...ALL_LINES, data: false }, hover: 1, warm: 1 }), 'type', 'switched off in the legend: not even when pointed at');
  assert.equal(why({ types: { ...ALL_LINES, open: false }, open: true, chosen: 1 }), 'type');
  assert.equal(why({ types: { ...ALL_LINES, open: false }, open: false, chosen: 1 }), 'chosen');
  assert.equal(why({ types: { ...ALL_LINES, agent: false }, look: 'agent', passing: true }), 'type', 'a passing flow is a line of its kind too');
  assert.equal(why({ look: 'agent', state: 'running', layers: { ...CASE.layers, agents: false } }), 'agents');
  assert.equal(why({ app: true, chosen: 1, layers: { ...CASE.layers, apps: false } }), 'apps');
  // the layer Links alone shows them whatever they join
  assert.equal(why({ look: 'agent', layers: { links: true, projects: false, agents: false, apps: false } }), 'alone');
  for (const v of [rule({ layers: off }), rule({ types: { ...ALL_LINES, data: false } }), rule({})]) assert.ok(v.level === 0 && !isShown(v.why));
});

test('rules: while one thing is looked at the others step back, but stay', () => {
  const calm = rule({ room: 1 }), back = rule({ room: 1, looking: true });
  assert.ok(back.dimmed && back.why === 'inside' && back.level < calm.level * 0.2 && back.level > 0.02);
  const agent = rule({ look: 'agent', state: 'running' }), agentBack = rule({ look: 'agent', state: 'running', looking: true });
  assert.ok(agentBack.level < agent.level && agentBack.level > back.level, 'agents step back less');
  assert.equal(rule({ room: 0.1, looking: true }).why, 'rests', 'too faint to draw is not shown');
});

test('rules: numbers and words', () => {
  assert.deepEqual([most(false, false), most(true, false), most(false, true), most(true, true)], [20, 30, 10, 15]);
  assert.deepEqual([roomShare(300, 1000), roomShare(750, 1000), roomShare(2000, 1000)], [0, 1, 1]);
  assert.ok(roomShare(550, 1000) > 0.4 && roomShare(550, 1000) < 0.6);
  assert.deepEqual(linesFrom({ tie: false, bogus: false, data: 'no' }), { ...ALL_LINES, tie: false });
  assert.deepEqual(linesFrom(null), ALL_LINES);
  assert.deepEqual(LINE_TYPES.map((t) => t.id).sort(), Object.keys(ALL_LINES).sort());
  // the four looks can be told apart without colour: by width, dashes or the arrow
  const seen = new Set(Object.values(STYLE).map((s) => `${s.width}|${s.dash.join()}|${s.arrow}`));
  assert.equal(seen.size, 4);
  const all: Why[] = ['hover', 'chosen', 'working', 'waiting', 'happened', 'alone', 'inside', 'trace', 'passing', 'off', 'type', 'agents', 'apps', 'rests', 'crowded', 'away', 'together', 'dismissed', 'self', 'unknown', 'within'];
  // a reason is one line on the card of a line: "Shown because …."
  for (const w of all) assert.ok(because(w).length > 8 && (!isShown(w) || because(w).length <= 45), w);
});

// ── the layer says why ──
const explain = (id: string) => layer.explain(id);

test('why: every relation can say whether its line is drawn, and why', () => {
  const w = setup([
    rel('sent', 'core:atlas', 'agent:one', 'dispatched'), rel('uses', 'project:a', 'project:b', 'uses'), rel('own', 'agent:one', 'project:a', 'works_on'),
    rel('no', 'project:a', 'project:c', 'uses', { status: 'dismissed' }), rel('lost', 'project:a', 'project:nowhere', 'uses'),
  ]);
  run(w);
  assert.deepEqual(explain('sent'), { shown: true, why: 'working', text: because('working') });
  assert.deepEqual([explain('uses')!.shown, explain('uses')!.why], [false, 'rests']);
  assert.equal(explain('own')!.why, 'within');
  assert.equal(explain('no')!.why, 'dismissed');
  assert.equal(explain('lost')!.why, 'unknown');
  assert.equal(explain('never heard of'), null);
  w.s.selected = 'project:a';
  run(w, 30);
  assert.deepEqual([explain('uses')!.shown, explain('uses')!.why], [true, 'chosen']);
  w.s.layers.links = false;
  w.go();
  assert.equal(explain('uses')!.why, 'off');
  assert.equal(explain('sent')!.why, 'off');
  assert.equal(explain('own')!.why, 'within', 'what makes no line at all stays the first reason');
});

test('why: the legend switches a kind of line off, whatever else would show it', () => {
  const w = setup([rel('sent', 'core:atlas', 'agent:one', 'dispatched'), rel('uses', 'project:a', 'project:b', 'uses'), rel('mem', 'project:a', 'project:c', 'memory'), rel('maybe', 'project:b', 'project:c', 'depends', { origin: 'suggested', status: 'pending' })]);
  w.s.selected = 'project:a';
  w.s.lines = { ...ALL_LINES, data: false };
  run(w, 60);
  assert.deepEqual(lines().filter((l) => l.alpha > 0.5).map((l) => l.r.id), ['mem']);
  assert.equal(explain('uses')!.why, 'type');
  w.s.selected = 'project:c';
  w.s.lines = { ...ALL_LINES, open: false };
  run(w, 60);
  assert.deepEqual(lines().filter((l) => l.alpha > 0.5).map((l) => l.r.id), ['mem']);
  assert.equal(explain('maybe')!.why, 'type');
  w.s.lines = { ...ALL_LINES, agent: false };
  run(w, 60);
  assert.ok(!lines().some((l) => l.r.id === 'sent'));
  assert.deepEqual(lines().filter((l) => l.alpha > 0.5).map((l) => l.r.id).sort(), ['maybe', 'mem']);
});

test('why: a line the rules would show but that has nowhere to run says so', () => {
  // Atlas is not on the screen; both projects of the second one are drawn as one box
  const things = [...THINGS, thing('area:b/y', 'area', 'project:b'), thing('area:b/z', 'area', 'project:b')];
  const w = setup([rel('sent', 'core:atlas', 'agent:one', 'dispatched'), rel('in', 'area:b/y', 'area:b/z', 'uses')], things);
  w.anchors.delete('core:atlas');
  w.s.selected = 'area:b/y';
  run(w, 30);
  assert.deepEqual([explain('sent')!.shown, explain('sent')!.why], [false, 'away']);
  assert.deepEqual([explain('in')!.shown, explain('in')!.why], [false, 'together']);
});

test('why: more lines than can be read: the rest says it is crowded, and one pointed at still comes', () => {
  const things = [...THINGS, ...Array.from({ length: 30 }, (_, i) => thing(`agent:x${i}`, 'agent', i % 2 ? 'project:a' : 'project:b', 'running'))];
  const w = setup(Array.from({ length: 30 }, (_, i) => rel(`r${i}`, 'core:atlas', `agent:x${i}`, 'dispatched')), things);
  for (let i = 0; i < 30; i++) w.anchors.set(`agent:x${i}`, { x: 40 + i * 30, y: 300 + (i % 2) * 200, r: 10 });
  run(w, 30);
  const said = Array.from({ length: 30 }, (_, i) => explain(`r${i}`)!);
  assert.equal(said.filter((n) => n.shown).length, most(false, false));
  assert.ok(said.filter((n) => !n.shown).every((n) => n.why === 'crowded'));
  const hidden = said.findIndex((n) => !n.shown);
  w.s.hover = `agent:x${hidden}`;
  run(w, 30);
  assert.deepEqual([explain(`r${hidden}`)!.shown, explain(`r${hidden}`)!.why], [true, 'hover']);
});

test('an agent that works in another project: its line there is as awake as the agent', () => {
  const w = setup([rel('far', 'agent:one', 'project:b', 'works_on')]);
  run(w, 60);
  assert.equal(explain('far')!.why, 'working');
  assert.ok(lines()[0].alpha > 0.5);
});
