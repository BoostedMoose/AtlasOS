import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fullPath, localPath, parseEslint, parseTests, parseTsc, summarize, took } from './results.ts';
import { COLOUR, ESLINT, SPEC, TAP, TSC, TSC_LONG } from './samples.ts';

test('node:test, spec and TAP, with and without colours: the same counts and failures', () => {
  for (const [name, out] of Object.entries({ SPEC, COLOUR, TAP })) {
    const t = summarize(out)!.tests!;
    assert.deepEqual([t.total, t.passed, t.failed, t.skipped], [4, 1, 2, 1], name);
    assert.ok(t.ms! > 50, name);
    assert.deepEqual(t.failures.map((f) => [f.name, f.message, f.line]), [
      ["it's wrong # by one", 'Expected values to be strictly equal:\n2 !== 1', 7], ['opens', 'boom: no file', 10],
    ], name);
    assert.ok(t.failures.every((f) => f.file!.replaceAll('\\', '/').endsWith('t/arm.test.mjs')), name);
  }
});

test('several runs in one command are added up; a run that was stopped has no result', () => {
  const t = parseTests(`${SPEC}\n${SPEC}`)!;
  assert.deepEqual([t.total, t.passed, t.failed, t.failures.length], [8, 2, 4, 4]);
  assert.equal(parseTests(SPEC.slice(0, SPEC.indexOf('ℹ pass'))), undefined);
  assert.equal(parseTests('all tests pass 5'), undefined);
});

test('tsc, short and long form', () => {
  for (const [name, out] of Object.entries({ TSC, TSC_LONG })) {
    const p = summarize(out)!.problems!;
    assert.deepEqual(p.map((x) => [x.file, x.line, x.col, x.code, x.level]), [
      ['src/arm.ts', 1, 57, 'TS2322', 'error'], ['src/arm.ts', 2, 1, 'TS2304', 'error'], ['src/arm.ts', 3, 41, 'TS2322', 'error'], ['src/arm.ts', 4, 5, 'TS2322', 'error'],
    ], name);
    assert.equal(p[1].message, "Cannot find name 'foo'.");
    assert.match(p[3].message, /^Type '.*'\.\n {2}Types of parameters 'a' and 'a' are incompatible\.\n[\s\S]*Type 'number' is not assignable to type 'string'\.$/, name);
  }
  assert.deepEqual(parseTsc('see (1,2): error handling\nerror TS18003: No inputs were found'), []);
});

test('ESLint: file, rule, warnings after errors', () => {
  assert.deepEqual(parseEslint(ESLINT).map((x) => [x.file, x.line, x.level, x.message, x.code]), [
    ['/work/robot/src/arm.js', 1, 'error', "'steps' is defined but never used", 'no-unused-vars'],
    ['/work/robot/src/arm.js', 12, 'warning', 'Unexpected console statement', 'no-console'],
    ['/work/robot/src/grip.js', 3, 'error', 'Parsing error: Unexpected token }', undefined],
  ]);
  assert.deepEqual(summarize(ESLINT)!.problems!.map((x) => x.level), ['error', 'error', 'warning']);
});

test('other output has no summary', () => {
  assert.equal(summarize('hello\n  1:2 error of measurement\nerror: something'), undefined);
  assert.equal(summarize(''), undefined);
});

test('paths and times', () => {
  assert.equal(localPath('file:///C:/a%20b/x.ts'), 'C:/a b/x.ts');
  assert.equal(localPath('file:///home/x.ts'), '/home/x.ts');
  assert.equal(fullPath('C:\\work\\robot', 'src/arm.ts'), 'C:\\work\\robot\\src\\arm.ts');
  assert.equal(fullPath('/work/robot/app', '../src/./arm.ts'), '/work/robot/src/arm.ts');
  assert.equal(fullPath('/work', 'C:/x.ts'), 'C:/x.ts');
  assert.deepEqual([took(420), took(12_300), took(185_000), took(119_800), took(3_720_000)], ['0.4 s', '12 s', '3 min 5 s', '2 min 0 s', '1 h 2 min']);
});
