// The relations between things, as living curves: their bodies hang on springs, what really happens runs along them, and
// only what matters now is seen. Which relations make a line, when it is seen, how it looks and why: links-rules.ts, the
// one place to read and to change that. links-model.ts reads the relations, links-geo.ts has the curves, links-paint.ts
// draws. This file keeps the lines alive: it asks the rules for every line in every frame, then finds room for them.
import { DETAIL_EVENTS } from '@atlas/protocol';
import type { AtlasEvent, Relation, Thing } from '@atlas/protocol';
import type { MapLayer, Node, Pt, Stage, World } from './types.ts';
import { agentIds, clamp, glow, hashStr, palette, RGB, smooth, C } from './theme.ts';
import { ALL_LINES, because, decide, isShown, most, PASSING, roomShare, WARM } from './links-rules.ts';
import type { Hidden, Why } from './links-rules.ts';
import { norm } from './paths.ts';
import { heightOf, surfaceOf } from './view.ts';
import { Body, bow, curve, distance, dodge, leave, pointAt, pullIn } from './links-geo.ts';
import { AGENTISH, farEnd, nameOf, readRels, touch, ups, verbFor, WIDE, wordsFor } from './links-model.ts';
import type { Rel } from './links-model.ts';
import { card, chip, comet, edgeName, RGB_OF, stroke } from './links-paint.ts';
import type { Curve } from './links-geo.ts';
import type { Paint } from './links-paint.ts';

/** shortest time between two comets on one line, s: many tool calls are one stream, not a storm */
const REST = 1.3;
/** a line between two boxes is at least about this long, px */
const HOP = 76;

/** where a line ends: a token, a box, or the place where something was last */
interface End {
  id: string;
  frame: number;
  /** it can be shown at all */
  ok: boolean;
  /** outside of the free part of the screen */
  off: boolean;
  round: boolean;
  /** what is really drawn there: lines between the same two are one */
  key: string;
  node: Node | null;
  x: number; y: number; hw: number; hh: number;
  /** on the ground, and how far it went there since the last frame, in px */
  wx: number; wy: number; mx: number; my: number;
}

interface Link extends Paint {
  r: Rel;
  body: Body;
  /** the curve all lines of this pair share, before they are spread */
  base: Curve;
  /** what the body is pulled to */
  aim: Float64Array;
  hung: boolean;
  /** the two are neighbours, see chord() */
  hop: boolean;
  A: End; B: End;
  d: number;
  want: number;
  /** 0..1: opacity before anything else dims it */
  a: number;
  warm: number;
  rest: number;
  comets: { at: number; back: boolean }[];
  gone: boolean;
  /** a flow without a relation: s left before it goes again; Infinity for real ones */
  life: number;
  /** the box both ends lie in, and the boxes below it that hold one end each */
  room: Node | null;
  lane: string;
  flip: boolean;
  /** both ends by thing, whichever way round */
  between: string;
  pair: string; ka: string; kb: string;
  /** the lines that lie on each other: the first one is drawn for all; how far they are spread */
  lead: Link | null;
  mates: Link[];
  fan: number;
  words: string | null;
  /** why it is seen or not, as the rules said in the last frame (links-rules.ts) */
  why: Why;
}

interface Lane { n: number; frame: number; x0: number; y0: number; x3: number; y3: number; d: number }

const p: Pt = { x: 0, y: 0 }, q: Pt = { x: 0, y: 0 }, b: Pt = { x: 0, y: 0 }, at: Pt = { x: 0, y: 0 };

/** is one of the two boxes inside the other, or the same */
function nested(m: Node | null, n: Node | null): boolean {
  if (!m || !n) return false;
  const [hi, lo] = m.depth <= n.depth ? [m, n] : [n, m];
  let cur: Node | null = lo;
  while (cur && cur.depth > hi.depth) cur = cur.parent;
  return cur?.key === hi.key;
}

export class Links implements MapLayer {
  private links = new Map<string, Link>();
  private ends = new Map<string, End>();
  private lanes = new Map<string, Lane>();
  private pairs = new Map<string, Link>();
  private things = new Map<string, Thing>();
  private world: World | null = null;
  private loaded = false;
  private stale = true;
  /** those drawn in the last frame, the most important one last */
  private shown: Link[] = [];
  /** the line under the pointer, what hit() said about it, and s left when it was a tap */
  private line: string | null = null;
  private said: string | null = null;
  private tapped = 0;
  private lineA = 0;
  /** where on the line, 0..1 from the start of the drawn curve */
  private where = 0;
  private pointer: Pt = { x: 0, y: 0 };
  private cam = { zoom: 0, tilt: 0, w: 0, h: 0 };
  private selected: string | null = null;
  private stage: Stage | null = null;
  private tokens: string[] = [];
  private temp = 0;
  /** the frame over() was called in last */
  private overAt = -9;
  private places = new Set<string>();
  private subjects = new Map<string, string | null>();
  /** relations that make no line, and why */
  private skipped = new Map<string, Hidden>();

  data(things: Map<string, Thing>, relations: Relation[], _world: World) {
    this.things = things;
    this.stale = true;
    this.subjects.clear();
    palette.assign(agentIds(things.values()));
    this.tokens = [...things.values()].filter((t) => AGENTISH.has(t.kind)).map((t) => t.id);
    this.skipped.clear();
    const rels = readRels(relations, things, this.skipped), live = new Set(rels.map((r) => r.id));
    const added = rels.filter((r) => !this.links.has(r.id)).length;
    // what is there at the start, or comes in a flood after a reconnect, is no news
    const news = this.loaded && added <= 12;
    for (const r of rels) {
      const old = this.links.get(r.id);
      if (old) {
        if (old.r.a !== r.a || old.r.b !== r.b) { old.A = this.end(r.a); old.B = this.end(r.b); old.hung = false; old.between = r.a < r.b ? r.a + '|' + r.b : r.b + '|' + r.a; }
        old.r = r; old.look = r.look; old.open = r.open; old.gone = false; old.words = null;
        this.tint(old);
      } else this.links.set(r.id, this.make(r, news));
    }
    for (const [id, L] of this.links) if (!live.has(id) && L.life === Infinity) L.gone = true;
    if (relations.length || things.size) this.loaded = true;
    if (this.ends.size > 400) { const used = new Set<string>(); for (const L of this.links.values()) used.add(L.r.a).add(L.r.b); for (const id of this.ends.keys()) if (!used.has(id)) this.ends.delete(id); }
  }

  private make(r: Rel, news: boolean): Link {
    const L: Link = {
      r, c: curve(), look: r.look, open: r.open, alpha: 0, grow: news ? 0 : 1, lit: 0, rgbA: RGB.text, rgbB: RGB.text, offA: false, offB: false, many: 1,
      body: new Body(), base: curve(), aim: new Float64Array(4), hung: false, hop: false, A: this.end(r.a), B: this.end(r.b), d: 0, want: 0, a: 0, warm: news ? 1 : 0, rest: 0, comets: [],
      gone: false, life: Infinity, room: null, lane: '', flip: false, between: r.a < r.b ? r.a + '|' + r.b : r.b + '|' + r.a, pair: '', ka: '', kb: '', lead: null, mates: [], fan: 0, words: null, why: 'rests',
    };
    this.tint(L);
    return L;
  }

  private tint(L: Link) {
    if (L.look !== 'agent') { L.rgbA = L.rgbB = RGB_OF[L.look]; return; }
    const of = (id: string): string | null => {
      const t = this.things.get(id);
      return t?.kind === 'agent' ? palette.rgb(id) : t?.kind === 'subagent' && t.parent ? palette.rgb(t.parent) : t?.kind === 'core' ? RGB.text : null;
    };
    const x = of(L.r.a), y = of(L.r.b);
    L.rgbA = x ?? y ?? RGB.text; L.rgbB = y ?? x ?? RGB.text;
  }

  private end(id: string): End {
    let e = this.ends.get(id);
    if (!e) this.ends.set(id, (e = { id, frame: -1, ok: false, off: false, round: false, key: '', node: null, x: 0, y: 0, hw: 0, hh: 0, wx: NaN, wy: NaN, mx: 0, my: 0 }));
    return e;
  }

  event(e: AtlasEvent) {
    if (!e.thing || !this.things.has(e.thing)) return;
    const from = ups(e.thing, this.things), to = e.to && this.things.has(e.to) ? ups(e.to, this.things) : null;
    const files = Array.isArray(e.data?.files) ? e.data.files : [];
    const at = new Set<string>();
    for (const f of files.slice(0, 20)) if (typeof f === 'string' && this.world) for (const n of this.world.around(norm(f))) if (n.id && !WIDE.has(n.kind) && !from.has(n.id)) at.add(n.id);
    const own = /^agent\./.test(e.type), back = e.type === 'agent.turn' || e.type === 'agent.finished';
    let found = false;
    for (const L of this.links.values()) {
      if (L.gone) continue;
      const { a, b } = L.r;
      if (to && from.has(a) && to.has(b)) { this.flow(L, false); found = true; }
      else if (to && from.has(b) && to.has(a)) { this.flow(L, true); found = true; }
      // a working agent keeps the line to whoever sent it awake; when it is done, word goes back
      else if (own && L.look === 'agent' && (a === e.thing || b === e.thing)) this.flow(L, back && b === e.thing);
      else if (at.size && ((from.has(a) && at.has(b)) || (from.has(b) && at.has(a)))) this.flow(L, from.has(b));
    }
    // something went from one thing to another that have no relation: a line for as long as it takes
    if (!found && to && !DETAIL_EVENTS.includes(e.type) && !e.type.startsWith('relation.') && !from.has(e.to!) && !to.has(e.thing)) {
      const id = `~${e.thing}>${e.to}`, old = this.links.get(id);
      if (old) { old.life = PASSING; old.gone = false; this.flow(old, false); return; }
      if (this.temp >= 6) return;
      const [r] = readRels([{ id, from: e.thing, to: e.to!, kind: e.type, origin: 'observed', evidence: e.text, source: 'event' }], this.things);
      if (!r) return;
      const L = this.make({ ...r, look: r.look === 'agent' ? 'agent' : 'work' }, true);
      L.look = L.r.look;
      this.tint(L);
      L.life = PASSING;
      this.links.set(id, L);
      this.temp++;
      this.stale = true;
    }
  }

  private flow(L: Link, back: boolean) {
    L.warm = 1;
    if (L.rest > 0 || L.comets.length > 2) return;
    L.rest = REST;
    L.comets.push({ at: 0, back });
  }

  step(_s: Stage) { /* tokens and boxes may still move in this frame: everything happens in draw */ }

  /** what lies between two things does not change with the camera, only with the world */
  private settle(world: World) {
    if (this.world === world && !this.stale) return;
    this.world = world;
    this.stale = false;
    for (const L of this.links.values()) {
      if (L.gone) continue;
      const m = world.nodeOf(L.r.a), n = world.nodeOf(L.r.b);
      L.room = null; L.lane = '';
      if (!m || !n) continue;
      let x: Node = m, y: Node = n, sx = m, sy = n;
      while (x !== y) {
        if (x.depth >= y.depth) { if (!x.parent) break; sx = x; x = x.parent; }
        else { if (!y.parent) break; sy = y; y = y.parent; }
      }
      L.room = x;
      L.flip = sx.key > sy.key;
      L.lane = L.flip ? sy.key + '|' + sx.key : sx.key + '|' + sy.key;
    }
  }

  private locate(s: Stage, e: End) {
    if (e.frame === s.frame) return;
    const again = e.frame === s.frame - 1, was = e.node, wx = e.wx, wy = e.wy, round = e.round;
    e.frame = s.frame;
    e.ok = true; e.off = false; e.round = false; e.node = null; e.mx = e.my = 0;
    const t = this.things.get(e.id), A = s.area;
    const token = t && AGENTISH.has(t.kind) ? s.anchor(e.id) : null;
    if (token) {
      e.round = true; e.key = e.id;
      e.x = token.x; e.y = token.y; e.hw = e.hh = token.r;
      const g = s.view.ground(e.x, e.y);
      e.wx = g.x; e.wy = g.y;
    } else if (t?.kind === 'core') { e.ok = false; return;
    } else if (!t) {
      // it is gone: the line goes back from where it was
      if (Number.isNaN(wx)) { e.ok = false; return; }
      const at = s.view.at(wx, wy);
      e.x = at.x; e.y = at.y; e.hw = e.hh = 0; e.key = e.id;
    } else {
      let n = s.world.nodeOf(e.id);
      if (!n) { e.ok = false; return; }
      if (n.frame !== s.frame && s.view.sees(n.live, heightOf(n, s.frame))) {
        // in view but not drawn: it is inside of something closed, which then stands for it
        n = s.box(e.id);
        if (!n || n.kind === 'world' || (n.open > 0.6 && !AGENTISH.has(t.kind))) { e.ok = false; return; }
      }
      e.node = n; e.key = n.key;
      const l = n.live, up = heightOf(n, s.frame), quad = s.view.quad(surfaceOf(n), up);
      if (quad) {
        const x0 = Math.max(A.l, (quad.x0 + quad.x3) / 2), x1 = Math.min(A.r, (quad.x1 + quad.x2) / 2), y0 = Math.max(A.t, quad.y0), y1 = Math.min(A.b, quad.y1);
        if (x1 - x0 > 4 && y1 - y0 > 4) { e.x = (x0 + x1) / 2; e.y = (y0 + y1) / 2; e.hw = (x1 - x0) / 2; e.hh = (y1 - y0) / 2; }
        else e.off = true;
      } else e.off = true;
      if (e.off) { const at = s.view.at(l.x + l.w / 2, l.y + l.h / 2, up); e.x = at.x; e.y = at.y; e.hw = e.hh = 0; }
      e.wx = l.x + l.w / 2; e.wy = l.y + l.h / 2;
    }
    if (e.x < A.l - 6 || e.x > A.r + 6 || e.y < A.t - 6 || e.y > A.b + 6) e.off = true;
    // the camera going along is no movement, and neither is another box standing for it now
    if (again && !Number.isNaN(wx) && this.cam.zoom === s.view.cam.zoom && this.cam.tilt === s.view.cam.tilt && round === e.round && was?.key === e.node?.key) {
      const z = s.view.cam.zoom, mx = (e.wx - wx) * z, my = (e.wy - wy) * z, m = Math.hypot(mx, my);
      if (m > 0.35 && m < 240) { e.mx = mx; e.my = my; }
    }
  }

  /** Whose lines are meant when the owner looks at a thing: its own, or those of what it lies in; null: there are none. */
  private subject(id: string | null): string | null {
    if (!id) return null;
    const known = this.subjects.get(id);
    if (known !== undefined) return known;
    let out: string | null = null;
    for (const up of ups(id, this.things)) {
      const wide = WIDE.has(this.things.get(up)?.kind ?? '');
      if (wide && up !== id) break;
      if ([...this.links.values()].some((L) => !L.gone && L.life === Infinity && (L.r.a === up || L.r.b === up || L.r.upA.has(up) || L.r.upB.has(up)))) { out = up; break; }
    }
    this.subjects.set(id, out);
    return out;
  }

  /** How much a line has to say right now, 0..1. The rules are in links-rules.ts; this hands them what they ask about. */
  private wants(s: Stage, L: Link, selected: string | null, hover: string | null, wide: boolean): number {
    const r = L.r;
    if (L.gone) return L.a > 0.05 ? Math.max(0.4, L.a) : 0;
    // the view is inside the project both ends lie in
    const room = L.look !== 'agent' && L.room && L.room.frame === s.frame && L.room.kind !== 'world' && !WIDE.has(L.room.kind) ? roomShare(L.room.pw, s.area.r - s.area.l) : 0;
    // the agent the line belongs to: the one that was sent, or the one that works somewhere else
    const b = this.things.get(r.b), agent = b && AGENTISH.has(b.kind) ? b : this.things.get(r.a);
    const v = decide({
      look: L.look, open: L.open, app: r.a.startsWith('app:') || r.b.startsWith('app:'), passing: L.life !== Infinity, state: agent?.state,
      hover: touch(r, hover), chosen: touch(r, selected), wide, looking: !!hover || (!!selected && !wide),
      room, weight: r.weight, warm: L.warm, layers: s.layers, types: s.lines ?? ALL_LINES,
    });
    L.lit = v.lit; L.why = v.why;
    return v.level;
  }

  /** Is the line of a relation drawn right now, and why or why not; null: the map knows no such relation. */
  explain(id: string): { shown: boolean; why: Why; text: string } | null {
    const not = this.skipped.get(id);
    if (not) return { shown: false, why: not, text: because(not) };
    const L = this.links.get(id);
    return L && !L.gone ? { shown: isShown(L.why), why: L.why, text: because(L.why) } : null;
  }

  draw(s: Stage) {
    const dt = s.dt, view = s.view;
    this.shown.length = 0;
    if (!s.layers.links) { this.line = null; for (const L of this.links.values()) { L.grow = L.gone ? 0 : 1; L.comets.length = 0; L.hung = false; L.a = 0; L.why = 'off'; } this.sweep(); return; }
    this.settle(s.world);
    this.selected = s.selected;
    this.stage = s;
    if (this.tapped > 0) { this.tapped -= dt; if (this.tapped <= 0) this.line = null; else s.ambient(); }
    else if (this.line && s.hover !== this.said) this.line = null;
    const line = this.line ? this.links.get(this.line) ?? null : null;
    if (!line) this.line = null;
    this.lineA = s.reduced ? +!!line : clamp(this.lineA + (line ? dt : -dt) * 7, 0, 1);

    const chosen = this.subject(s.selected), known = chosen ? this.things.get(chosen) : undefined;
    const wide = !!known && WIDE.has(known.kind), under = line ? null : this.subject(s.hover);
    // the pointer passes over open ground all the time
    const hover = under && !WIDE.has(this.things.get(under)?.kind ?? '') ? under : null;
    const seen: Link[] = [];
    let flowing = false, waking = false;
    for (const L of this.links.values()) {
      if (L.life !== Infinity) { L.life -= dt; if (L.life <= 0) L.gone = true; }
      if (L.rest > 0) L.rest -= dt;
      if (L.warm > 0) { L.warm = Math.max(0, L.warm - dt / WARM); waking = true; }
      L.want = this.wants(s, L, chosen, hover, wide);
      if (L.want > 0.02 || L.a > 0.004) seen.push(L); else { L.hung = false; L.comets.length = 0; if (L.gone) L.grow = 0; else if (!L.warm) L.grow = 1; }
    }
    // never a hairball: the most telling ones, the rest waits until somebody looks closer
    const cap = !s.layers.projects ? Infinity : most(!!(chosen || hover), s.phone);
    if (seen.length > cap) {
      seen.sort((x, y) => y.want + y.r.weight * 0.05 + (y.a > 0.05 ? 0.02 : 0) - x.want - x.r.weight * 0.05 - (x.a > 0.05 ? 0.02 : 0) || (x.r.id < y.r.id ? -1 : 1));
      // several relations between the same two are one line and take one place
      this.places.clear();
      for (const L of seen) {
        if (this.places.size < cap) this.places.add(L.between);
        else if (L !== line && !this.places.has(L.between)) { L.want = 0; if (isShown(L.why)) L.why = 'crowded'; }
      }
    }

    // ── where they run ──
    this.pairs.clear();
    for (const L of seen) {
      L.lead = null; L.mates.length = 0;
      this.locate(s, L.A); this.locate(s, L.B);
      const A = L.A, B = L.B;
      if (!A.ok || !B.ok || (A.off && B.off)) { this.rest(L, 'away'); continue; }
      if (A.key === B.key || nested(A.node, B.node) || (A.round && !B.off && within(A, B)) || (B.round && !A.off && within(B, A))) { this.rest(L, 'together'); continue; }
      if (L.ka !== A.key || L.kb !== B.key) { L.ka = A.key; L.kb = B.key; L.pair = A.key < B.key ? A.key + '|' + B.key : B.key + '|' + A.key; }
      const first = this.pairs.get(L.pair);
      if (!first) { this.pairs.set(L.pair, L); L.lead = L; L.mates.push(L); } else { L.lead = first; first.mates.push(L); }
    }
    for (const first of this.pairs.values()) {
      if (first.mates.length < 2) continue;
      // the strongest one stands for all
      const list = first.mates, top = list.reduce((m, x) => (rank(x) > rank(m) ? x : m));
      if (top === first) continue;
      list.splice(list.indexOf(top), 1); list.unshift(top);
      const mates = top.mates;
      for (const x of list) { x.lead = top; mates.push(x); }
      list.length = 0;
    }
    let moving = false;
    for (const L of seen) if (L.lead === L) this.chord(s, L);
    const obstacles = this.obstacles(s, seen);
    for (const L of seen) if (L.lead === L && L.d > 0) moving = this.hang(s, L, obstacles) || moving;

    // ── how much of them is seen ──
    const ease = dt > 0 && !s.reduced ? 1 - Math.exp(-dt * 8) : 1;
    for (const L of seen) {
      const lead = L.lead;
      if (!lead || lead.d <= 0) { L.a = 0; if (L.gone) L.grow = 0; continue; }
      const spread = line?.lead === lead && lead.mates.length > 1;
      if (lead === L) {
        const to = spread ? 1 : 0, fan = s.reduced ? to : L.fan + (to - L.fan) * ease;
        if (Math.abs(fan - to) > 0.01) { L.fan = fan; moving = true; } else L.fan = to;
      }
      let want = L.want;
      if (lead === L) for (const x of L.mates) want = Math.max(want, x.want);
      if (line) { if (line.lead === lead) { want = 1; L.lit = 1; } else { want *= 0.45; L.lit = 0; } }
      if (Math.abs(want - L.a) > 0.006) { L.a += (want - L.a) * ease; moving = true; } else L.a = want;
      if (s.reduced) L.grow = L.gone ? 0 : 1;
      else if (L.gone) { L.grow = Math.max(0, L.grow - dt / 0.45); moving = true; }
      else if (L.grow < 1) { L.grow = Math.min(1, L.grow + dt / 0.75); moving = true; }
      L.alpha = L.a * (lead === L ? 1 : lead.fan) * (L.open && L.lit < 0.5 ? 0.75 : 1);
      L.many = lead === L ? Math.max(1, L.mates.length * (1 - L.fan)) : 1;
      if (L.alpha > 0.01) this.shown.push(L);
    }
    this.shown.sort((x, y) => x.lit - y.lit || x.a - y.a);

    // ── on the canvas ──
    const ctx = s.ctx;
    ctx.save();
    for (const L of this.shown) {
      const lead = L.lead!, grow = L.grow;
      L.c.set(lead.base);
      if (lead.fan > 0.01) spreadOut(lead, L);
      // relations are told in one direction, flows in the other when they came that way round: mates may run against each other
      if (lead !== L && lead.A.key !== L.A.key) turn(L.c);
      L.offA = L.A.off; L.offB = L.B.off;
      if (grow < 1) L.grow = smooth(grow);
      stroke(s, L);
      if (grow < 1) {
        pointAt(L.c, L.grow, p);
        glow(ctx, L.rgbB, p.x, p.y, 16, L.alpha * 0.9);
        L.grow = grow;
      }
    }
    if (!s.reduced) for (const L of seen) {
      if (!L.comets.length) continue;
      const lead = L.lead;
      if (!lead || lead.d <= 0 || L.grow < 1) { if (!lead) L.comets.length = 0; continue; }
      flowing = true;
      if (lead !== L && lead.fan < 0.5) { L.c.set(lead.base); if (lead.A.key !== L.A.key) turn(L.c); L.offA = L.A.off; L.offB = L.B.off; }
      const time = clamp(lead.d / 380, 0.75, 1.9);
      for (const k of L.comets) { k.at += dt / time; if (k.at < 1) comet(s, L, smooth(k.at) * 0.5 + k.at * 0.5, k.back); }
      if (L.comets[0].at >= 1) L.comets.shift();
    } else for (const L of seen) L.comets.length = 0;
    // an engine that calls over() gets the words there, above the agents
    if (this.overAt < s.frame - 3) this.words(s);
    ctx.restore();

    this.sweep();
    this.cam.zoom = view.cam.zoom; this.cam.tilt = view.cam.tilt;
    if (!s.reduced && (moving || flowing || (this.lineA > 0 && this.lineA < 1))) s.busy();
    else if (waking) s.ambient();
  }

  private sweep() {
    for (const [id, L] of this.links) if (L.gone && L.grow <= 0) { this.links.delete(id); if (L.life !== Infinity) this.temp--; }
  }

  /** it has nowhere to run; why: said to the owner, unless the rules hid it already */
  private rest(L: Link, why: Hidden = 'together') { L.d = 0; L.hung = false; L.comets.length = 0; if (isShown(L.why)) L.why = why; }

  /** the straight line between the two, from edge to edge */
  private chord(s: Stage, L: Link) {
    L.hop = false;
    const A = L.A, B = L.B, f = s.area, c = L.c, gapA = A.round ? 4 : 1, gapB = B.round ? 6 : 3;
    if (A.off) { pullIn(A.x, A.y, B.x, B.y, f, q); leave(B.x, B.y, B.hw, B.hh, q.x, q.y, gapB, p); this.inset(s, B, p); c[0] = q.x; c[1] = q.y; c[6] = p.x; c[7] = p.y; }
    else if (B.off) { pullIn(B.x, B.y, A.x, A.y, f, q); leave(A.x, A.y, A.hw, A.hh, q.x, q.y, gapA, p); this.inset(s, A, p); c[0] = p.x; c[1] = p.y; c[6] = q.x; c[7] = q.y; }
    else {
      leave(A.x, A.y, A.hw, A.hh, B.x, B.y, gapA, p); leave(B.x, B.y, B.hw, B.hh, A.x, A.y, gapB, q);
      c[0] = p.x; c[1] = p.y; c[6] = q.x; c[7] = q.y;
      // boxes side by side, or a token next to the box: the two edges have passed each other
      const dx = B.x - A.x, dy = B.y - A.y, far = Math.hypot(dx, dy) || 1, gap = ((q.x - p.x) * dx + (q.y - p.y) * dy) / far;
      // neighbours: a line from edge to edge would be a speck, so it hops from inside the one into the other
      if (gap < HOP && !A.round && !B.round) {
        const more = (Math.min(HOP, far * 0.7) - gap) / 2 / far;
        c[0] -= dx * more; c[1] -= dy * more; c[6] += dx * more; c[7] += dy * more;
        L.hop = true;
      } else if (gap <= 0) { this.rest(L); return; }
    }
    L.d = Math.hypot(c[6] - c[0], c[7] - c[1]);
    if (L.d < 14) { this.rest(L); return; }
    if (!L.lane || L.hop || A.off || B.off) return;
    let lane = this.lanes.get(L.lane);
    if (!lane) this.lanes.set(L.lane, (lane = { n: 0, frame: -1, x0: 0, y0: 0, x3: 0, y3: 0, d: 0 }));
    if (lane.frame !== s.frame) { lane.frame = s.frame; lane.n = lane.x0 = lane.y0 = lane.x3 = lane.y3 = lane.d = 0; }
    const i = L.flip ? 6 : 0;
    lane.n++; lane.x0 += c[i]; lane.y0 += c[i + 1]; lane.x3 += c[6 - i]; lane.y3 += c[7 - i]; lane.d += L.d;
  }

  /** a box that fills the view shows a stub of its line inside, long enough to be read */
  private inset(s: Stage, e: End, out: Pt) {
    if (e.round) return;
    const m = s.phone ? 92 : 124, a = s.area;
    if (a.r - a.l < m * 3 || a.b - a.t < m * 3) return;
    pullIn(out.x, out.y, e.x, e.y, { l: a.l + m, t: a.t + m, r: a.r - m, b: a.b - m }, out);
  }

  private obstacles(s: Stage, seen: Link[]): { id: string; x: number; y: number; r: number }[] {
    if (seen.length > 40 || !seen.length) return [];
    const out = [];
    for (const id of this.tokens) { const t = s.anchor(id); if (t) out.push({ id, x: t.x, y: t.y, r: t.r + 9 }); }
    return out;
  }

  /** bows the line, takes it around tokens, lets lines between the same regions run together, and swings */
  private hang(s: Stage, L: Link, obstacles: { id: string; x: number; y: number; r: number }[]): boolean {
    const c = L.c, aim = L.aim, d = L.d, A = L.A, B = L.B;
    let dx = c[6] - c[0], dy = c[7] - c[1];
    const side = hashStr(L.r.id) & 1 ? 1 : -1;
    bow(dx, dy, side, b);
    if (L.hop) { b.x *= 1.9; b.y *= 1.9; }
    let x1 = b.x, y1 = b.y, x2 = b.x, y2 = b.y;
    const lane = L.lane && !L.hop && !A.off && !B.off ? this.lanes.get(L.lane) : undefined;
    if (lane && lane.frame === s.frame && lane.n > 1) {
      const n = lane.n, i = L.flip;
      const ax = (i ? lane.x3 : lane.x0) / n, ay = (i ? lane.y3 : lane.y0) / n, ex = (i ? lane.x0 : lane.x3) / n, ey = (i ? lane.y0 : lane.y3) / n;
      const tx = ex - ax, ty = ey - ay, td = Math.hypot(tx, ty);
      bow(tx, ty, side, q);
      const k = 0.8;
      // how far the shared way is from this line's own, at both control points
      x1 += ((ax + tx * 0.34 + q.x * td - c[0] - dx * 0.3) / d - b.x) * k; y1 += ((ay + ty * 0.34 + q.y * td - c[1] - dy * 0.3) / d - b.y) * k;
      x2 += ((ax + tx * 0.66 + q.x * td - c[0] - dx * 0.7) / d - b.x) * k; y2 += ((ay + ty * 0.66 + q.y * td - c[1] - dy * 0.7) / d - b.y) * k;
    }
    // looked for on the line at rest, not on the swinging one: otherwise it would never come to rest
    if (!L.hop) for (const o of obstacles) {
      if (o.id === A.id || o.id === B.id) continue;
      const ex = o.x - c[0], ey = o.y - c[1], u = (ex * dx + ey * dy) / (d * d);
      if (u < 0.08 || u > 0.92 || Math.abs(ex * dy - ey * dx) / d > d * 0.4 + o.r) continue;
      const v = 1 - u, w1 = 3 * v * v * u, w2 = 3 * v * u * u, w = w1 + w2;
      at.x = c[0] + dx * u + (x1 * w1 + x2 * w2) * d; at.y = c[1] + dy * u + (y1 * w1 + y2 * w2) * d;
      p.x = p.y = 0;
      dodge(at.x, at.y, o.x, o.y, o.r, b, p);
      if (!p.x && !p.y) continue;
      const k = 1 / (d * Math.max(0.35, w));
      x1 += p.x * k * (w1 / w) * 1.6; y1 += p.y * k * (w1 / w) * 1.6; x2 += p.x * k * (w2 / w) * 1.6; y2 += p.y * k * (w2 / w) * 1.6;
    }
    aim[0] = clamp(x1, -0.6, 0.6); aim[1] = clamp(y1, -0.6, 0.6); aim[2] = clamp(x2, -0.6, 0.6); aim[3] = clamp(y2, -0.6, 0.6);
    let moving = false;
    if (s.reduced || !L.hung) { L.body.set(aim); L.hung = true; }
    else {
      if (A.mx || A.my) L.body.drag(0, A.mx, A.my, d);
      if (B.mx || B.my) L.body.drag(1, B.mx, B.my, d);
      moving = L.body.step(aim, s.dt, d);
    }
    const o = L.body.o;
    this.control(c, o, d, dx, dy);
    // leave towards where the line really goes, not towards the other end
    if (!A.off && !B.off && !L.hop) {
      leave(A.x, A.y, A.hw, A.hh, c[2], c[3], A.round ? 4 : 1, p); leave(B.x, B.y, B.hw, B.hh, c[4], c[5], B.round ? 6 : 3, q);
      c[0] = p.x; c[1] = p.y; c[6] = q.x; c[7] = q.y;
      dx = c[6] - c[0]; dy = c[7] - c[1];
    }
    L.base.set(c);
    return moving && L.a > 0.02;
  }

  private control(c: Curve, o: Float64Array, d: number, dx: number, dy: number) {
    c[2] = c[0] + dx * 0.3 + o[0] * d; c[3] = c[1] + dy * 0.3 + o[1] * d;
    c[4] = c[0] + dx * 0.7 + o[2] * d; c[5] = c[1] + dy * 0.7 + o[3] * d;
  }

  over(s: Stage) {
    this.overAt = s.frame;
    if (!s.layers.links) return;
    s.ctx.save();
    this.words(s);
    s.ctx.restore();
  }

  private words(s: Stage) {
    const line = this.line ? this.links.get(this.line) : null;
    if (line?.lead && line.lead.d > 0 && this.lineA > 0.02) {
      const list = line.lead.mates, open = line.open;
      const key = list.map((x) => x.r.id + x.r.rel.status).join() + (s.phone ? 'p' : '');
      // why it is there: what the rules said before the pointer came
      const hints = isShown(line.why) ? [`Shown because ${because(line.why)}.`] : [];
      if (list.length === 1 && open) hints.push(s.phone ? 'Only suggested. Confirm or dismiss it in the details.' : 'Only suggested. Click to confirm or dismiss it.');
      // after a tap the map flies: the card stays with its line
      if (this.tapped > 0) pointAt(line.lead.base, this.where, this.pointer);
      card(s, key, () => list.map((x) => {
        const rgb = (id: string) => (x.look === 'agent' ? (id === x.r.a ? x.rgbA : x.rgbB) : null);
        return { ...wordsFor(x.r.rel, this.things), rgbFrom: rgb(x.r.rel.from), rgbTo: rgb(x.r.rel.to), open: x.open };
      }), this.pointer.x, this.pointer.y, this.lineA, hints);
      return;
    }
    const lit = this.shown.filter((L) => L.lead === L && L.lit > 0.5 && L.a > 0.4);
    // more words than that nobody reads
    const all = lit.length <= (s.phone ? 5 : 9), told = new Map<string, number>();
    // lines that run together say what they are once
    const same = (L: Link) => (L.lane && !L.hop ? L.lane + L.r.rel.kind : L.r.id);
    for (const L of lit) if (!L.offA && !L.offB) told.set(same(L), (told.get(same(L)) ?? 0) + L.mates.length);
    for (const L of lit) {
      const a = clamp((L.a - 0.4) * 2.2, 0, 1);
      // what happens at an end that cannot be seen is told where the line leaves the view
      if (L.offA) edgeName(s, L, false, nameOf(L.r.a, this.things), a);
      if (L.offB) edgeName(s, L, true, nameOf(L.r.b, this.things), a);
      if (!all || L.offA || L.offB || L.d < 90 || L.life !== Infinity) continue;
      const n = told.get(same(L));
      if (!n) continue;
      pointAt(L.c, 0.5, p);
      const verb = L.mates.some((x) => x.r.rel.kind !== L.r.rel.kind) ? `${n} links` : verbFor(L.r.rel.kind) + (n > 1 ? ` · ${n}` : L.open ? '?' : '');
      if (chip(s, verb, p.x, p.y, a, C.text2)) told.delete(same(L));
    }
    for (const L of this.shown) if (L.open && L.lead === L && L.lit <= 0.5 && L.alpha > 0.28) { pointAt(L.c, 0.5, p); chip(s, '?', p.x, p.y, L.alpha, C.muted); }
  }

  hit(x: number, y: number, touch: boolean): { id: string } | null {
    let best: Link | null = null, near = touch ? 16 : 6, where = 0;
    for (const L of this.shown) {
      if (L.gone || L.life !== Infinity || L.alpha < (touch ? 0.36 : 0.2)) continue;
      const d = distance(L.c, x, y, near, at);
      if (d < near) { near = d; best = L; where = at.x; }
    }
    this.pointer.x = x; this.pointer.y = y;
    if ((best?.r.id ?? null) !== this.line) this.stage?.busy();
    if (!best) { this.line = null; this.tapped = 0; return null; }
    this.line = best.r.id;
    this.where = where;
    // a finger does not hover: the line stays marked for a while after the tap
    this.tapped = touch ? 4 : 0;
    this.said = farEnd(best.r, this.selected, where < 0.5);
    return { id: this.said };
  }
}

const rank = (L: Link) => (L.look === 'agent' ? 2 : L.look === 'work' ? 1 : 0) + L.r.weight + L.want;
const within = (a: End, b: End) => !b.round && Math.abs(a.x - b.x) <= b.hw + 2 && Math.abs(a.y - b.y) <= b.hh + 2;

function turn(c: Curve) {
  for (let i = 0; i < 4; i += 2) for (let k = 0; k < 2; k++) { const v = c[i + k]; c[i + k] = c[6 - i + k]; c[6 - i + k] = v; }
}

/** lines that lie on each other spread like the strings of a harp, together again at both ends */
function spreadOut(lead: Link, L: Link) {
  const n = lead.mates.length, c = L.c, i = lead.mates.indexOf(L) - (n - 1) / 2;
  const dx = c[6] - c[0], dy = c[7] - c[1], d = Math.hypot(dx, dy) || 1, w = Math.min(20, 90 / n) * i * lead.fan * 1.35;
  c[2] += (-dy / d) * w; c[3] += (dx / d) * w; c[4] += (-dy / d) * w; c[5] += (dx / d) * w;
}

export const createLinks = (): MapLayer => new Links();
