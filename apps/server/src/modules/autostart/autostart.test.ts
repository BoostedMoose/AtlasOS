import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BOOT_TASK, linux, linuxUnit, windows, windowsCommand } from './autostart.ts';
import type { Exec } from './autostart.ts';
import { tempDir } from '../../testing/temp.ts';
import { bootInCharge, justSignedIn } from './turns.ts';

/** a registry with values by "key|name", answering like reg.exe */
function registry(values: Record<string, [type: string, data: string]> = {}) {
  const exec: Exec = async (_file, [verb, key, , name, ...rest]) => {
    const id = `${key!.split('\\').slice(-2).join('\\')}|${name}`;
    const v = values[id];
    if (verb === 'add') values[id] = ['REG_SZ', rest[rest.indexOf('/d') + 1]!];
    else if (!v) return { code: 1, out: '', err: 'ERROR: The system was unable to find the specified registry key or value.' };
    else if (verb === 'delete') delete values[id];
    else return { code: 0, out: `\r\n${key}\r\n    ${name}    ${v[0]}    ${v[1]}\r\n\r\n`, err: '' };
    return { code: 0, out: 'The operation completed successfully.', err: '' };
  };
  return { values, exec };
}
const RUN = 'CurrentVersion\\Run|AtlasOS';
const APPROVED = 'StartupApproved\\Run|AtlasOS';

test('Windows: on writes the entry, off removes it, twice off is fine', async () => {
  const r = registry();
  const a = windows('C:\\My Atlas', r.exec);
  assert.equal((await a.status()).enabled, false);
  assert.deepEqual(await a.set(true), { available: true, enabled: true, when: 'login' });
  assert.equal(r.values[RUN]![1], windowsCommand('C:\\My Atlas'));
  assert.equal((await a.set(false)).enabled, false);
  assert.equal((await a.set(false)).enabled, false);
  assert.deepEqual(r.values, {});
});

test('Windows: an entry switched off in Task Manager counts as off, and on brings it back', async () => {
  const r = registry({ [RUN]: ['REG_SZ', windowsCommand('C:\\A')], [APPROVED]: ['REG_BINARY', '0300000012AB34CD56EF0123'] });
  const a = windows('C:\\A', r.exec);
  const s = await a.status();
  assert.equal(s.enabled, false);
  assert.match(s.note!, /Task Manager/);
  assert.deepEqual(await a.set(true), { available: true, enabled: true, when: 'login' });
  r.values[APPROVED] = ['REG_BINARY', '020000000000000000000000'];
  assert.equal((await a.status()).enabled, true);
});

test('Windows: another folder is pointed out, a garbled umlaut is not', async () => {
  const r = registry({ [RUN]: ['REG_SZ', windowsCommand('C:\\Old')] });
  assert.match((await windows('C:\\New', r.exec).status()).note!, /another folder/);
  r.values[RUN] = ['REG_SZ', windowsCommand('C:\\B\ufffdro')];
  assert.equal((await windows('C:\\Büro', r.exec).status()).note, undefined);
});

test('Windows: a refusal reaches the owner', async () => {
  const a = windows('C:\\A', async () => ({ code: 1, out: '', err: 'ERROR: Access is denied.' }));
  await assert.rejects(a.set(true), /Access is denied/);
});

test('Windows: an entry from before start-signin.cmd is still this installation', async () => {
  const r = registry({ [RUN]: ['REG_SZ', windowsCommand('C:\\A', 'start-background.cmd')] });
  assert.deepEqual(await windows('C:\\A', r.exec).status(), { available: true, enabled: true, when: 'login' });
});

test('Windows: the task for the start with the computer shows, also when the entry is off', async () => {
  const r = registry();
  const exec: Exec = async (file, args) => {
    if (file !== 'schtasks.exe') return r.exec(file, args);
    assert.equal(args[2], BOOT_TASK);
    return { code: 0, out: '', err: '' };
  };
  const a = windows('C:\\A', exec);
  assert.match((await a.status()).note!, /boot-start\.ps1 -Remove/);
  assert.equal((await a.set(true)).when, 'boot');
});

test('the two starts on Windows: who is in charge', () => {
  const now = 10_000_000;
  assert.equal(bootInCharge(0, now), false);
  assert.equal(bootInCharge(now - 3000, now), true);
  assert.equal(bootInCharge(now - 60_000, now), false, 'left over from a power cut');
  assert.equal(justSignedIn(now - 5000, now, 60_000), true);
  assert.equal(justSignedIn(now - 50_000, now, 30_000), false, 'before the restart');
  assert.equal(justSignedIn(now - 300_000, now, 900_000), false);
});

function systemd(o: { linger?: boolean; missing?: boolean } = {}) {
  let enabled = false;
  let linger = false;
  const exec: Exec = async (file, args) => {
    const ok = { code: 0, out: '', err: '' };
    if (o.missing) return { code: -1, out: '', err: 'spawn systemctl ENOENT' };
    if (file === 'loginctl') {
      if (args[0] === 'enable-linger') { linger = !!o.linger; return ok; }
      return { ...ok, out: `Linger=${linger ? 'yes' : 'no'}\n` };
    }
    if (args[1] === 'enable') enabled = true;
    if (args[1] === 'disable') enabled = false;
    if (args[1] === 'is-enabled') return { code: enabled ? 0 : 1, out: enabled ? 'enabled\n' : 'disabled\n', err: '' };
    return ok;
  };
  return exec;
}

test('Linux: a user service, before sign-in where the system allows it', async () => {
  const home = tempDir('atlas-auto-');
  const file = join(home, '.config', 'systemd', 'user', 'atlasos.service');
  const a = linux('/opt/atlas os', systemd({ linger: true }), home, 'owner');
  assert.deepEqual(await a.set(true), { available: true, enabled: true, when: 'boot' });
  assert.equal(readFileSync(file, 'utf8'), linuxUnit('/opt/atlas os'));
  assert.match(linuxUnit('/opt/100% atlas'), /ExecStart=\/bin\/sh "\/opt\/100%% atlas\/start\.sh"/);
  assert.equal((await a.set(false)).enabled, false);
  assert.equal(existsSync(file), false);
  assert.equal((await linux('/a', systemd(), home, 'owner').set(true)).when, 'login');
});

test('Linux without systemd: not available, with the reason', async () => {
  const s = await linux('/a', systemd({ missing: true }), tmpdir(), 'owner').status();
  assert.equal(s.available, false);
  assert.match(s.reason!, /systemd/);
});
