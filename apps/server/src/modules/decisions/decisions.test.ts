import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { ModuleContext } from '../../kernel/module.ts';
import { Db } from '../../kernel/db.ts';
import { Store } from '../../kernel/store.ts';
import decisions from './index.ts';
import { tempDir } from '../../testing/temp.ts';

const settle = () => new Promise((r) => setTimeout(r, 20));

test('an open decision keeps its item across restarts and is announced once', async () => {
  const db = new Db(join(tempDir('decisions-'), 't.db'));
  const sheet = { id: 's1', template: 'decision', title: 'Storage', content: { question: 'Which store?', recommend: 'A', options: [{ title: 'SQLite' }, { title: 'Files' }] } as Record<string, unknown>, decision: undefined as unknown };
  let readable = true;
  const decided: unknown[] = [];
  const start = async () => {
    const store = new Store(db);
    let announced = 0;
    store.on('attention.added', () => { announced++; });
    let published = 0;
    store.on('sheet.published', () => { published++; });
    const call = async (name: string, p: unknown) => {
      if (name === 'sheet.decide') { decided.push(p); return null; }
      if (!readable) throw new Error('offline');
      return name === 'sheet.list' ? [sheet] : sheet;
    };
    const ctx = { store, call } as unknown as ModuleContext;
    await decisions.setup(ctx);
    await decisions.ready?.(ctx);
    await settle();
    return { store, announced: () => announced, published: () => published, items: () => [...store.attention.values()] };
  };

  const first = await start();
  assert.equal(first.announced(), 1);
  const [item] = first.items();
  assert.deepEqual(item.options.map((o) => o.label), ['A: SQLite', 'B: Files']);

  const second = await start();
  assert.equal(second.announced(), 0, 'not asked again');
  assert.equal(second.published(), 0, 'nothing was published');
  assert.equal(second.items()[0].createdAt, item.createdAt);

  sheet.content.question = 'Which database?';
  second.store.emit('sheet.published', { data: { sheet: 's1', template: 'decision' } });
  await settle();
  assert.equal(second.items()[0].title, 'Which database?', 'a changed sheet changes its item');

  readable = false;
  const third = await start();
  assert.equal(third.items().length, 1, 'a sheet that cannot be read keeps its item');
  readable = true;
  third.store.emit('sheet.published', { data: { sheet: 's1', template: 'decision' } });
  await settle();
  third.store.resolveAttention('decision:s1', 'B');
  await settle();
  assert.deepEqual(decided, [{ id: 's1', option: 'B' }]);

  sheet.decision = { option: 'B' };
  assert.equal((await start()).items().length, 0);
});
