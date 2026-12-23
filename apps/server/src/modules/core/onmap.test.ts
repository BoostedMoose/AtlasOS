// Atlas on the map: whether it answers, what it is doing and on which model.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { ServerMessage, Thing } from '@atlas/protocol';
import { Actions } from '../../kernel/actions.ts';
import { Db } from '../../kernel/db.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import type { ChatResult, LocalModel, Services } from '../../kernel/services.ts';
import { Store } from '../../kernel/store.ts';
import { tempDir } from '../../testing/temp.ts';
import coreModule from './index.ts';

test('Atlas is a thing of this computer: idle, then at work until its answer is there', async () => {
  const db = new Db(join(tempDir('atlas-onmap-'), 'a.db')), store = new Store(db), actions = new Actions(store);
  const seen: Thing[] = [], stops: (() => void)[] = [];
  store.setBroadcast((m: ServerMessage) => { if (m.t === 'things') seen.push(...m.upsert ?? []); });
  const answers: Partial<ChatResult>[] = [{ toolCalls: [{ id: 't', name: 'todo_list', arguments: {}, raw: '{}' }] }, { content: 'Nothing open.' }];
  const chat = async (req: { purpose?: string }): Promise<ChatResult> => ({ content: '', toolCalls: [], usage: { promptTokens: 1, completionTokens: 1 }, ...(req.purpose === 'warm-up' ? {} : answers.shift()) });
  const services: Partial<Services> = { localModel: { available: () => true, info: () => ({ baseUrl: '', model: 'qwen', models: ['qwen'], contextTokens: 32768, up: true }), chat, utility: async () => null } as unknown as LocalModel };
  let change: (c: unknown, s: string[]) => void = () => {};
  const value = { machine: { id: 'My PC', name: 'My PC' }, core: { provider: 'local', fallback: 'none', language: 'en', fallbackModel: 'haiku', think: false }, providers: { local: { contextTokens: 32768 }, claude: { enabled: true } } };
  actions.register('todos', { name: 'todo.list', description: 'x', handler: () => [] });
  await coreModule.setup({
    id: 'core', db, store, actions, log: { info() {}, warn() {}, error() {} }, config: { value, file: {}, set() {}, onChange: (f: typeof change) => { change = f; } },
    action: (d: never) => actions.register('core', d), use: (n: keyof Services) => services[n], onStop: (f: () => void) => stops.push(f), provide() {},
  } as unknown as ModuleContext);
  after(() => stops.forEach((f) => f()));
  const atlas = () => store.things.get('core:atlas')!;
  assert.deepEqual([atlas().kind, atlas().parent, atlas().state, atlas().attrs], ['core', 'machine:my-pc', 'idle', { provider: 'local', model: 'qwen' }]);

  await actions.call('core.say', { text: 'What is open?' }, { kind: 'owner' });
  assert.equal(atlas().state, 'running');
  for (let i = 0; i < 400 && atlas().state !== 'idle'; i++) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(seen.filter((t) => t.id === 'core:atlas').map((t) => t.summary), ['idle', 'answering', 'todo.list', 'answering', 'idle']);

  value.core.provider = 'claude';
  change(value, ['core']);
  assert.deepEqual(atlas().attrs, { provider: 'claude', model: 'haiku' });
});
