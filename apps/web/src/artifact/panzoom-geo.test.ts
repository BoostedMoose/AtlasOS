import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitted, kept, moved, type Point, type View } from './panzoom-geo.ts';

const pic = { w: 2000, h: 1000 }, box = { w: 400, h: 800 }, whole = fitted(pic, box, 0, false);
const near = (a: number, b: number, what?: string) => assert.ok(Math.abs(a - b) < 1e-6, `${what ?? ''} ${a} is not ${b}`);
/** the point of the picture under a point of the frame */
const under = (v: View, p: Point) => ({ x: (p.x - v.x) / v.s, y: (p.y - v.y) / v.s });

test('the whole picture stands in the middle, and a small one is not blown up', () => {
  assert.deepEqual(whole, { s: 0.2, x: 0, y: 300 });
  assert.equal(fitted({ w: 100, h: 100 }, box, 24, false).s, 1);
  assert.ok(fitted({ w: 100, h: 100 }, box, 24, true).s > 3);
});

test('zooming keeps the point between the fingers, and moving both takes the picture along', () => {
  const at = { x: 220, y: 400 }, big = moved(whole, 10, at, at, whole, pic, box);
  near(big.s, 2);
  near(under(big, at).x, under(whole, at).x);
  near(under(big, at).y, under(whole, at).y);
  const to = { x: 190, y: 430 }, on = moved(big, 1.1, at, to, whole, pic, box);
  near(under(on, to).x, under(big, at).x);
  near(under(on, to).y, under(big, at).y);
});

test('wherever it is pushed the frame stays covered, and every corner can be reached', () => {
  const o = { x: 0, y: 0 }, big = moved(whole, 10, { x: 200, y: 400 }, { x: 200, y: 400 }, whole, pic, box);
  for (const [dx, dy] of [[1e5, 1e5], [-1e5, -1e5], [1e5, -1e5], [-1e5, 1e5]]) {
    const v = moved(big, 1, o, { x: dx, y: dy }, whole, pic, box);
    near(dx > 0 ? v.x : v.x + pic.w * v.s, dx > 0 ? 0 : box.w);
    near(dy > 0 ? v.y : v.y + pic.h * v.s, dy > 0 ? 0 : box.h);
  }
});

test('a side that is smaller than the frame stays in the middle; out is never further than the whole', () => {
  const at = { x: 390, y: 310 }, v = moved(whole, 2, at, at, whole, pic, box);
  near(v.y, (box.h - pic.h * v.s) / 2);
  assert.deepEqual(moved(v, 0.001, at, at, whole, pic, box), whole);
  assert.deepEqual(kept({ s: 0.2, x: -900, y: 50 }, pic, box), whole);
});
