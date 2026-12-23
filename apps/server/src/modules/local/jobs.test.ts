import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { ModelJob } from '@atlas/protocol';
import { Db } from '../../kernel/db.ts';
import { Jobs, KEEP_JOBS } from './jobs.ts';
import { tempDir } from '../../testing/temp.ts';

const res = (content: string) => ({ content, toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 } });
const info = { purpose: 'Test', provider: 'local' as const, model: 'm', prompt: 'p' };

test('a background call is recorded from start to end, a failed one with its reason', async () => {
  const seen: ModelJob[] = [];
  const jobs = new Jobs(new Db(join(tempDir('atlas-jobs-'), 'a.db')), { job: (j) => { seen.push(j); } });
  await jobs.record(info, async () => res('done'));
  await assert.rejects(jobs.record({ ...info, purpose: 'Bad' }, async () => { throw new Error('no GPU'); }), /no GPU/);
  assert.deepEqual(seen.map((j) => j.state), ['running', 'ok', 'running', 'failed']);
  assert.deepEqual(jobs.list().map((j) => [j.purpose, j.state, j.output]), [['Bad', 'failed', 'no GPU'], ['Test', 'ok', 'done']]);
  for (let n = 0; n < KEEP_JOBS + 5; n++) await jobs.record(info, async () => res(String(n)));
  assert.equal(jobs.list(1000).length, KEEP_JOBS);
});

test('a call that was running when the server died is not running after a restart', () => {
  const file = join(tempDir('atlas-jobs-'), 'a.db');
  void new Jobs(new Db(file), { job: () => {} }).record(info, () => new Promise(() => {}));
  assert.equal(new Jobs(new Db(file), { job: () => {} }).list()[0]!.state, 'failed');
});
