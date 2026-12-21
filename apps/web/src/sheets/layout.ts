// Layered graph layout for flowcharts and block diagrams (Sugiyama style, no library):
// cycle breaking → rank assignment → dummy nodes for long edges → crossing reduction by barycenter
// sweeps and transposition → cross-axis placement by isotonic regression → orthogonal edge routing.
// Plain TypeScript without DOM so it runs under node:test. Coordinates: x right, y down, node x/y = centre.

export type Dir = 'TB' | 'LR';

export interface LNode {
  id: string;
  w: number;
  h: number;
  shape?: 'rect' | 'diamond';
  /** first: own rank before all others; last: own rank after all others (ports of a group box) */
  pin?: 'first' | 'last';
}

export interface LEdge {
  from: string;
  to: string;
  label?: string;
  labelW?: number;
  /** fixed port position across the node side, relative to the node centre */
  fromOffset?: number;
  toOffset?: number;
}

export interface Pt { x: number; y: number }

export interface PNode extends LNode { x: number; y: number; rank: number; order: number }

export interface PEdge {
  /** index into the input edge list */
  index: number;
  from: string;
  to: string;
  label?: string;
  points: Pt[];
  back: boolean;
  self: boolean;
  labelAt?: { x: number; y: number; anchor: 'start' | 'middle' };
}

export interface Layout { nodes: Record<string, PNode>; edges: PEdge[]; width: number; height: number }

export interface LayoutOptions {
  dir?: Dir;
  /** space between ranks along the flow */
  rankGap?: number;
  /** space between neighbouring nodes in one rank */
  nodeGap?: number;
  componentGap?: number;
  /** disconnected parts wrap into a new row (TB) or column (LR) beyond this extent */
  maxCross?: number;
}

const LABEL_H = 15;

/** Lay out a graph. Unknown edge endpoints are dropped; duplicate node ids keep the first. */
export function layered(nodesIn: LNode[], edgesIn: LEdge[], opt: LayoutOptions = {}): Layout {
  const dir = opt.dir ?? 'TB';
  const byId = new Map<string, LNode>();
  for (const n of nodesIn) if (n.id && !byId.has(n.id)) byId.set(n.id, n);
  const edges = edgesIn.map((e, index) => ({ ...e, index })).filter((e) => byId.has(e.from) && byId.has(e.to));

  // connected components, in input order of their first node
  const parent = new Map<string, string>();
  const find = (a: string): string => {
    let r = a;
    while (parent.get(r) !== r) r = parent.get(r)!;
    let c = a;
    while (parent.get(c) !== r) { const n = parent.get(c)!; parent.set(c, r); c = n; }
    return r;
  };
  for (const id of byId.keys()) parent.set(id, id);
  for (const e of edges) { const a = find(e.from), b = find(e.to); if (a !== b) parent.set(b, a); }
  const comps = new Map<string, { nodes: LNode[]; edges: IEdge[] }>();
  for (const n of byId.values()) {
    const r = find(n.id);
    if (!comps.has(r)) comps.set(r, { nodes: [], edges: [] });
    comps.get(r)!.nodes.push(n);
  }
  for (const e of edges) comps.get(find(e.from))!.edges.push(e);

  const parts = [...comps.values()].map((c) => layoutComponent(c.nodes, c.edges, dir, opt));

  // shelf packing: components side by side across the flow, wrapping when too wide
  const gap = opt.componentGap ?? 40;
  const maxCross = Math.max(opt.maxCross ?? (dir === 'TB' ? 1000 : 720), ...parts.map((p) => p.extC));
  const nodes: Record<string, PNode> = {};
  const outEdges: PEdge[] = [];
  let shelfM = 0, shelfC = 0, shelfDepth = 0, totalM = 0, totalC = 0;
  for (const p of parts) {
    if (shelfC > 0 && shelfC + p.extC > maxCross) { shelfM += shelfDepth + gap; shelfC = 0; shelfDepth = 0; }
    const dm = shelfM - p.minM, dc = shelfC - p.minC;
    const map = (m: number, c: number): Pt => (dir === 'TB' ? { x: c + dc, y: m + dm } : { x: m + dm, y: c + dc });
    for (const n of p.nodes) {
      const q = map(n.m, n.c);
      nodes[n.node.id] = { ...n.node, x: q.x, y: q.y, rank: n.rank, order: n.order };
    }
    for (const r of p.routes) {
      const pts = r.points.map((a) => map(a.m, a.c));
      const e: PEdge = { index: r.edge.index, from: r.edge.from, to: r.edge.to, points: pts, back: r.back, self: r.self };
      if (r.edge.label) { e.label = r.edge.label; e.labelAt = placeLabel(pts, r.edge.labelW ?? r.edge.label.length * 6.6); }
      outEdges.push(e);
    }
    shelfC += p.extC + gap;
    shelfDepth = Math.max(shelfDepth, p.extM);
    totalM = Math.max(totalM, shelfM + p.extM);
    totalC = Math.max(totalC, shelfC - gap);
  }
  outEdges.sort((a, b) => a.index - b.index);
  return dir === 'TB'
    ? { nodes, edges: outEdges, width: totalC, height: totalM }
    : { nodes, edges: outEdges, width: totalM, height: totalC };
}

/** Where an edge label goes: above the longest horizontal run that fits it, else beside the longest vertical run. */
export function placeLabel(pts: Pt[], w: number): { x: number; y: number; anchor: 'start' | 'middle' } {
  let bestH = -1, hi = -1, bestV = -1, vi = -1;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y);
    if (dy < 0.5 && dx > bestH) { bestH = dx; hi = i; }
    if (dx < 0.5 && dy > bestV) { bestV = dy; vi = i; }
  }
  if (hi > 0 && bestH >= w + 8) {
    const a = pts[hi - 1], b = pts[hi];
    return { x: (a.x + b.x) / 2, y: a.y - 5, anchor: 'middle' };
  }
  if (vi > 0 && bestV >= LABEL_H + 4) {
    const a = pts[vi - 1], b = pts[vi];
    return { x: a.x + 6, y: (a.y + b.y) / 2 + 4, anchor: 'start' };
  }
  const i = hi > 0 ? hi : Math.max(1, Math.floor(pts.length / 2));
  const a = pts[i - 1] ?? pts[0], b = pts[i] ?? pts[0];
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 - 5, anchor: 'middle' };
}

// ───────────────────────── one component, in abstract coordinates ─────────────────────────
// m runs along the flow (y for TB, x for LR), c across it.

interface IEdge extends LEdge { index: number }
interface AP { m: number; c: number }
interface Placed { node: LNode; m: number; c: number; rank: number; order: number }
interface Route { edge: IEdge; points: AP[]; back: boolean; self: boolean }
interface Part { nodes: Placed[]; routes: Route[]; minM: number; minC: number; extM: number; extC: number }

interface V { id: string; sm: number; sc: number; dummy: boolean; shape: 'rect' | 'diamond'; rank: number }
interface Seg { a: string; b: string; edge: number }

function layoutComponent(nodes: LNode[], edges: IEdge[], dir: Dir, opt: LayoutOptions): Part {
  const TB = dir === 'TB';
  const rankGapBase = opt.rankGap ?? (TB ? 56 : 64);
  const nodeGap = opt.nodeGap ?? (TB ? 32 : 22);
  const index = new Map(nodes.map((n, i) => [n.id, i]));
  const self = edges.filter((e) => e.from === e.to);
  const real = edges.filter((e) => e.from !== e.to);

  // 1. break cycles: DFS from sources in input order, edges into the stack are reversed
  const out = new Map<string, IEdge[]>(nodes.map((n) => [n.id, []]));
  const indeg = new Map<string, number>(nodes.map((n) => [n.id, 0]));
  for (const e of real) { out.get(e.from)!.push(e); indeg.set(e.to, indeg.get(e.to)! + 1); }
  const state = new Map<string, number>();
  const back = new Set<number>();
  const roots = [...nodes.filter((n) => indeg.get(n.id) === 0 && n.pin !== 'last'), ...nodes];
  for (const r of roots) {
    if (state.get(r.id)) continue;
    const stack: { id: string; i: number }[] = [{ id: r.id, i: 0 }];
    state.set(r.id, 1);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const list = out.get(top.id)!;
      if (top.i >= list.length) { state.set(top.id, 2); stack.pop(); continue; }
      const e = list[top.i++];
      const s = state.get(e.to) ?? 0;
      if (s === 1) back.add(e.index);
      else if (s === 0) { state.set(e.to, 1); stack.push({ id: e.to, i: 0 }); }
    }
  }
  const dag = real.map((e) => (back.has(e.index) ? { u: e.to, v: e.from, e } : { u: e.from, v: e.to, e }));

  // 2. ranks: longest path, then sources pulled down next to their first successor
  const succ = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  const pred = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  for (const d of dag) { succ.get(d.u)!.push(d.v); pred.get(d.v)!.push(d.u); }
  const topo: string[] = [];
  const deg = new Map(nodes.map((n) => [n.id, pred.get(n.id)!.length]));
  const ready = nodes.filter((n) => deg.get(n.id) === 0).map((n) => n.id);
  while (ready.length) {
    ready.sort((a, b) => index.get(a)! - index.get(b)!);
    const id = ready.shift()!;
    topo.push(id);
    for (const s of succ.get(id)!) { deg.set(s, deg.get(s)! - 1); if (deg.get(s) === 0) ready.push(s); }
  }
  const rank = new Map<string, number>();
  for (const id of topo) rank.set(id, Math.max(0, ...pred.get(id)!.map((p) => rank.get(p)! + 1)));
  for (let i = topo.length - 1; i >= 0; i--) {
    const id = topo[i];
    if (pred.get(id)!.length === 0 && succ.get(id)!.length > 0) rank.set(id, Math.min(...succ.get(id)!.map((s) => rank.get(s)!)) - 1);
  }
  const pinned = (p: 'first' | 'last') => nodes.filter((n) => n.pin === p);
  const free = nodes.filter((n) => !n.pin);
  const lo = free.length ? Math.min(...free.map((n) => rank.get(n.id)!)) : 0;
  const hi = free.length ? Math.max(...free.map((n) => rank.get(n.id)!)) : 0;
  for (const n of pinned('first')) rank.set(n.id, lo - 1);
  for (const n of pinned('last')) rank.set(n.id, hi + 1);
  const base = Math.min(...nodes.map((n) => rank.get(n.id)!));
  for (const n of nodes) rank.set(n.id, rank.get(n.id)! - base);

  // 3. dummy nodes so every segment spans exactly one rank
  const vs = new Map<string, V>();
  for (const n of nodes) {
    vs.set(n.id, { id: n.id, sm: TB ? n.h : n.w, sc: TB ? n.w : n.h, dummy: false, shape: n.shape ?? 'rect', rank: rank.get(n.id)! });
  }
  const segs: Seg[] = [];
  const chains = new Map<number, string[]>();
  let dn = 0;
  for (const d of dag) {
    const ru = rank.get(d.u)!, rv = rank.get(d.v)!;
    const chain = [d.u];
    for (let r = ru + 1; r < rv; r++) {
      const id = `\u0000${dn++}`;
      vs.set(id, { id, sm: 0, sc: 10, dummy: true, shape: 'rect', rank: r });
      chain.push(id);
    }
    chain.push(d.v);
    for (let i = 1; i < chain.length; i++) segs.push({ a: chain[i - 1], b: chain[i], edge: d.e.index });
    chains.set(d.e.index, back.has(d.e.index) ? chain.slice().reverse() : chain);
  }
  const nRanks = Math.max(...[...vs.values()].map((v) => v.rank)) + 1;

  // 4. order within ranks
  const up = new Map<string, string[]>([...vs.keys()].map((k) => [k, []]));
  const down = new Map<string, string[]>([...vs.keys()].map((k) => [k, []]));
  for (const s of segs) { down.get(s.a)!.push(s.b); up.get(s.b)!.push(s.a); }
  let layers: string[][] = Array.from({ length: nRanks }, () => []);
  {
    const seen = new Set<string>();
    const visit = (start: string) => {
      const st = [start];
      while (st.length) {
        const id = st.pop()!;
        if (seen.has(id)) continue;
        seen.add(id);
        layers[vs.get(id)!.rank].push(id);
        const next = [...down.get(id)!].reverse();
        for (const n of next) if (!seen.has(n)) st.push(n);
      }
    };
    for (const n of nodes) if (up.get(n.id)!.length === 0) visit(n.id);
    for (const id of vs.keys()) visit(id);
  }
  const posOf = (ls: string[][]) => {
    const p = new Map<string, number>();
    for (const l of ls) l.forEach((id, i) => p.set(id, i));
    return p;
  };
  const crossingsBetween = (ls: string[][], r: number, pos: Map<string, number>) => {
    const pairs: [number, number][] = [];
    for (const a of ls[r]) for (const b of down.get(a)!) pairs.push([pos.get(a)!, pos.get(b)!]);
    let c = 0;
    for (let i = 0; i < pairs.length; i++) for (let j = i + 1; j < pairs.length; j++) {
      const [a1, b1] = pairs[i], [a2, b2] = pairs[j];
      if ((a1 - a2) * (b1 - b2) < 0) c++;
    }
    return c;
  };
  const crossings = (ls: string[][]) => {
    const pos = posOf(ls);
    let c = 0;
    for (let r = 0; r + 1 < ls.length; r++) c += crossingsBetween(ls, r, pos);
    return c;
  };
  let best = layers.map((l) => l.slice());
  let bestC = crossings(best);
  for (let it = 0; it < 24 && bestC > 0; it++) {
    const downward = it % 2 === 0;
    const pos = posOf(layers);
    const range = downward ? [...Array(nRanks).keys()].slice(1) : [...Array(nRanks).keys()].slice(0, -1).reverse();
    for (const r of range) {
      const nb = downward ? up : down;
      const key = new Map<string, number>();
      layers[r].forEach((id, i) => {
        const ns = nb.get(id)!;
        key.set(id, ns.length ? ns.reduce((s, n) => s + pos.get(n)!, 0) / ns.length : i);
      });
      layers[r] = layers[r].slice().sort((a, b) => key.get(a)! - key.get(b)!);
      layers[r].forEach((id, i) => pos.set(id, i));
    }
    // transposition: swap neighbours while that removes crossings
    for (let r = 0; r < nRanks; r++) {
      let improved = true, guard = 0;
      while (improved && guard++ < 8) {
        improved = false;
        for (let i = 0; i + 1 < layers[r].length; i++) {
          const before = (r > 0 ? crossingsBetween(layers, r - 1, pos) : 0) + (r + 1 < nRanks ? crossingsBetween(layers, r, pos) : 0);
          const l = layers[r];
          [l[i], l[i + 1]] = [l[i + 1], l[i]];
          pos.set(l[i], i); pos.set(l[i + 1], i + 1);
          const after = (r > 0 ? crossingsBetween(layers, r - 1, pos) : 0) + (r + 1 < nRanks ? crossingsBetween(layers, r, pos) : 0);
          if (after < before) improved = true;
          else { [l[i], l[i + 1]] = [l[i + 1], l[i]]; pos.set(l[i], i); pos.set(l[i + 1], i + 1); }
        }
      }
    }
    const c = crossings(layers);
    if (c < bestC) { bestC = c; best = layers.map((l) => l.slice()); }
  }
  layers = best;

  // 5. positions across the flow: each rank solved as isotonic regression towards its neighbours
  const cpos = new Map<string, number>();
  const sep = (a: V, b: V) => a.sc / 2 + b.sc / 2 + (a.dummy && b.dummy ? 8 : a.dummy || b.dummy ? 14 : nodeGap);
  for (const l of layers) {
    let x = 0;
    l.forEach((id, i) => {
      const v = vs.get(id)!;
      if (i > 0) x += sep(vs.get(l[i - 1])!, v);
      cpos.set(id, x);
    });
  }
  const placeRank = (l: string[], nbOf: (id: string) => string[]) => {
    if (!l.length) return;
    const want: number[] = [], wt: number[] = [], off: number[] = [0];
    l.forEach((id, i) => {
      const ns = nbOf(id);
      const v = vs.get(id)!;
      if (ns.length) {
        const ps = ns.map((n) => cpos.get(n)!).sort((a, b) => a - b);
        const mid = ps.length % 2 ? ps[(ps.length - 1) / 2] : (ps[ps.length / 2 - 1] + ps[ps.length / 2]) / 2;
        want.push(mid);
        wt.push(v.dummy ? 2 : 1);
      } else { want.push(cpos.get(id)!); wt.push(0.3); }
      if (i > 0) off.push(off[i - 1] + sep(vs.get(l[i - 1])!, v));
    });
    const z = isotonic(want.map((w, i) => w - off[i]), wt);
    l.forEach((id, i) => cpos.set(id, z[i] + off[i]));
  };
  for (let it = 0; it < 10; it++) {
    const both = it >= 7;
    const order = it % 2 === 0 ? layers : layers.slice().reverse();
    for (const l of order) {
      placeRank(l, (id) => (both ? [...up.get(id)!, ...down.get(id)!] : it % 2 === 0 ? up.get(id)! : down.get(id)!));
    }
  }

  // 6. positions along the flow; gaps widen for edge labels that must sit between two ranks (LR)
  const thick = Array.from({ length: nRanks }, (_, r) => Math.max(0, ...layers[r].map((id) => vs.get(id)!.sm)));
  const gaps = Array.from({ length: Math.max(0, nRanks - 1) }, () => rankGapBase);
  if (!TB) {
    for (const s of segs) {
      const e = real.find((x) => x.index === s.edge);
      if (!e?.label) continue;
      const r = Math.min(vs.get(s.a)!.rank, vs.get(s.b)!.rank);
      gaps[r] = Math.max(gaps[r], (e.labelW ?? e.label.length * 6.6) + 30);
    }
  } else {
    for (const s of segs) {
      const e = real.find((x) => x.index === s.edge);
      if (!e?.label) continue;
      const r = Math.min(vs.get(s.a)!.rank, vs.get(s.b)!.rank);
      gaps[r] = Math.max(gaps[r], rankGapBase + 8);
    }
  }
  const rStart: number[] = [];
  let acc = 0;
  for (let r = 0; r < nRanks; r++) { rStart.push(acc); acc += thick[r] + (gaps[r] ?? 0); }
  const rEnd = (r: number) => rStart[r] + thick[r];
  const mOf = (id: string) => { const v = vs.get(id)!; return rStart[v.rank] + thick[v.rank] / 2; };
  const P = (id: string): AP & { v: V } => ({ m: mOf(id), c: cpos.get(id)!, v: vs.get(id)! });

  // 7. routing
  const outPorts = new Map<string, { edge: number; key: number }[]>();
  const inPorts = new Map<string, { edge: number; key: number }[]>();
  const forward = real.filter((e) => !back.has(e.index));
  for (const e of forward) {
    const ch = chains.get(e.index)!;
    const first = ch[0], next = ch[1], last = ch[ch.length - 1], prev = ch[ch.length - 2];
    if (!outPorts.has(first)) outPorts.set(first, []);
    if (!inPorts.has(last)) inPorts.set(last, []);
    outPorts.get(first)!.push({ edge: e.index, key: cpos.get(next)! });
    inPorts.get(last)!.push({ edge: e.index, key: cpos.get(prev)! });
  }
  const spread = (list: { edge: number; key: number }[] | undefined, v: V) => {
    const res = new Map<number, number>();
    if (!list || v.shape === 'diamond') return res;
    const sorted = list.slice().sort((a, b) => a.key - b.key || a.edge - b.edge);
    const k = sorted.length;
    const step = k > 1 ? Math.min(12, Math.max(4, (v.sc - 12) / (k - 1))) : 0;
    sorted.forEach((p, i) => res.set(p.edge, (i - (k - 1) / 2) * step));
    return res;
  };
  const outOff = new Map<string, Map<number, number>>();
  const inOff = new Map<string, Map<number, number>>();
  for (const [id, l] of outPorts) outOff.set(id, spread(l, vs.get(id)!));
  for (const [id, l] of inPorts) inOff.set(id, spread(l, vs.get(id)!));

  const routes: Route[] = [];
  for (const e of forward) {
    const ch = chains.get(e.index)!;
    const S = P(ch[0]), T = P(ch[ch.length - 1]);
    const offS = e.fromOffset ?? outOff.get(ch[0])?.get(e.index) ?? 0;
    const offT = e.toOffset ?? inOff.get(ch[ch.length - 1])?.get(e.index) ?? 0;
    const pts: AP[] = [];
    const nextC = ch.length > 2 ? cpos.get(ch[1])! : T.c + offT;
    const d = Math.abs(nextC - S.c);
    if (S.v.shape === 'diamond' && d > S.v.sc / 4 && d < S.v.sc / 2 + 6 && e.fromOffset === undefined) {
      const dd = Math.min(d, S.v.sc / 2 - 6);
      const c = S.c + Math.sign(nextC - S.c) * dd;
      pts.push({ m: S.m + (S.v.sm / 2) * (1 - dd / (S.v.sc / 2)), c });
    } else if (S.v.shape === 'diamond' && d > S.v.sc / 4 && e.fromOffset === undefined) {
      const side = nextC < S.c ? -1 : 1;
      const lo = Math.min(S.c, nextC), hiC = Math.max(S.c, nextC);
      const blocked = layers[S.v.rank].some((id) => {
        if (id === ch[0]) return false;
        const c = cpos.get(id)!, h = vs.get(id)!.sc / 2;
        return c + h > lo && c - h < hiC + 1;
      });
      if (blocked) pts.push({ m: S.m, c: S.c + side * S.v.sc / 2 }, { m: S.m, c: S.c + side * (S.v.sc / 2 + 8) });
      else pts.push({ m: S.m, c: S.c + side * S.v.sc / 2 }, { m: S.m, c: nextC });
    } else pts.push({ m: S.m + S.v.sm / 2, c: S.c + offS });
    for (let i = 1; i < ch.length; i++) {
      const prevRank = vs.get(ch[i - 1])!.rank, N = vs.get(ch[i])!;
      const cur = pts[pts.length - 1];
      const isT = i === ch.length - 1;
      const tc = isT ? T.c + offT : cpos.get(ch[i])!;
      const mid = (rEnd(prevRank) + rStart[N.rank]) / 2;
      if (Math.abs(cur.c - tc) > 0.5) pts.push({ m: Math.max(cur.m, mid), c: cur.c }, { m: Math.max(cur.m, mid), c: tc });
      if (isT) pts.push({ m: T.m - T.v.sm / 2, c: tc });
    }
    routes.push({ edge: e, points: simplify(pts), back: false, self: false });
  }

  // back edges leave and enter on the +c side and travel in the gaps between ranks and in a channel
  // beyond everything they pass, so they never cross a box
  let lane = 0;
  for (const e of real.filter((x) => back.has(x.index))) {
    const S = P(e.from), T = P(e.to);
    const r0 = Math.min(S.v.rank, T.v.rank), r1 = Math.max(S.v.rank, T.v.rank);
    let edgeC = -Infinity;
    for (let r = r0; r <= r1; r++) for (const id of layers[r]) { const v = vs.get(id)!; edgeC = Math.max(edgeC, cpos.get(id)! + v.sc / 2); }
    const k = lane++;
    const ch = edgeC + 18 + 12 * k;
    const sOut = S.c + S.v.sc / 2, tOut = T.c + T.v.sc / 2;
    const below = rEnd(S.v.rank) + 9 + 4 * (k % 3);
    const above = rStart[T.v.rank] - 9 - 4 * (k % 3);
    const sx = Math.min(sOut + 10, ch), tx = Math.min(tOut + 10, ch);
    const pts = simplify([
      { m: S.m, c: sOut }, { m: S.m, c: sx }, { m: below, c: sx }, { m: below, c: ch },
      { m: above, c: ch }, { m: above, c: tx }, { m: T.m, c: tx }, { m: T.m, c: tOut },
    ]);
    routes.push({ edge: e, points: pts, back: true, self: false });
  }
  for (const e of self) {
    const S = P(e.from);
    const c0 = S.c + S.v.sc / 2;
    const d = Math.min(8, S.v.sm / 3);
    routes.push({ edge: e, points: [{ m: S.m - d, c: c0 }, { m: S.m - d, c: c0 + 16 }, { m: S.m + d, c: c0 + 16 }, { m: S.m + d, c: c0 }], back: false, self: true });
  }

  // 8. extents, including routes and labels
  let minM = Infinity, minC = Infinity, maxM = -Infinity, maxC = -Infinity;
  const grow = (m: number, c: number) => { minM = Math.min(minM, m); maxM = Math.max(maxM, m); minC = Math.min(minC, c); maxC = Math.max(maxC, c); };
  const placed: Placed[] = nodes.map((n) => {
    const p = P(n.id);
    grow(p.m - p.v.sm / 2, p.c - p.v.sc / 2);
    grow(p.m + p.v.sm / 2, p.c + p.v.sc / 2);
    return { node: n, m: p.m, c: p.c, rank: p.v.rank, order: layers[p.v.rank].indexOf(n.id) };
  });
  for (const r of routes) {
    for (const p of r.points) grow(p.m, p.c);
    if (r.edge.label) {
      const w = r.edge.labelW ?? r.edge.label.length * 6.6;
      const xy = r.points.map((p) => (TB ? { x: p.c, y: p.m } : { x: p.m, y: p.c }));
      const at = placeLabel(xy, w);
      const x0 = at.anchor === 'middle' ? at.x - w / 2 - 3 : at.x - 2;
      const box = [[x0, at.y - 12], [x0 + w + 6, at.y + 4]];
      for (const [x, y] of box) { if (TB) grow(y, x); else grow(x, y); }
    }
  }
  return { nodes: placed, routes, minM, minC, extM: maxM - minM, extC: maxC - minC };
}

/** Pool-adjacent-violators: the non-decreasing sequence closest (weighted least squares) to y. */
export function isotonic(y: number[], w: number[]): number[] {
  const blocks: { sum: number; wt: number; n: number }[] = [];
  for (let i = 0; i < y.length; i++) {
    blocks.push({ sum: y[i] * w[i], wt: w[i], n: 1 });
    while (blocks.length > 1) {
      const b = blocks[blocks.length - 1], a = blocks[blocks.length - 2];
      if (a.sum / a.wt <= b.sum / b.wt) break;
      blocks.pop();
      a.sum += b.sum; a.wt += b.wt; a.n += b.n;
    }
  }
  const out: number[] = [];
  for (const b of blocks) for (let k = 0; k < b.n; k++) out.push(b.sum / b.wt);
  return out;
}

function simplify(pts: AP[]): AP[] {
  const out: AP[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.m - p.m) < 0.5 && Math.abs(last.c - p.c) < 0.5) continue;
    out.push(p);
    while (out.length >= 3) {
      const [a, b, c] = out.slice(-3);
      const col = (Math.abs(a.m - b.m) < 0.5 && Math.abs(b.m - c.m) < 0.5) || (Math.abs(a.c - b.c) < 0.5 && Math.abs(b.c - c.c) < 0.5);
      if (!col) break;
      out.splice(out.length - 2, 1);
    }
  }
  return out;
}

/** SVG path through orthogonal points with rounded corners. */
export function roundedPath(pts: Pt[], radius = 6): string {
  if (pts.length < 2) return '';
  const f = (n: number) => Math.round(n * 10) / 10;
  let d = `M${f(pts[0].x)} ${f(pts[0].y)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1];
    const l1 = Math.hypot(b.x - a.x, b.y - a.y), l2 = Math.hypot(c.x - b.x, c.y - b.y);
    const r = Math.min(radius, l1 / 2, l2 / 2);
    if (r < 0.5) { d += ` L${f(b.x)} ${f(b.y)}`; continue; }
    const p1 = { x: b.x - ((b.x - a.x) / l1) * r, y: b.y - ((b.y - a.y) / l1) * r };
    const p2 = { x: b.x + ((c.x - b.x) / l2) * r, y: b.y + ((c.y - b.y) / l2) * r };
    d += ` L${f(p1.x)} ${f(p1.y)} Q${f(b.x)} ${f(b.y)} ${f(p2.x)} ${f(p2.y)}`;
  }
  const z = pts[pts.length - 1];
  return d + ` L${f(z.x)} ${f(z.y)}`;
}

/** Arrow head at the end of a polyline, as an SVG path. */
export function arrowHead(pts: Pt[], size = 6): string {
  if (pts.length < 2) return '';
  const b = pts[pts.length - 1], a = pts[pts.length - 2];
  const ang = Math.atan2(b.y - a.y, b.x - a.x);
  const p = (d: number) => `${(b.x - size * Math.cos(ang + d)).toFixed(1)} ${(b.y - size * Math.sin(ang + d)).toFixed(1)}`;
  return `M${b.x.toFixed(1)} ${b.y.toFixed(1)} L${p(0.45)} L${p(-0.45)}Z`;
}
