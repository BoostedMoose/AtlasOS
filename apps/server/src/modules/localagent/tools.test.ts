// The tools on a real scratch folder: ripgrep, the platform shell, path handling, validation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rgPath } from '@vscode/ripgrep';
import type { ToolRequest } from '../../kernel/services.ts';
import { resolvePath, runTool, validate } from './tools.ts';
import type { ToolEnv } from './tools.ts';
import { commandEnv, detectShell } from './shell.ts';
import { tempDir } from '../../testing/temp.ts';

const cwd = tempDir('localagent-tools-');
mkdirSync(join(cwd, 'src'));
writeFileSync(join(cwd, 'src', 'math.ts'), Array.from({ length: 400 }, (_, i) => `export const v${i + 1} = ${i + 1};`).join('\n') + '\n');
writeFileSync(join(cwd, 'src', 'main.ts'), "import { v1 } from './math.ts';\nconsole.log(v1);\n");
const asked: ToolRequest[] = [];
const env = (): ToolEnv => ({
  cwd, signal: new AbortController().signal, shell: detectShell(), env: commandEnv([]), rg: rgPath,
  permit: async (r) => { asked.push(r); return { allow: true }; },
});

test('read_file reads a range with numbered lines and says what is left', async () => {
  const r = await runTool('read_file', { path: 'src/math.ts', start_line: 10, end_line: 12 }, env());
  assert.ok(r.ok);
  assert.equal(r.output, 'src/math.ts lines 10-12 of 400\n10| export const v10 = 10;\n11| export const v11 = 11;\n12| export const v12 = 12;\n[388 more lines; read from line 13 if you need them]');
  const all = await runTool('read_file', { path: 'src/math.ts' }, env());
  assert.match(all.output, /lines 1-250 of 400/);
});

test('find_files and search use ripgrep with project-relative paths', async () => {
  const f = await runTool('find_files', { pattern: '*.ts' }, env());
  assert.equal(f.output, 'src/main.ts\nsrc/math.ts');
  const s = await runTool('search', { pattern: 'v1\\b', path: 'src' }, env());
  assert.ok(s.ok);
  assert.match(s.output, /^src\/main\.ts:1:import \{ v1 \}/m);
  assert.match(s.output, /^src\/math\.ts:1:export const v1 = 1;/m);
  const none = await runTool('search', { pattern: 'nothing-like-this' }, env());
  assert.equal(none.output, 'No matches.');
  const bad = await runTool('search', { pattern: '(' }, env());
  assert.equal(bad.ok, false);
  assert.match(bad.output, /literal: true/);
});

test('list_dir', async () => {
  const r = await runTool('list_dir', {}, env());
  assert.match(r.output, /^\.\/\nsrc\//);
});

test('run_command returns the exit code and trims long output', async () => {
  const shell = detectShell();
  const fail = await runTool('run_command', { command: shell.kind === 'powershell' ? 'Write-Output hello; exit 3' : 'echo hello; exit 3' }, env());
  assert.equal(fail.ok, false);
  assert.match(fail.output, /^exit code 3, [\d.]+ s\nhello$/);
  const native = await runTool('run_command', { command: 'node -e "process.exit(2)"' }, { ...env(), env: commandEnv([join(import.meta.dirname, '../../../../../.tools/node')]) });
  assert.match(native.output, /^exit code 2/);
  const long = await runTool('run_command', { command: 'node -e "for (let i = 0; i < 5000; i++) console.log(\'line \' + i)"' }, { ...env(), env: commandEnv([join(import.meta.dirname, '../../../../../.tools/node')]) });
  assert.ok(long.ok);
  assert.ok(long.output.length < 7600, `length ${long.output.length}`);
  assert.match(long.output, /line 0\n/);
  assert.match(long.output, /line 4999$/);
  assert.match(long.output, /lines \(\d+ characters\) omitted/);
  assert.equal(asked.at(-1)!.kind, 'shell');
});

test('run_command ends a command that runs too long', async () => {
  const shell = detectShell();
  const r = await runTool('run_command', { command: shell.kind === 'powershell' ? 'Start-Sleep -Seconds 30' : 'sleep 30', timeout_seconds: 5 }, env());
  assert.equal(r.ok, false);
  assert.match(r.output, /timed out after 5 s/);
});

test('paths: relative, leading slash on Windows, outside the project', () => {
  assert.equal(resolvePath(cwd, 'src/a.ts'), join(cwd, 'src', 'a.ts'));
  if (process.platform === 'win32') assert.equal(resolvePath(cwd, '/src/a.ts'), join(cwd, 'src', 'a.ts'));
  assert.equal(resolvePath(cwd, '../x.ts'), join(cwd, '..', 'x.ts'));
});

test('validate coerces what is clearly meant and explains what is missing', () => {
  assert.deepEqual(validate('read_file', { path: 'a', start_line: '5' }), { args: { path: 'a', start_line: 5 } });
  assert.match((validate('edit_file', { path: 'a' }) as { error: string }).error, /needs "old_text" and "new_text"/);
  assert.match((validate('nope', {}) as { error: string }).error, /no tool "nope"/);
  assert.deepEqual(validate('edit_file', { path: 'a', old_text: 'x', new_text: '' }), { args: { path: 'a', old_text: 'x', new_text: '' } });
});
