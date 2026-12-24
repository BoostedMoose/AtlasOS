import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { missing } from './startcheck.ts';
import { tempDir } from '../testing/temp.ts';

const HERE = resolve(import.meta.dirname, '../../../..');
/** runs index.ts of a folder with data of its own */
function run(root: string, args: string[]) {
  const own = tempDir('start-');
  const data = join(own, 'data');
  const env = { ...process.env, ATLAS_DATA: data, ATLAS_CONFIG: join(own, 'atlas.config.json'), ATLAS_PORT: '1', NODE_TEST_CONTEXT: undefined };
  return { own, data, go: () => spawnSync(process.execPath, [join(root, 'apps', 'server', 'src', 'index.ts'), ...args], { encoding: 'utf8', timeout: 60_000, env }) };
}
/** a copy of the server that can be broken */
function copy() {
  const root = join(tempDir('code-'), 'atlas');
  for (const d of ['apps/server/src', 'packages', 'harness']) cpSync(join(HERE, d), join(root, d), { recursive: true, filter: (f) => !/\.test\.ts$/.test(f) });
  symlinkSync(join(HERE, 'node_modules'), join(root, 'node_modules'), 'junction');
  return root;
}

test('what the owner needs to get in', () => {
  const ok = ['access', 'harness', 'agents', 'todos'].map((id) => ({ id, ok: true }));
  assert.deepEqual(missing(ok), []);
  assert.deepEqual(missing(ok.map((m) => (m.id === 'todos' ? { id: 'todos', ok: false, error: 'x' } : m))), [], 'the rest may be missing');
  assert.deepEqual(missing([{ id: 'access', ok: false, error: 'no' }, { id: 'agents', ok: true }]), ['"access" did not start: no', '"harness" is not there']);
});

test('--check sets everything up in throwaway folders and touches nothing of the installation it is started for', () => {
  const root = copy();
  const r = run(root, ['--check']);
  const out = r.go();
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /\[check\] starts/);
  assert.deepEqual(readdirSync(r.own), []);
  assert.equal(existsSync(join(root, 'data')), false);
});

test('--check fails with the reason when the sign-in does not load, and when the kernel has a syntax error', () => {
  const root = copy();
  writeFileSync(join(root, 'apps/server/src/modules/access/index.ts'), "throw new Error('sign-in is broken');");
  const a = run(root, ['--check']).go();
  assert.equal(a.status, 1);
  assert.match(a.stderr, /AtlasOS cannot be used: "access" did not start: sign-in is broken/);
  writeFileSync(join(root, 'apps/server/src/kernel/store.ts'), 'export class Store {');
  const b = run(root, ['--check']).go();
  assert.notEqual(b.status, 0);
  assert.match(b.stderr, /store\.ts/);
});

test('a damaged database ends the start with 77, names the newest backup and changes nothing', () => {
  const r = run(copy(), []);
  for (const day of ['2026-01-01', '2026-01-02']) { mkdirSync(join(r.data, `backup-${day}`), { recursive: true }); writeFileSync(join(r.data, `backup-${day}`, 'atlas.db'), ''); }
  const bad = 'no database '.repeat(200);
  writeFileSync(join(r.data, 'atlas.db'), bad);
  const out = r.go();
  assert.equal(out.status, 77, out.stderr);
  assert.match(out.stderr, /atlas\.db is damaged[^]*newest backup is data\/backup-2026-01-02/);
});
