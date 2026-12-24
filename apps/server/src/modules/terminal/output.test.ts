import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from '../../testing/temp.ts';
import { NoteFilter, OutputLog } from './output.ts';
import { baseEnv, changesOf, quotePosix, readNote, statement } from './shells.ts';
import { makeTasks, scriptTasks, tasksOf } from './tasks.ts';

test('the note is taken out of the output, however the pieces fall', () => {
  const mark = '[atlas:12ab]', whole = `one [atlas\n${mark}C:/x\0\0A=1${mark}two [at`;
  for (let size = 1; size <= whole.length; size++) {
    let seen = '';
    const f = new NoteFilter(mark, (t) => { seen += t; });
    for (let i = 0; i < whole.length; i += size) f.push(whole.slice(i, i + size));
    f.end();
    assert.equal(seen, 'one [atlas\ntwo [at', `pieces of ${size}`);
    assert.equal(f.note, 'C:/x\0\0A=1');
  }
});

test('the log keeps the end, whole lines, and its positions', () => {
  const log = new OutputLog(100);
  for (let i = 0; i < 100; i++) log.add(`line ${i}\n`);
  assert.ok(log.text.length <= 150);
  assert.match(log.text, /^line \d+\n/);
  assert.equal(log.end, Array.from({ length: 100 }, (_, i) => `line ${i}\n`).join('').length);
  assert.deepEqual(log.read(log.end + 50, 10), { from: log.end, text: '' });
  assert.equal(log.read(0, 8).from, log.kept);
  assert.equal(log.read(undefined, 8).text, 'line 99\n');
});

test('environment: only changes go on, quoted, without what the shell sets itself', () => {
  const note = readNote("C:/a b\n\0 12\n13\n\0PATH=/bin\0A=x=y\0SHLVL=2\0OLD'=1\0NEW=it's\nhere\0=C:=C:\\\0")!;
  assert.deepEqual([note.cwd, note.jobs, note.env.get('A')], ['C:/a b', [12, 13], 'x=y']);
  const changes = changesOf(new Map([['PATH', '/bin'], ['GONE', '1'], ['A', 'z'], ['SHLVL', '1']]), note.env);
  assert.deepEqual([...changes.keys()].sort(), ['A', 'GONE', 'NEW', "OLD'"]);
  assert.equal(statement(changes).split('\n').sort().join('|'), ["export A='x=y'", "export NEW='it'\\''s", "here'", 'unset GONE'].sort().join('|'));
  assert.equal(quotePosix('$(x)'), "'$(x)'");
  const env = baseEnv({ PATH: '/bin', ATLAS_DATA: 'secret', KEEP: '1' });
  assert.deepEqual([env.ATLAS_DATA, env.KEEP, env.FORCE_COLOR], [undefined, '1', '1']);
});

test('scripts of package.json: the usual ones first, hooks and dangerous names left out', () => {
  const json = JSON.stringify({ scripts: { zeta: 'z', build: 'vite build', test: 'node --test', pretest: 'x', 'a; rm -rf ~': 'x', '--flag': 'x', n: 5, 'test:unit': 'u' } });
  assert.deepEqual(scriptTasks(json, 'npm').map((t) => t.name), ['zeta', 'build', 'test', 'test:unit']);
  assert.deepEqual(scriptTasks('{ nonsense', 'npm'), []);
  const dir = tempDir();
  mkdirSync(join(dir, 'src', 'deep'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), json);
  writeFileSync(join(dir, 'pnpm-lock.yaml'), '');
  const r = tasksOf(join(dir, 'src', 'deep'), dir);
  assert.equal(r.folder, dir);
  assert.deepEqual(r.tasks[0], { name: 'test', command: 'pnpm run test', detail: 'node --test', from: 'package.json' });
  assert.deepEqual(tasksOf(join(dir, 'src')).tasks, [], 'without a project it does not look further up');
});

test('Makefile: targets, no variables, patterns, files or .PHONY', () => {
  const make = '.PHONY: all test\nCC := gcc\nOUT=x: y\nall: main.o\n\t$(CC) -o app\n%.o: %.c\n\tcc\nmain.o: main.c\nbuild/app: x\ntest check: all\n\t@./run\nX ?= 1\n';
  assert.deepEqual(makeTasks(make).map((t) => [t.name, t.command, t.detail]), [['all', 'make all', '$(CC) -o app'], ['test', 'make test', './run'], ['check', 'make check', './run']]);
});
