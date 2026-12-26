import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closeApp, minimizeApp, showApp, takeNext, useAppFrame } from './appframe.ts';

const now = () => useAppFrame.getState();
test('an app is put away and comes back; closing lets go of it', () => {
  closeApp();
  showApp('app:a', true);
  assert.deepEqual(now(), { app: 'app:a', shown: true, start: true, next: null });
  minimizeApp();
  assert.deepEqual(now(), { app: 'app:a', shown: false, start: false, next: null });
  showApp('app:a');
  assert.deepEqual(now(), { app: 'app:a', shown: true, start: false, next: null });
  closeApp();
  assert.equal(now().app, null);
});

test('a second app asks before it takes the place of the first', () => {
  closeApp();
  showApp('app:a');
  minimizeApp();
  showApp('app:b', true);
  assert.deepEqual(now(), { app: 'app:a', shown: true, start: true, next: 'app:b' });
  takeNext(false);
  assert.deepEqual(now(), { app: 'app:a', shown: true, start: false, next: null }, 'the first is not started for the second');
  showApp('app:b', true);
  takeNext(true);
  assert.deepEqual(now(), { app: 'app:b', shown: true, start: true, next: null });
});

test('only the owner starts an app by opening it', () => {
  closeApp();
  showApp('app:a');
  assert.equal(now().start, false);
});
