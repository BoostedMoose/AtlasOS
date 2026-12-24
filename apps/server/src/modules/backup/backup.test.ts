import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Db } from '../../kernel/db.ts';
import { tempDir } from '../../testing/temp.ts';
import { backups, dayOf, expired, makeBackup, tidy } from './backup.ts';

const day = (n: number) => new Date(Date.UTC(2026, 5, 30) - n * 86_400_000).toISOString().slice(0, 10);

test('kept are the last 7 days and the newest of each of 4 weeks before', () => {
  const all = Array.from({ length: 60 }, (_, i) => day(i));
  const gone = new Set(expired(all));
  // 2026-06-30 is a Tuesday: the seven days reach back to Wednesday the 24th
  assert.deepEqual(all.filter((d) => !gone.has(d)), [...all.slice(0, 7), '2026-06-23', '2026-06-21', '2026-06-14', '2026-06-07']);
  assert.deepEqual(expired(all.slice(0, 5)), []);
  assert.deepEqual(expired([...all.filter((d) => !gone.has(d))]), [], 'what is kept stays kept');
});

test('a backup holds the open database whole, the settings and the rules, and replaces the one from earlier that day', async () => {
  const data = tempDir('backup-');
  const db = new Db(join(data, 'atlas.db'));
  db.run('CREATE TABLE t (x)');
  db.run('INSERT INTO t VALUES (1)');
  writeFileSync(join(data, 'settings'), '{}');
  const files = [{ name: 'atlas.config.json', from: join(data, 'settings') }, { name: 'policy.json', from: join(data, 'none') }];
  const first = await makeBackup(data, files);
  assert.deepEqual([first.name, first.files], [`backup-${dayOf()}`, ['atlas.db', 'atlas.config.json']]);
  db.run('INSERT INTO t VALUES (2)');
  await makeBackup(data, files);
  const copy = new DatabaseSync(join(data, first.name, 'atlas.db'), { readOnly: true });
  assert.equal(copy.prepare('SELECT count(*) n FROM t').get()!.n, 2);
  copy.close();
  assert.equal(backups(data).length, 1);
  assert.deepEqual(readdirSync(data).filter((n) => n.startsWith('part-')), []);
});

test('a damaged database never replaces a good backup', async () => {
  const data = tempDir('backup-');
  const db = new Db(join(data, 'atlas.db'));
  db.run('CREATE TABLE t (x)');
  await makeBackup(data, []);
  db.raw.close();
  const good = readFileSync(join(data, `backup-${dayOf()}`, 'atlas.db'));
  writeFileSync(join(data, 'atlas.db'), 'no database '.repeat(200));
  await assert.rejects(makeBackup(data, []));
  assert.deepEqual(readFileSync(join(data, `backup-${dayOf()}`, 'atlas.db')), good);
  assert.deepEqual(readdirSync(data).filter((n) => n.startsWith('part-')), []);
});

test('only its own folders are tidied up', async () => {
  const data = tempDir('backup-');
  const put = (name: string, own: boolean) => { mkdirSync(join(data, name)); if (own) writeFileSync(join(data, name, 'backup.json'), '{"at":1,"files":[]}'); };
  for (let i = 0; i < 60; i++) put(`backup-${day(i)}`, i !== 50);
  put('backup-2020-01-01-before-update', true);
  assert.equal(tidy(data).length, 48);
  assert.equal(backups(data).length, 11);
  assert.ok(existsSync(join(data, `backup-${day(50)}`)), 'made by someone else');
  assert.ok(existsSync(join(data, 'backup-2020-01-01-before-update')));
  put(`backup-${dayOf()}`, false);
  await assert.rejects(makeBackup(data, []), /was not made by AtlasOS/);
});
