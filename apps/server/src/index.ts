// AtlasOS server. Start with: node apps/server/src/index.ts  (or start.cmd / start.sh in the AtlasOS folder)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_FILE, ConfigStore, ROOT, detect } from './kernel/config.ts';
import { Db } from './kernel/db.ts';
import { Store } from './kernel/store.ts';
import { ActionError, Actions } from './kernel/actions.ts';
import type { Caller, Params } from './kernel/actions.ts';
import { Http } from './kernel/http.ts';
import { ModuleHost } from './kernel/module.ts';
import { changes, sectionsWith, withChanges } from './kernel/changes.ts';
import type { Json, Thing } from '@atlas/protocol';

const config = new ConfigStore();
const db = new Db();
const store = new Store(db);
const actions = new Actions(store);
const http = new Http(config, store, actions);
const modules = new ModuleHost({ config, db, store, actions, http });
http.access = () => modules.use('access');
actions.grants = () => config.value.core.allow ?? {};
actions.saveAlways = (name) => {
  const core = (config.file as { core?: { allow?: Record<string, Json> } }).core ?? {};
  config.set('core', { ...core, allow: { ...core.allow, [name]: 'yes' } } as Json);
};

/** what a call of config.set would write: the whole section from the owner, only the changes from Atlas */
function newSection({ section, value }: Params, caller: Caller): Json {
  if (caller.via !== 'core') return value;
  const schema = JSON.parse(readFileSync(join(ROOT, 'harness', 'config.schema.json'), 'utf8')) as Parameters<typeof withChanges>[0];
  const name = String(section);
  if (!schema?.properties?.[name]) throw new ActionError(`There is no section "${name}". Sections: ${Object.keys(schema?.properties ?? {}).filter((k) => !k.startsWith('$')).join(', ')}.`);
  try {
    return withChanges(schema.properties[name], name, (config.file as Record<string, Json>)[name], value);
  } catch (e) {
    const key = /has no setting "([^"]+)"/.exec((e as Error).message)?.[1];
    const other = key ? sectionsWith(schema, key) : [];
    throw new ActionError(`${(e as Error).message}${other.length ? ` "${key}" is in: ${other.join(', ')}.` : ''}`);
  }
}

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
    properties: { section: { type: 'string', description: 'top-level section name' }, value: { type: 'object', description: 'new content of the section; from Atlas only the settings to change, by name' } },
    required: ['section', 'value'],
  },
  preview: (p, caller) => {
    const now = changes((config.file as Record<string, Json>)[String(p.section)], newSection(p, caller));
    if (now === 'Nothing would change.') throw new ActionError('The settings are like that already.');
    return `Section "${String(p.section)}" of the settings:\n${now}`;
  },
  handler: async (p, caller) => {
    config.set(String(p.section), newSection(p, caller));
    await config.checked();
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
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
    const find = (things: Thing[]) =>
      things.find((t) => t.id.toLowerCase() === want) ??
      things.find((t) => t.id.toLowerCase().split(':').slice(1).join(':') === want) ??
      things.find((t) => norm(t.name) === norm(want)) ??
      things.find((t) => t.kind !== 'area' && norm(t.name).includes(norm(want)));
    // a pin has the name of its place, Atlas that of a project, a subagent any name: they are meant only if nothing else is
    const beside = (t: Thing) => t.kind === 'pin' || t.kind === 'core' || t.kind === 'subagent';
    const all = [...store.things.values()];
    const hit = all.find((t) => t.id.toLowerCase() === want) ?? find(all.filter((t) => !beside(t))) ?? find(all.filter(beside));
    if (!hit) throw new ActionError(`Nothing on the map is called "${String(target)}".`);
    store.ui({ c: 'focus', thing: hit.id });
    return { focused: hit.id, name: hit.name, kind: hit.kind };
  },
});

config.onChange((_c, changed) => store.emit('config.changed', { text: changed.join(', '), data: { changed } }));

await modules.loadAll([join(import.meta.dirname, 'modules'), join(ROOT, 'modules')]);
// what waited for an answer before this start (an agent's approval, Atlas's request, an app that needs the GPU) has nobody listening any more
for (const a of [...store.attention.values()]) {
  if (a.createdAt < performance.timeOrigin && (a.kind === 'permission' || (a.kind === 'question' && typeof a.data?.holder === 'string'))) store.withdrawAttention(a.id);
}
/** One notice per problem in the settings; a settled one goes away. Remote places are watched by their module. */
function showIssues() {
  const issues = new Map(config.issues.map((i) => [i.key, i]));
  const known = new Map(config.value.places.map((p) => [`place:${p.id}`, p]));
  for (const a of [...store.attention.values()]) {
    if (a.kind !== 'notice' || !a.key || issues.has(a.key)) continue;
    // while the file cannot be read nothing is known about the rest
    if (issues.has('settings:file')) continue;
    if (a.key.startsWith('settings:') || (a.key.startsWith('place:') && !known.get(a.key)?.machine)) store.withdrawAttention(a.id);
  }
  for (const i of issues.values()) store.notice(i.title, i.text, i.thing, { key: i.key, level: i.level });
}
showIssues();
config.onIssues(showIssues);
await http.listen();
store.emit('server.started', { text: `AtlasOS ${http.version}` });

/** Exit code that start.cmd and start.sh answer with a new start. */
const RESTART = 75;
/** a module or connection that does not come to an end must not keep the server alive */
const STOP_MS = 20_000;
let stopping = false;
async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  setTimeout(() => { console.error(`[stop] not finished after ${STOP_MS / 1000} s, ending anyway`); process.exit(code); }, STOP_MS).unref();
  await modules.stopAll();
  await http.close().catch(() => {});
  try { db.raw.close(); } catch (e) { console.error('[stop] database', e); } // folds the write-ahead log back into the file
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
actions.register('kernel', {
  name: 'server.stop',
  description: 'Stop the AtlasOS server (owner only). It stays off until it is started again on its own computer.',
  audience: 'owner',
  handover: false,
  handler: () => {
    store.emit('server.stopping', { text: 'AtlasOS stops' });
    setTimeout(() => void stop(), 300);
    return { stopping: true };
  },
});
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
// closing the console window on Windows, or the terminal on Linux
process.on('SIGHUP', () => void stop());
if (process.platform === 'win32') process.on('SIGBREAK', () => void stop());
process.on('unhandledRejection', (e) => console.error('[unhandled]', e));
