import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatUptime } from './uptime.ts';

test('formats uptime as readable text', () => {
  assert.equal(formatUptime(0), '0 s');
  assert.equal(formatUptime(45_000), '45 s');
  assert.equal(formatUptime(5 * 60_000), '5 min');
  assert.equal(formatUptime((2 * 60 + 5) * 60_000), '2 h 5 min');
  assert.equal(formatUptime((3 * 24 + 4) * 3_600_000), '3 d 4 h');
});
