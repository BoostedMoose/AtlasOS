import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitCam, pace, path, rubber } from './flight.ts';
import type { Rect } from './types.ts';
import { MAX_TILT, View } from './view.ts';

const near = (a: number, b: number, e: number, what = '') => assert.ok(Math.abs(a - b) <= e, `${what} ${a} is not ${b}`);
const cam = (x: number, y: number, zoom: number) => ({ x, y, zoom, tilt: 0 });

test('a flight begins and ends where it should, and never strays from the line between', () => {
  for (const [a, b] of [[cam(0, 0, 1), cam(300, 200, 40)], [cam(300, 200, 40), cam(0, 0, 1)], [cam(0, 0, 20), cam(900, 0, 20)], [cam(5, 5, 1), cam(5, 5, 9)], [cam(0, 0, 1), cam(0.4, 0, 1)], [cam(0, 0, 2), cam(1e-7, 0, 9000)]]) {
    const p = path(a, b, 800), s = p.at(0), e = p.at(1);
    near(s.x, a.x, 1e-3 / a.zoom, 'start x'); near(s.y, a.y, 1e-3 / a.zoom); near(Math.log(s.zoom / a.zoom), 0, 1e-6, 'start zoom');
    near(e.x, b.x, 1e-3 / b.zoom, 'end x'); near(e.y, b.y, 1e-3 / b.zoom); near(Math.log(e.zoom / b.zoom), 0, 1e-6, 'end zoom');
    let last = -1;
    for (let t = 0; t <= 1; t += 0.05) {
      const c = p.at(t), k = Math.hypot(c.x - a.x, c.y - a.y);
      assert.ok(k >= last - 1e-9, 'goes back'); last = k;
      assert.ok(Number.isFinite(c.zoom) && c.zoom > 0);
    }
  }
});

test('the path does not mind that the camera it began at moves on', () => {
  const c = cam(0, 0, 1), p = path(c, cam(100, 0, 5), 800), x = p.at(0.5).x;
  c.x = 5000;
  assert.equal(p.at(0.5).x, x);
});

test('a long way at the same height leads up and over', () => {
  const p = path(cam(0, 0, 20), cam(900, 0, 20), 800);
  assert.ok(p.at(0.5).zoom < 8);
});

test('the goal of a flight stays in view all the way in', () => {
  const a = cam(500, 300, 1.2), b = cam(120, 90, 60), p = path(a, b, 800);
  for (let t = 0; t <= 1; t += 0.05) { const c = p.at(t); assert.ok(Math.hypot(b.x - c.x, b.y - c.y) * c.zoom < 800, `off by ${Math.hypot(b.x - c.x, b.y - c.y) * c.zoom} at ${t}`); }
});

test('time runs from 0 to 1, from rest or on the way', () => {
  for (const m of [true, false]) { assert.equal(pace(0, m), 0); assert.equal(pace(1, m), 1); assert.ok(pace(0.5, m) > 0.4); }
});

test('a framed box fills the area, tilted or not, and a column begins at its top', () => {
  const area = { l: 300, t: 60, r: 1500, b: 860 }, v = new View();
  const corners = (r: Rect, c: ReturnType<typeof fitCam>, a = area) => {
    v.set(c, 1600, 900, (a.l + a.r) / 2, (a.t + a.b) / 2);
    const p = [v.at(r.x, r.y), v.at(r.x + r.w, r.y), v.at(r.x, r.y + r.h), v.at(r.x + r.w, r.y + r.h)];
    return { l: Math.min(...p.map((q) => q.x)), r: Math.max(...p.map((q) => q.x)), t: p[0].y, b: p[2].y };
  };
  for (const tilt of [0, MAX_TILT * 0.4, MAX_TILT]) for (const r of [{ x: 10, y: 20, w: 900, h: 300 }, { x: -4, y: 7, w: 0.3, h: 0.5 }]) {
    const e = corners(r, fitCam(r, area, { w: 1600, h: 900, pad: 20, tiltOf: () => tilt }));
    assert.ok(e.l > 318 && e.r < 1482 && e.t > 78 && e.b < 842, JSON.stringify(e));
    assert.ok(Math.abs(e.r - e.l - 1160) < 3 || Math.abs(e.b - e.t - 760) < 3, 'fills one way');
  }
  const phone = { l: 0, t: 60, r: 390, b: 700 }, r = { x: 0, y: 0, w: 100, h: 900 };
  const e = corners(r, fitCam(r, phone, { w: 390, h: 844, pad: 8, tiltOf: () => 0.15, column: true }), phone);
  near(e.t, 68, 2, 'top');
});

test('a rubber band gives way less and less', () => {
  assert.equal(rubber(5, 0, 10, 3), 5);
  assert.ok(rubber(12, 0, 10, 3) < 12 && rubber(1e6, 0, 10, 3) <= 13 && rubber(-1e6, 0, 10, 3) >= -3);
});
