import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { GuardError, PlaceGuard, isInside } from './guard.ts';
import { parseRange } from './content.ts';
import { driveFor } from './drives.ts';
import { grep } from './grep.ts';
import { tempDir } from '../../testing/temp.ts';

const base = tempDir('atlas-guard-');
const proj = join(base, 'proj');
const sibling = join(base, 'proj2');
const outside = join(base, 'outside');
const secret = join(base, 'data');
for (const d of [proj, sibling, outside, secret, join(proj, 'sub')]) mkdirSync(d, { recursive: true });
writeFileSync(join(proj, 'a.txt'), 'a');
writeFileSync(join(sibling, 'b.txt'), 'b');
writeFileSync(join(outside, 'x.txt'), 'x');
let linkWorks = true;
try {
  symlinkSync(outside, join(proj, 'escape'), 'junction');
  symlinkSync(join(proj, 'sub'), join(proj, 'inner'), 'junction');
} catch { linkWorks = false; }

const places = [
  { id: 'p', name: 'Proj', path: proj, zone: 'work' as const },
  { id: 'r', name: 'Readonly', path: join(base, 'ro'), zone: 'read' as const },
];
mkdirSync(join(base, 'ro'));
const guard = new PlaceGuard(() => places, () => [secret]);

test.after(() => rmSync(base, { recursive: true, force: true }));

test('isInside matches whole segments only', () => {
  assert.ok(isInside('/a/proj', '/a/proj'));
  assert.ok(isInside('/a/proj', '/a/proj/x/y'));
  assert.ok(isInside('/a/proj/', '/a/proj/x'));
  assert.ok(!isInside('/a/proj', '/a/proj2'));
  assert.ok(!isInside('/a/proj', '/a'));
});

test('a file inside a place is allowed', async () => {
  const r = await guard.resolve(join(proj, 'a.txt'));
  assert.equal(r.place.id, 'p');
});

test('a path that does not exist yet is allowed when its folder is inside', async () => {
  const r = await guard.resolve(join(proj, 'sub', 'new.txt'), { follow: false, write: true });
  assert.equal(r.place.id, 'p');
});

test('.. cannot lead out', async () => {
  await assert.rejects(guard.resolve(join(proj, '..', 'outside', 'x.txt')), GuardError);
  await assert.rejects(guard.resolve(join(proj, 'sub', '..', '..', 'outside')), GuardError);
});

test('a sibling folder with the same prefix is outside', async () => {
  await assert.rejects(guard.resolve(join(sibling, 'b.txt')), GuardError);
});

test('relative, empty and NUL paths are refused', async () => {
  await assert.rejects(guard.resolve('a.txt'), GuardError);
  await assert.rejects(guard.resolve(''), GuardError);
  await assert.rejects(guard.resolve(undefined), GuardError);
  await assert.rejects(guard.resolve(join(proj, 'a\0.txt')), GuardError);
});

test('a link that leaves the place is refused', { skip: !linkWorks }, async () => {
  await assert.rejects(guard.resolve(join(proj, 'escape', 'x.txt')), GuardError);
  await assert.rejects(guard.resolve(join(proj, 'escape')), GuardError);
  await assert.rejects(guard.resolve(join(proj, 'escape', 'new.txt'), { follow: false, write: true }), GuardError);
});

test('a link inside the place is fine, and the link itself can be the target of delete', { skip: !linkWorks }, async () => {
  const r = await guard.resolve(join(proj, 'inner', 'x'), { follow: false });
  assert.equal(r.place.id, 'p');
  const l = await guard.resolve(join(proj, 'escape'), { follow: false, write: true });
  assert.equal(l.path, join(proj, 'escape'));
});

test('read zones refuse changes but allow reading', async () => {
  await assert.rejects(guard.resolve(join(base, 'ro', 'f'), { follow: false, write: true }), /read-only/);
  await guard.resolve(join(base, 'ro'));
});

test('the place folder itself cannot be changed', async () => {
  await assert.rejects(guard.resolve(proj, { follow: false, write: true }), /place folder itself/);
});

test('forbidden folders stay closed even inside a place', async () => {
  const g = new PlaceGuard(() => [{ id: 'all', name: 'All', path: base, zone: 'work' as const }], () => [secret]);
  await assert.rejects(g.resolve(join(secret, 'key.pem')), /AtlasOS itself/);
  await g.resolve(join(proj, 'a.txt'));
});

test('a place folder that does not exist grants nothing', async () => {
  const g = new PlaceGuard(() => [{ id: 'x', name: 'X', path: join(base, 'missing'), zone: 'work' as const }]);
  await assert.rejects(g.resolve(join(base, 'missing', 'f')), GuardError);
});

test('resolve normalises before checking', async () => {
  const r = await guard.resolve(resolve(proj, 'sub', '..', 'a.txt'));
  assert.equal(r.path, join(proj, 'a.txt'));
});

test('byte ranges', () => {
  assert.deepEqual(parseRange('bytes=0-9', 100), { start: 0, end: 9 });
  assert.deepEqual(parseRange('bytes=90-', 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange('bytes=-10', 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange('bytes=50-500', 100), { start: 50, end: 99 });
  assert.equal(parseRange('bytes=100-', 100), null);
  assert.equal(parseRange('bytes=9-2', 100), null);
  assert.equal(parseRange('items=0-1', 100), null);
});

test('the drive of a path is the longest matching mount', () => {
  const d = (mount: string) => ({ mount, label: '', fsType: '', totalGb: 1, usedGb: 1, network: false });
  if (process.platform === 'win32') {
    assert.equal(driveFor('D:\\x\\y', [d('C:'), d('D:')]).mount, 'D:');
    assert.equal(driveFor('\\\\nas\\media\\films', []).mount, '\\\\nas\\media');
    assert.ok(driveFor('\\\\nas\\media\\films', []).network);
  } else {
    assert.equal(driveFor('/mnt/data/x', [d('/'), d('/mnt/data')]).mount, '/mnt/data');
    assert.equal(driveFor('/home/x', [d('/'), d('/mnt/data')]).mount, '/');
    assert.equal(driveFor('/mnt/database/x', [d('/'), d('/mnt/data')]).mount, '/');
  }
});

// ── places that are "on request": only the owner looks there ──

const req = join(base, 'req');
const reqWork = join(req, 'shared');
const workReq = join(proj, 'private');
for (const d of [reqWork, workReq]) mkdirSync(d, { recursive: true });
writeFileSync(join(req, 'tax.txt'), 'secret number 42');
writeFileSync(join(reqWork, 'notes.txt'), 'shared number 42');
writeFileSync(join(workReq, 'diary.txt'), 'private number 42');
writeFileSync(join(proj, 'open.txt'), 'open number 42');
const zoned = [
  { id: 'p', name: 'Proj', path: proj, zone: 'work' as const },
  { id: 'q', name: 'Steuern', path: req, zone: 'request' as const },
  { id: 's', name: 'Shared', path: reqWork, zone: 'work' as const },
  { id: 'v', name: 'Private', path: workReq, zone: 'request' as const },
];
const zguard = new PlaceGuard(() => zoned, () => [secret]);

test('Atlas, agents and the server are refused in an "on request" place; the owner is not', async () => {
  for (const caller of ['core', 'agent', 'system']) {
    await assert.rejects(zguard.resolve(join(req, 'tax.txt'), { caller }), /"on request".*owner/);
    await assert.rejects(zguard.resolve(req, { caller }), /"on request"/);
  }
  assert.equal((await zguard.resolve(join(req, 'tax.txt'), { caller: 'owner' })).place.id, 'q');
  await zguard.resolve(join(req, 'tax.txt'));
});

test('the deepest place decides: a request place inside a work place is closed, a work place inside a request place is open', async () => {
  await assert.rejects(zguard.resolve(join(workReq, 'diary.txt'), { caller: 'core' }), /"Private"/);
  await zguard.resolve(proj, { caller: 'core' });
  await zguard.resolve(join(proj, 'open.txt'), { caller: 'core' });
  await zguard.resolve(join(reqWork, 'notes.txt'), { caller: 'core' });
});

test('a policy zone can close a folder inside a work place', async () => {
  const closed = realpathSync.native(join(proj, 'sub'));
  const g = new PlaceGuard(() => zoned, () => [], (real) => (isInside(closed, real) ? 'request' : undefined));
  await assert.rejects(g.resolve(join(proj, 'sub', 'x.txt'), { caller: 'core' }), /"on request"/);
  await g.resolve(join(proj, 'open.txt'), { caller: 'core' });
});

test('grep leaves out files the caller may not look into', async () => {
  const closedRoot = realpathSync.native(workReq);
  const all = await grep({ query: 'number 42', path: realpathSync.native(proj) });
  assert.ok(all.hits.some((h) => h.path.includes('diary.txt')));
  const some = await grep({ query: 'number 42', path: realpathSync.native(proj), skip: (f) => isInside(closedRoot, f) });
  assert.ok(some.hits.some((h) => h.path.includes('open.txt')));
  assert.ok(!some.hits.some((h) => h.path.includes('diary.txt')));
});
