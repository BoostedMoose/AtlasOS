import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Db, damaged } from './db.ts';
import { tempDir } from '../testing/temp.ts';

test('a step that fails half-way leaves nothing behind and runs whole the next time', () => {
  const db = new Db(join(tempDir('db-'), 'a.db'));
  const tables = () => db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE name IN ('one', 'two', 'three')").map((r) => r.name).sort();
  assert.throws(() => db.migrate('m', ['CREATE TABLE one (x)', 'CREATE TABLE two (x); CREATE TABLE three (x); INSERT INTO nowhere VALUES (1)']));
  assert.deepEqual(tables(), ['one']);
  assert.deepEqual(db.all('SELECT step FROM _migrations').map((r) => r.step), [0]);
  db.migrate('m', ['CREATE TABLE one (x)', 'CREATE TABLE two (x); CREATE TABLE three (x)']);
  assert.deepEqual(tables(), ['one', 'three', 'two']);
});

test('a damaged database is told from other errors', () => {
  const file = join(tempDir('db-'), 'a.db');
  writeFileSync(file, 'this was a database once, before the disk had other plans. '.repeat(40));
  assert.throws(() => new Db(file), (e) => damaged(e));
  assert.equal(damaged(new Error('disk full')), false);
  assert.throws(() => new Db(join(tempDir('db-'), 'no', 'folder', 'a.db')), (e) => !damaged(e));
});
