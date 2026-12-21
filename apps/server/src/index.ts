// AtlasOS server. Start with: node apps/server/src/index.ts  (or start.cmd / start.sh in the AtlasOS folder)
import { join } from 'node:path';
import { ConfigStore, ROOT } from './kernel/config.ts';
import { Db } from './kernel/db.ts';
import { Store } from './kernel/store.ts';
import { Actions } from './kernel/actions.ts';
import { Http } from './kernel/http.ts';
import { ModuleHost } from './kernel/module.ts';
import type { Json } from '@atlas/protocol';

const config = new ConfigStore();
const db = new Db();
const store = new Store(db);
const actions = new Actions(store);
const http = new Http(config, store, actions);
const modules = new ModuleHost({ config, db, store, actions, http });
http.access = () => modules.use('access');

// Settings are plain actions, so the Settings panel and a hand-edited file are the same thing.
actions.register('kernel', {
  name: 'config.get',
  description: 'Read the settings: the effective values, what the file says, and problems found in it.',
  audience: 'owner',
  handler: () => ({ value: config.value, file: config.file, problems: config.problems } as unknown as Json),
});
actions.register('kernel', {
  name: 'config.set',
  description: 'Change one section of the settings (server, places, machines, apps, providers, core, knowledge, editor, limits) and save it.',
  audience: 'owner',
  params: {
    type: 'object',
    properties: { section: { type: 'string', description: 'top-level section name' }, value: { type: 'object', description: 'new content of the section' } },
    required: ['section', 'value'],
  },
  handler: ({ section, value }) => {
    config.set(String(section), value);
    return { problems: config.problems };
  },
});
actions.register('kernel', {
  name: 'modules.list',
  description: 'List the loaded modules and whether each started.',
  handler: () => modules.loaded as unknown as Json,
});

config.onChange((_c, changed) => store.emit('config.changed', { text: changed.join(', '), data: { changed } }));

await modules.loadAll([join(import.meta.dirname, 'modules'), join(ROOT, 'modules')]);
for (const p of config.problems) store.notice('Settings', p);
await http.listen();
store.emit('server.started', { text: `AtlasOS ${http.version}` });

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await modules.stopAll();
  await http.close().catch(() => {});
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
process.on('unhandledRejection', (e) => console.error('[unhandled]', e));
