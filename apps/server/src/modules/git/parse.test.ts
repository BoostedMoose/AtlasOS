// Patches and lists of git, read from text: the odd cases git's format has.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groups, parseNumstat, parsePatch, parseStatus, unquote } from './parse.ts';

const L = { perFile: 1000, total: 10_000, files: 100, line: 500 };
const lines = (...l: string[]) => `${l.join('\n')}\n`;

test('a hunk becomes lines with their numbers on both sides', () => {
  const d = parsePatch(lines('diff --git a/x.ts b/x.ts', 'index 1..2 100644', '--- a/x.ts', '+++ b/x.ts', '@@ -10,3 +10,4 @@ function f() {', ' a', '-b', '+B', '+C', ' d'), L);
  assert.deepEqual([d.files.length, d.added, d.deleted, d.truncated], [1, 2, 1, false]);
  const [f] = d.files;
  assert.equal(f.hunks[0].header, 'function f() {');
  assert.deepEqual(f.hunks[0].lines, [
    { type: 'context', text: 'a', old: 10, new: 10 }, { type: 'del', text: 'b', old: 11 }, { type: 'add', text: 'B', new: 11 }, { type: 'add', text: 'C', new: 12 }, { type: 'context', text: 'd', old: 12, new: 13 },
  ]);
});

test('lines of a file that look like the head of a diff stay lines', () => {
  const d = parsePatch(lines('diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -1,2 +1,2 @@', '--- a/old', '-@@ -1 +1 @@', '+++ b/new', '+diff --git a/y b/y', 'diff --git a/z b/z', '--- a/z', '+++ b/z', '@@ -1 +1 @@', '-1', '+2'), L);
  assert.deepEqual(d.files.map((f) => [f.path, f.added, f.deleted]), [['x', 2, 2], ['z', 1, 1]]);
  assert.deepEqual(d.files[0].hunks[0].lines.map((l) => l.text), ['-- a/old', '@@ -1 +1 @@', '++ b/new', 'diff --git a/y b/y']);
});

test('new, deleted, renamed, binary files and changed modes', () => {
  const d = parsePatch(lines(
    'diff --git a/new b/new', 'new file mode 100755', 'index 0..1', '--- /dev/null', '+++ b/new', '@@ -0,0 +1 @@', '+x',
    'diff --git a/gone b/gone', 'deleted file mode 100644', '--- a/gone', '+++ /dev/null', '@@ -1 +0,0 @@', '-x',
    'diff --git a/old name.txt b/new name.txt', 'similarity index 100%', 'rename from old name.txt', 'rename to new name.txt',
    'diff --git a/p.png b/p.png', 'index 1..2 100644', 'Binary files a/p.png and b/p.png differ',
    'diff --git a/run.sh b/run.sh', 'old mode 100644', 'new mode 100755',
  ), L);
  assert.deepEqual(d.files.map((f) => [f.path, f.state, f.oldPath, f.binary]), [
    ['new', 'added', undefined, undefined], ['gone', 'deleted', undefined, undefined], ['new name.txt', 'renamed', 'old name.txt', undefined], ['p.png', 'modified', undefined, true], ['run.sh', 'modified', undefined, undefined],
  ]);
  assert.match(d.files[0].note!, /executable/);
  assert.match(d.files[4].note!, /from normal file to executable/);
});

test('no line break at the end, and line endings that changed', () => {
  const d = parsePatch(lines('diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -1 +1 @@', '-a', '\\ No newline at end of file', '+a', 'diff --git a/y b/y', '--- a/y', '+++ b/y', '@@ -1 +1 @@', '-a\r', '+a'), L);
  assert.deepEqual(d.files[0].hunks[0].lines, [{ type: 'del', text: 'a', old: 1, noEol: true }, { type: 'add', text: 'a', new: 1 }]);
  assert.match(d.files[1].note!, /CRLF to LF/);
});

test('names with quotes and letters git writes as numbers', () => {
  assert.equal(unquote('"a\\tb\\"c\\303\\244"'), 'a\tb"cä');
  assert.equal(unquote('plain'), 'plain');
  const d = parsePatch(lines('diff --git "a/q\\"x" "b/q\\"x"', '--- "a/q\\"x"', '+++ "b/q\\"x"', '@@ -1 +1 @@', '-1', '+2'), L);
  assert.equal(d.files[0].path, 'q"x');
});

test('over the limits everything is still counted, and the cut is said', () => {
  const big = Array.from({ length: 50 }, (_, i) => `+${i}`);
  const text = lines('diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -0,0 +1,50 @@', ...big, 'diff --git a/y b/y', '--- a/y', '+++ b/y', '@@ -1 +1 @@', '-1', '+2');
  const d = parsePatch(text, { ...L, perFile: 10 });
  assert.equal(d.files[0].hunks[0].lines.length, 10);
  assert.deepEqual([d.files[0].added, d.files[0].truncated, d.files[1].truncated, d.truncated], [50, true, undefined, true]);
  const one = parsePatch(text, { ...L, files: 1 });
  assert.deepEqual([one.files.length, one.more, one.added], [1, 1, 51]);
  const long = parsePatch(lines('diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -0,0 +1 @@', `+${'y'.repeat(900)}`), L);
  assert.deepEqual([long.files[0].hunks[0].lines[0].text.length, long.files[0].hunks[0].lines[0].cut], [500, true]);
});

test('the combined diff of a conflict', () => {
  const d = parsePatch(lines('diff --cc x', 'index 1,2..0', '--- a/x', '+++ b/x', '@@@ -1,1 -1,1 +1,5 @@@', '++<<<<<<< HEAD', ' +ours', '++=======', '+ theirs', '++>>>>>>> other', 'diff --git a/y b/y', '--- a/y', '+++ b/y', '@@ -1 +1 @@', '-1', '+2'), L);
  assert.deepEqual(d.files.map((f) => [f.path, f.state, f.added]), [['x', 'conflict', 5], ['y', 'modified', 1]]);
});

test('status, numbers and groups', () => {
  const s = parseStatus(['# branch.oid abc', '# branch.head main', '# branch.upstream origin/main', '# branch.ab +2 -3', '1 M. N... 100644 100644 100644 1 2 a b.txt', '2 R. N... 100644 100644 100644 1 2 R100 new.txt', 'old.txt', 'u UU N... 1 2 3 4 5 6 7 clash.txt', '? new file', ''].join('\0'));
  assert.deepEqual([s.branch, s.upstream, s.ahead, s.behind], ['main', 'origin/main', 2, 3]);
  assert.deepEqual(s.entries.map((e) => [e.path, e.oldPath, e.index, e.conflict, e.untracked]), [['a b.txt', undefined, 'M', undefined, undefined], ['new.txt', 'old.txt', 'R', undefined, undefined], ['clash.txt', undefined, 'U', true, undefined], ['new file', undefined, '.', undefined, true]]);
  assert.equal(parseStatus('# branch.oid abc\0# branch.head x\0# branch.upstream origin/x\0').upstreamGone, true);
  assert.deepEqual([...parseNumstat('1\t2\ta\0-\t-\tp.png\x000\t0\t\0old\0new\0')], [['a', { added: 1, deleted: 2, binary: false }], ['p.png', { added: 0, deleted: 0, binary: true }], ['new', { added: 0, deleted: 0, binary: false, oldPath: 'old' }]]);
  assert.deepEqual(groups('a\0b\0c\0d\0\n', 2), [['a', 'b'], ['c', 'd']]);
});
