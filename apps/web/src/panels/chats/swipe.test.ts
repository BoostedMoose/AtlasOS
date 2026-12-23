import { test } from 'node:test';
import assert from 'node:assert/strict';
import { intent, offset, threshold } from './swipe.ts';

test('only a finger that goes clearly to the left swipes', () => {
  assert.equal(intent(-6, 2), null);
  assert.equal(intent(-14, 4), 'swipe');
  assert.equal(intent(-12, 11), 'other', 'scrolling at a slant');
  assert.equal(intent(2, 30), 'other');
  assert.equal(intent(20, 0), 'other');
});

test('the threshold goes with the width, within what a thumb reaches', () => {
  assert.equal(threshold(375), 150);
  assert.equal(threshold(180), 90);
  assert.equal(threshold(900), 180);
});

test('the row stays between its place and its end', () => {
  assert.deepEqual([offset(30, 300), offset(-40, 300), offset(-900, 300)], [0, -40, -300]);
});
