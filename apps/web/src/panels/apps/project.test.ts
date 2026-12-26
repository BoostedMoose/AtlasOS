import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Relation, Thing } from '@atlas/protocol';
import { projectOf } from './project.ts';

const thing = (id: string, parent?: string): Thing => ({ id, kind: id.split(':')[0], name: id, parent, attrs: {}, source: 't', updatedAt: 0 });
const things = Object.fromEntries([thing('machine:pc'), thing('project:shop', 'machine:pc'), thing('area:shop/web', 'project:shop'), thing('app:in', 'project:shop'), thing('app:deep', 'area:shop/web'), thing('app:loose', 'machine:pc')].map((t) => [t.id, t]));
const rel = (from: string, kind: string, status?: Relation['status']) => ({ r: { id: 'r', from, to: 'app:loose', kind, origin: 'found', status, source: 't' } as Relation });

test('an app belongs to the project it lies in, however deep', () => {
  assert.equal(projectOf(things['app:in'], things, {})?.id, 'project:shop');
  assert.equal(projectOf(things['app:deep'], things, {})?.id, 'project:shop');
  assert.equal(projectOf(things['app:loose'], things, {}), undefined);
});

test('an app at a machine belongs to the project that serves it, not to one that only uses it', () => {
  assert.equal(projectOf(things['app:loose'], things, rel('area:shop/web', 'serves'))?.id, 'project:shop');
  assert.equal(projectOf(things['app:loose'], things, rel('project:shop', 'uses', 'active')), undefined);
  assert.equal(projectOf(things['app:loose'], things, rel('project:shop', 'serves', 'pending')), undefined);
  assert.equal(projectOf(things['app:loose'], things, rel('project:shop', 'serves', 'dismissed')), undefined);
  assert.equal(projectOf(things['app:loose'], things, rel('project:gone', 'serves')), undefined);
});
