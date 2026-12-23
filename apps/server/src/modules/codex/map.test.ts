import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { approvalAnswer, approvalToTool, gaugesFromRateLimits, mapItem, mergeRateLimits, turnErrorText, windowLabel } from './map.ts';
import { childEnv, resolveCodex } from './rpc.ts';

const cwd = resolve('/work/proj');

test('agent messages and reasoning become assistant and thinking items', () => {
  assert.deepEqual(mapItem({ type: 'agentMessage', id: 'a', text: 'Done.' }, cwd), { type: 'assistant', text: 'Done.' });
  assert.deepEqual(mapItem({ type: 'reasoning', id: 'r', summary: ['First', 'Second'], content: [] }, cwd), { type: 'thinking', text: 'First\n\nSecond' });
  assert.deepEqual(mapItem({ type: 'reasoning', id: 'r', summary: [], content: ['raw'] }, cwd), { type: 'thinking', text: 'raw' });
  assert.equal(mapItem({ type: 'userMessage', id: 'u', content: [] }, cwd), null);
  assert.equal(mapItem({ type: 'somethingNew', id: 'x' }, cwd), null);
});

test('command executions map to shell tool items, updated in place', () => {
  const started = mapItem({
    type: 'commandExecution', id: 'c1', command: 'type notes.txt', cwd, status: 'inProgress', aggregatedOutput: null, exitCode: null,
    commandActions: [{ type: 'read', command: 'type notes.txt', name: 'notes.txt', path: 'notes.txt' }],
  }, cwd, 'partial');
  assert.equal(started?.type, 'tool');
  assert.equal(started?.tool?.name, 'shell');
  assert.equal(started?.tool?.status, 'running');
  assert.deepEqual(started?.tool?.input, { command: 'type notes.txt', cwd });
  assert.equal(started?.tool?.output, 'partial');
  assert.deepEqual(started?.tool?.files, [join(cwd, 'notes.txt')]);

  const failed = mapItem({ type: 'commandExecution', id: 'c1', command: 'npm test', cwd, status: 'completed', aggregatedOutput: 'boom', exitCode: 1, commandActions: [] }, cwd);
  assert.equal(failed?.tool?.status, 'error');
  assert.match(failed?.tool?.output ?? '', /boom\n\(exit code 1\)/);

  const declined = mapItem({ type: 'commandExecution', id: 'c2', command: 'rm x', cwd, status: 'declined', aggregatedOutput: null, exitCode: null, commandActions: [] }, cwd);
  assert.equal(declined?.tool?.status, 'denied');
});

test('file changes carry absolute files and the diff', () => {
  const m = mapItem({
    type: 'fileChange', id: 'f1', status: 'completed',
    changes: [{ path: 'src/a.ts', kind: { type: 'update', move_path: null }, diff: '@@ -1 +1 @@\n-a\n+b' }, { path: join(cwd, 'b.md'), kind: { type: 'add' }, diff: 'hello' }],
  }, cwd);
  assert.equal(m?.tool?.name, 'apply_patch');
  assert.equal(m?.tool?.status, 'ok');
  assert.deepEqual(m?.tool?.files, [join(cwd, 'src', 'a.ts'), join(cwd, 'b.md')]);
  assert.deepEqual(m?.tool?.input, { changes: [{ path: join(cwd, 'src', 'a.ts'), kind: 'update', add: 1, del: 1 }, { path: join(cwd, 'b.md'), kind: 'add', add: 1, del: 0 }] });
  assert.match(m?.tool?.output ?? '', /\+b/);
});

test('command approval becomes a shell ToolRequest with the command', () => {
  const t = approvalToTool('item/commandExecution/requestApproval', {
    kind: 'command', threadId: 't', turnId: 'u', itemId: 'c1', startedAtMs: 1, environmentId: null, command: 'npm install left-pad', cwd, reason: 'needs network',
  }, cwd);
  assert.equal(t.kind, 'shell');
  assert.equal(t.name, 'shell');
  assert.equal(t.command, 'npm install left-pad');
  assert.deepEqual(t.input, { command: 'npm install left-pad', cwd, reason: 'needs network' });
  assert.deepEqual(approvalAnswer('item/commandExecution/requestApproval', true, {}), { decision: 'accept' });
  assert.deepEqual(approvalAnswer('item/commandExecution/requestApproval', false, {}), { decision: 'decline' });
});

test('file change approval takes absolute files from the announced item', () => {
  const known = { type: 'fileChange', id: 'f1', status: 'inProgress', changes: [{ path: 'notes.txt', kind: { type: 'add' }, diff: 'x' }] };
  const t = approvalToTool('item/fileChange/requestApproval', { threadId: 't', turnId: 'u', itemId: 'f1', startedAtMs: 1, reason: null }, cwd, known);
  assert.equal(t.kind, 'edit');
  assert.deepEqual(t.files, [join(cwd, 'notes.txt')]);
  const noItem = approvalToTool('item/fileChange/requestApproval', { threadId: 't', turnId: 'u', itemId: 'f2', startedAtMs: 1, grantRoot: '/elsewhere' }, cwd);
  assert.deepEqual(noItem.files, ['/elsewhere']);
  assert.deepEqual(approvalAnswer('item/fileChange/requestApproval', false, {}), { decision: 'decline' });
});

test('legacy approvals and permission requests', () => {
  const exec = approvalToTool('execCommandApproval', { conversationId: 't', callId: 'c', approvalId: null, command: ['git', 'push'], cwd, reason: null, parsedCmd: [] }, cwd);
  assert.equal(exec.command, 'git push');
  assert.deepEqual(approvalAnswer('execCommandApproval', false, {}, 'no'), { decision: { denied: { rejection: 'no' } } });
  const patch = approvalToTool('applyPatchApproval', { conversationId: 't', callId: 'c', fileChanges: { 'a.txt': { type: 'add', content: '' } }, reason: null, grantRoot: null }, cwd);
  assert.deepEqual(patch.files, [join(cwd, 'a.txt')]);

  const net = approvalToTool('item/permissions/requestApproval', { threadId: 't', turnId: 'u', itemId: 'p', cwd, reason: 'download', permissions: { network: { enabled: true }, fileSystem: null } }, cwd);
  assert.equal(net.kind, 'network');
  assert.deepEqual(approvalAnswer('item/permissions/requestApproval', true, { permissions: { network: { enabled: true }, fileSystem: null } }), { permissions: { network: { enabled: true } }, scope: 'turn' });
  assert.deepEqual(approvalAnswer('item/permissions/requestApproval', false, {}), { permissions: {}, scope: 'turn' });
  const write = approvalToTool('item/permissions/requestApproval', { threadId: 't', turnId: 'u', itemId: 'p', cwd, reason: null, permissions: { network: null, fileSystem: { read: null, write: ['../other'] } } }, cwd);
  assert.equal(write.kind, 'edit');
  assert.deepEqual(write.files, [resolve(cwd, '../other')]);
});

test('rate limits become gauges per window', () => {
  const resp = {
    rateLimits: { limitId: 'codex', limitName: null, primary: { usedPercent: 36, windowDurationMins: 43200, resetsAt: 1798407529 }, secondary: null },
    rateLimitsByLimitId: {
      codex: { limitId: 'codex', limitName: null, primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1700000000 }, secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: null } },
      other: { limitId: 'other', limitName: 'Spark', primary: { usedPercent: 5, windowDurationMins: 300, resetsAt: null }, secondary: null },
    },
  };
  assert.deepEqual(gaugesFromRateLimits(resp, 7), [
    { provider: 'codex', window: '5h', usedPct: 12, resetsAt: 1700000000000, seenAt: 7 },
    { provider: 'codex', window: 'week', usedPct: 40, seenAt: 7 },
    { provider: 'codex', window: 'Spark 5h', usedPct: 5, seenAt: 7 },
  ]);
  assert.deepEqual(gaugesFromRateLimits({ rateLimits: resp.rateLimits, rateLimitsByLimitId: null }, 7), [
    { provider: 'codex', window: 'month', usedPct: 36, resetsAt: 1798407529000, seenAt: 7 },
  ]);
  assert.deepEqual([windowLabel(300), windowLabel(1440), windowLabel(10080), windowLabel(43200), windowLabel(90), windowLabel(null)], ['5h', '1d', 'week', 'month', '90m', 'window']);
});

test('a sparse limits update keeps what it does not mention', () => {
  const last = { rateLimits: null, rateLimitsByLimitId: { codex: { limitId: 'codex', limitName: null, primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: 5 }, secondary: { usedPercent: 3, windowDurationMins: 10080, resetsAt: 9 } } } };
  const merged = mergeRateLimits(last, { limitId: 'codex', primary: { usedPercent: 20, windowDurationMins: 300, resetsAt: 6 }, secondary: null });
  const g = gaugesFromRateLimits(merged, 1);
  assert.deepEqual(g.map((x) => [x.window, x.usedPct]), [['5h', 20], ['week', 3]]);
});

test('failed turns explain themselves', () => {
  assert.equal(turnErrorText({ status: 'completed', error: null }), undefined);
  assert.equal(turnErrorText({ status: 'interrupted', error: null }), undefined);
  assert.equal(turnErrorText({ status: 'failed', error: { message: 'Usage limit reached', additionalDetails: 'try later' } }), 'Usage limit reached (try later)');
});

test('the child environment carries no API keys', () => {
  const env = childEnv({ PATH: '/bin', OPENAI_API_KEY: 'x', OPENAI_BASE_URL: 'y', CODEX_API_KEY: 'z', ANTHROPIC_API_KEY: 'a', HOME: '/h' });
  assert.equal(env.OPENAI_API_KEY, undefined);
  assert.equal(env.OPENAI_BASE_URL, undefined);
  assert.equal(env.CODEX_API_KEY, undefined);
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.match(env.PATH!, /^\/bin/);
  assert.equal(env.HOME, '/h');
});

test('a bare command name is spawned as is', () => {
  assert.deepEqual(resolveCodex('codex-not-installed-anywhere'), { file: 'codex-not-installed-anywhere', args: [], shell: false });
  assert.deepEqual(resolveCodex('/opt/x/bin/codex.js'), { file: process.execPath, args: ['/opt/x/bin/codex.js'], shell: false });
});
