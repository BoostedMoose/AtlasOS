import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Body, countFor, lattice } from './blob.ts';

const run = (b: Body, seconds: number, each?: () => void) => { for (let i = 0; i < seconds * 60; i++) { b.step(1 / 60); each?.(); } };
const copy = (b: Body) => b.voxels.map((v) => ({ ...v }));
/** how far the skin reaches to the right, and to the left */
const right = (b: Body) => Math.max(...b.voxels.map((v) => v.x)), left = (b: Body) => -Math.min(...b.voxels.map((v) => v.x));

test('the voxels lie evenly on the ball, with room between them', () => {
  const n = 200, p = lattice(n), even = Math.sqrt((4 * Math.PI) / n);
  for (let i = 0; i < n; i++) {
    const at = (k: number) => [p[k * 3], p[k * 3 + 1], p[k * 3 + 2]] as const, [x, y, z] = at(i);
    assert.ok(Math.abs(Math.hypot(x, y, z) - 1) < 1e-5);
    let next = Infinity;
    for (let k = 0; k < n; k++) if (k !== i) { const [a, b, c] = at(k); next = Math.min(next, Math.hypot(a - x, b - y, c - z)); }
    assert.ok(next > even * 0.7 && next < even * 1.3, `${i}: ${next}`);
  }
});

test('it is a body with a near and a far side, and turns', () => {
  const b = new Body(200), far = b.voxels.filter((v) => v.z < 0).length;
  assert.ok(far > 80 && far < 120);
  const was = copy(b);
  run(b, 4);
  assert.ok(b.voxels.filter((v, i) => v.z < 0 !== was[i].z < 0).length > 30);
});

test('it never stands still and never jumps', () => {
  for (const work of [false, true]) {
    const b = new Body(120);
    b.working(work);
    let was = copy(b);
    run(b, 20, () => {
      const way = b.voxels.map((v, i) => Math.hypot(v.x - was[i].x, v.y - was[i].y));
      assert.ok(Math.max(...way) > 0.001 && Math.max(...way) < 0.06, `${Math.max(...way)}`);
      was = copy(b);
    });
  }
});

test('whatever is done to it, it stays inside its space', () => {
  const b = new Body(160);
  b.working(true);
  let n = 0;
  run(b, 40, () => {
    if (n % 45 === 0) b.look({ x: Math.sin(n) * 3, y: Math.cos(n * 1.7) * 3 });
    if (n % 60 === 0) b.press(Math.sin(n * 2.3), Math.cos(n));
    if (n++ % 60 === 12) b.release();
    for (const v of b.voxels) {
      assert.ok(Math.hypot(v.x, v.y) + v.size / 2 <= 1.02, `${Math.hypot(v.x, v.y)}`);
      assert.ok(v.light >= 0 && v.light <= 1);
    }
  });
});

test('it leans towards the pointer, and back when that is gone', () => {
  const calm = new Body(200), b = new Body(200);
  b.look({ x: 1.2, y: 0 });
  run(calm, 2); run(b, 2);
  assert.ok(right(b) > right(calm) + 0.05 && left(b) < left(calm));
  b.look(null);
  run(calm, 6); run(b, 6);
  assert.ok(Math.abs(right(b) - right(calm)) < 0.08);
});

test('it gives way where it is pressed, and swings back past its shape', () => {
  const calm = new Body(200), b = new Body(200);
  b.press(0.66, 0);
  run(calm, 0.4); run(b, 0.4);
  assert.ok(right(b) < right(calm) - 0.05);
  b.release();
  let most = -Infinity;
  for (let i = 0; i < 60; i++) { calm.step(1 / 60); b.step(1 / 60); most = Math.max(most, right(b) - right(calm)); }
  assert.ok(most > 0.01);
});

test('a small one on a coarse screen gets fewer voxels', () => {
  assert.ok(countFor(26, 1) < countFor(26, 3) && countFor(26, 3) < countFor(56, 3));
});
