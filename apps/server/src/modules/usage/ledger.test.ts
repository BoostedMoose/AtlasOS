import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tempDir } from '../../testing/temp.ts';

const base = tempDir('usage-');
process.env.ATLAS_DATA = join(base, 'data');
// the kernel reads its data folder on import
const { Db } = await import('../../kernel/db.ts');
const { firstDay, Ledger, since } = await import('./ledger.ts');

const at = (d: number, h = 12) => new Date(2026, 11, d, h).getTime();

test('calls of a day add up per provider, model and purpose', () => {
  const l = new Ledger(new Db(join(base, 'a.db')));
  const u = { provider: 'claude', model: 'opus', purpose: 'agent' } as const;
  l.add({ ...u, read: 100, cached: 80, written: 10 }, at(23, 1));
  l.add({ ...u, read: 50, cached: 0, written: 5 }, at(23, 23));
  l.add({ ...u, purpose: 'chat', read: 7, cached: 99, written: 1 }, at(23));
  l.add({ ...u, read: 0, cached: 0, written: 0 }, at(23));
  l.add({ ...u, read: 1, cached: 0, written: 1 }, at(20));
  assert.deepEqual(l.list(1, at(23)), [
    { day: '2026-12-23', ...u, read: 150, cached: 80, written: 15 },
    { day: '2026-12-23', ...u, purpose: 'chat', read: 7, cached: 7, written: 1 },
  ]);
  assert.equal(l.list(4, at(23)).length, 3);
  assert.equal(l.list(3, at(23)).length, 2);
  assert.equal(l.begun(), '2026-12-20');
});

test('days go by the calendar', () => {
  assert.equal(firstDay(1, at(23, 0)), '2026-12-23');
  assert.equal(firstDay(7, new Date(2027, 0, 3, 23).getTime()), '2026-12-28');
});

test('of a running total only what is new counts', () => {
  const now = { read: 1000, cached: 800, written: 50 };
  assert.deepEqual(since(now), now);
  assert.deepEqual(since(now, { read: 600, cached: 500, written: 20 }), { read: 400, cached: 300, written: 30 });
  assert.deepEqual(since(now, now), { read: 0, cached: 0, written: 0 }, 'the same total again');
  assert.deepEqual(since(now, { read: 5000, cached: 0, written: 90 }), now, 'began anew');
  assert.deepEqual(since(now, { read: 500, written: 20 }), { read: 500, cached: 400, written: 30 }, 'cached part of an older run not known');
});
