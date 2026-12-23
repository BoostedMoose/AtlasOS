import assert from 'node:assert/strict';
import { test } from 'node:test';
import { carried, enterAt, leaveAt, paced } from './pinch.ts';

test('a level is entered on the way to it, never after less than a fifth or more than two fifths of the zoom', () => {
  assert.equal(enterAt(1000, 490, 1000), 700); // half way to it, as the eye sees it
  assert.equal(enterAt(1000, 10, 1000), 600);
  assert.equal(enterAt(1000, 990, 1000), 800);
});

test('turning round does not flicker between two levels', () => {
  const estate = 1800, project = 400;
  const inAt = enterAt(estate, project, estate);
  // just entered: a small way back stays in the project
  assert.ok(inAt * 1.2 < leaveAt(project, inAt));
  assert.ok(inAt * 1.3 > leaveAt(project, inAt));
  // just left: a small way in stays outside, although the camera is closer than the usual limit
  const outAt = leaveAt(project, project);
  assert.ok(outAt < enterAt(estate, project, estate));
  assert.ok(outAt / 1.2 > enterAt(estate, project, outAt));
  assert.ok(outAt / 1.3 < enterAt(estate, project, outAt));
});

test('a quick short pinch is carried on, a slow one is not, and never without end', () => {
  assert.equal(carried(1000, 0), 1000);
  assert.ok(carried(1000, -3) < 700);
  assert.ok(carried(1000, -100) > 600);
  assert.ok(carried(1000, 100) < 1650);
});

test('fingers that rested before they let go have no speed left', () => {
  assert.ok(paced(0, 0.05, 0.016) > 1);
  assert.equal(paced(5, 0.001, 0.2), 0);
});
