import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GRID, pixels, REST, STILL, WORK } from './pixelmark.ts';
import type { Pixel } from './pixelmark.ts';

const spots = (l: Pixel[]) => new Set(l.map((p) => `${p.x},${p.y}`));
const whole = spots(STILL);
const moments = (round: number) => Array.from({ length: 200 }, (_, i) => (i / 200) * round);

test('every pixel stays on the grid and has a strength between 0 and 1', () => {
  for (const work of [0, 0.5, 1]) for (const t of moments(REST)) for (const p of pixels(t, work)) {
    assert.ok(Number.isInteger(p.x) && Number.isInteger(p.y) && p.x >= 0 && p.y >= 0 && p.x < GRID && p.y < GRID, `${t} ${p.x},${p.y}`);
    assert.ok(p.a >= 0 && p.a <= 1, `${t} ${p.a}`);
  }
});

test('at rest the mark is whole for half of the round, then the ring opens and closes again', () => {
  for (const t of moments(REST / 2)) assert.deepEqual(spots(pixels(t)), whole);
  assert.ok([...spots(pixels(REST * 0.68))].some((s) => !whole.has(s)));
  assert.deepEqual(spots(pixels(REST * 0.999)), whole);
});

test('at rest and at work alike the core is always there, and nothing flashes from one frame to the next', () => {
  const core = STILL.filter((p) => p.core);
  for (const [work, frame, round] of [[0, 0.08, REST], [1, 0.05, WORK]] as const) {
    const light = (t: number) => pixels(t, work).reduce((n, p) => n + p.a, 0);
    for (const t of moments(round)) {
      const now = pixels(t, work);
      for (const c of core) assert.ok(now.some((p) => p.core && p.a === 1 && p.x === c.x && p.y === c.y));
      assert.ok(Math.abs(light(t + frame) - light(t)) < light(t) * 0.15, `${work} ${t}`);
    }
  }
});
