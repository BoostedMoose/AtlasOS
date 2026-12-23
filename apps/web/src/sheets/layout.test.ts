import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isotonic, layered, type LEdge, type LNode, type Layout } from './layout.ts';
import { blockGeometry, flowGeometry } from './diagram.ts';
import type { BlockContent, FlowContent } from './types.ts';

const box = (id: string, w = 120, h = 40): LNode => ({ id, w, h });
const E = (from: string, to: string, label?: string): LEdge => ({ from, to, label });

function noOverlap(L: Layout) {
  const ns = Object.values(L.nodes);
  for (let i = 0; i < ns.length; i++) for (let j = i + 1; j < ns.length; j++) {
    const a = ns[i], b = ns[j];
    const ox = Math.abs(a.x - b.x) < (a.w + b.w) / 2 - 0.5;
    const oy = Math.abs(a.y - b.y) < (a.h + b.h) / 2 - 0.5;
    assert.ok(!(ox && oy), `nodes ${a.id} and ${b.id} overlap`);
  }
}

function inBounds(L: Layout) {
  for (const n of Object.values(L.nodes)) {
    assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y), `${n.id} has a position`);
    assert.ok(n.x - n.w / 2 >= -0.5 && n.y - n.h / 2 >= -0.5, `${n.id} starts inside`);
    assert.ok(n.x + n.w / 2 <= L.width + 0.5 && n.y + n.h / 2 <= L.height + 0.5, `${n.id} ends inside`);
  }
  for (const e of L.edges) for (const p of e.points) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
    assert.ok(p.x >= -0.5 && p.y >= -0.5 && p.x <= L.width + 0.5 && p.y <= L.height + 0.5, `edge ${e.from}→${e.to} stays inside`);
  }
}

function orthogonal(L: Layout) {
  for (const e of L.edges) {
    assert.ok(e.points.length >= 2, `edge ${e.from}→${e.to} has points`);
    for (let i = 1; i < e.points.length; i++) {
      const a = e.points[i - 1], b = e.points[i];
      assert.ok(Math.abs(a.x - b.x) < 0.5 || Math.abs(a.y - b.y) < 0.5, `edge ${e.from}→${e.to} segment ${i} is axis-aligned`);
    }
  }
}

/** Every edge starts on the border of its source and ends on the border of its target. */
function attached(L: Layout) {
  const onBorder = (p: { x: number; y: number }, id: string) => {
    const n = L.nodes[id];
    const dx = Math.abs(p.x - n.x), dy = Math.abs(p.y - n.y);
    if (n.shape === 'diamond') return Math.abs(dx / (n.w / 2) + dy / (n.h / 2) - 1) < 0.02 || (dx < 0.5 && Math.abs(dy - n.h / 2) < 0.5) || (dy < 0.5 && Math.abs(dx - n.w / 2) < 0.5);
    return (Math.abs(dx - n.w / 2) < 0.5 && dy <= n.h / 2 + 0.5) || (Math.abs(dy - n.h / 2) < 0.5 && dx <= n.w / 2 + 0.5);
  };
  for (const e of L.edges) {
    assert.ok(onBorder(e.points[0], e.from), `edge ${e.from}→${e.to} leaves the border of ${e.from}`);
    assert.ok(onBorder(e.points[e.points.length - 1], e.to), `edge ${e.from}→${e.to} arrives on the border of ${e.to}`);
  }
}

/** No straight segment passes through a node that is not one of its ends. */
function noEdgeThroughNodes(L: Layout) {
  for (const e of L.edges) {
    for (let i = 1; i < e.points.length; i++) {
      const a = e.points[i - 1], b = e.points[i];
      for (const n of Object.values(L.nodes)) {
        if (n.id === e.from || n.id === e.to) continue;
        const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
        const hit = x1 > n.x - n.w / 2 + 1 && x0 < n.x + n.w / 2 - 1 && y1 > n.y - n.h / 2 + 1 && y0 < n.y + n.h / 2 - 1;
        assert.ok(!hit, `edge ${e.from}→${e.to} runs through ${n.id}`);
      }
    }
  }
}

function checkAll(L: Layout) { noOverlap(L); inBounds(L); orthogonal(L); attached(L); noEdgeThroughNodes(L); }

test('a chain goes down in order', () => {
  const L = layered(['a', 'b', 'c'].map((x) => box(x)), [E('a', 'b'), E('b', 'c')]);
  checkAll(L);
  assert.ok(L.nodes.a.y < L.nodes.b.y && L.nodes.b.y < L.nodes.c.y);
  assert.equal(L.nodes.a.x, L.nodes.c.x);
});

test('left to right puts ranks in columns', () => {
  const L = layered(['a', 'b', 'c'].map((x) => box(x)), [E('a', 'b'), E('b', 'c')], { dir: 'LR' });
  checkAll(L);
  assert.ok(L.nodes.a.x < L.nodes.b.x && L.nodes.b.x < L.nodes.c.x);
});

test('cycles are broken and drawn as back edges', () => {
  const L = layered(['a', 'b', 'c', 'd'].map((x) => box(x)), [E('a', 'b'), E('b', 'c'), E('c', 'a'), E('c', 'd'), E('d', 'b', 'retry')]);
  checkAll(L);
  const backs = L.edges.filter((e) => e.back);
  assert.equal(backs.length, 2);
  assert.ok(L.nodes.a.rank < L.nodes.b.rank && L.nodes.b.rank < L.nodes.c.rank);
  assert.ok(L.edges.find((e) => e.label === 'retry')?.labelAt, 'back edge keeps its label');
});

test('a graph that is one big cycle still lays out', () => {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  const L = layered(ids.map((x) => box(x)), ids.map((x, i) => E(x, ids[(i + 1) % ids.length])));
  checkAll(L);
  assert.equal(L.edges.filter((e) => e.back).length, 1);
});

test('self loops and duplicate edges', () => {
  const L = layered(['a', 'b'].map((x) => box(x)), [E('a', 'a'), E('a', 'b'), E('a', 'b', 'again')]);
  noOverlap(L); inBounds(L); orthogonal(L);
  assert.ok(L.edges[0].self);
  assert.notDeepEqual(L.edges[1].points, L.edges[2].points, 'parallel edges get separate ports');
});

test('disconnected nodes and components sit side by side without overlap', () => {
  const nodes = ['a', 'b', 'c', 'x', 'y', 'lonely', 'alone'].map((x) => box(x));
  const L = layered(nodes, [E('a', 'b'), E('b', 'c'), E('x', 'y')]);
  checkAll(L);
  assert.equal(Object.keys(L.nodes).length, 7);
});

test('many isolated nodes wrap into rows instead of one endless line', () => {
  const L = layered(Array.from({ length: 30 }, (_, i) => box(`n${i}`)), []);
  checkAll(L);
  assert.ok(L.width <= 1100, `width ${L.width}`);
  assert.ok(L.height > 100);
});

test('edges to unknown nodes are dropped, duplicates of node ids ignored', () => {
  const L = layered([box('a'), box('a'), box('b')], [E('a', 'b'), E('a', 'ghost')]);
  assert.equal(Object.keys(L.nodes).length, 2);
  assert.equal(L.edges.length, 1);
});

test('long labels and big boxes do not overlap', () => {
  const nodes = [box('a', 214, 80), box('b', 120, 40), box('c', 214, 95), box('d', 130, 60)];
  const L = layered(nodes, [E('a', 'b', 'a rather long edge label that keeps going'), E('a', 'c'), E('b', 'd'), E('c', 'd', 'x'.repeat(40))], { dir: 'LR' });
  checkAll(L);
});

test('long edges route around the ranks they skip', () => {
  const L = layered(['a', 'b', 'c', 'd', 'e'].map((x) => box(x)), [E('a', 'b'), E('b', 'c'), E('c', 'd'), E('a', 'd'), E('a', 'e'), E('d', 'e')]);
  checkAll(L);
});

test('crossings are reduced on a simple bipartite case', () => {
  // given in an order that crosses; the layout should untangle it
  const L = layered(['a', 'b', 'x', 'y'].map((n) => box(n)), [E('a', 'y'), E('b', 'x')]);
  const ax = L.nodes.a.x, bx = L.nodes.b.x, xx = L.nodes.x.x, yx = L.nodes.y.x;
  assert.ok((ax - bx) * (yx - xx) > 0, 'edges do not cross');
});

function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

for (const seed of Array.from({ length: 16 }, (_, i) => i + 1)) {
  for (const dir of ['TB', 'LR'] as const) {
    test(`40 nodes with cycles, seed ${seed}, ${dir}`, () => {
      const r = rng(seed);
      const nodes = Array.from({ length: 40 }, (_, i) => ({ id: `n${i}`, w: 100 + Math.floor(r() * 110), h: 40 + Math.floor(r() * 3) * 15, shape: r() < 0.2 ? ('diamond' as const) : ('rect' as const) }));
      const edges: LEdge[] = [];
      for (let i = 1; i < 40; i++) edges.push(E(`n${Math.floor(r() * i)}`, `n${i}`, r() < 0.3 ? 'yes' : undefined));
      for (let k = 0; k < 12; k++) edges.push(E(`n${Math.floor(r() * 40)}`, `n${Math.floor(r() * 40)}`, r() < 0.3 ? 'retry' : undefined));
      const t0 = performance.now();
      const L = layered(nodes, edges, { dir });
      const ms = performance.now() - t0;
      checkAll(L);
      assert.equal(Object.keys(L.nodes).length, 40);
      assert.equal(L.edges.length, edges.length);
      assert.ok(ms < 1500, `took ${ms.toFixed(0)} ms`);
    });
  }
}

test('isotonic regression keeps order and fits', () => {
  assert.deepEqual(isotonic([1, 3, 2, 4], [1, 1, 1, 1]), [1, 2.5, 2.5, 4]);
  assert.deepEqual(isotonic([5, 4, 3], [1, 1, 1]), [4, 4, 4]);
});

test('the same input gives the same layout', () => {
  const nodes = ['a', 'b', 'c', 'd'].map((x) => box(x));
  const edges = [E('a', 'b'), E('a', 'c'), E('b', 'd'), E('c', 'd'), E('d', 'a')];
  assert.deepEqual(layered(nodes, edges), layered(nodes, edges));
});

// ── template geometry ──

const iso: FlowContent = {
  nodes: [
    { id: 'ready', label: 'Answer ready', kind: 'start', status: 'done' },
    { id: 'fits', label: 'Fits one frame?', kind: 'decision', status: 'done' },
    { id: 'sf', label: 'Send single frame', kind: 'step', status: 'done' },
    { id: 'ff', label: 'Send first frame, start T_ACK', kind: 'step', status: 'done' },
    { id: 'fc', label: 'Flow control?', kind: 'decision', status: 'done' },
    { id: 'cts', label: 'CTS: send a block of CFs', kind: 'step', status: 'done' },
    { id: 'wait', label: 'WAIT: restart T_ACK, count misses', kind: 'step', status: 'now' },
    { id: 'ovf', label: 'FULL: abort, tell lock', kind: 'step' },
    { id: 'max', label: 'misses > max or T_ACK expired?', kind: 'decision', status: 'now' },
    { id: 'abort', label: 'Abort · ERR_misses_OVRN', kind: 'end', status: 'next' },
    { id: 'okay', label: 'Transfer complete', kind: 'end', status: 'done' },
  ],
  edges: [
    { from: 'ready', to: 'fits' }, { from: 'fits', to: 'sf', label: 'yes' }, { from: 'fits', to: 'ff', label: 'no' }, { from: 'ff', to: 'fc' },
    { from: 'fc', to: 'cts', label: 'CTS' }, { from: 'fc', to: 'wait', label: 'WAIT' }, { from: 'fc', to: 'ovf', label: 'FULL' },
    { from: 'wait', to: 'max' }, { from: 'max', to: 'abort', label: 'yes' }, { from: 'max', to: 'fc', label: 'no' }, { from: 'cts', to: 'okay', label: 'last CF' },
  ],
};

test('flowchart geometry: every node and edge placed inside the canvas', () => {
  const g = flowGeometry(iso);
  assert.equal(Object.keys(g.nodes).length, iso.nodes.length);
  assert.equal(g.edges.length, iso.edges.length);
  for (const n of Object.values(g.nodes)) assert.ok(n.x >= 0 && n.y >= 0 && n.x + n.w <= g.width && n.y + n.h <= g.height);
  for (const e of g.edges) for (const p of e.points) assert.ok(p.x >= 0 && p.y >= 0 && p.x <= g.width && p.y <= g.height);
});

test('flowchart geometry: a very long label wraps and ends in an ellipsis', () => {
  const g = flowGeometry({ nodes: [{ id: 'a', label: 'word '.repeat(80), kind: 'step' }, { id: 'b', label: 'Supercalifragilisticexpialidocious_and_more_without_spaces_at_all', kind: 'decision' }], edges: [{ from: 'a', to: 'b' }] });
  assert.ok(g.nodes.a.lines.length <= 4);
  assert.ok(g.nodes.a.lines[g.nodes.a.lines.length - 1].endsWith('…'));
  assert.ok(g.nodes.a.w <= 214);
  assert.ok(g.nodes.b.lines.length <= 3);
});

const blocks: BlockContent = {
  groups: [{ id: 'bench', label: 'Bench' }, { id: 'fw', label: 'Arm program · small kernel' }],
  blocks: [
    { id: 'sensors', label: 'sensor-board', detail: 'board · fast bus', group: 'bench', external: true },
    { id: 'tester', label: 'Bench tester', detail: 'python-can', group: 'bench', external: true },
    { id: 'drv', label: 'bus driver', detail: 'mcp2518fd.c', group: 'fw' },
    { id: 'bus', label: 'can_bus', detail: 'filters · RX queue', group: 'fw' },
    { id: 'board', label: 'Board · setup', detail: 'arm.yaml', group: 'fw' },
    { id: 'motion', label: 'Motion bus', detail: 'motion.c', group: 'fw', now: true },
    { id: 'lock', label: 'Lock', detail: 'open close reset', group: 'fw' },
    { id: 'tests', label: 'Tests', detail: 'test · 47', group: 'fw' },
    { id: 'store', label: 'store', detail: 'position ring', group: 'fw' },
    { id: 'scope', label: 'Scope', detail: 'loose block' },
  ],
  links: [
    { from: 'tester', to: 'sensors', label: 'cable' }, { from: 'sensors', to: 'drv', label: 'fast bus' }, { from: 'drv', to: 'bus', label: 'frames' },
    { from: 'bus', to: 'motion', label: 'messages' }, { from: 'motion', to: 'lock', label: 'payload' }, { from: 'lock', to: 'store', label: 'positions' },
    { from: 'board', to: 'drv', label: 'pins' }, { from: 'tests', to: 'motion', label: 'test_ack.c' }, { from: 'scope', to: 'sensors' }, { from: 'store', to: 'tester', label: 'readout' },
  ],
};

test('block geometry with groups: members inside their group, groups apart, edges complete', () => {
  const g = blockGeometry(blocks);
  assert.equal(g.groups.length, 2);
  assert.equal(g.edges.length, blocks.links.length);
  for (const b of blocks.blocks) {
    const n = g.nodes[b.id];
    assert.ok(n, `${b.id} placed`);
    if (!b.group) continue;
    const gr = g.groups.find((x) => x.id === b.group)!;
    assert.ok(n.x >= gr.x && n.y >= gr.y && n.x + n.w <= gr.x + gr.w && n.y + n.h <= gr.y + gr.h, `${b.id} inside ${gr.id}`);
  }
  const [a, b] = g.groups;
  const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
  assert.ok(apart, 'groups do not overlap');
  for (const e of g.edges) {
    assert.ok(e.points.length >= 2);
    for (let i = 1; i < e.points.length; i++) {
      const p = e.points[i - 1], q = e.points[i];
      assert.ok(Math.abs(p.x - q.x) < 0.5 || Math.abs(p.y - q.y) < 0.5, `edge ${e.from}→${e.to} is orthogonal`);
    }
    const s = g.nodes[e.from], t = g.nodes[e.to];
    const first = e.points[0], last = e.points[e.points.length - 1];
    const near = (p: { x: number; y: number }, n: { x: number; y: number; w: number; h: number }) => p.x >= n.x - 1 && p.x <= n.x + n.w + 1 && p.y >= n.y - 1 && p.y <= n.y + n.h + 1;
    assert.ok(near(first, s), `edge ${e.from}→${e.to} starts at ${e.from}`);
    assert.ok(near(last, t), `edge ${e.from}→${e.to} ends at ${e.to}`);
  }
});

test('block geometry without groups', () => {
  const g = blockGeometry({ groups: [], blocks: blocks.blocks.map((b) => ({ ...b, group: undefined })), links: blocks.links });
  assert.equal(Object.keys(g.nodes).length, blocks.blocks.length);
  assert.ok(g.width > 0 && g.height > 0);
});
