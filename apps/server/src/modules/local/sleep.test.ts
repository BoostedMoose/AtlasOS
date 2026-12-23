import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Db } from '../../kernel/db.ts';
import { needsGpu, parsePmon, parseWindows } from './gpuusers.ts';
import type { GpuUser } from './gpuusers.ts';
import { asleepText, createSleep, times } from './sleep.ts';
import { tempDir } from '../../testing/temp.ts';

Object.assign(times, { finishMs: 400, quietMs: 20, needMs: 30, freeMs: 30, lookMs: 0, stepMs: 5 });
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const game: GpuUser = { pid: 77, name: 'game', utilPct: 90, memGb: 6 };

function world(db = new Db(join(tempDir('nap-'), 't.db'))) {
  const w = {
    db, calls: [] as string[], running: true, busy: false, auto: true, load: 0 as number | undefined,
    app: undefined as { id: string; name: string } | undefined, users: [] as GpuUser[] | undefined, alive: new Set<number>(), refuse: false,
  };
  const nap = createSleep({
    db, log: { info() {}, warn() {} }, running: () => w.running, busy: () => w.busy, auto: () => w.auto, app: () => w.app, load: () => w.load,
    users: async () => { w.calls.push('look'); return w.users; }, alive: (p) => w.alive.has(p), changed: () => {},
    start: async () => { if (w.refuse) throw new Error('declined'); w.calls.push('start'); w.running = true; },
    stop: async () => { w.calls.push('stop'); w.running = false; },
  });
  return Object.assign(w, { nap, moves: () => w.calls.filter((c) => c !== 'look') });
}

test('the owner puts it to sleep: it finishes its answer first, and nobody new is sent to it', async () => {
  const w = world();
  w.busy = true;
  const done = w.nap.sleep({ why: 'owner' });
  assert.equal(w.nap.state()?.why, 'owner');
  await pause(60);
  assert.deepEqual(w.moves(), []);
  w.busy = false;
  await done;
  assert.deepEqual(w.moves(), ['stop']);
  await w.nap.tick();
  assert.equal(w.running, false, 'sleeps until woken');
  await w.nap.wake();
  assert.deepEqual(w.moves(), ['stop', 'start']);
  assert.equal(w.nap.state(), undefined);
});

test('after the time it wakes up, but not into a program that uses the GPU then', async () => {
  const w = world();
  await w.nap.sleep({ why: 'owner', until: Date.now() + 250 });
  await w.nap.tick();
  assert.equal(w.running, false);
  await pause(260);
  w.app = { id: 'app:comfyui', name: 'ComfyUI' };
  await w.nap.tick();
  assert.equal(w.running, false);
  assert.equal(w.nap.state()?.by, 'ComfyUI');
  w.app = undefined;
  await w.nap.tick();
  await pause(40);
  await w.nap.tick();
  assert.equal(w.running, true);
});

test('a program that keeps needing the GPU sends it to sleep; it comes back once that has ended', async () => {
  const w = world();
  await w.nap.tick();
  assert.deepEqual(w.calls, [], 'without load nobody is asked');
  Object.assign(w, { load: 90, users: [game] });
  w.alive.add(77);
  await w.nap.tick();
  assert.equal(w.running, true, 'a short burst is not enough');
  await pause(40);
  await w.nap.tick();
  assert.equal(w.running, false);
  assert.match(asleepText(w.nap.state()!), /while game uses/);
  // paused, but still holding its memory
  Object.assign(w, { load: 0, users: [{ ...game, utilPct: 0 }] });
  await w.nap.tick(); await pause(40); await w.nap.tick();
  assert.equal(w.running, false);
  w.alive.clear(); w.users = [];
  await w.nap.tick(); await pause(40); await w.nap.tick();
  assert.equal(w.running, true);
});

test('not while it works, not when the owner switched that off, and not for a browser', async () => {
  for (const over of [{ busy: true }, { auto: false }, { users: [{ ...game, name: 'firefox' }] }]) {
    const w = world();
    Object.assign(w, { load: 90, users: [game] }, over);
    await w.nap.tick(); await pause(40); await w.nap.tick();
    assert.equal(w.running, true, JSON.stringify(over));
  }
});

test('woken by the owner although the program still runs: it is not sent back to sleep for it', async () => {
  const w = world();
  w.app = { id: 'app:comfyui', name: 'ComfyUI' };
  await w.nap.tick();
  assert.equal(w.running, false);
  await w.nap.wake();
  await w.nap.tick();
  assert.equal(w.running, true);
  // ended and started again: that counts anew
  w.app = undefined; await w.nap.tick();
  w.app = { id: 'app:comfyui', name: 'ComfyUI' }; await w.nap.tick();
  assert.equal(w.running, false);
  // the owner is asked about the other app and keeps it
  w.refuse = true;
  await assert.rejects(w.nap.wake());
  assert.equal(w.nap.state()?.by, 'ComfyUI');
});

test('asleep outlasts a restart of AtlasOS; started by hand it is awake', async () => {
  const w = world();
  await w.nap.sleep({ why: 'owner' });
  const next = world(w.db);
  next.running = false;
  assert.equal(next.nap.state()?.why, 'owner');
  next.running = true;
  await next.nap.tick();
  assert.equal(next.nap.state(), undefined);
  assert.equal(world(w.db).nap.state(), undefined);
});

test('who uses the GPU: Windows lines and nvidia-smi pmon', () => {
  assert.deepEqual(parseWindows('77|140|6442450944|Cyberpunk2077\r\n\r\nnoise\r\n12|0|1073741824|llama-server\r\n'), [
    { pid: 77, utilPct: 100, memGb: 6, name: 'Cyberpunk2077' }, { pid: 12, utilPct: 0, memGb: 1, name: 'llama-server' },
  ]);
  const pmon = `# gpu         pid   type     sm    mem    enc    dec    jpg    ofa     fb   ccpm    command
# Idx           #    C/G      %      %      %      %      %      %     MB     MB    name
    0       1532     G      1      0      -      -      -      -    210      0    Xorg
    0      40211     C     96     60      -      -      -      -   9216      0    /usr/bin/python3
    0          -     -      -      -      -      -      -      -      -      -    -`;
  assert.deepEqual(parsePmon(pmon).filter(needsGpu), [{ pid: 40211, name: 'python3', utilPct: 96, memGb: 9 }]);
  assert.deepEqual(parsePmon('No running processes'), []);
});
