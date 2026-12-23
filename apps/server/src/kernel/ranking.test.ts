import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareAttention, effectOf, isShown, levelOf, needsYou, pushOf, rankAttention, SNOOZE_MS } from '@atlas/protocol';
import type { AttentionItem } from '@atlas/protocol';

let n = 0;
const item = (over: Partial<AttentionItem>): AttentionItem => ({ id: `a${++n}`, kind: 'notice', title: 't', options: [], state: 'open', createdAt: 0, ...over });

test('items without a level are ranked by kind; a stated level wins', () => {
  assert.equal(levelOf(item({ kind: 'permission' })), 1);
  assert.equal(levelOf(item({ kind: 'reminder' })), 1);
  assert.equal(levelOf(item({ kind: 'decision' })), 2);
  assert.equal(levelOf(item({ kind: 'notice' })), 2);
  assert.equal(levelOf(item({ kind: 'suggestion' })), 3);
  assert.equal(levelOf(item({ kind: 'proposal' })), 2);
  assert.equal(levelOf(item({ kind: 'proposal', data: { batch: true } })), 3);
  assert.equal(levelOf(item({ kind: 'notice', level: 1 })), 1);
});

test('order: level, what runs out first, then the longest wait for blocked work and the newest for the rest', () => {
  const s = item({ kind: 'suggestion', createdAt: 99 });
  const oldDecision = item({ kind: 'decision', createdAt: 10 });
  const newDecision = item({ kind: 'decision', createdAt: 20 });
  const first = item({ kind: 'permission', createdAt: 30 });
  const second = item({ kind: 'permission', createdAt: 40 });
  const expiring = item({ kind: 'permission', createdAt: 50, expiresAt: 60 });
  assert.deepEqual(rankAttention([s, oldDecision, second, newDecision, expiring, first], 55).map((a) => a.id),
    [expiring, first, second, newDecision, oldDecision, s].map((a) => a.id));
  assert.equal(compareAttention(first, first), 0);
});

test('put-off, closed and level 3 items do not count', () => {
  assert.ok(needsYou(item({ kind: 'decision' }), 5));
  assert.ok(!needsYou(item({ kind: 'suggestion' }), 5));
  assert.ok(!needsYou(item({ kind: 'decision', state: 'resolved' }), 5));
  const later = item({ kind: 'decision', snoozedUntil: 10 });
  assert.ok(!isShown(later, 9));
  assert.ok(isShown(later, 10));
});

test('push follows the level; quiet items are never pushed', () => {
  assert.equal(pushOf(item({ kind: 'question' })), 'now');
  assert.equal(pushOf(item({ kind: 'review' })), 'batched');
  assert.equal(pushOf(item({ kind: 'suggestion' })), 'never');
  assert.equal(pushOf(item({ kind: 'question', data: { quiet: true } })), 'never');
});

test('buttons: stored items from before keep "Later" and "Open" meaning what they say', () => {
  const opts = (...ids: string[]) => ids.map((id) => ({ id, label: id }));
  assert.deepEqual(effectOf(item({ kind: 'review', options: opts('reviewed', 'later') }), 'later'), { snoozeMs: SNOOZE_MS });
  assert.equal(effectOf(item({ kind: 'review', options: opts('reviewed', 'later') }), 'reviewed'), 'close');
  assert.equal(effectOf(item({ kind: 'proposal', options: opts('open', 'later') }), 'open'), 'keep');
  assert.equal(effectOf(item({ kind: 'proposal', data: { batch: true }, options: opts('open', 'later') }), 'open'), 'close');
  // a decision sheet may name an option anything
  assert.equal(effectOf(item({ kind: 'decision', options: opts('later', 'open') }), 'later'), 'close');
  assert.equal(effectOf(item({ kind: 'notice', options: [{ id: 'x', label: 'x', keep: true }] }), 'x'), 'keep');
  assert.equal(effectOf(item({ kind: 'review', options: opts('later') }), 'withdrawn'), 'close');
});
