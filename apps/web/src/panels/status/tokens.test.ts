import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TokenUse } from '@atlas/protocol';
import { sums } from './tokens.ts';

const row = (provider: string, purpose: TokenUse['purpose'], read: number, cached: number, written: number, model = 'm'): TokenUse => ({ day: '2026-12-23', provider, purpose, model, read, cached, written });

test('what came from the cache is told apart and does not count into the share', () => {
  const s = sums([row('claude', 'agent', 1000, 900, 50), row('claude', 'chat', 100, 0, 50, 'n'), row('local', 'atlas', 90, 0, 10)], 'provider');
  assert.deepEqual(s.map((x) => [x.key, x.fresh, x.cached, x.pct, x.models]), [['claude', 300, 900, 75, ['m', 'n']], ['local', 100, 0, 25, ['m']]]);
});

test('the same by purpose; nothing used is no share', () => {
  assert.deepEqual(sums([row('claude', 'agent', 10, 0, 0), row('codex', 'agent', 10, 0, 0), row('local', 'atlas', 20, 0, 10)], 'purpose').map((x) => [x.key, x.fresh]), [['atlas', 30], ['agent', 20]]);
  assert.equal(sums([row('local', 'atlas', 5, 5, 0)], 'provider')[0].pct, 0);
  assert.deepEqual(sums([], 'provider'), []);
});
