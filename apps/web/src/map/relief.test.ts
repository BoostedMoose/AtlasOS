import { test } from 'node:test';
import assert from 'node:assert/strict';
import { beginAt, docked, drawnFor, ground } from './agents-place.ts';
import { fills, reach, Relief, rise, thickness } from './relief.ts';
import type { Node, Rect } from './types.ts';
import { View } from './view.ts';

const node = (kind: Node['kind'], rect: Rect, kids: Node[] = [], x: Partial<Node> = {}): Node => {
  const n: Node = { key: 'k', id: null, thing: null, kind, name: 'a', path: null, parent: null, depth: 0, rect, live: rect, head: 0, kids, listed: true, more: 0, last: 0, frame: 0, pw: 0, ph: 0, open: 0, shown: 1, lift: 0, up: 0, back: 0, lit: 1, ...x };
  for (const k of kids) k.parent = n;
  return n;
};
const box = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const near = (a: number, b: number, by = 1e-6) => assert.ok(Math.abs(a - b) <= by, `${a} is not ${b}`);
const AREA = { l: 0, t: 0, r: 1000, b: 800 };

test('a point of a surface at any height lies under the point of the screen it is drawn at', () => {
  const v = new View();
  v.set({ x: 40, y: -20, zoom: 2.5, tilt: 0.5 }, 1000, 800, 500, 400);
  for (const up of [0, 12, -30]) for (const [x, y] of [[40, -20], [100, 60], [-60, -90]]) {
    const q = v.at(x, y, up), p = v.ground(q.x, q.y, up);
    near(p.x, x); near(p.y, y);
  }
});

test('a slab begins on the screen where its foot does, so it never covers the name above it', () => {
  const v = new View();
  v.set({ x: 0, y: 0, zoom: 1, tilt: 0.5 }, 1000, 800, 500, 400);
  for (const y of [-250, -60, 0, 200]) {
    const r = box(-50, y, 100, 80), b = v.behind(r, 4, 30);
    assert.ok(b >= 0);
    if (b > 0) near(v.at(0, y + b, 30).y, v.at(0, y, 4).y, 1e-3);
  }
  v.set({ x: 0, y: 0, zoom: 1, tilt: 0 }, 1000, 800, 500, 400);
  assert.equal(v.behind(box(0, 0, 10, 10), 0, 5), 0, 'from straight above there is nothing to cover');
});

test('what is gone into rises, what lies beside it stays, and out again it is as before', () => {
  const file = node('file', box(10, 10, 40, 40)), folder = node('folder', box(0, 0, 100, 80), [file]), other = node('folder', box(110, 0, 100, 80));
  const root = node('world', box(0, 0, 300, 200), [folder, other]), relief = new Relief();
  relief.set(root, 150, 100, 1, AREA, 0);
  assert.deepEqual([folder.lift, other.lift, file.lift, relief.page], [0, 0, 0, 0]);
  const flat = relief.plane;
  relief.set(root, 50, 40, 9, AREA, 0);
  assert.equal(folder.lift, 1);
  assert.equal(other.lift, 0);
  near(relief.topOf(folder), rise(folder) + thickness(folder, 0) - relief.plane);
  assert.ok(relief.topOf(other) < relief.topOf(folder));
  relief.set(root, 30, 30, 20, AREA, 0);
  assert.equal(file.lift, 1);
  assert.equal(relief.page, 1);
  near(relief.topOf(file), 0);
  relief.set(root, 150, 100, 1, AREA, 0);
  assert.equal(folder.lift + file.lift, 0);
  assert.equal(relief.plane, flat);
});

test('the height grows with the zoom without a jump', () => {
  let last = 0;
  for (let z = 1; z < 12; z *= 1.02) { const f = fills(box(0, 0, 100, 80), z, AREA); assert.ok(f >= last && f - last < 0.12); last = f; }
  assert.equal(last, 1);
});

test('an agent stands at a place of its tile: it leaves the view with it', () => {
  const at = (dy: number) => ground({ x0: 10, x1: 110, y0: 100 + dy, x2: 110, x3: 10, y1: 200 + dy }, { l: 0, t: 0, r: 390, b: 700 }, true);
  for (const dy of [0, -150, -400, 900]) assert.deepEqual(at(dy), { l: 10, t: 100 + dy, r: 110, b: 200 + dy });
  // only on a page that is larger than the view do they stay in sight
  const page = { x0: -50, x1: 500, y0: -900, x2: 500, x3: -50, y1: 1500 };
  assert.deepEqual(ground(page, { l: 0, t: 0, r: 390, b: 700 }, true), { l: 0, t: 0, r: 390, b: 700 });
  assert.deepEqual(ground(page, { l: 0, t: 0, r: 390, b: 700 }, false), { l: -50, t: -900, r: 500, b: 1500 });
});

test('a closed box stands for what lies in it, and never one from somewhere else', () => {
  const inner = node('folder', box(0, 0, 10, 10)), outer = node('project', box(0, 0, 50, 50), [inner], { frame: 7 });
  node('world', box(0, 0, 100, 100), [outer], { frame: 7 });
  assert.equal(drawnFor(inner, 7), outer);
  inner.frame = 7;
  assert.equal(drawnFor(inner, 7), inner);
});

test('agents of a tile that is too small for them begin at that tile, not somewhere on the box around it', () => {
  const b = beginAt({ l: 200, t: 300, r: 220, b: 315 }, { l: 0, t: 0, r: 390, b: 600 }, 2, 30);
  assert.equal(b.l, 200);
  assert.ok(b.b >= 315 && b.b <= 600);
});

test('the middle of the view gets to every box that rises, also to one at the rim of the map', () => {
  const inner = node('folder', box(10, 10, 40, 30)), top = node('project', box(0, 20, 300, 100), [inner]), low = node('project', box(0, 130, 300, 100)), small = node('project', box(400, 0, 20, 20));
  const root = node('world', box(0, 0, 420, 900), [node('pin', box(0, 0, 420, 900), [top, low, small])]), relief = new Relief();
  const m = reach(root, 3, AREA);
  assert.deepEqual(m, { x0: 150, x1: 150, y0: 70, y1: 180 }, 'only those that rise at this zoom count');
  relief.set(root, m.x0, m.y0, 3, AREA, 0);
  assert.equal(top.lift, 1);
  assert.equal(low.lift, 0);
  assert.equal(reach(root, 18, AREA).y0, 25, 'further in the boxes inside count too');
  assert.ok(reach(root, 0.5, AREA).y0 > 900, 'nothing rises: nothing is widened');
});

test('Atlas waits at the edge, on the side where its place is; in sight it is at its place', () => {
  const a = { l: 0, t: 100, r: 400, b: 700 };
  assert.deepEqual(docked(a, { x: 120, y: 300 }, 20), { x: 120, y: 300 });
  assert.deepEqual(docked(a, { x: 200, y: -5000 }, 20), { x: 200, y: 120 });
  assert.deepEqual(docked(a, { x: 5200, y: 400 }, 20), { x: 380, y: 400 });
  const p = docked(a, { x: 1200, y: -600 }, 20);
  near(p.x, 380); near(p.y, 220);
});
