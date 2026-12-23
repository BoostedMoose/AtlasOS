import assert from 'node:assert/strict';
import { test } from 'node:test';
import { land, rubber, scrollAt, Speed } from './sheetmath.ts';
import type { Stops } from './sheetmath.ts';

const stops: Stops = [['closed', 0], ['peek', 120], ['half', 380], ['full', 700]];

test('the sheet follows the finger up to its last stop and then gives way', () => {
  assert.equal(rubber(300, 700), 300);
  assert.equal(rubber(700, 700), 700);
  assert.ok(rubber(760, 700) > 700 && rubber(760, 700) < 760);
  assert.ok(rubber(5000, 700) < 791);
  assert.equal(rubber(-20, 700), 0);
});

test('let go slowly it takes the nearest stop', () => {
  assert.equal(land(130, 0, stops), 'peek');
  assert.equal(land(300, 100, stops), 'half');
  assert.equal(land(40, -80, stops), 'closed');
});

test('a flick leaves for the next stop, a hard throw may pass it', () => {
  assert.equal(land(135, 600, stops), 'half');
  assert.equal(land(370, -600, stops), 'peek');
  assert.equal(land(135, 3200, stops), 'full');
  assert.equal(land(690, -4000, stops), 'closed');
  assert.equal(land(720, 900, stops), 'full');
});

test('a finger that rested throws nothing', () => {
  const s = new Speed();
  for (let i = 0; i <= 10; i++) s.add(500 - i * 10, i * 10);
  assert.ok(Math.abs(s.get(100) - 1000) < 1);
  assert.equal(s.get(200), 0);
});

test('a conversation stays at its end, a list keeps its place until it runs out', () => {
  assert.equal(scrollAt({ top: 0, content: 1000, client: 600, cut: 0, glued: true }), 400);
  assert.equal(scrollAt({ top: 0, content: 1000, client: 600, cut: 200, glued: true }), 600);
  assert.equal(scrollAt({ top: 100, content: 1000, client: 600, cut: 200, glued: false }), 100);
  assert.equal(scrollAt({ top: 600, content: 1000, client: 600, cut: 0, glued: false }), 400);
  assert.equal(scrollAt({ top: 0, content: 300, client: 600, cut: 100, glued: true }), 0);
});
