import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localIso, parseWhen, relative, schedule } from './time.ts';

// Monday 2026-12-21 21:30 local time
const NOW = new Date(2026, 11, 21, 21, 30, 0, 0).getTime();
const at = (s: string) => {
  const r = parseWhen(s, NOW);
  assert.ok(r.ok, `could not read ${s}`);
  return r.ok ? r.at : 0;
};

test('ISO without offset is local time', () => {
  assert.equal(at('2026-12-22T09:00'), new Date(2026, 11, 22, 9, 0).getTime());
  assert.equal(at('2026-12-22 09:00:30'), new Date(2026, 11, 22, 9, 0, 30).getTime());
  assert.equal(localIso(at('2026-12-22T09:00')), '2026-12-22T09:00');
});

test('ISO with offset or Z is that instant', () => {
  assert.equal(at('2026-12-22T08:00Z'), Date.UTC(2026, 11, 22, 8, 0));
  assert.equal(at('2026-12-22T09:00+01:00'), Date.UTC(2026, 11, 22, 8, 0));
  assert.equal(at('2026-12-22T09:00+0100'), Date.UTC(2026, 11, 22, 8, 0));
});

test('date alone is 09:00 local, time alone is the next time it comes round', () => {
  assert.equal(at('2026-12-24'), new Date(2026, 11, 24, 9, 0).getTime());
  assert.equal(at('22:15'), new Date(2026, 11, 21, 22, 15).getTime());
  assert.equal(at('08:00'), new Date(2026, 11, 22, 8, 0).getTime());
});

test('relative offsets in English and German', () => {
  assert.equal(at('in 20 minutes'), NOW + 20 * 60_000);
  assert.equal(at('in 2 Stunden'), NOW + 2 * 3_600_000);
  assert.equal(at('+90m'), NOW + 90 * 60_000);
  assert.equal(at('in 1,5 h'), NOW + 90 * 60_000);
});

test('nonsense is refused with a hint', () => {
  const r = parseWhen('tomorrowish', NOW);
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.error, /ISO/);
  assert.equal(parseWhen('in 3 parsecs', NOW).ok, false);
});

test('schedule: due ones now, wait until the next, capped', () => {
  const list = [{ id: 'a', due: NOW - 1000 }, { id: 'b', due: NOW + 5000 }, { id: 'c', due: NOW + 3_600_000 }];
  assert.deepEqual(schedule(list, NOW), { due: ['a'], waitMs: 5000 });
  assert.deepEqual(schedule([{ id: 'c', due: NOW + 3_600_000 }], NOW), { due: [], waitMs: 60_000 });
  assert.deepEqual(schedule([], NOW).due, []);
  assert.equal(schedule([{ id: 'x', due: NOW + 10 }], NOW).waitMs, 250);
});

test('relative text', () => {
  assert.equal(relative(NOW + 125 * 60_000, NOW), 'in 2 h 5 min');
  assert.equal(relative(NOW - 5 * 60_000, NOW), '5 min ago');
});
