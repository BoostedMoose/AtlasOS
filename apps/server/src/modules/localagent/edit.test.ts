import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyEdit, normalise, restore } from './edit.ts';

const src = 'function add(a, b) {\n  return a - b;\n}\n\nfunction sub(a, b) {\n  return a - b;\n}\n';

test('replaces a unique exact match and reports the lines', () => {
  const r = applyEdit(src, 'function add(a, b) {\n  return a - b;', 'function add(a, b) {\n  return a + b;');
  assert.ok(r.ok);
  assert.equal(r.content, src.replace('return a - b;', 'return a + b;'));
  assert.equal(r.firstLine, 1);
  assert.equal(r.lastLine, 2);
});

test('fails clearly when old text is missing', () => {
  const r = applyEdit(src, 'return a * b;', 'return a / b;');
  assert.equal(r.ok, false);
  assert.match((r as { error: string }).error, /not found/);
});

test('fails when old text is not unique and names the lines', () => {
  const r = applyEdit(src, '  return a - b;', '  return 0;');
  assert.equal(r.ok, false);
  assert.match((r as { error: string }).error, /occurs 2 times \(at lines 2, 6\)/);
});

test('replace_all changes every occurrence', () => {
  const r = applyEdit(src, 'a - b', 'b - a', true);
  assert.ok(r.ok);
  assert.equal(r.count, 2);
  assert.ok(!r.content.includes('a - b'));
});

test('rejects empty and no-op edits', () => {
  assert.equal(applyEdit(src, '', 'x').ok, false);
  assert.equal(applyEdit(src, 'add', 'add').ok, false);
});

test('strips line-number prefixes copied from read_file', () => {
  const r = applyEdit(src, '5| function sub(a, b) {\n6|   return a - b;', '5| function sub(a, b) {\n6|   return a - b - 0;');
  assert.ok(r.ok);
  assert.ok(r.content.includes('  return a - b - 0;\n}'));
  assert.ok(r.note?.includes('line-number'));
});

test('tolerates trailing whitespace differences on whole lines', () => {
  const file = 'const x = 1;   \nconst y = 2;\n';
  const r = applyEdit(file, 'const x = 1;\nconst y = 2;\n', 'const x = 10;\nconst y = 2;\n');
  assert.ok(r.ok);
  assert.equal(r.content, 'const x = 10;\nconst y = 2;\n');
});

test('indentation mismatch is not applied but shown', () => {
  const r = applyEdit(src, 'return a - b;\n}\n\nfunction sub', 'x');
  assert.ok(r.ok, 'a substring match without indentation is still exact');
  const miss = applyEdit('if (x) {\n    go();\n}\n', 'if (x) {\n  go();\n}', 'if (y) {\n  go();\n}');
  assert.equal(miss.ok, false);
  assert.match((miss as { error: string }).error, /different indentation/);
  assert.match((miss as { error: string }).error, /2\|     go\(\);/);
});

test('missing text points at the nearest line', () => {
  const r = applyEdit(src, 'function sub(a, b) {\n  return b - a;', 'x');
  assert.equal(r.ok, false);
  assert.match((r as { error: string }).error, /line 5/);
});

test('CRLF files and BOM survive an edit', () => {
  const disk = '\uFEFFline one\r\nline two\r\n';
  const form = normalise(disk);
  assert.equal(form.text, 'line one\nline two\n');
  const r = applyEdit(form.text, 'line two', 'line 2');
  assert.ok(r.ok);
  assert.equal(restore(r.content, form), '\uFEFFline one\r\nline 2\r\n');
});

test('model text with CRLF matches an LF file', () => {
  const r = applyEdit('a\nb\nc\n', 'a\r\nb', 'a\r\nB');
  assert.ok(r.ok);
  assert.equal(r.content, 'a\nB\nc\n');
});
