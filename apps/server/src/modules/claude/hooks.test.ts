import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { HOOK_EVENTS, inspect, install, remove, status } from './hooks.ts';
import { tempDir } from '../../testing/temp.ts';

const url = 'http://127.0.0.1:4805/api/claude/hook';

function scratch() {
  const dir = tempDir('atlas-hooks-');
  return { dir, file: join(dir, 'settings.json'), backups: join(dir, 'backups'), done: () => rmSync(dir, { recursive: true, force: true }) };
}

const fixture = {
  model: 'opus',
  permissions: { allow: ['Bash(npm test)'], deny: [] },
  hooks: {
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo pre' }] }],
    Stop: [{ hooks: [{ type: 'command', command: 'notify-send done', timeout: 5 }] }],
    PostToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'prettier --write' }] }],
  },
  statusLine: { type: 'command', command: 'echo hi' },
};

test('install twice, remove: the file means what it meant before', () => {
  const s = scratch();
  try {
    const original = JSON.stringify(fixture, null, 4) + '\n';
    writeFileSync(s.file, original);

    const first = install(s.file, url, s.backups);
    assert.equal(first.changed, true);
    assert.ok(first.backup && existsSync(first.backup));
    assert.equal(readFileSync(first.backup!, 'utf8'), original);
    const once = readFileSync(s.file, 'utf8');

    const second = install(s.file, url, s.backups);
    assert.equal(second.changed, false, 'second install changes nothing');
    assert.equal(readFileSync(s.file, 'utf8'), once);

    const after = JSON.parse(once);
    assert.deepEqual(after.permissions, fixture.permissions);
    assert.deepEqual(after.statusLine, fixture.statusLine);
    assert.deepEqual(after.hooks.PreToolUse[0], fixture.hooks.PreToolUse[0], 'existing hooks stay first and untouched');
    assert.deepEqual(after.hooks.PostToolUse, fixture.hooks.PostToolUse);
    for (const e of HOOK_EVENTS) assert.ok(after.hooks[e].some((g: { hooks: { url?: string }[] }) => g.hooks.some((h) => h.url === url)), e);
    assert.ok(once.startsWith('{\n    "model"'), 'indentation of the file is kept');
    assert.deepEqual(status(s.file, url), { installed: true, current: true, events: Object.keys(after.hooks).filter((e) => (HOOK_EVENTS as readonly string[]).includes(e)), urls: [url] });

    const r = remove(s.file, s.backups);
    assert.equal(r.changed, true);
    assert.equal(r.removed, HOOK_EVENTS.length);
    assert.deepEqual(JSON.parse(readFileSync(s.file, 'utf8')), fixture);
    assert.equal(readFileSync(s.file, 'utf8'), original, 'same bytes as well');
    assert.equal(remove(s.file, s.backups).changed, false, 'remove is idempotent');
    assert.equal(status(s.file, url).installed, false);
  } finally {
    s.done();
  }
});

test('a moved port is updated, not duplicated', () => {
  const s = scratch();
  try {
    install(s.file, url, s.backups);
    const other = 'http://127.0.0.1:4780/api/claude/hook';
    assert.equal(status(s.file, other).current, false);
    install(s.file, other, s.backups);
    const data = JSON.parse(readFileSync(s.file, 'utf8'));
    assert.deepEqual(inspect(data, other), { installed: true, current: true, events: [...HOOK_EVENTS], urls: [other] });
    remove(s.file, s.backups);
    assert.equal(readFileSync(s.file, 'utf8').trim(), '{}');
  } finally {
    s.done();
  }
});

test('a file that is not JSON is left alone', () => {
  const s = scratch();
  try {
    writeFileSync(s.file, '{ "model": "opus", }');
    assert.throws(() => install(s.file, url, s.backups), /not valid JSON/);
    assert.equal(readFileSync(s.file, 'utf8'), '{ "model": "opus", }');
  } finally {
    s.done();
  }
});

test("a copy of the owner's real settings survives install and remove", () => {
  const real = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json');
  if (!existsSync(real)) return;
  const s = scratch();
  try {
    copyFileSync(real, s.file);
    remove(s.file, `${s.backups}-first`); // the owner may have them installed already
    const before = readFileSync(s.file, 'utf8');
    install(s.file, url, s.backups);
    install(s.file, url, s.backups);
    assert.equal(status(s.file, url).installed, true);
    remove(s.file, s.backups);
    assert.deepEqual(JSON.parse(readFileSync(s.file, 'utf8')), JSON.parse(before));
    assert.equal(readdirSync(s.backups).length, 2);
  } finally {
    s.done();
  }
});
