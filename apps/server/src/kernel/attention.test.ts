import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Db } from './db.ts';
import { Store } from './store.ts';

function setup(db = new Db(':memory:')) {
  const store = new Store(db);
  const events: string[] = [];
  store.on('attention.', (e) => events.push(e.type.replace('attention.', '')));
  return { store, db, events, open: () => [...store.attention.values()] };
}

test('the same key updates the open item: same id and age, announced once', () => {
  const { store, events, open } = setup();
  const a = store.notice('Place gone', 'first', 'place:x', { key: 'place:x' });
  const created = a.createdAt;
  const b = store.notice('Place is missing', 'second', 'place:x', { key: 'place:x' });
  assert.equal(b.id, a.id);
  assert.equal(b.createdAt, created);
  assert.equal(open().length, 1);
  assert.equal(open()[0].detail, 'second');
  assert.deepEqual(events, ['added']);
});

test('an item that becomes more urgent is announced again', () => {
  const { store, events } = setup();
  store.notice('Slow', 'x', undefined, { key: 'k', level: 3 });
  store.notice('Down', 'x', undefined, { key: 'k', level: 1 });
  store.notice('Slow', 'x', undefined, { key: 'k', level: 3 });
  assert.deepEqual(events, ['added', 'added']);
});

test('notices without a key do not pile up, also after a restart; different things stay apart', () => {
  const { store, db, open } = setup();
  store.notice('Index stopped', 'one', 'place:a');
  store.notice('Index stopped', 'two', 'place:a');
  store.notice('Index stopped', 'one', 'place:b');
  assert.equal(open().length, 2);
  const again = setup(db);
  again.store.notice('Index stopped', 'three', 'place:a', { key: 'index:a' });
  assert.equal(again.open().length, 2, 'an item stored without a key is taken over by the keyed one');
  again.store.clear('index:a');
  assert.deepEqual(again.open().map((a) => a.thing), ['place:b']);
});

test('asking again hands the answer to the newest asker', async () => {
  const { store } = setup();
  const ask = () => store.ask({ id: 'decision:s', kind: 'decision', title: 'Which?', options: [{ id: 'A', label: 'A' }, { id: 'B', label: 'B' }] });
  ask();
  const { answer } = ask();
  store.resolveAttention('decision:s', 'B');
  assert.equal(await answer, 'B');
});

test('"Later" puts an item off and brings it back; "Open" leaves it open', async () => {
  const { store, events, open } = setup();
  const { item } = store.ask({
    kind: 'review', title: 'Review', options: [{ id: 'reviewed', label: 'Reviewed' }, { id: 'later', label: 'Later', snoozeMs: 20 }, { id: 'open', label: 'Open', keep: true }],
  });
  store.resolveAttention(item.id, 'open');
  assert.equal(open().length, 1);
  store.resolveAttention(item.id, 'later');
  assert.ok(open()[0].snoozedUntil! > Date.now());
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(open()[0].snoozedUntil, undefined);
  store.resolveAttention(item.id, 'reviewed');
  assert.equal(open().length, 0);
  assert.deepEqual(events, ['added', 'opened', 'snoozed', 'added', 'resolved']);
});

test('items stored before the new fields still load, rank and close', () => {
  const db = new Db(':memory:');
  setup(db);
  const old = { id: 'att-old', kind: 'review', title: 'Review: x', options: [{ id: 'reviewed', label: 'Reviewed' }, { id: 'later', label: 'Later' }], state: 'open', createdAt: 1 };
  db.run('INSERT INTO attention (id, state, created, json) VALUES (?, ?, ?, ?)', old.id, old.state, old.createdAt, JSON.stringify(old));
  const { store, open } = setup(db);
  store.resolveAttention('att-old', 'later');
  assert.ok(open()[0].snoozedUntil);
  assert.ok(store.resolveAttention('att-old', 'reviewed'));
  assert.equal(open().length, 0);
});
