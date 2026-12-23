import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tempDir } from './temp.ts';

/** what a test process leaves behind: its script gets tempDir, Db and `out`, a folder that is not its own */
function run(out: string, body: string, crash = false): string {
  const url = (rel: string) => JSON.stringify(pathToFileURL(join(import.meta.dirname, rel)).href);
  const script = `import { tempDir } from ${url('temp.ts')}; import { Db } from ${url('../kernel/db.ts')};
    import * as fs from 'node:fs'; import { join } from 'node:path'; import { spawn } from 'node:child_process';
    const out = ${JSON.stringify(out)}; ${body}`;
  try { return execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' }).trim(); }
  catch (e) { if (crash) return String((e as { stdout?: string }).stdout).trim(); throw e; }
}

test('a test process takes its folders along, open databases and links included, and nothing behind a link', () => {
  const out = tempDir();
  writeFileSync(join(out, 'keep.txt'), 'x');
  const dir = run(out, `
    const dir = tempDir('a-'); const db = new Db(join(dir, 'a.db')); db.run('CREATE TABLE t (x)');
    fs.mkdirSync(join(dir, 'ro')); fs.writeFileSync(join(dir, 'ro', 'f'), 'x'); fs.chmodSync(join(dir, 'ro', 'f'), 0o444);
    fs.symlinkSync(out, join(dir, 'link'), 'junction'); console.log(dir);`);
  assert.match(dir, /atlas-test-\d+-/);
  assert.equal(existsSync(join(dir, '..')), false);
  assert.deepEqual(readdirSync(out), ['keep.txt']);
});

test('what a killed run left is removed by the next one', () => {
  const out = tempDir();
  const dir = run(out, `console.log(tempDir('b-')); process.kill(process.pid, 'SIGKILL');`, true);
  assert.ok(existsSync(dir));
  run(out, 'tempDir();');
  assert.equal(existsSync(join(dir, '..')), false);
});

test('tests make their folders with tempDir', () => {
  const src = join(import.meta.dirname, '..');
  const wrong = (readdirSync(src, { recursive: true }) as string[]).filter((f) => /\.test\.ts$|fixtures\.ts$/.test(f) && !/^testing/.test(f))
    .filter((f) => /mkdtemp(Sync)?\(join\(tmpdir\(\)/.test(readFileSync(join(src, f), 'utf8')));
  assert.deepEqual(wrong, [], 'use tempDir() from testing/temp.ts');
  mkdirSync(join(tempDir(), 'x'));
  assert.ok(readdirSync(tmpdir()).some((n) => n.startsWith(`atlas-test-${process.pid}-`)));
});
