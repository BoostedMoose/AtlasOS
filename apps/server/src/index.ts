// AtlasOS server. Start with: node apps/server/src/index.ts  (or start.cmd / start.sh in the AtlasOS folder)
// or, only to see whether this code starts: node apps/server/src/index.ts --check
import { CHECKING, missing } from './kernel/startcheck.ts'; // first: with --check it turns all folders to throwaway ones
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { CODE, CONFIG_FILE, ConfigStore, DATA_DIR, KEEPER, ROOT, detect } from './kernel/config.ts';
import { Db, damaged } from './kernel/db.ts';
import { Store } from './kernel/store.ts';
import { ActionError, Actions } from './kernel/actions.ts';
import type { Caller, Params } from './kernel/actions.ts';
import { Http } from './kernel/http.ts';
import { ModuleHost } from './kernel/module.ts';
import { atWork, endedBy, endedText } from './kernel/atwork.ts';
import { changes, sectionsWith, withChanges } from './kernel/changes.ts';
import { explain, type Setting } from './kernel/explain.ts';
import type { Json, Session, Thing } from '@atlas/protocol';

/** Exit code for a new start; the keeper (keeper.ts) answers it at once. */
const RESTART = 75;
/** Exit code for a database that cannot be read: an older version of the code would not help. */
const DAMAGED = 77;
let ending: number | undefined;
// the state after an error nobody caught is unknown: end, and let the keeper start again
process.on('uncaughtException', (e) => {
  console.error(`[crash] ${new Date().toISOString()}`, e);
  process.exit(ending ?? 1);
});
process.on('unhandledRejection', (e) => console.error('[unhandled]', e));

const config = new ConfigStore();
/** The database, and the runs that were at work when AtlasOS last ended without saying so (a crash, a power cut). */
function openStore() {
  try {
    const db = new Db();
    const known = db.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions'");
    const cut = known ? db.all<{ json: string }>("SELECT json FROM sessions WHERE json_extract(json, '$.state') IN ('running', 'starting', 'waiting')").map((r) => JSON.parse(r.json) as Session) : [];
    return { db, store: new Store(db), cut: cut.filter(atWork) };
  } catch (e) {
    if (!damaged(e)) throw e;
    const last = readdirSync(DATA_DIR).filter((n) => n.startsWith('backup-') && existsSync(join(DATA_DIR, n, 'atlas.db'))).sort().at(-1);
    console.error(`[start] The database data/atlas.db is damaged (${(e as Error).message}). AtlasOS changed nothing. ${last
      ? `The newest backup is data/${last}.` : 'There is no backup.'} How to put one back: docs/BUILD.md, "Starting, keeper, fallback, backups".`);
    process.exit(DAMAGED);
  }
}
const { db, store, cut } = openStore();
const actions = new Actions(store);
const http = new Http(config, store, actions);
const modules = new ModuleHost({ config, db, store, actions, http });
http.access = () => modules.use('access');
actions.grants = () => config.value.core.allow ?? {};
actions.saveAlways = (name) => {
  const core = (config.file as { core?: { allow?: Record<string, Json> } }).core ?? {};
  config.set('core', { ...core, allow: { ...core.allow, [name]: 'yes' } } as Json);
};

const settingsSchema = () => JSON.parse(readFileSync(join(ROOT, 'harness', 'config.schema.json'), 'utf8')) as Setting;

/** what a call of config.set would write: the whole section from the owner, only the changes from Atlas */
function newSection({ section, value }: Params, caller: Caller): Json {
  if (caller.via !== 'core') return value;
  const schema = settingsSchema() as Parameters<typeof withChanges>[0];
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
  // Atlas has settings.show instead, which leaves out what is nobody's business
  handover: false,
  handler: () => ({ value: config.value, file: config.file, problems: config.problems, detected: detect(), path: CONFIG_FILE } as unknown as Json),
});
actions.register('kernel', {
  name: 'settings.show',
  description: 'Show and explain the settings of AtlasOS: without a name all of them with their values, with one what it does, what it can be and where the owner finds it.',
  params: { type: 'object', properties: { name: { type: 'string', description: 'a section (core), a setting (core.language) or English words to look for (quiet hours)' } } },
  // Atlas looks them up without asking; services with a key do not get to see them
  audience: 'owner',
  grant: () => 'yes',
  handler: ({ name }) => [explain(settingsSchema(), config.value, config.file, typeof name === 'string' ? name : ''), ...config.problems.map((p) => `Problem: ${p}`)].join('\n'),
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

/** Runs that ended with the server; they can be resumed. */
function tellEnded(title: string, runs: Session[]) {
  store.notice(title, endedText(runs), undefined, { level: 2, key: 'server:ended-runs' });
}

config.onChange((_c, changed) => store.emit('config.changed', { text: changed.join(', '), data: { changed } }));

await modules.loadAll([join(import.meta.dirname, 'modules'), join(CODE, 'modules')]);
const lacking = missing(modules.loaded);
for (const text of lacking) console.error(`[start] AtlasOS cannot be used: ${text}`);
if (CHECKING) {
  await new Promise((r) => setTimeout(r, 500)); // for what fails right after the start
  if (!lacking.length) console.log(`[check] starts: ${modules.loaded.filter((m) => m.ok).length} of ${modules.loaded.length} modules`);
  // closes their files, so that the folder can go
  await Promise.race([modules.stopAll(), new Promise((r) => setTimeout(r, 5000))]);
  try { db.raw.close(); } catch { /* it goes with its folder */ }
  process.exit(lacking.length ? 1 : 0);
}
// nobody could sign in or repair it from outside; the keeper then starts the last good version
if (lacking.length && KEEPER.strict) process.exit(1);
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
if (cut.length) tellEnded('AtlasOS ended unexpectedly while agents were working', cut);

/** a module or connection that does not come to an end must not keep the server alive */
const STOP_MS = 20_000;
async function stop(code = 0) {
  if (ending !== undefined) return;
  ending = code;
  setTimeout(() => { console.error(`[stop] not finished after ${STOP_MS / 1000} s, ending anyway`); process.exit(code); }, STOP_MS).unref();
  await modules.stopAll();
  await http.close().catch(() => {});
  try { db.raw.close(); } catch (e) { console.error('[stop] database', e); } // folds the write-ahead log back into the file
  process.exit(code);
}
actions.register('kernel', {
  name: 'server.restart',
  description: 'Restart the AtlasOS server (owner only), e.g. after a new module was accepted. Refuses while agents are working, unless force is set: their runs end. Works when AtlasOS was started with start.cmd or start.sh; started by hand it only stops.',
  audience: 'owner',
  params: { type: 'object', properties: { force: { type: 'boolean', description: 'restart although agents are working; their runs end and can be resumed with a message' } } },
  preview: (p) => { endedBy(store.sessions.values(), p.force === true); return undefined; },
  handler: (p) => {
    const ended = endedBy(store.sessions.values(), p.force === true);
    if (ended.length) tellEnded('The restart ended runs that were at work', ended);
    store.emit('server.restarting', { text: 'AtlasOS restarts' });
    setTimeout(() => void stop(RESTART), 300);
    return { restarting: true };
  },
});
actions.register('kernel', {
  name: 'server.stop',
  description: 'Switch AtlasOS off (owner only). It stays off until someone starts it at its own computer: it cannot be switched on again from another device. To start it anew use server.restart.',
  audience: 'owner',
  handover: false,
  params: { type: 'object', properties: { confirm: { type: 'boolean', description: 'true: yes, switch it off, although nobody can switch it on from outside' } }, required: ['confirm'] },
  handler: (p) => {
    if (p.confirm !== true) throw new ActionError('AtlasOS stays off until someone starts it at its own computer. Set "confirm" to true if that is meant; "server.restart" starts it anew.');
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
// the keeper is gone or wants the server to end: without it nobody would start this server again
if (process.send) process.on('disconnect', () => void stop());
