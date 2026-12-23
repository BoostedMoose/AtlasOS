import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answersOf, inputOf, pathIn, whatOf } from './approvaltext.ts';

test('a path is short inside the folder and whole outside of it', () => {
  assert.equal(pathIn('C:\\dev\\demo', 'c:\\dev\\demo\\src\\a.ts'), 'src/a.ts');
  assert.equal(pathIn('/dev/demo', '/dev/demo2/a.ts'), '/dev/demo2/a.ts');
  assert.equal(pathIn(undefined, '/x/a.ts'), '/x/a.ts');
});

test('what is asked for fits in one line', () => {
  assert.equal(whatOf({ title: 'Run: Bash', data: { tool: 'Bash', command: 'git add .\n  git push' } }), 'git add . git push');
  assert.equal(whatOf({ title: 'Run: Edit', data: { tool: 'Edit', cwd: '/dev/demo', input: { file_path: '/dev/demo/a.ts' } } }), 'Edit a.ts');
  assert.equal(whatOf({ title: 'Run: WebFetch', data: { tool: 'WebFetch', input: { url: 'https://a.b' } } }), 'WebFetch https://a.b');
  assert.equal(whatOf({ title: 'Atlas wants to start Claude in demo', data: { coreRequest: true, params: { task: 'Fix it', model: 'haiku' } } }), 'Start Claude in demo: Fix it');
  assert.equal(whatOf({ title: 'Atlas wants to delete a file or folder of a place', data: { coreRequest: true, params: { path: 'C:\\dev\\stuff\\demo' } } }), 'Delete stuff/demo');
  assert.equal(whatOf({ title: 'Atlas wants to delete a file or folder for good', data: { coreRequest: true, params: { path: '/dev/a.txt', forever: true } } }), 'Delete for good: dev/a.txt');
  assert.equal(whatOf({ title: 'Atlas wants to rename a file', data: { coreRequest: true, params: { path: '/dev/a.txt', name: 'b.txt' } } }), 'Rename dev/a.txt → b.txt');
  assert.equal(whatOf({ title: 'Something else' }), 'Something else');
});

test('an edit shows both sides, another tool its input, a command nothing twice', () => {
  assert.equal(inputOf({ input: { file_path: 'a', old_string: 'x', new_string: 'y\nz' } }), '- x\n+ y\n+ z');
  assert.equal(inputOf({ input: { file_path: 'a', content: 'new' } }), 'new');
  assert.equal(inputOf({ input: { command: 'ls', description: 'List' } }), undefined);
  assert.equal(inputOf(undefined), undefined);
});

test('the answers are yes, no and what lies between', () => {
  const r = answersOf([{ id: 'allow', label: 'Allow', style: 'primary' }, { id: 'session', label: 'Allow for this session' }, { id: 'free', label: 'Free hand' }, { id: 'deny', label: 'Deny', style: 'danger' }]);
  assert.deepEqual([r.yes?.id, r.no?.id, r.more.map((o) => o.id)], ['allow', 'deny', ['session', 'free']]);
  assert.equal(answersOf([{ id: 'deny', label: 'Deny' }]).yes, undefined);
});
