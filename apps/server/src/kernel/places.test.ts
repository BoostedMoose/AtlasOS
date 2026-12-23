// The folders of the places are looked at while the server already runs: a dead share must not hold up the start.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { access } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tempDir } from '../testing/temp.ts';

const dir = tempDir('config-');
const before = process.env.ATLAS_CONFIG;
process.env.ATLAS_CONFIG = join(dir, 'config.json');
after(() => { if (before === undefined) delete process.env.ATLAS_CONFIG; else process.env.ATLAS_CONFIG = before; });
// the path of the file is read when the module loads
const { ConfigStore } = await import('./config.ts');

const place = (id: string, path: string, more = {}) => ({ id, name: id, path, kind: 'files', zone: 'read', ...more });
const write = (places: unknown[]) => writeFileSync(join(dir, 'config.json'), JSON.stringify({ places }));
const turn = () => new Promise((r) => setImmediate(r));

test('the start does not wait for a place that does not answer; it is reported when the answer comes', async () => {
  const far = resolve('far'), next = resolve('next');
  write([place('far', far), place('next', next), place('board', resolve('board'), { machine: 'board' })]);
  const asked: string[] = [];
  let gone: (there: boolean) => void = () => {};
  const config = new ConfigStore();
  config.askWith((path) => { asked.push(path); return path === far ? new Promise((r) => { gone = r; }) : Promise.resolve(true); });
  const told: string[][] = [];
  config.onIssues((issues) => told.push(issues.map((i) => i.key)));
  assert.deepEqual([config.value.places.length, config.issues], [3, []]);
  const t0 = Date.now();
  await config.checked(20);
  assert.ok(Date.now() - t0 < 1000, 'waiting has an end');
  assert.deepEqual(asked, [far, next]);

  config.set('editor', 'x');
  await turn();
  assert.equal(asked.filter((p) => p === far).length, 1, 'the open question is not asked again');

  gone(false);
  await config.checked();
  assert.deepEqual(told, [[], ['place:far']]);
  assert.match(config.problems[0], /"far".*does not exist/);
  // known by now: a change of other settings does not take the report back
  config.set('editor', 'y');
  assert.deepEqual(told.at(-1), ['place:far']);
});

test('a missing folder is found on the disk, and one that came back is no longer reported', async () => {
  let gone = true;
  write([place('docs', dir), place('none', join(dir, 'none'))]);
  const real = new ConfigStore();
  real.askWith((path) => access(path).then(() => true, () => false));
  await real.checked();
  assert.deepEqual(real.issues.map((i) => i.key), ['place:none']);

  const config = new ConfigStore();
  config.askWith(async (path) => !gone || path === dir);
  await config.checked();
  assert.deepEqual(config.issues.map((i) => i.key), ['place:none']);
  gone = false;
  config.set('editor', 'x');
  await config.checked();
  assert.deepEqual(config.issues, []);
});

test('places that hang hide no missing one, and no answer is no report', async () => {
  write([place('hung', resolve('hung')), place('mute', resolve('mute')), ...[1, 2, 3, 4, 5].map((n) => place(`gone${n}`, resolve(`gone${n}`)))]);
  let open = 0, most = 0;
  const config = new ConfigStore();
  config.askWith(async (path) => {
    most = Math.max(most, ++open);
    if (path === resolve('hung')) return new Promise(() => {});
    await turn();
    open--;
    return path === resolve('mute') ? undefined : false;
  });
  await config.checked(300);
  assert.deepEqual(config.issues.map((i) => i.key), [1, 2, 3, 4, 5].map((n) => `place:gone${n}`));
  assert.equal(most, 3);
});
