// Geometry for the flowchart and block diagram templates: sizes the boxes from their text, runs the
// layered layout and, for block diagrams with groups, lays out each group on its own and then the groups
// as boxes, joining the edges that cross a group border through port nodes on the group's sides.
import { layered, placeLabel, type Dir, type LEdge, type LNode, type Layout, type Pt } from './layout.ts';
import { monoWidth, textWidth, wrap } from './measure.ts';
import type { BlockContent, FlowContent, FlowKind } from './types.ts';

export interface Box { id: string; x: number; y: number; w: number; h: number }
export interface GeoEdge { index: number; from: string; to: string; label?: string; points: Pt[]; labelAt?: { x: number; y: number; anchor: 'start' | 'middle' }; back: boolean }
export interface FlowGeometry { width: number; height: number; nodes: Record<string, Box & { lines: string[]; kind: FlowKind }>; edges: GeoEdge[] }
export interface BlockGeometry { width: number; height: number; nodes: Record<string, Box & { lines: string[]; detail?: string }>; groups: (Box & { label: string })[]; edges: GeoEdge[] }

const PAD = 24;
const LINE = 15;

export function flowGeometry(c: FlowContent): FlowGeometry {
  const lines: Record<string, string[]> = {};
  const nodes: LNode[] = c.nodes.map((n) => {
    if (n.kind === 'decision') {
      const l = wrap(n.label, 118, 12, 3);
      lines[n.id] = l;
      const tw = Math.max(...l.map((s) => textWidth(s)));
      return { id: n.id, w: Math.max(132, tw * 1.55 + 44), h: Math.max(60, l.length * LINE + 40), shape: 'diamond' };
    }
    const l = wrap(n.label, 168, 12, 4);
    lines[n.id] = l;
    const tw = Math.max(...l.map((s) => textWidth(s)));
    const pill = n.kind === 'start' || n.kind === 'end';
    return { id: n.id, w: Math.min(214, Math.max(116, tw + (pill ? 40 : 30))), h: Math.max(40, l.length * LINE + 20) };
  });
  const edges: LEdge[] = c.edges.map((e) => ({ from: e.from, to: e.to, label: e.label, labelW: e.label ? monoWidth(e.label) : undefined }));
  const L = layered(nodes, edges, { dir: 'TB', rankGap: 50, nodeGap: 30 });
  return finish(L, PAD, PAD + 8, (id) => ({ lines: lines[id], kind: c.nodes.find((n) => n.id === id)!.kind }));
}

function finish<T>(L: Layout, padX: number, padY: number, extra: (id: string) => T) {
  const nodes: Record<string, Box & T> = {};
  for (const n of Object.values(L.nodes)) nodes[n.id] = { id: n.id, x: n.x - n.w / 2 + padX, y: n.y - n.h / 2 + padY, w: n.w, h: n.h, ...extra(n.id) };
  const edges: GeoEdge[] = L.edges.map((e) => ({
    index: e.index, from: e.from, to: e.to, label: e.label, back: e.back,
    points: e.points.map((p) => ({ x: p.x + padX, y: p.y + padY })),
    labelAt: e.labelAt ? { ...e.labelAt, x: e.labelAt.x + padX, y: e.labelAt.y + padY } : undefined,
  }));
  return { width: L.width + padX * 2, height: L.height + padY * 2, nodes, edges };
}

// ───────────────────────── block diagram ─────────────────────────

const G_PAD = 16, G_HEAD = 34;
const PORT_IN = '\u0001in:', PORT_OUT = '\u0001out:';

function blockSize(label: string, detail?: string) {
  const l = wrap(label, 168, 12.5, 2);
  const tw = Math.max(...l.map((s) => textWidth(s, 12.5) * 1.06));
  let d = detail;
  if (d) while (d.length > 4 && monoWidth(d) > 186) d = d.slice(0, -2).trimEnd() + '…';
  const dw = d ? monoWidth(d) : 0;
  return { lines: l, detail: d, w: Math.min(214, Math.max(124, Math.max(tw, dw) + 26)), h: 18 + l.length * LINE + (d ? 16 : 0) + 3 };
}

/**
 * Block diagram geometry. Tries left-to-right and top-to-bottom
 * and keeps the one that needs the least sideways scrolling on a sheet about 720 px wide
 * (scrolling down is cheaper than scrolling sideways). Groups use the same direction as the whole.
 */
export function blockGeometry(c: BlockContent, dirs?: { inner: Dir; top: Dir }): BlockGeometry {
  if (dirs) return blockWith(c, dirs.inner, dirs.top);
  const tries: [Dir, Dir][] = [['LR', 'LR'], ['TB', 'TB']];
  let best: BlockGeometry | null = null, bestScore = Infinity;
  for (const [inner, top] of tries) {
    const g = blockWith(c, inner, top);
    const score = Math.max(g.width / 720, g.height / 1000, 0.6) + (top === 'LR' ? 0 : 0.05);
    if (score < bestScore - 1e-6) { best = g; bestScore = score; }
  }
  return best!;
}

function blockWith(c: BlockContent, innerDir: Dir, topDir: Dir): BlockGeometry {
  const size = new Map(c.blocks.map((b) => [b.id, blockSize(b.label, b.detail)]));
  const groupOf = new Map(c.blocks.filter((b) => b.group && c.groups.some((g) => g.id === b.group)).map((b) => [b.id, b.group!]));
  const lnode = (id: string): LNode => ({ id, w: size.get(id)!.w, h: size.get(id)!.h });
  const labelW = (s?: string) => (s ? monoWidth(s) : undefined);
  const extra = (id: string) => ({ lines: size.get(id)!.lines, detail: size.get(id)!.detail });

  if (!groupOf.size) {
    const L = layered(c.blocks.map((b) => lnode(b.id)), c.links.map((e) => ({ from: e.from, to: e.to, label: e.label, labelW: labelW(e.label) })), { dir: topDir });
    const g = finish(L, PAD, PAD + 8, extra);
    return { ...g, groups: [] };
  }

  // each group on its own, with port nodes for edges that leave or enter it
  const inner = new Map<string, { L: Layout; w: number; h: number }>();
  for (const g of c.groups) {
    const members = c.blocks.filter((b) => groupOf.get(b.id) === g.id);
    if (!members.length) continue;
    const nodes: LNode[] = members.map((b) => lnode(b.id));
    const edges: LEdge[] = [];
    c.links.forEach((e, i) => {
      const fi = groupOf.get(e.from) === g.id, ti = groupOf.get(e.to) === g.id;
      if (fi && ti) edges.push({ from: e.from, to: e.to, label: e.label, labelW: labelW(e.label) });
      else if (fi) { nodes.push({ id: PORT_OUT + i, w: 0, h: 6, pin: 'last' }); edges.push({ from: e.from, to: PORT_OUT + i }); }
      else if (ti) { nodes.push({ id: PORT_IN + i, w: 0, h: 6, pin: 'first' }); edges.push({ from: PORT_IN + i, to: e.to }); }
    });
    const L = layered(nodes, edges, { dir: innerDir, rankGap: innerDir === 'LR' ? 44 : 40, maxCross: 520 });
    inner.set(g.id, { L, w: L.width + G_PAD * 2, h: L.height + G_PAD + G_HEAD });
  }

  // groups and loose blocks as one graph
  const top = (id: string) => (groupOf.has(id) ? `\u0002${groupOf.get(id)}` : id);
  const portOffset = (gid: string, portId: string) => {
    const g = inner.get(gid)!;
    const p = g.L.nodes[portId];
    if (!p) return 0;
    return topDir === 'LR' ? G_HEAD + p.y - g.h / 2 : G_PAD + p.x - g.w / 2;
  };
  const tNodes: LNode[] = [];
  const seen = new Set<string>();
  for (const b of c.blocks) {
    const id = top(b.id);
    if (seen.has(id)) continue;
    seen.add(id);
    if (groupOf.has(b.id)) { const g = inner.get(groupOf.get(b.id)!)!; tNodes.push({ id, w: g.w, h: g.h }); }
    else tNodes.push(lnode(b.id));
  }
  const crossing: number[] = [];
  const tEdges: LEdge[] = [];
  c.links.forEach((e, i) => {
    const gf = groupOf.get(e.from), gt = groupOf.get(e.to);
    if (gf && gf === gt) return;
    crossing.push(i);
    tEdges.push({
      from: top(e.from), to: top(e.to), label: e.label, labelW: labelW(e.label),
      fromOffset: gf ? portOffset(gf, PORT_OUT + i) : undefined,
      toOffset: gt ? portOffset(gt, PORT_IN + i) : undefined,
    });
  });
  const T = layered(tNodes, tEdges, { dir: topDir, rankGap: 56, maxCross: 760 });

  // absolute positions
  const nodes: BlockGeometry['nodes'] = {};
  const groups: BlockGeometry['groups'] = [];
  const origin = new Map<string, Pt>();
  for (const g of c.groups) {
    const box = T.nodes[`\u0002${g.id}`];
    const In = inner.get(g.id);
    if (!box || !In) continue;
    const x = box.x - box.w / 2, y = box.y - box.h / 2;
    groups.push({ id: g.id, label: g.label, x, y, w: box.w, h: box.h });
    origin.set(g.id, { x: x + G_PAD, y: y + G_HEAD });
    for (const n of Object.values(In.L.nodes)) {
      if (n.id.startsWith('\u0001')) continue;
      nodes[n.id] = { id: n.id, x: x + G_PAD + n.x - n.w / 2, y: y + G_HEAD + n.y - n.h / 2, w: n.w, h: n.h, ...extra(n.id) };
    }
  }
  for (const b of c.blocks) {
    if (groupOf.has(b.id)) continue;
    const n = T.nodes[b.id];
    nodes[b.id] = { id: b.id, x: n.x - n.w / 2, y: n.y - n.h / 2, w: n.w, h: n.h, ...extra(b.id) };
  }
  const shift = (pts: Pt[], o: Pt) => pts.map((p) => ({ x: p.x + o.x, y: p.y + o.y }));

  const edges: GeoEdge[] = [];
  // edges inside one group
  for (const g of c.groups) {
    const In = inner.get(g.id), o = origin.get(g.id);
    if (!In || !o) continue;
    for (const e of In.L.edges) {
      if (e.from.startsWith('\u0001') || e.to.startsWith('\u0001')) continue;
      const pts = shift(e.points, o);
      const idx = c.links.findIndex((l, i) => l.from === e.from && l.to === e.to && !edges.some((x) => x.index === i));
      edges.push({ index: idx, from: e.from, to: e.to, label: e.label, points: pts, labelAt: e.labelAt ? { ...e.labelAt, x: e.labelAt.x + o.x, y: e.labelAt.y + o.y } : undefined, back: e.back });
    }
  }
  // edges across groups: inner part to the port, the top-level part, inner part from the port
  let lane = 0;
  const bottom = Math.max(...Object.values(T.nodes).map((n) => n.y + n.h / 2));
  crossing.forEach((i, k) => {
    const link = c.links[i];
    const te = T.edges[k];
    const gf = groupOf.get(link.from), gt = groupOf.get(link.to);
    const innerPart = (gid: string, from: string, to: string) => {
      const e = inner.get(gid)!.L.edges.find((x) => x.from === from && x.to === to);
      return e ? shift(e.points, origin.get(gid)!) : [];
    };
    const head = gf ? innerPart(gf, link.from, PORT_OUT + i) : [];
    const tail = gt ? innerPart(gt, PORT_IN + i, link.to) : [];
    let pts: Pt[];
    if (te.self) pts = te.points;
    else if (te.back) {
      const fb = gf ? groups.find((g) => g.id === gf)! : nodes[link.from];
      const tb = gt ? groups.find((g) => g.id === gt)! : nodes[link.to];
      const sy = head.length ? head[head.length - 1].y : fb.y + fb.h / 2;
      const ty = tail.length ? tail[0].y : tb.y + tb.h / 2;
      const ch = bottom + 18 + 12 * lane++;
      pts = [
        ...(head.length ? head : [{ x: fb.x + fb.w, y: sy }]),
        { x: fb.x + fb.w + 10, y: sy }, { x: fb.x + fb.w + 10, y: ch }, { x: tb.x - 10, y: ch }, { x: tb.x - 10, y: ty },
        ...(tail.length ? tail : [{ x: tb.x, y: ty }]),
      ];
    } else {
      pts = [...head, ...te.points, ...tail];
    }
    pts = orthogonal(pts);
    edges.push({ index: i, from: link.from, to: link.to, label: link.label, points: pts, labelAt: link.label ? placeLabel(pts, monoWidth(link.label)) : undefined, back: te.back });
  });

  // bounding box → padding
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const grow = (x: number, y: number) => { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); };
  for (const b of [...Object.values(nodes), ...groups]) { grow(b.x, b.y - 10); grow(b.x + b.w, b.y + b.h); }
  for (const e of edges) {
    for (const p of e.points) grow(p.x, p.y);
    if (e.labelAt && e.label) {
      const w = monoWidth(e.label);
      const x0 = e.labelAt.anchor === 'middle' ? e.labelAt.x - w / 2 : e.labelAt.x;
      grow(x0 - 4, e.labelAt.y - 12); grow(x0 + w + 4, e.labelAt.y + 4);
    }
  }
  const dx = PAD - minX, dy = PAD - minY;
  for (const n of Object.values(nodes)) { n.x += dx; n.y += dy; }
  for (const g of groups) { g.x += dx; g.y += dy; }
  for (const e of edges) {
    e.points = e.points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
    if (e.labelAt) e.labelAt = { ...e.labelAt, x: e.labelAt.x + dx, y: e.labelAt.y + dy };
  }
  edges.sort((a, b) => a.index - b.index);
  return { width: maxX - minX + PAD * 2, height: maxY - minY + PAD * 2, nodes, groups, edges };
}

/** Drops repeated and collinear points and inserts an elbow where two points are not axis-aligned. */
export function orthogonal(pts: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.x - p.x) < 0.5 && Math.abs(last.y - p.y) < 0.5) continue;
    if (last && Math.abs(last.x - p.x) >= 0.5 && Math.abs(last.y - p.y) >= 0.5) {
      const mx = (last.x + p.x) / 2;
      out.push({ x: mx, y: last.y }, { x: mx, y: p.y });
    }
    out.push(p);
    while (out.length >= 3) {
      const [a, b, c] = out.slice(-3);
      const col = (Math.abs(a.x - b.x) < 0.5 && Math.abs(b.x - c.x) < 0.5) || (Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - c.y) < 0.5);
      if (!col) break;
      out.splice(out.length - 2, 1);
    }
  }
  return out;
}
