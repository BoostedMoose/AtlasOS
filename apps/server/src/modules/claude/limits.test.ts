import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { LimitGauge } from '@atlas/protocol';
import { Limits } from './limits.ts';
import { tempDir } from '../../testing/temp.ts';

// as sent by Claude Code 2.1.312 in a real session
const event = {
  status: 'allowed_warning', resetsAt: 1798315200, rateLimitType: 'seven_day', utilization: 0.79, overageStatus: 'rejected',
  unifiedWindows: {
    five_hour: { utilization: 0.41, resetsAt: 1797895800, status: 'allowed' },
    seven_day: { utilization: 0.79, resetsAt: 1798315200, status: 'allowed_warning', surpassedThreshold: 0.75 },
    seven_day_overage_included: { utilization: 0.78, resetsAt: 1798315200, status: 'allowed_warning' },
  },
};

test('rate-limit events and usage answers become 5h and week gauges, cached on disk', () => {
  const dir = tempDir('atlas-limits-');
  try {
    let published: LimitGauge[] = [];
    const limits = new Limits(join(dir, 'limits.json'), (g) => { published = g; });
    assert.equal(limits.fromRateLimit(event, 1000), true);
    assert.deepEqual(published, [
      { provider: 'claude', window: '5h', usedPct: 41, seenAt: 1000, resetsAt: 1797895800000 },
      { provider: 'claude', window: 'week', usedPct: 79, seenAt: 1000, resetsAt: 1798315200000 },
    ]);

    limits.fromUsage({ five_hour: { utilization: 42, utilization_precise: 42.5, resets_at: '2026-12-21T23:30:00Z' }, seven_day: null }, 2000);
    assert.equal(published[0].usedPct, 42.5);
    assert.equal(published[0].resetsAt, Date.parse('2026-12-21T23:30:00Z'));
    assert.equal(published[1].usedPct, 79, 'a window the answer leaves out keeps its value');

    assert.equal(limits.fromRateLimit({ status: 'allowed', rateLimitType: 'overage' }, 3000), false, 'unknown windows are ignored');
    assert.equal(limits.fromRateLimit({ status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1797895800 }, 4000), true);
    assert.equal(published[0].usedPct, 100, 'rejected without a number means the limit is reached');

    let again: LimitGauge[] = [];
    new Limits(join(dir, 'limits.json'), (g) => { again = g; });
    assert.deepEqual(again, published, 'the last values come back after a restart, with their seenAt');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
