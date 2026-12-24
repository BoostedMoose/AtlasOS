import { test } from 'node:test';
import assert from 'node:assert/strict';
import { complete, earlier, inFolder, wordAt } from './typing.ts';

const here = [{ name: 'src', dir: true }, { name: 'source notes.md', dir: false }, { name: 'README.md', dir: false }, { name: '.git', dir: true }, { name: 'my files', dir: true }];
const tab = (text: string, caseless = false) => { const r = complete(text, text.length, here, caseless); return [r.text, r.choices.map((c) => c.name)]; };

test('Tab finishes a name, a folder stays open, blanks get quotes', () => {
  assert.deepEqual(tab('cat REA'), ['cat README.md ', []]);
  assert.deepEqual(tab('cd sr'), ['cd src/', []]);
  assert.deepEqual(tab('cat s'), ['cat s', ['src', 'source notes.md']]);
  assert.deepEqual(tab('cat so'), ['cat "source notes.md" ', []]);
  assert.deepEqual(tab('cd "my'), ['cd "my files/', []]);
  assert.deepEqual(tab('cd a\\my'), ['cd "a\\my files\\', []]);
  assert.deepEqual(tab('cat rea'), ['cat rea', []]);
  assert.deepEqual(tab('cat rea', true), ['cat README.md ', []]);
  assert.deepEqual(tab('cd '), ['cd ', ['src', 'source notes.md', 'README.md', 'my files']]);
  assert.deepEqual(tab('cd .g'), ['cd .git/', []]);
});

test('the word at the cursor, also in the middle of a line', () => {
  assert.deepEqual(wordAt('cat src/a | wc', 9), { start: 4, word: 'src/a', quote: '' });
  assert.deepEqual(wordAt("cat 'a b/c", 10), { start: 4, word: 'a b/c', quote: "'" });
  assert.deepEqual(complete('cat REA | wc', 7, here, false), { text: 'cat README.md  | wc', caret: 14, choices: [] });
});

test('earlier commands: newest first, each once', () => {
  assert.deepEqual(earlier(['a', 'b', 'a', 'c'].map((command) => ({ command }))), ['c', 'a', 'b']);
});

test('a task runs in its own folder', () => {
  assert.equal(inFolder('npm run test', 'C:\\w', 'C:/w/', 'powershell'), 'npm run test');
  assert.equal(inFolder('npm run test', "C:\\it's", 'C:\\w', 'powershell'), "Set-Location -LiteralPath 'C:\\it''s'; npm run test");
  assert.equal(inFolder('make all', "/it's", '/w', 'bash'), "cd '/it'\\''s' && make all");
});
