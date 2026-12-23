// What the map lists on demand: run with `node --test apps/web/src/shell/overlay.test.ts`. The parts that need the page
// (requests, previews) are in overlay.ts; what they rest on is tested here.
import type { Thing } from '@atlas/protocol';
import { demoEstate } from '../map/demo.ts';
import { buildWorld } from '../map/world.ts';
import { ancestry, between, childId, Listings, pathOf, Queue, within, type Entry } from '../map/world-listing.ts';

const nodeTest = 'node:test', nodeAssert = 'node:assert/strict';
const { test } = (await import(nodeTest)) as { test: (name: string, fn: () => void | Promise<void>) => void };
const assert = (await import(nodeAssert)).default as {
  equal: (a: unknown, b: unknown, msg?: string) => void;
  deepEqual: (a: unknown, b: unknown, msg?: string) => void;
  ok: (v: unknown, msg?: string) => void;
};

const base = demoEstate.things, server = new Map(base.map((t) => [t.id, t])), of = (id: string) => server.get(id);
const C = of('drive:workstation-c')!;
const entry = (dir: string, name: string, isDir = false, modified = 100): Entry => ({ name, path: `${dir.replace(/\\$/, '')}\\${name}`, dir: isDir, size: isDir ? 0 : 10, modified });
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

test('a drive is listed at its root, not in the folder somebody stands in', () => {
  assert.equal(pathOf(C), 'C:\\');
  assert.equal(pathOf(of('drive:homeserver-root')), '/');
});

test('a folder on the way is known by its id', () => {
  const t = between('folder:drive:workstation-c/Users/Owner', of)!;
  assert.equal(t.attrs.path, 'C:\\Users\\Owner');
  assert.equal(t.parent, 'folder:drive:workstation-c/Users');
  assert.deepEqual(ancestry(t.id, (id) => of(id) ?? between(id, of)), [t.id, t.parent, C.id, 'machine:workstation']);
  assert.equal(between('folder:drive:homeserver-root/mnt', of)!.attrs.path, '/mnt');
  assert.equal(between('folder:nowhere/x', of), undefined);
});

test('listing a folder whose parents nobody listed keeps it on the map', () => {
  const o = new Listings(), t = between('folder:drive:workstation-c/Users/Owner', of)!;
  o.put(t, 'C:\\Users\\Owner', [entry('C:\\Users\\Owner', 'a.txt')], 1, of);
  const ids = new Set(o.merge(base).map((x) => x.id));
  for (const id of ['folder:drive:workstation-c/Users', t.id, 'file:drive:workstation-c/Users/Owner/a.txt']) assert.ok(ids.has(id), id);
  assert.equal(buildWorld(o.merge(base), { tall: false, memory: new Map() }).byId.get(C.id)!.listed, false, 'the drive itself is still to be listed');
  // its parent's listing finds it there and leaves it its contents
  o.put(o.get('folder:drive:workstation-c/Users')!, 'C:\\Users', [entry('C:\\Users', 'Owner', true)], 2, of);
  assert.ok(o.has('file:drive:workstation-c/Users/Owner/a.txt'));
});

test('merged things are marked as listed and stay the same objects while nothing changes', () => {
  const o = new Listings(), before = JSON.stringify(base);
  o.put(C, 'C:\\', [entry('C:\\', 'Users', true), entry('C:\\', 'x.txt')], 5, of, { total: 9 });
  const find = (l: Thing[], id: string) => l.find((t) => t.id === id)!;
  const a = o.merge(base), b = o.merge(base);
  assert.equal(find(a, C.id).attrs.listed, 5);
  assert.equal(find(a, C.id).attrs.entries, 9);
  assert.ok(a.every((t, i) => t === b[i]));
  assert.equal(JSON.stringify(base), before, 'the things of the server are left alone');
  o.put(C, 'C:\\', [entry('C:\\', 'Users', true)], 6, of);
  assert.ok(!o.has(childId(C.id, 'x.txt', false)), 'what is gone from the folder is gone here');
});

test('what is written on disk is looked up again where it shows', () => {
  const o = new Listings(), dir = 'C:\\Users\\Owner', t = between('folder:drive:workstation-c/Users/Owner', of)!;
  o.put(t, dir, [entry(dir, 'a.txt'), entry(dir, 'src', true)], 1, of);
  const a = 'file:drive:workstation-c/Users/Owner/a.txt';
  o.patch(a, { head: 'old' });
  assert.deepEqual(o.wrote('c:/users/owner/A.txt', 50), [{ id: t.id, path: dir, news: false }]);
  assert.equal(o.get(a)!.attrs.modified, 50);
  assert.equal(o.patched(a), undefined, 'its preview is read anew');
  assert.equal(o.wrote(dir + '\\b.txt', 51)[0].news, true, 'a new file');
  assert.equal(o.wrote(dir + '\\new\\deep\\c.txt', 52)[0].news, true, 'a new folder on the way to it');
  assert.deepEqual(o.wrote(dir + '\\src\\c.txt', 53), [], 'a folder that was never opened need not be read');
  assert.deepEqual(o.wrote('Q:\\x', 54), []);
});

test('memory is bounded: the listing longest out of use goes, what is needed stays', () => {
  const o = new Listings(100, 50), old = 1e6;
  const root = Array.from({ length: 9 }, (_, i) => entry('C:\\', 'd' + i, true));
  o.put(C, 'C:\\', root, old, of);
  for (let i = 0; i < 9; i++) o.put(o.get(childId(C.id, 'd' + i, true))!, 'C:\\d' + i, Array.from({ length: 20 }, (_, k) => entry('C:\\d' + i, `f${k}`)), old + i, of);
  const need = childId(C.id, 'd0', true);
  assert.ok(!o.evict([need, C.id], old + 1000), 'what was just listed may be in view');
  assert.ok(o.evict([need], old + 120_000));
  assert.ok(o.size <= 100, `${o.size} things left`);
  assert.ok(o.listing(need) && o.listing(C.id), 'the way to what is needed');
  assert.ok(!o.listing(childId(C.id, 'd1', true)));
  assert.ok(o.listing(childId(C.id, 'd8', true)));
});

test('requests: one per folder, the last asked for first, a slow drive does not hold up the others', async () => {
  const q = new Queue(3, 2, 60), order: string[] = [];
  const job = (id: string, ms: number) => async () => { order.push(id); await wait(ms); };
  for (const id of ['p1', 'p2', 'p3', 'p4']) q.add(id, 'P:\\' + id, job(id, 200));
  q.add('p1', 'P:\\p1', job('twice', 0));
  q.add('c1', 'C:\\c1', job('c1', 5));
  assert.deepEqual(order, ['p1', 'p2', 'c1']);
  await wait(90); // the patience with the share is over: others get their turn
  assert.deepEqual(order, ['p1', 'p2', 'c1', 'p4', 'p3']);
  assert.ok(q.busy('p1'), 'its answer still counts');
  await wait(220);
  assert.ok(!q.busy('p1'));
});

test('a folder that could not be read is not listed, and is until it was', () => {
  const o = new Listings(), find = () => o.merge(base).find((t) => t.id === C.id)!;
  o.fail(C, 'C:\\', 'Connection lost', 10, of);
  assert.equal(find().attrs.listed, undefined, 'the map may ask again');
  assert.equal(find().attrs.unread, 'Connection lost');
  assert.deepEqual(o.failed(), [{ id: C.id, path: 'C:\\' }]);
  o.put(C, 'C:\\', [entry('C:\\', 'Users', true)], 20, of);
  assert.equal(find().attrs.listed, 20);
  assert.equal(find().attrs.unread, undefined);
  assert.deepEqual(o.failed(), []);
  o.fail(C, 'C:\\', 'Connection lost', 30, of);
  assert.equal(find().attrs.listed, 20, 'what was found before stays');
  assert.ok(o.has(childId(C.id, 'Users', true)));
  assert.equal(o.failed().length, 1, 'but it is asked for again');
  const deep = between('folder:drive:workstation-c/Users/Owner', of)!, p = new Listings();
  p.fail(deep, 'C:\\Users\\Owner', 'no', 1, of);
  assert.ok(p.merge(base).some((t) => t.id === deep.id && t.attrs.unread === 'no'));
});

test('requests: a refresh asked for while the folder is being read runs once afterwards', async () => {
  const q = new Queue(2, 2, 1000);
  let runs = 0;
  const job = async () => { runs++; await wait(20); };
  q.add('a', 'C:\\a', job);
  q.add('a', 'C:\\a', job);
  for (let i = 0; i < 3; i++) q.add('a', 'C:\\a', job, true);
  await wait(100);
  assert.equal(runs, 2);
  assert.ok(!q.busy('a'));
  // the same when its place was given to others meanwhile
  const slow = new Queue(1, 1, 5);
  slow.add('a', 'C:\\a', job);
  slow.add('a', 'C:\\a', job, true);
  await wait(100);
  assert.equal(runs, 4);
});

test('requests: what is dropped from a long line is not busy and can be asked for again', async () => {
  const q = new Queue(1, 1, 1000), done = new Set<string>();
  const add = (id: string, force = false) => q.add(id, 'C:\\' + id, async () => { await wait(0); done.add(id); }, force);
  add('first');
  add('refresh', true);
  for (let i = 0; i < 120; i++) add('n' + i);
  assert.ok(!q.busy('n0') && q.busy('n119'));
  assert.ok(q.busy('refresh'), 'a refresh is dropped last');
  for (let i = 0; i < 400 && q.busy('n41'); i++) await wait(10);
  add('n0');
  for (let i = 0; i < 100 && q.busy('n0'); i++) await wait(10);
  assert.ok(done.has('n0') && done.has('refresh') && done.has('n119') && !done.has('n1'));
});

test('a path lies in a place or does not', () => {
  assert.ok(within('C:\\Users\\Owner\\x', ['c:/users']));
  assert.ok(!within('C:\\Users2\\x', ['c:/users']));
});
