import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AtlasEvent, Relation, Thing } from '@atlas/protocol';
import type { Node, World } from './types.ts';
import { createAgents } from './agents.ts';
import { Crew, lineOf, modeOf, wantOf } from './agents-model.ts';
import { COOL, Heat, heatOf } from './agents-heat.ts';
import { above, along, beside, highOf, shownOf } from './agents-kin.ts';
import { edge, part, placeOf, roomy, seats, share, visible } from './agents-place.ts';

const agent = (id: string, x: Partial<Thing> = {}, attrs: Thing['attrs'] = {}): Thing =>
  ({ id: `agent:${id}`, kind: 'agent', name: id, parent: 'project:p', state: 'running', summary: '', source: 't', updatedAt: 1000, attrs: { provider: 'claude', startedAt: 1, ...attrs }, ...x });
const map = (...l: Thing[]) => new Map(l.map((t) => [t.id, t]));
const ev = (thing: string, data: AtlasEvent['data'], ts = Date.now(), text = ''): AtlasEvent => ({ id: ts, ts, type: 'agent.tool', thing, text, data });
const node = (x: Partial<Node>): Node => ({ key: 'k', id: null, thing: null, kind: 'folder', name: '', path: null, parent: null, depth: 0, rect: { x: 0, y: 0, w: 1, h: 1 }, live: { x: 0, y: 0, w: 1, h: 1 }, head: 0, kids: [], listed: true, more: 0, last: 0, frame: 0, pw: 0, ph: 0, open: 0, shown: 1, lift: 0, up: 0, back: 0, lit: 1, ...x });

test('mode: the state of the thing counts before its attrs, and failure and completion are told apart from rest', () => {
  assert.equal(modeOf(agent('a')), 'working');
  assert.equal(modeOf(agent('a', { state: 'waiting' }, { state: 'running' })), 'waiting');
  assert.equal(modeOf(agent('a', { state: 'bad' }, { state: 'failed' })), 'failed');
  assert.equal(modeOf(agent('a', { state: 'idle' }, { state: 'finished' })), 'done');
  assert.equal(modeOf(agent('a', { state: 'idle', summary: 'done' }, { state: 'running' })), 'done');
  assert.equal(modeOf(agent('a', { state: 'idle' }, { state: 'idle' })), 'idle');
  // subagents say ok and bad
  assert.equal(modeOf(agent('s', { state: 'ok' }, { state: 'done' })), 'done');
  assert.equal(modeOf(agent('s', { state: 'bad' }, { state: 'failed' })), 'failed');
});

test('line: what it does with numbers, and what it waits for', () => {
  const c = new Crew(), t = agent('a', { summary: 'Read x' });
  c.data(map(t), []);
  assert.equal(lineOf(c.mates.get(t.id)!), 'Read x');
  c.event(ev(t.id, { tool: 'Edit', files: ['C:\\p\\motion.c'], add: 12, del: 3 }, Date.now(), 'Edit motion.c'));
  const m = c.mates.get(t.id)!;
  assert.equal(lineOf(m), 'Edit motion.c +12 −3');
  assert.equal(m.file, 'c:/p/motion.c');
  assert.equal(m.act.verb, 'edit', 'worked out from the tool when an older server does not say it');
  // the thing repeats what the event said: the numbers stay
  c.data(map(agent('a', { summary: 'Edit motion.c' })), []);
  assert.equal(lineOf(c.mates.get(t.id)!), 'Edit motion.c +12 −3');
  c.data(map(agent('a', { state: 'waiting', summary: 'wants: west flash' })), []);
  assert.equal(lineOf(c.mates.get(t.id)!), 'needs you · west flash');
  assert.equal(wantOf('waiting'), '');
  assert.equal(wantOf('approval: Bash npm test'), 'Bash npm test');
  assert.equal(wantOf('waits for approval: Bash npm test'), 'Bash npm test');
  c.data(map(agent('a', { summary: 'Run npm test' })), []);
  assert.equal(c.mates.get(t.id)!.act.verb, 'run');
  c.data(map(agent('a', { summary: '2 subagents at work' })), []);
  assert.equal(c.mates.get(t.id)!.act.verb, 'delegate');
});

test('events: a subagent works for itself, a late old event does not turn back time', () => {
  const c = new Crew(), a = agent('a'), s: Thing = { ...agent('s'), id: 'subagent:a/1', kind: 'subagent', parent: a.id, attrs: {} };
  c.data(map(a, s), []);
  const now = Date.now();
  c.event(ev(a.id, { tool: 'Read', files: ['/p/one'] }, now));
  c.event(ev(a.id, { tool: 'Grep', verb: 'search', files: ['/p/two'], sub: s.id }, now + 1));
  assert.equal(c.mates.get(a.id)!.file, '/p/one');
  assert.equal(c.mates.get(s.id)!.file, '/p/two');
  c.event(ev(a.id, { tool: 'Read', files: ['/p/old'] }, now - 60e3));
  assert.equal(c.mates.get(a.id)!.file, '/p/one');
  assert.equal(c.event(ev(a.id, { tool: 'Task', files: [], sub: s.id }, now + 2))?.sub, s.id);
  assert.equal(c.event(ev(a.id, { tool: 'Read', files: ['/p/else'], sub: 'subagent:a/9' }, now + 3)), null);
  assert.equal(c.mates.get(a.id)!.file, '/p/one', 'what an unknown subagent does does not move its agent');
  c.data(map(s), []);
  assert.equal(c.mates.size, 0, 'a subagent does not stay without its agent');
});

test('the clock of the server may be ahead', () => {
  const c = new Crew();
  c.heard(Date.now() + 40e3);
  assert.ok(Math.abs(c.now() - Date.now() - 40e3) < 100);
});

test('heat cools over ten minutes, edits are warmer than reads', () => {
  assert.ok(heatOf('edit', 0) > 2 * heatOf('read', 0));
  assert.ok(heatOf('edit', COOL / 2) < heatOf('edit', 0) / 2);
  assert.equal(heatOf('edit', COOL), 0);
});

test('heat gathers in the box that is drawn, and belongs to who did most', () => {
  const h = new Heat(), now = 1e9, dir = node({ key: 'dir', path: '/p' }), file = node({ key: 'f', path: '/p/f' });
  h.touch('/p/f', 'a', 'edit', now - 1000, 5, 1);
  h.touch('/p/f', 'a', 'edit', now - 500, 2, 0);
  h.touch('/p/g', 'b', 'read', now);
  const far = h.gather(() => dir, now).get('dir')!;
  assert.deepEqual([far.edits, far.add, far.who, far.exact, far.clash], [2, 7, 'a', false, 0]);
  const near = h.gather((p) => (p === '/p/f' ? file : dir), now);
  assert.equal(near.get('f')!.exact, true);
  assert.equal(near.get('dir')!.edits, 0);
  assert.equal(h.gather(() => dir, now + COOL * 2).size, 0);
});

test('a change on the disk is the edit it follows, and stands alone otherwise', () => {
  const h = new Heat(), now = 1e9, d = node({ key: 'd' });
  h.touch('/f', 'a', 'edit', now); h.touch('/f', null, 'change', now + 900);
  assert.equal(h.gather(() => d, now + 1000).get('d')!.who, 'a');
  h.touch('/g', null, 'change', now); h.touch('/g', 'b', 'edit', now + 500);
  assert.ok(h.gather((p) => (p === '/g' ? d : null), now + 1000).get('d')!.a <= 1);
  const e = new Heat();
  e.touch('/f', null, 'change', now);
  assert.equal(e.gather(() => d, now).get('d')!.who, null);
});

test('conflict: two hands in one file within a quarter of an hour, but not an agent and the one it goes on from', () => {
  const h = new Heat(), now = 1e9;
  h.touch('/f', 'agent:a', 'edit', now - 60e3); h.touch('/f', 'agent:b', 'edit', now);
  assert.equal(h.clash('/f', now).length, 2);
  assert.equal(h.clash('/f', now + 16 * 60e3).length, 0);
  h.touch('/g', 'agent:a', 'edit', now); h.touch('/g', 'agent:b', 'read', now);
  assert.equal(h.clash('/g', now).length, 0);
  const c = new Crew(), r: Relation = { id: 'r', from: 'agent:b', to: 'agent:a', kind: 'continues', origin: 'observed', source: 't' };
  c.data(map(agent('a'), agent('b')), [r]);
  assert.equal(h.clash('/f', now, (id) => c.hand(id)).length, 0);
});

test('roomy: the next box that a token fits on, but never a whole drive', () => {
  const drive = node({ kind: 'drive', pw: 900, ph: 600 }), project = node({ kind: 'project', pw: 30, ph: 20, parent: drive }), dir = node({ pw: 10, ph: 8, parent: project });
  assert.equal(roomy(dir, 40, 28), project);
  project.pw = 200; project.ph = 100;
  assert.equal(roomy(dir, 40, 28), project);
  dir.pw = 60; dir.ph = 40;
  assert.equal(roomy(dir, 40, 28), dir);
});

test('share: a list where there is room, lines where it is narrow, one token where it is small; no flicker at the limit', () => {
  assert.equal(share(3, 300, 200, 28), 'list');
  assert.equal(share(6, 150, 130, 28), 'grid');
  assert.equal(share(4, 100, 40, 28), 'row');
  assert.equal(share(5, 60, 40, 28), 'pack');
  const w = 28 + 4 * 28 * 0.72 + 1;
  assert.equal(share(5, w, 40, 28, 'row'), 'row');
  assert.equal(share(5, w, 40, 28, 'pack'), 'pack');
  for (const way of ['list', 'grid', 'row'] as const) {
    const at = seats(way, 4, { l: 0, t: 0, r: way === 'grid' ? 80 : 200, b: 160 }, 28);
    for (const p of at) assert.ok(p.x >= 14 && p.x <= (way === 'grid' ? 66 : 186) && p.y >= 14 && p.y <= 146);
  }
});

test('visible: only the part in the free area, null when it is out of sight', () => {
  const q = { x0: 0, x1: 100, x2: 110, x3: -10, y0: 0, y1: 100 }, a = { l: 20, t: 20, r: 500, b: 60 };
  const v = visible(q, a)!;
  assert.equal(v.l, 20); assert.equal(v.b, 60); assert.ok(Math.abs(v.r - 106) < 1e-6);
  assert.equal(visible(q, { l: 200, t: 0, r: 300, b: 100 }), null);
});

test('part: tokens of different boxes do not lie on each other', () => {
  const all = Array.from({ length: 6 }, (_, i) => ({ x: 100 + i * 4, y: 100, r: 14, group: String(i) }));
  part(all, 40);
  for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) assert.ok(Math.hypot(all[i].x - all[j].x, all[i].y - all[j].y) > 27);
});

test('chips: at the edge, inside the area, apart from each other', () => {
  const a = { l: 10, t: 60, r: 380, b: 500 }, size = { w: 90, h: 28 };
  const to = [{ x: 900, y: 200 }, { x: 900, y: 210 }, { x: 900, y: 220 }, { x: -500, y: 100 }, { x: 200, y: 3000 }];
  const c = edge(a, to, to.map(() => size));
  for (const p of c) assert.ok(p.x - 45 >= 9.9 && p.x + 45 <= 380.1 && p.y - 14 >= 59.9 && p.y + 14 <= 500.1, JSON.stringify(p));
  for (let i = 0; i < c.length; i++) for (let j = i + 1; j < c.length; j++) assert.ok(Math.abs(c[i].x - c[j].x) >= 90 || Math.abs(c[i].y - c[j].y) >= 28);
  assert.ok(Math.abs(c[0].dir) < 0.3);
});

test('subagents: named one by one where there is height, side by side where there is less, otherwise behind the pill', () => {
  assert.equal(above(2, 80, 200, 9), 'tree');
  assert.equal(above(2, 45, 200, 9), 'fan');
  assert.equal(above(2, 20, 200, 9), null);
  assert.equal(above(5, 45, 90, 9), 'fan', 'three places are enough, the last one counts the rest');
  const need = highOf('tree', 2, 9) + 14;
  assert.equal(above(2, need, 200, 9), 'fan');
  assert.equal(above(2, need, 200, 9, 'tree'), 'tree', 'what stands stays a little longer');
});

test('subagents: with more than there are places for, the last place counts the rest', () => {
  assert.equal(shownOf(5, 5), 5);
  assert.equal(shownOf(7, 5), 4);
});

test('subagents: beside their agent they cover neither it nor each other', () => {
  for (const way of ['tree', 'fan', 'tail'] as const) for (const side of [1, -1] as const) {
    const at = beside(way, 5, 9, 14, 120, side);
    at.forEach((p, i) => {
      assert.ok(Math.hypot(p.x, p.y) >= 23, way);
      for (const q of at.slice(i + 1)) assert.ok(Math.hypot(p.x - q.x, p.y - q.y) >= 20, way);
    });
  }
});

test('a thread begins at the agent and ends at the subagent', () => {
  for (const near of [true, false]) {
    assert.deepEqual(along(10, 20, 300, 90, near, 0, { x: 0, y: 0 }), { x: 10, y: 20 });
    assert.deepEqual(along(10, 20, 300, 90, near, 1, { x: 0, y: 0 }), { x: 300, y: 90 });
  }
});

test('the place of a subagent is the folder of its file, unless its agent works in there as well', () => {
  const root = node({ key: 'p', kind: 'project' }), a = node({ key: 'a', parent: root }), b = node({ key: 'b', parent: root });
  const inB = node({ key: 'b/f', kind: 'file', parent: b }), top = node({ key: 'readme', kind: 'file', parent: root }), inA = node({ key: 'a/f', kind: 'file', parent: a });
  assert.equal(placeOf(inB, a), b);
  assert.equal(placeOf(top, a), top, 'the whole project would say too little');
  assert.equal(placeOf(inA, a), inA);
  assert.equal(placeOf(b, a), b);
});

test('the subagents a camera keeps in view are at work; one without a file of its own is at its agent', () => {
  const layer = createAgents(), a = agent('a', {}, { file: '/p/a/x' });
  const sub = (n: string, state: Thing['state'], file?: string): Thing => ({ ...agent(n), id: `subagent:${n}`, kind: 'subagent', parent: a.id, state, attrs: file ? { file } : {} });
  const things = map(a, sub('1', 'running', '/p/b/y'), sub('2', 'ok', '/p/c/z'), sub('3', 'running'), sub('4', 'running', '/elsewhere'), { ...sub('5', 'running', '/p/b/y'), parent: 'agent:b' }, agent('b'));
  const drive = node({ key: 'drive', kind: 'drive' });
  const world = { around: (p: string) => [p.startsWith('/p/') ? node({ key: p, kind: 'file' }) : drive], nodeOf: () => null } as unknown as World;
  layer.data(things, [], world);
  assert.deepEqual(layer.helpers(a.id).map((h) => [h.id, h.at?.key]), [['subagent:1', '/p/b/y'], ['subagent:3', undefined], ['subagent:4', undefined]]);
});
