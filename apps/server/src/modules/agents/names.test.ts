import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Session } from '@atlas/protocol';
import { agentName } from './names.ts';

type Run = Pick<Session, 'title' | 'state' | 'updatedAt'>;

test('every run gets a name no other has, until all are taken', () => {
  const runs: Run[] = [{ title: 'fix the parser', state: 'running', updatedAt: 1 }];
  assert.equal(agentName(runs), 'Agent Smith');
  for (let i = 0; i < 48; i++) runs.push({ title: agentName(runs), state: 'finished', updatedAt: 100 + i });
  assert.equal(new Set(runs.map((r) => r.title)).size, 49);
  assert.ok(runs.slice(1).every((r) => /^Agent [A-Z][a-z]+$/.test(r.title)));
  assert.equal(agentName(runs), 'Agent Smith', 'then that of the run that ended longest ago');
});

test('a name is never given twice at the same time', () => {
  const runs: Run[] = [];
  for (let i = 0; i < 120; i++) runs.push({ title: agentName(runs), state: i % 3 ? 'running' : 'waiting', updatedAt: i });
  assert.equal(new Set(runs.map((r) => r.title)).size, 120);
  assert.equal(runs[48].title, 'Agent Smith 2');
  runs[5].state = 'finished';
  assert.equal(agentName(runs), 'Agent Thompson', 'one that is free again comes before a number');
});
