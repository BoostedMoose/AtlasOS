import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '../testing/temp.ts';

const dir = tempDir('settings-');
const file = join(dir, 'atlas.config.json');
const before = process.env.ATLAS_CONFIG;
process.env.ATLAS_CONFIG = file;
after(() => { if (before === undefined) delete process.env.ATLAS_CONFIG; else process.env.ATLAS_CONFIG = before; });
const { ConfigStore, writeWhole } = await import('./config.ts');

const own = { places: [], editor: 'mine "{path}"', server: { port: 5001 } };
const read = (f: string) => JSON.parse(readFileSync(f, 'utf8'));
beforeEach(() => { for (const f of readdirSync(dir)) rmSync(join(dir, f)); writeFileSync(file, JSON.stringify(own)); });

test('each change keeps the version before, and nothing half-written stays', () => {
  const c = new ConfigStore();
  c.set('git', 'git-1');
  assert.deepEqual(read(`${file}.bak`), own);
  c.set('git', 'git-2');
  assert.deepEqual([read(file).git, read(`${file}.bak`).git], ['git-2', 'git-1']);
  assert.deepEqual(readdirSync(dir).sort(), ['atlas.config.json', 'atlas.config.json.bak']);
});

test('a cut-off file at the start: the version before is used, and saving one section keeps all others', () => {
  new ConfigStore().set('git', 'git-1');
  writeFileSync(file, '{"places": [], "edi');
  const c = new ConfigStore();
  assert.equal(c.value.server.port, 5001);
  assert.equal(c.issues[0]!.key, 'settings:file');
  assert.equal(c.issues[0]!.level, 1);
  assert.match(c.issues[0]!.text, /\.bak, is in use/);
  c.set('git', 'git-2');
  assert.deepEqual(read(file), { ...own, git: 'git-2' });
  assert.deepEqual(read(`${file}.bak`), own, 'the damaged file did not take its place');
  assert.match(readFileSync(`${file}.broken`, 'utf8'), /"edi$/);
  assert.deepEqual(c.problems, []);
});

test('a missing or empty file counts as cut off when there is a version before', () => {
  new ConfigStore().set('git', 'git-1');
  rmSync(file);
  assert.equal(new ConfigStore().value.server.port, 5001);
  writeFileSync(file, '');
  assert.equal(new ConfigStore().value.editor, own.editor);
});

test('nothing readable at all: nothing is saved, so the damaged file stays as it is', () => {
  writeFileSync(file, '{"places": [');
  const c = new ConfigStore();
  assert.match(c.issues[0]!.text, /saves no settings/);
  assert.throws(() => c.set('git', 'x'), /Repair atlas\.config\.json/);
  assert.equal(readFileSync(file, 'utf8'), '{"places": [');
});

test('an edit by hand is noticed also after a save has put a new file in place', async () => {
  const c = new ConfigStore();
  c.set('git', 'git-1');
  await new Promise((r) => setTimeout(r, 300));
  writeFileSync(file, JSON.stringify({ ...own, editor: 'by hand' }));
  for (let i = 0; i < 100 && c.value.editor !== 'by hand'; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(c.value.editor, 'by hand');
});

test('a write that fails leaves the old file', () => {
  assert.throws(() => writeWhole(join(dir, 'no', 'folder.json'), 'x'));
  assert.equal(existsSync(join(dir, 'no')), false);
});
