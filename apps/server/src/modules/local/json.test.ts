import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs } from './json.ts';

const ok = (raw: string, want: unknown, repaired = true) => {
  const r = parseArgs(raw);
  assert.ok(r.ok, `expected ok for ${raw}: ${!r.ok ? r.error : ''}`);
  if (r.ok) {
    assert.deepEqual(r.value, want);
    assert.equal(r.repaired, repaired, `repaired flag for ${raw}`);
  }
};
const bad = (raw: string, pattern: RegExp) => {
  const r = parseArgs(raw);
  assert.ok(!r.ok, `expected error for ${raw}`);
  if (!r.ok) assert.match(r.error, pattern);
};

test('valid JSON passes untouched', () => {
  ok('{"app":"comfyui"}', { app: 'comfyui' }, false);
  ok('', {}, false);
  ok('  ', {}, false);
});

test('safe repairs', () => {
  ok('{"app": "comfyui",}', { app: 'comfyui' });
  ok('```json\n{"app": "comfyui"}\n```', { app: 'comfyui' });
  ok("{'text': 'Pinbelegung prüfen', 'project': 'vinet-hub'}", { text: 'Pinbelegung prüfen', project: 'vinet-hub' });
  ok('{all: True, x: None, y: False}', { all: true, x: null, y: false });
  ok('{"text": "line one\nline two"}', { text: 'line one\nline two' });
  ok('{"project": "vinet-arm", "task": "fix tests"', { project: 'vinet-arm', task: 'fix tests' });
  ok('{"a": {"b": [1, 2,]}', { a: { b: [1, 2] } });
  ok('{"app": "comfyui"} and then some text', { app: 'comfyui' });
  ok('Arguments: {"app": "homeapp"}', { app: 'homeapp' });
  ok('"app": "homeapp"', { app: 'homeapp' });
  ok('{"n": 1e3, "m": -2.5}', { n: 1000, m: -2.5 }, false);
  ok('{"q": "it\'s"}', { q: "it's" }, false);
  ok("{'q': 'it\\'s'}", { q: "it's" });
  ok('{"path": "C:\\Users\\x"}', { path: 'C:\\Users\\x' });
});

test('a JSON string holding JSON is unwrapped', () => {
  ok(JSON.stringify(JSON.stringify({ app: 'comfyui' })), { app: 'comfyui' });
});

test('cut-off values are not guessed', () => {
  bad('{"project": "vinet-arm", "task": "fix the fail', /cut off/);
  bad('{"project": ', /cut off/);
});

test('non-objects are refused', () => {
  bad('[1, 2]', /object/);
  bad('42', /object/);
});
