import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keep, read, write } from './memory.ts';

const grid = { c: 2, r: 2, s: ['src', ['a.ts', 'b.ts'], '', []] }, tiers = { day: 20445, big: ['a'], order: ['a', 'b'] };

test('what is written comes back', () => {
  const m = new Map<string, unknown>([['w:x', grid], ['tiers:y', tiers]]);
  assert.deepEqual(read(write(m)), m);
});

test('broken, old and foreign data are left out', () => {
  for (const t of [null, '', '{', 'null', '7', '[]', '{"v":0,"m":[]}', '{"v":1,"m":{}}', write(new Map([['w:x', grid]])).slice(0, -4)]) assert.equal(read(t).size, 0, String(t));
  const mixed = { v: 1, m: [['w:ok', grid], ['w:no', { c: 0, r: 1, s: [] }], ['w:no2', { c: 1, r: 1, s: [1] }], ['w:no3', { c: 1, r: 1, s: ['a', 'b'] }], ['tiers:no', grid], [3, grid], 'x', ['w:no4', null]] };
  assert.deepEqual([...read(JSON.stringify(mixed)).keys()], ['w:ok']);
});

test('it stays within its size, and the latest stays', () => {
  const m = new Map<string, unknown>(Array.from({ length: 500 }, (_, i) => [`w:${i}`, grid]));
  const t = write(m, 2000), back = read(t);
  assert.ok(t.length <= 2000 && back.size > 5 && back.has('w:499') && !back.has('w:0'));
});

test('written only when something changed, and a full store is no error', () => {
  let n = 0;
  const data = new Map<string, string>(), store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { n++; data.set(k, v); } };
  const a = keep(store);
  a.memory.set('w:x', grid);
  a.flush(); a.flush();
  assert.equal(n, 1);
  const b = keep(store);
  assert.deepEqual(b.memory.get('w:x'), grid);
  b.flush();
  assert.equal(n, 1);
  const full = keep({ getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('full'); } });
  full.memory.set('w:x', grid);
  full.touch(); full.flush();
});
