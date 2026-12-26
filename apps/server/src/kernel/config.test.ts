import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { checkAgents, checkMap,checkNotifications, detect, pinsOf, written } from './config.ts';
import type { PlaceConfig } from './config.ts';

const defaults = detect().notifications;

test('notification settings: nothing set gives the defaults, valid values are kept', () => {
  assert.deepEqual(checkNotifications(undefined, defaults), { value: defaults, issues: [] });
  assert.deepEqual(defaults, { quietHours: { enabled: true, from: '23:00', to: '07:00' }, agentFinished: { enabled: true, minMinutes: 5 } });
  const { value, issues } = checkNotifications({ quietHours: { from: '22:30' }, agentFinished: { minMinutes: 20 } }, defaults);
  assert.deepEqual(issues, []);
  assert.deepEqual(value.quietHours, { enabled: true, from: '22:30', to: '07:00' });
  assert.equal(value.agentFinished.minMinutes, 20);
});

test('unusable notification settings fall back one by one and are named', () => {
  const { value, issues } = checkNotifications({ quietHours: { from: '25:00', to: '06:00' }, agentFinished: { enabled: 'yes', minMinutes: -1 } }, defaults);
  assert.deepEqual(value.quietHours, { enabled: true, from: '23:00', to: '06:00' });
  assert.deepEqual(value.agentFinished, defaults.agentFinished);
  assert.equal(issues.length, 1);
  assert.match(issues[0].text, /quietHours\.from.*agentFinished\.enabled.*agentFinished\.minMinutes/);
  assert.deepEqual(checkNotifications('off', defaults).value, defaults);
});

test('agent settings: limits far above normal work, 0 for none, a broken entry falls back and is named', () => {
  const own = detect().agents;
  assert.deepEqual(own, { limits: { steps: 1000, minutes: 240, costUsd: 0, tokens: 0 }, continueAfterReset: false, withHooks: [], filesLanguage: '' });
  assert.deepEqual(checkAgents(undefined, own), { value: own, issues: [] });
  const { value, issues } = checkAgents({ limits: { steps: 0, minutes: -5, costUsd: '9' }, continueAfterReset: true, withHooks: ['project:a', 3], filesLanguage: 'English' }, own);
  assert.deepEqual(value, { limits: { ...own.limits, steps: 0 }, continueAfterReset: true, withHooks: ['project:a'], filesLanguage: 'English' });
  assert.equal(issues.length, 1);
  assert.match(issues[0].text, /limits\.minutes.*limits\.costUsd/);
});

test('pins: unset means every place with projects, an empty list means none, broken entries are named', () => {
  const places = [
    { id: 'dev', name: 'Dev', path: resolve('dev'), kind: 'projects', zone: 'work' },
    { id: 'docs', name: 'Docs', path: resolve('docs'), kind: 'files', zone: 'read' },
  ] as PlaceConfig[];
  assert.deepEqual(checkMap(undefined), { value: {}, issues: [] });
  assert.deepEqual(pinsOf({ places, map: checkMap(undefined).value }), [{ path: resolve('dev'), name: 'Dev' }]);
  assert.deepEqual(pinsOf({ places, map: checkMap({ pins: [] }).value }), []);
  const { value, issues } = checkMap({ pins: [{ path: 'relative' }, 5, { path: resolve('x'), name: ' X ' }] });
  assert.deepEqual(value, { pins: [{ path: resolve('x'), name: 'X' }] });
  assert.equal(issues.length, 1);
  assert.match(issues[0].text, /relative.*5/);
  assert.equal(checkMap({ pins: 'all' }).issues.length, 1);
});

test('the settings file keeps its indentation and line ends', () => {
  assert.equal(written({ a: { b: 1 } }, ''), '{\n  "a": {\n    "b": 1\n  }\n}\n');
  assert.equal(written({ a: { b: 1 } }, '{\r\n\t"x": 1\r\n}\r\n'), '{\r\n\t"a": {\r\n\t\t"b": 1\r\n\t}\r\n}\r\n');
});
