// A new project folder: only with the owner's yes for each one, only directly in a place that is open, never over something.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Actions } from '../../kernel/actions.ts';
import type { Caller, CoreLevel } from '../../kernel/actions.ts';
import { Db } from '../../kernel/db.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { Store } from '../../kernel/store.ts';
import { createProject, folderName } from './create.ts';
import { Engine } from './engine.ts';
import { tempDir } from '../../testing/temp.ts';

const ATLAS: Caller = { kind: 'core', mayAsk: true };
const OWNER: Caller = { kind: 'owner' };

function setup(t: TestContext, places: { id: string; zone?: string; kind?: string; machine?: string }[] = [{ id: 'dev' }], zoneOf?: (p: string) => string | undefined) {
  const root = tempDir('atlas-create-');
  for (const p of places) mkdirSync(join(root, p.id));
  const db = new Db(join(root, 'a.db'));
  const store = new Store(db);
  const value = {
    machine: { id: 'ws', name: 'WS' }, machines: [], apps: [], git: 'git-not-used', limits: { briefingSectionChars: 8000 },
    places: places.map((p) => ({ name: p.id.toUpperCase(), kind: 'projects', zone: 'work', ...p, path: join(root, p.id) })),
  };
  const ctx = {
    id: 'projects', config: { value, onChange() {} }, db, store, log: { info() {}, warn() {}, error() {} },
    use: (n: string) => (n === 'policy' && zoneOf ? { zoneOf } : undefined),
  } as unknown as ModuleContext;
  const engine = new Engine(ctx);
  const actions = new Actions(store);
  let grants: Record<string, CoreLevel> = {};
  actions.grants = () => grants;
  actions.saveAlways = () => {};
  actions.register('projects', createProject(ctx, engine));
  t.after(async () => { await engine.stop(); db.raw.close(); rmSync(root, { recursive: true, force: true }); });
  const waiting = () => [...store.attention.values()];
  /** Atlas's call, answered by the owner once it is there */
  const ask = async (params: Record<string, string>, option: string) => {
    const call = actions.call('project.create', params, ATLAS);
    call.catch(() => {});
    for (let i = 0; i < 200 && !waiting().length; i++) await new Promise((r) => setTimeout(r, 5));
    const item = waiting()[0];
    assert.ok(item, 'the owner is asked');
    store.resolveAttention(item.id, option);
    return { call, item };
  };
  return { root, engine, actions, store, waiting, ask, grant: (g: Record<string, CoreLevel>) => { grants = g; } };
}

test('Atlas gets a project folder only through the owner\'s yes, each time anew', async (t) => {
  const s = setup(t);
  const path = join(s.root, 'dev', 'Neues Spiel');
  const no = await s.ask({ name: 'Neues Spiel' }, 'deny');
  await assert.rejects(no.call, /said no/);
  assert.equal(existsSync(path), false);

  const yes = await s.ask({ name: 'Neues Spiel' }, 'allow');
  assert.ok(yes.item.detail!.includes(path), 'the question names the whole path');
  assert.equal(yes.item.title, 'Atlas wants to create an empty folder for a new project');
  assert.deepEqual(yes.item.options!.map((o) => o.id), ['allow', 'deny'], 'no "Always allow"');
  assert.deepEqual(await yes.call, { path, place: 'dev', id: 'project:neues-spiel', project: 'neues-spiel' });
  assert.deepEqual(readdirSync(path), []);
  assert.ok(s.engine.stateFor('neues-spiel'), 'an agent can be sent there right away');

  const second = await s.ask({ name: 'zwei' }, 'deny');
  await assert.rejects(second.call, /said no/);
  // also when the settings hand it over with a question, the question has no way out of asking
  s.grant({ 'project.create': 'ask' });
  const third = await s.ask({ name: 'drei' }, 'allow');
  assert.deepEqual(third.item.options!.map((o) => o.id), ['allow', 'deny']);
  await third.call;
});

test('agents and services cannot create a project folder, nor Atlas outside its conversation with the owner', async (t) => {
  const s = setup(t);
  for (const c of [{ kind: 'agent' }, { kind: 'service', service: 'x' }, { kind: 'core' }] as Caller[]) await assert.rejects(s.actions.call('project.create', { name: 'a' }, c));
  assert.deepEqual([readdirSync(join(s.root, 'dev')), s.waiting().length], [[], 0]);
});

test('what would be refused anyway is not put to the owner', async (t) => {
  const s = setup(t);
  mkdirSync(join(s.root, 'dev', 'Da'));
  writeFileSync(join(s.root, 'dev', 'datei'), 'x');
  for (const name of ['da', 'datei', '../x', 'a/b', 'node_modules']) await assert.rejects(s.actions.call('project.create', { name }, ATLAS));
  assert.equal(s.waiting().length, 0);
  assert.deepEqual(readdirSync(join(s.root, 'dev')).sort(), ['Da', 'datei']);
});

test('the place: the only open one by itself, else the owner\'s words; closed ones are refused', async (t) => {
  const s = setup(t, [{ id: 'dev' }, { id: 'ro', zone: 'read' }, { id: 'priv', zone: 'request' }, { id: 'nas', machine: 'm' }, { id: 'docs', kind: 'files' }]);
  assert.equal(((await s.actions.call('project.create', { name: 'a' }, OWNER)) as { place: string }).place, 'dev');
  await assert.rejects(s.actions.call('project.create', { name: 'b', place: 'RO' }, OWNER), /read-only/);
  await assert.rejects(s.actions.call('project.create', { name: 'b', place: 'nas' }, OWNER), /another machine/);
  await assert.rejects(s.actions.call('project.create', { name: 'b', place: 'docs' }, OWNER), /no place for projects/);
  await assert.rejects(s.actions.call('project.create', { name: 'b', place: 'priv' }, ATLAS), /on request/);
  assert.equal(s.waiting().length, 0);
  assert.equal(((await s.actions.call('project.create', { name: 'b', place: 'priv' }, OWNER)) as { place: string }).place, 'priv');

  const two = setup(t, [{ id: 'one' }, { id: 'two' }]);
  await assert.rejects(two.actions.call('project.create', { name: 'a' }, OWNER), /in which place: ONE, TWO/);
});

test('a stricter zone from the policy counts, and a place that is gone is not made anew', async (t) => {
  const s = setup(t, [{ id: 'dev' }], () => 'read');
  await assert.rejects(s.actions.call('project.create', { name: 'a' }, OWNER), /read-only/);
  const gone = setup(t);
  rmSync(join(gone.root, 'dev'), { recursive: true });
  await assert.rejects(gone.actions.call('project.create', { name: 'a' }, OWNER));
  assert.equal(existsSync(join(gone.root, 'dev')), false);
});

test('folder names', () => {
  assert.equal(folderName('  Mein Projekt-2 '), 'Mein Projekt-2');
  assert.equal(folderName('Übung'), 'Übung');
  for (const bad of ['', '  ', '.', '..', '.git', 'a.', 'a\\b', 'a:b', 'a?', 'a\nb', 'a\u202eb', 'a\u200bb', 'CON', 'nul.txt', 'com1', 'dist', 'x'.repeat(81), 7]) assert.throws(() => folderName(bad), Error, String(bad));
});
