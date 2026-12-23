import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { toolKind, toolRequest } from './tools.ts';
import { childEnv } from './provider.ts';

const cwd = resolve('/work/project');

test('tool kinds', () => {
  for (const n of ['Read', 'Glob', 'Grep']) assert.equal(toolKind(n), 'read');
  for (const n of ['Edit', 'Write', 'NotebookEdit']) assert.equal(toolKind(n), 'edit');
  for (const n of ['Bash', 'PowerShell']) assert.equal(toolKind(n), 'shell');
  for (const n of ['WebFetch', 'WebSearch']) assert.equal(toolKind(n), 'network');
  for (const n of ['Agent', 'Task', 'TodoWrite', 'mcp__x__y', 'ExitPlanMode', 'Skill']) assert.equal(toolKind(n), 'other');
});

test('files are absolute, relative paths resolve against the working directory', () => {
  assert.deepEqual(toolRequest('Edit', { file_path: 'src/a.ts', old_string: 'a', new_string: 'b' }, cwd).files, [resolve(cwd, 'src/a.ts')]);
  const abs = resolve('/elsewhere/b.txt');
  assert.deepEqual(toolRequest('Write', { file_path: abs, content: '' }, cwd).files, [abs]);
  assert.deepEqual(toolRequest('NotebookEdit', { notebook_path: 'n.ipynb', new_source: '' }, cwd).files, [resolve(cwd, 'n.ipynb')]);
  assert.deepEqual(toolRequest('Grep', { pattern: 'x' }, cwd).files, [cwd]);
  assert.deepEqual(toolRequest('Glob', { pattern: '*.ts', path: 'src' }, cwd).files, [resolve(cwd, 'src')]);
  assert.equal(toolRequest('WebFetch', { url: 'https://example.com', prompt: 'x' }, cwd).files, undefined);
});

test('shell calls carry their command', () => {
  const r = toolRequest('Bash', { command: 'npm test', description: 'run tests' }, cwd);
  assert.equal(r.kind, 'shell');
  assert.equal(r.command, 'npm test');
  assert.equal(toolRequest('PowerShell', { command: 'Get-ChildItem' }, cwd).command, 'Get-ChildItem');
  assert.equal(toolRequest('Read', { file_path: 'a' }, cwd).command, undefined);
});

test('the child environment has no API keys and no parent session', () => {
  const env = childEnv({
    PATH: '/bin', ANTHROPIC_API_KEY: 'k', ANTHROPIC_AUTH_TOKEN: 't', CLAUDE_CODE_USE_BEDROCK: '1',
    CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'x', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CONFIG_DIR: '/c', CLAUDE_CODE_MAX_OUTPUT_TOKENS: '9',
  });
  assert.match(env.PATH!, /^\/bin/);
  for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT']) assert.equal(env[k], undefined, k);
  assert.equal(env.CLAUDE_CONFIG_DIR, '/c');
  assert.equal(env.CLAUDE_CODE_MAX_OUTPUT_TOKENS, '9');
});
