// AtlasOS server. Start with: node apps/server/src/index.ts  (or start.cmd / start.sh in the AtlasOS folder)
import { join } from 'node:path';
import { CONFIG_FILE, ConfigStore, ROOT, detect } from './kernel/config.ts';
import { Db } from './kernel/db.ts';
import { Store } from './kernel/store.ts';
import { ActionError, Actions } from './kernel/actions.ts';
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
actions.grants = () => config.value.core.allow ?? {};

// Settings are plain actions, so the Settings panel and a hand-edited file are the same thing.
actions.register('kernel', {
  name: 'config.get',
  description: 'Read the settings: the effective values, what the file says, what was detected on this machine, and problems found in it.',
  audience: 'owner',
  handler: () => ({ value: config.value, file: config.file, problems: config.problems, detected: detect(), path: CONFIG_FILE } as unknown as Json),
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

actions.register('kernel', {
  name: 'map.focus',
  description: 'Move the map to a project, app, agent, machine or place and select it, on every open screen. Use this for "show me X on the map".',
  params: { type: 'object', properties: { target: { type: 'string', description: 'name or id of the thing, e.g. vinet-arm, ComfyUI, devserver' } }, required: ['target'] },
  handler: ({ target }) => {
    const want = String(target).trim().toLowerCase();
    const things = [...store.things.values()];
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
    const hit =
      things.find((t) => t.id.toLowerCase() === want) ??
      things.find((t) => t.id.toLowerCase().split(':').slice(1).join(':') === want) ??
      things.find((t) => norm(t.name) === norm(want)) ??
      things.find((t) => t.kind !== 'area' && norm(t.name).includes(norm(want)));
    if (!hit) throw new ActionError(`Nothing on the map is called "${String(target)}".`);
    store.ui({ c: 'focus', thing: hit.id });
    return { focused: hit.id, name: hit.name, kind: hit.kind };
  },
});

config.onChange((_c, changed) => store.emit('config.changed', { text: changed.join(', '), data: { changed } }));

await modules.loadAll([join(import.meta.dirname, 'modules'), join(ROOT, 'modules')]);
// a request Core made to the owner before a restart has nobody waiting for its answer any more
for (const a of [...store.attention.values()]) if (a.data?.coreRequest) store.withdrawAttention(a.id);
for (const p of config.problems) store.notice('Settings', p);
await http.listen();
store.emit('server.started', { text: `AtlasOS ${http.version}` });

/** Exit code that start.cmd and start.sh answer with a new start. */
const RESTART = 75;
let stopping = false;
async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  await modules.stopAll();
  await http.close().catch(() => {});
  process.exit(code);
}
actions.register('kernel', {
  name: 'server.restart',
  description: 'Restart the AtlasOS server (owner only), e.g. after a new module was accepted. Works when AtlasOS was started with start.cmd or start.sh; started by hand it only stops.',
  audience: 'owner',
  handler: () => {
    store.emit('server.restarting', { text: 'AtlasOS restarts' });
    setTimeout(() => void stop(RESTART), 300);
    return { restarting: true };
  },
});
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
process.on('unhandledRejection', (e) => console.error('[unhandled]', e));
