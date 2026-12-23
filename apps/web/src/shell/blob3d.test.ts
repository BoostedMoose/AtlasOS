import test from 'node:test';
import assert from 'node:assert/strict';
import { blobRadius, blobPoint, SIZE } from './blob3d.ts';
import type { BlobState } from './blob3d.ts';

const baseState: BlobState = { t: 0, work: 0, hover: 0, press: 0, mx: 0, my: 0 };

test('the blob radius stays within reasonable bounds', () => {
  for (let angle = 0; angle < Math.PI * 2; angle += 0.1) {
    for (let t = 0; t < 10; t += 0.5) {
      const state = { ...baseState, t };
      const r = blobRadius(angle, state);
      assert.ok(r > 0.5, `radius ${r} at angle ${angle} and t ${t} is too small`);
      assert.ok(r < 2, `radius ${r} at angle ${angle} and t ${t} is too large`);
    }
  }
});

test('the blob radius changes with time', () => {
  const r1 = blobRadius(0, { ...baseState, t: 0 });
  const r2 = blobRadius(0, { ...baseState, t: 1 });
  const r3 = blobRadius(0, { ...baseState, t: 2 });
  const different = r1 !== r2 || r2 !== r3;
  assert.ok(different, 'radius should change over time');
});

test('the blob radius responds to work state', () => {
  const atRest = blobRadius(0, { ...baseState, work: 0, t: 0.5 });
  const working = blobRadius(0, { ...baseState, work: 1, t: 0.5 });
  assert.notEqual(atRest, working, 'radius should differ between rest and work');
});

test('the blob radius responds to mouse position', () => {
  const centered = blobRadius(0, { ...baseState, mx: 0, my: 0 });
  const mouseRight = blobRadius(0, { ...baseState, mx: 100, my: 0 });
  assert.notEqual(centered, mouseRight, 'radius should respond to mouse position');
});

test('blobPoint returns a 3D point', () => {
  const state = { ...baseState, t: 1 };
  const p = blobPoint(0, 10, state);
  assert.ok(typeof p.x === 'number' && !isNaN(p.x), 'x should be a number');
  assert.ok(typeof p.y === 'number' && !isNaN(p.y), 'y should be a number');
  assert.ok(typeof p.z === 'number' && !isNaN(p.z), 'z should be a number');
});

test('the blob has a default size', () => {
  assert.ok(SIZE > 0 && SIZE < 100, 'SIZE should be a reasonable value');
});
