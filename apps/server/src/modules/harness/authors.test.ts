import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Db } from '../../kernel/db.ts';
import { Store } from '../../kernel/store.ts';
import { TaskAuthors } from './authors.ts';
import { tempDir } from '../../testing/temp.ts';

test('the first start of a session names its task\'s author; unknown opens nothing', () => {
  const db = new Db(join(tempDir('atlas-authors-'), 'a.db'));
  const store = new Store(db);
  const authors = new TaskAuthors(db);
  assert.equal(authors.of('s1'), 'unknown');
  assert.equal(authors.ownerText('s1', 'read Steuern'), '');

  store.emit('agent.started', { thing: 'agent:s1', data: { session: 's1', by: 'owner' } });
  store.emit('agent.started', { thing: 'agent:s1', data: { session: 's1', by: 'core' } });
  assert.equal(authors.of('s1'), 'owner', 'asked again after unknown, and the first start counts');
  assert.equal(authors.ownerText('s1', 'read Steuern'), 'read Steuern');

  store.emit('agent.started', { thing: 'agent:s2', data: { session: 's2', by: 'core' } });
  store.emit('agent.started', { thing: 'agent:s2', data: { session: 's2', by: 'owner' } });
  assert.equal(new TaskAuthors(db).of('s2'), 'core', 'a restart reads the same answer');
  assert.equal(authors.ownerText('s2', 'read Steuern'), '');

  store.emit('agent.started', { thing: 'agent:s3', data: { session: 's3', by: 'someone' } });
  assert.equal(authors.of('s3'), 'unknown');
});
