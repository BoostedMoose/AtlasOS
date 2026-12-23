import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Session } from '@atlas/protocol';
import type { ModuleContext } from '../../kernel/module.ts';
import { Db } from '../../kernel/db.ts';
import { Store } from '../../kernel/store.ts';
import { Observer, observedId } from './observer.ts';
import { tempDir } from '../../testing/temp.ts';

const uuid = '0a1b2c3d-1111-4222-8333-444455556666';

function world(entrypoint = 'claude-vscode') {
  const dir = tempDir('observer-');
  const root = join(dir, 'projects');
  mkdirSync(join(root, 'p'), { recursive: true });
  const file = join(root, 'p', `${uuid}.jsonl`);
  let n = 0;
  const line = (type: string, content: unknown) => `${JSON.stringify({ type, uuid: `u${++n}`, sessionId: uuid, cwd: 'C:/dev/demo', entrypoint, timestamp: new Date().toISOString(), message: { role: type, content } })}\n`;
  const write = (type: string, content: unknown) => {
    appendFileSync(file, line(type, content));
    utimesSync(file, new Date(), new Date(Date.now() + n)); // the clock is a mocked one
  };
  writeFileSync(file, '');
  write('user', 'Fix the parser');
  write('assistant', [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }]);
  const store = new Store(new Db(join(dir, 't.db')));
  const agents = {
    observe: (s: Session) => { const next = { ...s, controllable: false, updatedAt: s.updatedAt ?? Date.now() }; store.saveSession(next, next.updatedAt); return next; },
    observeItem() {},
  };
  const ctx = { store, use: (name: string) => (name === 'agents' ? agents : undefined), log: { info() {}, warn: (...a: unknown[]) => assert.fail(a.join(' ')), error() {} } } as unknown as ModuleContext;
  const o = new Observer(ctx, root, new Set());
  o.scan(true);
  const hook = (name: string, over: Record<string, unknown> = {}) => o.hook({ hook_event_name: name, session_id: uuid, transcript_path: file, cwd: 'C:/dev/demo', ...over });
  const wait = (ms: number) => { mock.timers.setTime(Date.now() + ms); o.scan(false); };
  return { store, o, hook, wait, write, items: () => [...store.attention.values()], session: () => store.sessions.get(observedId(uuid))! };
}

test.beforeEach(() => mock.timers.enable({ apis: ['Date'], now: Date.now() }));
test.afterEach(() => mock.timers.reset());

test('a session in VS Code that waits for approval is listed after a moment, without buttons, until it moves on', () => {
  const w = world();
  w.hook('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test' } });
  w.hook('Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
  assert.equal(w.session().state, 'waiting');
  w.wait(10_000);
  assert.equal(w.items().length, 0, 'someone at the keyboard answers first');
  w.wait(11_000);
  const [a] = w.items();
  assert.deepEqual([a.kind, a.level, a.options, a.session], ['permission', 1, [], observedId(uuid)]);
  assert.match(a.title, /waits for your approval$/);
  assert.match(a.detail!, /^Bash: npm test\n[\s\S]*Answer it in VS Code \(C:\/dev\/demo\)/);
  // allowed: the result of the call arrives, no hook tells
  w.write('user', [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }]);
  w.wait(2000);
  assert.equal(w.items().length, 0);
  assert.equal(w.session().state, 'running');
});

test('a question with choices is listed; the next prompt or the end of the session settles it', () => {
  const w = world('cli');
  w.hook('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Which database?' }] } });
  w.hook('Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission' });
  w.wait(21_000);
  const [a] = w.items();
  assert.equal(a.kind, 'question');
  assert.match(a.detail!, /^Which database\?\n\nAnswer it in its terminal/);
  w.hook('SessionEnd');
  assert.equal(w.items().length, 0);
});

test('a turn that ends with a question is listed when nobody answers; one that is simply done is not', () => {
  const w = world();
  w.write('assistant', [{ type: 'text', text: 'All tests pass now.' }]);
  w.hook('Stop');
  w.hook('Notification', { notification_type: 'idle_prompt' });
  w.wait(30_000);
  assert.equal(w.items().length, 0);
  w.hook('UserPromptSubmit', { prompt: 'and the docs' });
  w.write('assistant', [{ type: 'text', text: 'Done. Should I publish them?' }]);
  w.hook('Notification', { notification_type: 'idle_prompt' });
  w.wait(30_000);
  assert.match(w.items()[0].detail!, /^Done\. Should I publish them\?/);
  w.hook('UserPromptSubmit', { prompt: 'yes' });
  assert.equal(w.items().length, 0);
});

test('a session run by a program is not reported, and a restart keeps the time of the last activity', () => {
  const w = world('sdk-ts');
  w.hook('Notification', { notification_type: 'permission_prompt' });
  w.wait(60_000);
  assert.equal(w.items().length, 0);
  const seen = w.session().updatedAt;
  assert.ok(Math.abs(seen - (Date.now() - 60_000)) < 5000, 'when it last did something, not when it was looked at');
});
