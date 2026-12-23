import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AtlasEvent, Thing } from '@atlas/protocol';
import { createAgents } from './agents.ts';
import { Crew } from './agents-model.ts';
import { angleOf, elder, leaves, placeAt, rimOf, ringsOf, settled, STAY, turnTo, WENT } from './agents-orbit.ts';
import type { Node, NodeKind, Stage, World } from './types.ts';
import { View } from './view.ts';

const act = (ts: number) => ({ verb: 'read' as const, text: '', add: 0, del: 0, ts });
/** a clock that only goes on when it is told to */
function clocked(fn: (pass: (ms: number) => void) => void) {
  const real = Date.now;
  let now = 1e12;
  Date.now = () => now;
  try { fn((ms) => { now += ms; }); } finally { Date.now = real; }
}
const near = (a: number, b: number, by = 1e-6) => assert.ok(Math.abs(a - b) < by, `${a} is not ${b}`);

test('a subagent stays at its file for a moment, shorter when it went on to something without a place', () => {
  const at = { mode: 'working' as const, file: '/p/x', fileAt: 1000, act: act(1000) }, went = { ...at, act: act(1500) };
  assert.equal(placeAt(at, STAY - 1), '/p/x');
  assert.equal(placeAt(at, STAY), null);
  assert.equal(placeAt(went, WENT - 1), '/p/x');
  assert.equal(placeAt(went, WENT), null);
  assert.equal(leaves(at, 1000), STAY - 1000);
  assert.equal(leaves(at, STAY), null);
  assert.equal(placeAt({ ...at, file: null }, 0), null);
  // one that waits, failed or is done does not walk away from where it was
  for (const mode of ['waiting', 'failed', 'done'] as const) { assert.equal(placeAt({ ...at, mode }, 1e9), '/p/x'); assert.equal(leaves({ ...at, mode }, 0), null); }
});

test('the age of news does not depend on whose clock goes ahead', () => {
  for (const ahead of [-40e3, 0, 40e3]) {
    const c = new Crew(), now = Date.now() + ahead;
    c.heard(now - 9000); c.heard(now);
    near(c.age(now - 5000), 5000, 200);
  }
});

test('rings: evenly spread, clear of the agent and of each other, a second ring when the first is full', () => {
  assert.deepEqual(ringsOf(0, 9, 14), []);
  assert.equal(rimOf([], 9), 0);
  for (const [r, R] of [[8.5, 12], [8.7, 14], [10, 16]]) {
    const first = ringsOf(1, r, R)[0], full = ringsOf(99, r, R);
    assert.equal(full.length, 2, 'no third one');
    assert.equal(ringsOf(full[0].n, r, R).length, 1);
    assert.deepEqual(ringsOf(full[0].n + 1, r, R).map((x) => x.n), [full[0].n, 1]);
    assert.equal(ringsOf(full[0].n + 1, r, R)[0].rad, first.rad, 'the first ring stays as it is');
    const all = full.flatMap((g) => Array.from({ length: g.n }, (_, i) => ({ x: Math.cos(angleOf(i, g.n)) * g.rad, y: Math.sin(angleOf(i, g.n)) * g.rad })));
    all.forEach((p, i) => {
      assert.ok(Math.hypot(p.x, p.y) > R + r + 4);
      assert.ok(Math.hypot(p.x, p.y) + r < rimOf(full, r));
      for (const q of all.slice(i + 1)) assert.ok(Math.hypot(p.x - q.x, p.y - q.y) > r * 2 + 4);
    });
  }
});

test('when somebody comes or goes, the others go the shortest way', () => {
  const at = (l: number[], n: number) => { const by = settled(l.map((ang, i) => ({ ang, i })), n); return l.map((ang, i) => turnTo(ang, angleOf(i, n, by))); };
  const three = [0, 1, 2].map((i) => angleOf(i, 3));
  for (const d of at([three[2]], 1)) near(d, 0);
  for (const d of at(three.slice(1), 2)) assert.ok(Math.abs(d) <= Math.PI / 6 + 1e-9);
  for (const d of at(three, 4)) assert.ok(Math.abs(d) <= Math.PI / 6 + 1e-9);
  near(turnTo(0.1, Math.PI * 2 - 0.1), -0.2);
});

// ── on a small map ──
const thing = (id: string, kind: string, parent: string | undefined, attrs: Thing['attrs'] = {}, x: Partial<Thing> = {}): Thing =>
  ({ id, kind, name: id, parent, state: 'running', summary: '', source: 't', updatedAt: Date.now(), attrs, ...x });
const sub = (n: number, attrs: Thing['attrs'] = {}, x: Partial<Thing> = {}) => thing(`subagent:${n}`, 'subagent', 'agent:a', { startedAt: n, ...attrs }, x);

function map(...subs: Thing[]) {
  (globalThis as { document?: unknown }).document ??= { createElement: () => ({ getContext: () => new Proxy({}, { get: () => () => ({ addColorStop() {} }), set: () => true }) }) };
  const layer = createAgents(), view = new View();
  view.set({ x: 500, y: 300, zoom: 1, tilt: 0 }, 1000, 600, 500, 300);
  const node = (key: string, kind: NodeKind, parent: Node | null, x: number, y: number, w: number, h: number): Node => {
    const rect = { x, y, w, h };
    return { key, id: key, thing: null, kind, name: key, path: key, parent, depth: parent ? parent.depth + 1 : 0, rect, live: { ...rect }, head: 0, kids: [], listed: true, more: 0, last: 0, frame: 1, pw: w, ph: h, open: 0, shown: 1, lift: 0, up: 0, back: 0, lit: 1 };
  };
  const root = node('world', 'world', null, 0, 0, 1000, 600), p = node('/p', 'project', root, 0, 0, 1000, 600);
  const here = node('/p/here', 'folder', p, 50, 200, 300, 250), there = node('/p/there', 'folder', p, 600, 200, 300, 250);
  const all = [there, here, p, root];
  const world = { root, machines: [], byKey: new Map(all.map((n) => [n.key, n])), byId: new Map([['project:p', p]]), things: new Map(), nodeOf: () => p, around: (x: string) => all.filter((n) => x === n.key || x.startsWith(`${n.key}/`)) } as unknown as World;
  const things = new Map<string, Thing>();
  const put = (...l: Thing[]) => { for (const t of l) things.set(t.id, t); layer.data(things, [], world); };
  const calls = { busy: 0, ambient: 0, later: Infinity };
  const fake: Record<string | symbol, unknown> = { measureText: (t: string) => ({ width: t.length * 6 }) };
  const ctx = new Proxy(fake, { get: (o, k) => (k in o ? o[k] : () => undefined), set: (o, k, v) => { o[k] = v; return true; } }) as unknown as CanvasRenderingContext2D;
  const s: Stage = {
    ctx, view, world, t: 0, dt: 0, frame: 1, phone: false, reduced: false, area: { l: 0, t: 0, r: 1000, b: 600 }, selected: null, hover: null,
    layers: { projects: true, agents: true, apps: true, memory: true, links: true, files: true }, at: () => null, box: () => null, anchor: (id) => layer.anchor(id), claim: () => true,
    busy: () => { calls.busy++; }, ambient: () => { calls.ambient++; }, later: (ms) => { calls.later = Math.min(calls.later, ms); },
  };
  put(thing('agent:a', 'agent', 'project:p', { file: '/p/here/x', startedAt: 1 }), ...subs);
  const go = (frames = 1, dt = 1 / 30) => {
    for (let i = 0; i < frames; i++) { s.dt = dt; s.t += dt; s.frame++; for (const n of all) n.frame = s.frame; calls.busy = calls.ambient = 0; calls.later = Infinity; layer.step(s); layer.draw(s); }
    return { ...calls };
  };
  /** where somebody is drawn; the anchor of one that circles is its agent, so it is looked for where it can be hit */
  const hits = (id: string) => {
    const at = layer.anchor(id), a = layer.anchor('agent:a')!;
    if (at && (at.x !== a.x || at.y !== a.y)) return at;
    let n = 0, x = 0, y = 0;
    for (let i = a.x - 90; i < a.x + 90; i += 2) for (let j = a.y - 90; j < a.y + 90; j += 2) if (layer.hit(i, j, false)?.id === id) { n++; x += i; y += j; }
    return n ? { x: x / n, y: y / n } : null;
  };
  /** offset of a subagent from its agent */
  const off = (n: number) => { const a = layer.anchor('agent:a')!, b = hits(`subagent:${n}`)!; return { x: b.x - a.x, y: b.y - a.y, d: Math.hypot(b.x - a.x, b.y - a.y), ang: Math.atan2(b.y - a.y, b.x - a.x) }; };
  const tool = (n: number, files: string[], ts = Date.now()): AtlasEvent => ({ id: ts, ts, type: 'agent.tool', thing: 'agent:a', text: 'x', data: { tool: files.length ? 'Read' : 'Bash', files, sub: `subagent:${n}` } });
  return { layer, s, put, things, go, off, tool, hits };
}
const STILL = { summary: 'Run tests' };

test('who has no place circles the agent, who is at a file stands there', () => {
  const m = map(sub(1, {}, STILL), sub(2, { file: '/p/there/y' }), sub(3, {}, STILL));
  m.go(60);
  assert.ok(m.hits('subagent:2')!.x > 600);
  const a = m.off(1), b = m.off(3);
  near(a.d, ringsOf(1, 8.68, 14)[0].rad, 2.5);
  near(b.d, a.d, 2.5);
  near(Math.abs(turnTo(a.ang, b.ang)), Math.PI, 0.12);
  // nobody has to ask what the camera is to keep in view
  assert.deepEqual(m.layer.helpers('agent:a').map((h) => h.at?.key ?? null), [null, '/p/there', null]);
});

test('the ring turns slowly, and asks for no more than calm frames', () => {
  const m = map(sub(1, {}, STILL), sub(2, {}, STILL));
  m.go(60);
  const a = m.off(1), calm = m.go(30), b = m.off(1);
  assert.equal(calm.busy, 0);
  assert.ok(calm.ambient > 0);
  near(turnTo(a.ang, b.ang), (Math.PI * 2) / 16, 0.12);
  // the anchor of a line does not swing along
  const at = m.layer.anchor('subagent:1');
  m.go(30);
  assert.deepEqual(m.layer.anchor('subagent:1'), at);
  assert.deepEqual([at!.x, at!.y], [m.layer.anchor('agent:a')!.x, m.layer.anchor('agent:a')!.y]);
});

test('the ring stands still while one of the family is pointed at', () => {
  const m = map(sub(1, {}, STILL), sub(2, {}, STILL));
  m.go(60);
  m.s.hover = 'subagent:2';
  m.go(5);
  const a = m.off(1);
  m.go(60);
  near(turnTo(a.ang, m.off(1).ang), 0, 0.05);
});

test('without motion they sit evenly on the ring and nothing asks for frames', () => {
  const m = map(sub(1, {}, STILL), sub(2, {}, STILL), sub(3, {}, STILL), sub(4, {}, STILL));
  m.s.reduced = true;
  m.go(2);
  const a = [1, 2, 3, 4].map((n) => m.off(n)), rest = m.go(40), b = [1, 2, 3, 4].map((n) => m.off(n));
  assert.equal(rest.busy + rest.ambient, 0);
  assert.equal(rest.later, Infinity);
  assert.deepEqual(a, b);
  a.forEach((p, i) => near(turnTo(p.ang, angleOf(i, 4)), 0, 0.12));
});

test('the order on the ring is that of their start, whatever they do and in whatever order they are told', () => {
  const m = map(sub(3, {}, STILL), sub(1, {}, { summary: 'Read' }), sub(2, {}, STILL));
  const turns = () => [1, 2, 3].map((n) => turnTo(m.off(n).ang, m.off((n % 3) + 1).ang));
  m.go(60);
  for (const d of turns()) near(d, (Math.PI * 2) / 3, 0.2);
  m.layer.event(m.tool(2, []));
  m.go(30);
  for (const d of turns()) near(d, (Math.PI * 2) / 3, 0.2);
  const one = { x: 0, thing: sub(1) }, two = sub(2), c = new Crew();
  c.data(new Map([thing('agent:a', 'agent', undefined), one.thing, two].map((t) => [t.id, t])), []);
  assert.ok(elder(c.mates.get('subagent:1')!, c.mates.get('subagent:2')!) < 0);
});

test('when one joins, nobody jumps', () => {
  const m = map(sub(1, {}, STILL), sub(2, {}, STILL), sub(3, {}, STILL));
  m.go(60);
  let was = [1, 2, 3].map((n) => m.off(n));
  m.put(sub(4, {}, STILL));
  for (let i = 0; i < 40; i++) {
    m.go();
    const now = [1, 2, 3].map((n) => m.off(n));
    now.forEach((p, k) => assert.ok(Math.hypot(p.x - was[k].x, p.y - was[k].y) < 6, `frame ${i}`));
    was = now;
  }
  m.go(60);
  for (let n = 1; n < 4; n++) near(turnTo(m.off(n).ang, m.off(n + 1).ang), Math.PI / 2, 0.15);
});

test('to a file and back: it flies there, stays for a moment, and flies back into the ring', () => clocked((pass) => {
  const m = map(sub(1, {}, STILL));
  m.go(60);
  m.layer.event(m.tool(1, ['/p/there/y']));
  assert.ok(m.go().busy > 0, 'on its way');
  m.go(60);
  assert.ok(m.hits('subagent:1')!.x > 600);
  near(m.go().later, STAY, 1);
  assert.equal(m.layer.home('subagent:1')?.key, '/p/there');
  pass(STAY - 1);
  m.go(20);
  assert.ok(m.hits('subagent:1')!.x > 600);
  pass(1);
  assert.ok(m.go().busy > 0);
  assert.equal(m.layer.home('subagent:1')?.key, '/p/here', 'the camera that follows it goes to its agent');
  m.go(8);
  const half = m.hits('subagent:1')!.x;
  assert.ok(half > 200 && half < 750, 'it does not jump');
  m.go(80);
  assert.ok(m.off(1).d < 40);
  // a command instead of a file: it leaves earlier
  m.layer.event(m.tool(1, ['/p/there/y']));
  m.go(60);
  pass(100);
  m.layer.event(m.tool(1, []));
  near(m.go().later, WENT - 100, 1);
  pass(WENT);
  m.go(90);
  assert.ok(m.off(1).d < 40);
}));

test('without motion it is at its file and back at once', () => clocked((pass) => {
  const m = map(sub(1, {}, STILL));
  m.s.reduced = true;
  m.go();
  m.layer.event(m.tool(1, ['/p/there/y']));
  near(m.go().later, STAY, 1);
  assert.ok(m.hits('subagent:1')!.x > 600);
  pass(STAY);
  m.go();
  assert.ok(m.off(1).d < 40);
}));

test('one that is done leaves the ring for its agent, one that failed stands beside it and does not circle', () => {
  const m = map(sub(1, {}, STILL), sub(2, {}, STILL), sub(3, {}, STILL));
  m.go(60);
  m.put(sub(1, {}, { state: 'ok', summary: 'done' }), sub(2, {}, { state: 'bad', summary: 'failed' }));
  m.go(15);
  assert.ok(m.off(1).d > 25, 'it shows that it is done');
  m.go(90);
  assert.equal(m.hits('subagent:1'), null);
  const a = m.off(2);
  m.go(60);
  near(m.off(2).x, a.x, 0.1); near(m.off(2).y, a.y, 0.1);
  near(m.off(3).d, ringsOf(1, 8.68, 14)[0].rad, 2.5);
  // nobody is at work any more: the map comes to rest
  m.put(sub(3, {}, { state: 'ok', summary: 'done' }), { ...m.things.get('agent:a')!, state: 'idle' });
  const rest = m.go(120);
  assert.equal(rest.busy + rest.ambient, 0);
});

test('more than two rings hold: the last place counts the rest', () => {
  const m = map(...Array.from({ length: 30 }, (_, i) => sub(i + 1, {}, STILL)));
  const places = ringsOf(30, 8.68, 14).reduce((n, r) => n + r.n, 0);
  m.go(60);
  const seen = Array.from({ length: 30 }, (_, i) => m.hits(`subagent:${i + 1}`)).filter(Boolean).length;
  assert.equal(seen, places - 1);
});

test('the card of the chosen agent folds to a button and opens again; a card under the pointer alone cannot be reached', () => {
  const m = map();
  m.go(60);
  const over = () => { m.go(1); m.layer.over!(m.s); };
  /** the box in which the card can be hit */
  const box = (touch = false) => {
    let l = Infinity, r = -Infinity, t = Infinity, b = -Infinity;
    for (let x = 0; x < 1000; x += 2) for (let y = 0; y < 600; y += 2) if (m.layer.cardAt(x, y, touch) === 'agent:a') { l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); b = Math.max(b, y); }
    return r < l ? null : { w: r - l, h: b - t, x: (l + r) / 2, y: (t + b) / 2 };
  };
  over();
  assert.equal(box(), null, 'nobody is chosen');
  m.s.hover = 'agent:a'; over();
  assert.equal(box(), null);
  m.s.hover = null; m.s.selected = 'agent:a'; over();
  const open = box()!;
  assert.ok(open.w > 250);
  m.layer.setCard(false); over();
  const small = box()!, finger = box(true)!;
  assert.ok(small.w < open.w / 2 && small.h < 30);
  assert.ok(finger.h >= 42, 'a finger finds the button');
  const a = m.layer.anchor('agent:a')!;
  assert.equal(m.layer.cardAt(a.x, a.y, true), null, 'the agent itself stays free');
  m.layer.setCard(true); over();
  assert.equal(box()!.w, open.w);
  m.s.layers.agents = false; over();
  assert.equal(box(), null);
});
