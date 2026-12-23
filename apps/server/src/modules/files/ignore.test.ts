import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { IgnoreMatcher } from './ignore.ts';
import { editorCommand } from './index.ts';

const root = resolve('/work/place');
const p = (...s: string[]) => join(root, ...s);

function matcher(files: Record<string, string>, excluded: string[] = []) {
  return new IgnoreMatcher(root, (file) => files[file], excluded);
}

test('build and dependency folders are ignored wherever they are', () => {
  const m = matcher({});
  for (const d of ['node_modules', '.git', 'dist', 'build', 'target', '.venv', '__pycache__']) {
    assert.ok(m.ignores(p('proj', d), true), d);
    assert.ok(m.ignores(p('proj', d, 'deep', 'file.js'), false), d + ' content');
  }
  assert.ok(!m.ignores(p('proj', 'src'), true));
  assert.ok(!m.ignores(p('proj', 'src', 'main.ts'), false));
});

test('a file that merely has such a name is not a folder', () => {
  assert.ok(!matcher({}).ignores(p('proj', 'build'), false));
});

test('.gitignore patterns apply below their folder', () => {
  const m = matcher({ [p('proj', '.gitignore')]: '*.log\nsecret/\n/out\n' });
  assert.ok(m.ignores(p('proj', 'a.log'), false));
  assert.ok(m.ignores(p('proj', 'src', 'b.log'), false));
  assert.ok(m.ignores(p('proj', 'secret'), true));
  assert.ok(m.ignores(p('proj', 'secret', 'x.txt'), false));
  assert.ok(m.ignores(p('proj', 'out'), true));
  assert.ok(!m.ignores(p('proj', 'src', 'out'), true), 'anchored pattern');
  assert.ok(!m.ignores(p('other', 'a.log'), false), 'another folder is not affected');
  assert.ok(!m.ignores(p('proj', 'a.txt'), false));
});

test('a directory-only pattern does not hide a file of that name', () => {
  const m = matcher({ [p('.gitignore')]: 'cache/\n' });
  assert.ok(m.ignores(p('cache'), true));
  assert.ok(!m.ignores(p('cache'), false));
});

test('a deeper .gitignore can bring a file back', () => {
  const m = matcher({ [p('.gitignore')]: '*.env\n', [p('keep', '.gitignore')]: '!example.env\n' });
  assert.ok(m.ignores(p('a.env'), false));
  assert.ok(m.ignores(p('keep', 'other.env'), false));
  assert.ok(!m.ignores(p('keep', 'example.env'), false));
});

test('seeded and invalidated rules', () => {
  const m = matcher({});
  m.seed(p('x'), '*.tmp\n');
  assert.ok(m.ignores(p('x', 'a.tmp'), false));
  m.seed(p('x'), null);
  assert.ok(!m.ignores(p('x', 'a.tmp'), false));
  m.invalidate(p('x'));
  assert.ok(!m.ignores(p('x', 'a.tmp'), false));
});

test('excluded folders are never indexed', () => {
  const m = matcher({}, [p('atlas-data')]);
  assert.ok(m.ignores(p('atlas-data', 'atlas.db'), false));
  assert.ok(!m.ignores(p('atlas-data2', 'a'), false));
});

test('paths outside the root are not this matcher\'s business', () => {
  assert.ok(!matcher({}).ignores(resolve('/elsewhere/node_modules'), true));
});

test('the editor command is made safe for the shell', () => {
  const cmd = editorCommand('code "{path}"', process.platform === 'win32' ? 'C:\\a b\\x".txt' : '/a b/$x"`.txt');
  if (process.platform === 'win32') assert.equal(cmd, 'code "C:\\a b\\x.txt"');
  else assert.equal(cmd, 'code "/a b/\\$x\\"\\`.txt"');
});
