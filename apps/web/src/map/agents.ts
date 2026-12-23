// The agents on the map: where they are, what they do, and what they have just touched.
// Every agent is a body with a place of its own on the ground. In every frame it is given a seat at the box it works in
// and moves towards it: gently when the boxes change under it (zoom), in a flight when it goes on to another file.
import type { AtlasEvent, Relation, Thing, Voice } from '@atlas/protocol';
import type { Box, Hit, MapLayer, Node, Pt, Stage, World } from './types.ts';
import { clipBelow, heightOf, hiddenAt, surfaceOf, type Quad } from './view.ts';
import { Crew, doingOf, lineOf, QUIET, rank, speaks, type Mate } from './agents-model.ts';
import { ago, told, type Doing } from './agents-feed.ts';
import { COOL, Heat, type Spot } from './agents-heat.ts';
import { ALL, FEW, above, along, beside, highOf, NAMED, shownOf, slotsOf, SMALL, tailW, type Kin } from './agents-kin.ts';
import { angleOf, elder, leaves, placeAt, rimOf, ringsOf, settled, TURN, turnTo, type Ring } from './agents-orbit.ts';
import { beginAt, docked, drawnFor, edge, ground, part, roomy, seats, share, vague, visible, type Chip, type Vis, type Way } from './agents-place.ts';
import * as D from './agents-draw.ts';
import { base, norm } from './paths.ts';
import { RGB, clamp, ease, glow, hashStr, lerp, num, rgba, smooth, wrapEnd } from './theme.ts';

export interface AgentsLayer extends MapLayer {
  /** where an agent, a subagent or Atlas is on the screen now; one that circles its agent: the ring. null: not there */
  anchor(id: string): { x: number; y: number; r: number } | null;
  /** where Atlas's body is on the screen now, and how clearly it shows; null: not there */
  atlas(): { x: number; y: number; r: number; a: number; working: boolean } | null;
  /** the box of the world an agent works in now, for the camera that follows it; null: nowhere */
  home(id: string): Node | null;
  /** the subagents of an agent that are at work, and the boxes they work in now; at null: it has no place, it circles its agent */
  helpers(id: string): { id: string; at: Node | null }[];
  /** somebody thinks or writes: the words as they come */
  voice(v: Voice): void;
  /** the card of the chosen agent: open, or folded to a small button */
  setCard(open: boolean): void;
  /** the agent whose card, open or folded, lies under a point; null: none. A card that only shows while the pointer is on
   *  its agent does not count: it cannot be reached. */
  cardAt(x: number, y: number, touch: boolean): string | null;
}

/** events older than this are history: they leave heat, but nothing moves for them */
const LIVE = 10e3;
/** how long the file an agent touched stays on its shoulder, ms */
const AT_FILE = 20e3;
/** a done agent steps back after this time, ms */
const REST = 25e3;

interface Body {
  id: string;
  m: Mate;
  /** its place on the ground, and on the screen in this frame */
  gx: number; gy: number; /** height of the box it stands on */ gu: number;
  x: number; y: number;
  vx: number; vy: number;
  /** where it wants to be, on the screen */
  tx: number; ty: number;
  put: boolean;
  /** the file it is at; follows m.file, one flight at a time. null: at none, a subagent then is with its agent */
  aim: string | null;
  aimed: number;
  host: Node | null;
  /** the box it was at in the last frame, and where that box had its lower left corner */
  on: string | null; hx: number; hy: number;
  /** seat: at a box; pack: merged with others; out: at a place out of sight; kin: beside its agent; orbit: at work without
   *  a place, it circles its agent; home: done, on its way back to its agent; none: nowhere */
  as: 'seat' | 'pack' | 'out' | 'kin' | 'orbit' | 'home' | 'none';
  was: Body['as'];
  fly: { x: number; y: number; t0: number; dur: number; bend: number } | null;
  /** radius and opacity, on their way to rw and aw */
  r: number; a: number; rw: number; aw: number;
  phase: number;
  /** what the pill shows; wide: its width just now */
  level: 0 | 1 | 2; wide: number; pill: D.Pill | null; side: 1 | -1; turned: number; room: number; free: number;
  /** when it left the map, s; it fades out */
  left: number | null;
  verb: Doing | null; line: string;
  /** its line is what it writes just now; how many letters of that are shown, and those letters */
  stream: boolean; typed: number; shownText: string;
  /** the file it is at, beside its token: how clearly, the file's ending, and whether there is room for it */
  badge: number; ext: string; tag: boolean;
  look: D.Look;
  /** an agent: its subagents without a place of their own, how they stand, when one of the family was looked at last */
  kids: Body[]; way: Kin; /** none of them found room in the last frame */ folded: boolean; /** how many are shown one by one; a last place counts the rest */ few: number; tailFrom: number; hotAt: number; plus: { x: number; y: number; r: number; of: Body[] }[];
  /** an agent: those that circle it, the oldest first; the rings, how far they reach, and how far its pill makes room for
   *  them just now; how far they have turned; who is on each ring and how far that one is turned to suit them; how many
   *  subagents are at work, wherever they are; how much of it can be seen */
  crowd: Body[]; rings: Ring[]; rim: number; clear: number; turn: number; who: string[]; base: number[]; team: number; shade: number;
  /** one that circles: where it is on the ring, the last frame it was there, how far it went since the one before */
  ang: number; rad: number; rode: number; dx: number; dy: number;
  /** a subagent: where it stands beside its agent, when it was done, what it was before */
  ox: number; oy: number; done: number | null; mode: Mate['mode'];
  /** Atlas: its own place is out of sight, it waits at the edge of the view */
  dock: boolean;
}

interface Fx { kind: 'read' | 'edit' | 'search' | 'web' | 'spark'; who: string; to?: string; path: string | null; t0: number | null; until: number; dur: number; add: number; del: number }
interface Pack { key: string; node: Node; x: number; y: number; r: number; of: Body[]; tag: string; tw: number }
/** those who share a place: a box, or a tile on it that is too small for them */
interface Group { node: Node; tile: Node; vis: Vis; mid: Pt; of: Body[] }
interface Glow { a: number; want: number; rgb: string; /** by nobody we know: it must not outshine the agents */ quiet: boolean; spot: Spot }
interface Pointer extends Chip { b: Body | null; name: string; more: Body[] }

const DUR: Record<Fx['kind'], number> = { read: 0.95, edit: 1.5, search: 1.35, web: 1.1, spark: 0.75 };
const MOST_FX = 40;
/** more files than this in one change are not somebody's work */
const BULK = 20;

export function createAgents(): AgentsLayer {
  const crew = new Crew(), heat = new Heat(), bodies = new Map<string, Body>();
  const fx: Fx[] = [], ways = new Map<string, Way>(), glows = new Map<string, Glow>();
  const tail = new Float32Array(2 * 16);
  /** what tokens, pills and chips have taken in this frame */
  let taken: Box[] = [];
  /** where the chips at the edge are, and how far they had to give way */
  const slides = new Map<string, { x: number; y: number; by: number; at: number; fresh: boolean }>();
  let world: World | null = null, packs: Pack[] = [], chips: Pointer[] = [], tags: { x: number; y: number; w: number; s: string; rgb: string; full: boolean; node: Node }[] = [];
  let first = true, crewRev = -1, heatAt = -1, heatRev = -1, heatFrame: World | null = null, on = true;
  let list: Body[] = [];
  /** agents that have a line to Atlas */
  const sent = new Set<string>();

  /** the file somebody stands at; a subagent does not stay there when it has nothing to do there any more */
  const standsAt = (m: Mate) => (m.kind === 'sub' ? placeAt(m, crew.age(m.fileAt)) : m.file);

  function body(m: Mate): Body {
    return {
      id: m.id, m, gx: 0, gy: 0, gu: 0, x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0, put: false, aim: standsAt(m), aimed: 0, host: null, on: null, hx: 0, hy: 0, as: 'none', was: 'none', fly: null,
      r: 0, a: 0, rw: 0, aw: 0, phase: (hashStr(m.id) % 997) / 997, level: 0, wide: 0, pill: null, side: 1, turned: -9, room: 0, free: 0, left: null,
      verb: null, line: '', stream: false, typed: 0, shownText: '', badge: 0, ext: '', tag: false, look: { provider: m.provider, rgb: m.rgb, mode: m.mode, verb: null, a: 0, hot: false, phase: 0 },
      kids: [], way: 'fold', folded: false, few: 0, tailFrom: 0, hotAt: -9, plus: [], ox: 0, oy: 0, done: null, mode: m.mode, dock: false,
      crowd: [], rings: [], rim: 0, clear: 0, turn: 0, who: [], base: [], team: 0, shade: 1, ang: 0, rad: 0, rode: -1, dx: 0, dy: 0,
    };
  }

  function sync(t: number) {
    if (crewRev === crew.rev) return;
    crewRev = crew.rev;
    for (const m of crew.mates.values()) {
      const b = bodies.get(m.id);
      if (!b) { bodies.set(m.id, body(m)); if (m.kind === 'sub' && m.mode === 'working') spark(m.parent!, m.id); }
      else {
        b.m = m; b.left = null;
        if (b.mode !== m.mode) { if (m.kind === 'sub' && b.mode === 'working' && (m.mode === 'done' || m.mode === 'failed')) spark(m.id, m.parent!); b.mode = m.mode; }
      }
    }
    for (const b of bodies.values()) {
      if (!crew.mates.has(b.id)) b.left ??= t;
      b.verb = doingOf(b.m);
      b.line = lineOf(b.m);
      b.ext = /\.([a-z0-9]{1,4})$/i.exec(b.m.file ?? '')?.[1].toLowerCase() ?? '';
    }
    list = [...bodies.values()].sort((p, q) => rank(p.m) - rank(q.m) || p.m.order - q.m.order || (p.id < q.id ? -1 : 1));
  }

  /** What is being written appears letter by letter, a little behind the words as they arrive. Who has said nothing for
   *  a while is no longer thinking or writing. */
  function voices(s: Stage) {
    const now = Date.now(), dt = Math.min(s.dt, 0.1);
    for (const b of list) {
      const m = b.m, v = speaks(m, now);
      if (!v) { if (m.voice) { crew.hush(m); s.busy(); } b.stream = false; continue; }
      s.later(QUIET - (now - v.at) + 40);
      b.stream = v.phase === 'write';
      if (!b.stream) { b.shownText = v.text; continue; }
      let lag = v.n - b.typed;
      // another answer, or too far behind to catch up letter by letter
      if (lag < 0) b.typed = 0; else if (lag > 110) b.typed = v.n - 110;
      if (s.reduced || first) b.typed = v.n;
      lag = v.n - b.typed;
      if (lag > 0) { b.typed = Math.min(v.n, b.typed + dt * Math.max(45, lag * 4)); s.busy(); }
      b.shownText = v.text.slice(0, Math.max(0, v.text.length - Math.max(0, Math.floor(v.n - b.typed))));
      b.line = b.shownText.replace(/\s+/g, ' ').trim() || 'writing';
    }
  }

  /** a light runs along the thread: a subagent is sent, or reports back */
  function spark(from: string, to: string) {
    if (first || still || fx.some((f) => f.kind === 'spark' && f.who === from && f.to === to)) return;
    fx.push({ kind: 'spark', who: from, to, path: null, t0: null, until: clock() + 2.2, dur: DUR.spark, add: 0, del: 0 });
  }

  /** The box an agent is at: the finest one that is known there, and the one to rest on that is drawn. */
  function whereabouts(s: Stage, m: Mate, file: string | null): { fine: Node; drawn: Node | null } | null {
    const ways: (string | null)[] = [file, m.cwd];
    const home = m.kind === 'sub' ? null : m.parent;
    for (let i = 0; i < 2; i++) {
      const path = ways[i];
      if (i === 1 && home) { const n = s.world.byId.get(home); if (n && !vague(n)) return pick(s, n); }
      if (!path) continue;
      // a folder can be there twice, pinned and on its drive: the first box is the pinned one
      const fine = s.world.around(path)[0];
      if (!fine || (vague(fine) && (i === 0 ? home !== null || m.cwd !== null : false))) continue;
      return pick(s, fine);
    }
    const n = home ? s.world.nodeOf(home) : null;
    return n ? pick(s, n) : null;
  }
  /** Never another box because this one has left the view: somebody works in one place, wherever the map is moved. */
  const pick = (s: Stage, fine: Node) => ({ fine, drawn: seen(s, fine) ? drawnFor(fine, s.frame) : null });
  function seen(s: Stage, n: Node): Vis | null {
    const q = s.view.quad(n.live, heightOf(n, s.frame));
    return q && visible(q, s.area);
  }
  /** the middle of a box, also when it lies outside the view */
  function middle(s: Stage, n: Node): Pt {
    const r = n.live, p = s.view.at(r.x + r.w / 2, r.y + r.h / 2, heightOf(n, s.frame));
    const cx = (s.area.l + s.area.r) / 2, cy = (s.area.t + s.area.b) / 2, d = Math.hypot(p.x - cx, p.y - cy), far = 2400;
    return d > far ? { x: cx + ((p.x - cx) / d) * far, y: cy + ((p.y - cy) / d) * far } : p;
  }

  function step(s: Stage) {
    world = s.world;
    on = s.layers.agents !== false;
    if (!on) { packs = []; chips = []; tags = []; return; }
    sync(s.t);
    voices(s);
    const now = crew.now(), size = s.phone ? 32 : 28;
    const far = clamp((s.view.cam.zoom - 0.05) / 0.4, 0, 1), tok = size * lerp(0.86, 1, far);
    seat(s, tok, now);
    warm(s, now);
    tags = [];
    taken = [];
    label(s, true);
    speak(s);
    family(s);
    circle(s);
    badges(s);
    move(s);
    point(s);
    label(s, false);
    pace(s);
    first = false;
  }

  // ── 1 where everybody belongs ──
  function seat(s: Stage, tok: number, now: number) {
    const groups = new Map<string, Group>(), sub = Math.max(tok * 0.31, s.phone ? 10 : 8.5);
    // agents first: where a subagent stands depends on where its agent is
    for (const kind of ['agent', 'sub'] as const) for (const b of list) {
      const m = b.m;
      if ((m.kind === 'sub') !== (kind === 'sub')) continue;
      b.crowd.length = 0; b.rings.length = 0; b.team = 0; b.rim = 0; b.shade = 1;
      if (b.left !== null) { b.aw = 0; continue; }
      if (m.kind === 'core') { atlas(s, b, tok, now); continue; }
      const resting = m.mode === 'done' ? smooth(clamp((now - m.since - REST) / 6000, 0, 1)) : 0;
      b.rw = (m.kind === 'sub' ? sub : m.mode === 'idle' ? tok * 0.4 : tok * 0.5) * (1 - 0.25 * resting);
      b.aw = 1 - 0.6 * resting;
      b.kids.length = 0;
      // one flight at a time: a new goal waits until the last one was reached and looked at
      // one that ends on its way around does not go back to its file for that
      const to = m.mode === 'done' && (b.as === 'orbit' || b.as === 'home') ? b.aim : standsAt(m);
      if (to !== b.aim && !b.fly && (s.t - b.aimed > 0.45 || !b.put || s.reduced)) { b.aim = to; b.aimed = s.t; if (to === null && m.kind === 'sub') turnBack(s, b); else takeOff(s, b); }
      else if (to !== b.aim && !b.fly) s.busy();
      if (m.kind === 'sub') {
        const p = bodies.get(m.parent ?? '');
        if (!p || p.as === 'none') { b.as = 'none'; b.aw = 0; continue; }
        if (m.mode !== 'done') b.done = null;
        else {
          // it shows that it is done, then goes back to its agent
          b.done ??= b.put ? s.t : -9;
          b.aw = 1;
          if (s.t - b.done > 1.2) { b.as = 'home'; b.host = p.host; continue; }
          s.busy();
        }
        const runs = m.mode === 'working' || m.mode === 'waiting';
        if (runs) p.team++;
        const at = b.aim && b.aim !== p.aim ? whereabouts(s, m, b.aim) : null;
        const host = at?.drawn ? roomy(at.drawn, tok * 1.1, tok * 0.8) : null;
        if (host && host !== p.host) { b.host = host; b.as = 'seat'; join(groups, s, host, at!.drawn!, b, tok); }
        else if (at && !at.drawn && p.as === 'seat') { const q = middle(s, at.fine); b.host = at.fine; b.as = 'out'; b.tx = q.x; b.ty = q.y; }
        // one that ends on its way around shows it there
        else if (runs || (m.mode === 'done' && b.as === 'orbit')) { b.host = p.host; b.as = 'orbit'; p.crowd.push(b); }
        else { b.host = p.host; b.as = 'kin'; p.kids.push(b); }
        continue;
      }
      const at = whereabouts(s, m, b.aim);
      if (!at) { b.as = 'none'; b.aw = 0; b.host = null; continue; }
      if (!at.drawn) { const p = middle(s, at.fine); b.host = at.fine; b.as = 'out'; b.tx = p.x; b.ty = p.y; continue; }
      const host = roomy(at.drawn, tok * 1.35, tok * 0.95);
      b.host = host; b.as = 'seat';
      join(groups, s, host, at.drawn, b, tok);
    }
    const one = rimOf(ringsOf(1, sub, tok / 2), sub);
    for (const p of list) if (p.crowd.length) {
      p.crowd.sort((a, b) => elder(a.m, b.m));
      p.rings = ringsOf(p.crowd.length, sub, tok / 2);
      if (p.as === 'seat') p.rim = rimOf(p.rings, sub);
    }
    packs = [];
    const stand: { x: number; y: number; r: number; group: string; of: Body | Pack }[] = [];
    for (const [key, g] of groups) {
      if (g.tile !== g.node) g.vis = beginAt(g.vis, stands(s, g.node)!, g.of.length, tok);
      const way = share(g.of.length, g.vis.r - g.vis.l, g.vis.b - g.vis.t, tok, ways.get(key));
      ways.set(key, way);
      if (way === 'pack') {
        const [p] = seats('pack', 1, g.vis, tok), all = g.of.filter((b) => b.m.kind === 'agent');
        const pack: Pack = { key, node: g.node, x: p.x, y: p.y, r: tok * 0.56, of: all.length ? all : g.of, tag: '', tw: 0 };
        for (const b of g.of) { b.as = 'pack'; b.aw = 0; b.rim = 0; }
        packs.push(pack);
        stand.push({ x: p.x, y: p.y, r: pack.r + 3, group: key, of: pack });
        continue;
      }
      // what is left over the tokens goes to their subagents
      let high = g.vis.b - g.vis.t - 20 - g.of.length * (tok + 6);
      // Agents with subagents at work stand further in, for the ring to lie on their box. The room is kept while one is
      // away at a file: the agent does not move with every one that comes and goes.
      const rims = g.of.map((b) => (b.team ? Math.max(b.rim, one) : 0)), off = Math.max(...rims) - tok / 2;
      if (off > 0) {
        // in a box too narrow for the ring its agent stands in the middle
        const up = clamp(high, 0, off), spare = g.vis.r - g.vis.l - tok - 10;
        g.vis = { ...g.vis, l: g.vis.l + clamp(Math.max(spare - off, spare / 2), 0, off), b: g.vis.b - up };
        high -= up;
      }
      const wide = g.vis.r - g.vis.l;
      const over = g.of.map((b, i) => {
        // a ring needs room towards the one above, whose pill is as high as 2 × 17
        const gap = way === 'list' && i > 0 && (rims[i] || rims[i - 1]) ? clamp((rims[i] || 17) + (rims[i - 1] || 17) + 2 - tok - 6, 0, Math.max(0, high)) : 0;
        high -= gap;
        const n = Math.min(b.kids.length, FEW);
        if (!n) return gap;
        const kin = way === 'list' ? above(n, high, wide, sub, b.way) : null;
        b.way = kin ?? (way === 'list' || i === 0 ? 'tail' : 'fold');
        const all = b.kids.length;
        b.few = kin === 'tree' && wide < SMALL && all > NAMED ? NAMED : shownOf(all, kin === 'fan' ? slotsOf(wide, sub) : FEW);
        const h = highOf(b.way, places(b), sub);
        high -= h;
        return gap + h;
      });
      const at = seats(way, g.of.length, g.vis, tok, over);
      g.of.forEach((b, i) => { b.room = way !== 'list' && i > 0 ? 0 : g.vis.r - at[i].x; stand.push({ x: at[i].x, y: at[i].y, r: b.rw + 3, group: key, of: b }); });
    }
    for (const b of list) if (b.dock && b.left === null) stand.push({ x: b.tx, y: b.ty, r: b.rw + 3, group: b.id, of: b });
    if (ways.size > 400) for (const k of ways.keys()) if (!groups.has(k)) ways.delete(k);
    part(stand);
    // who works below what has risen is out of sight; who works beside it stands in the dark with its box
    for (const b of list) if (b.host && !b.dock && (b.as === 'seat' || b.as === 'pack') && b.aw > 0) { b.shade = (0.6 + 0.4 * b.host.lit) * (1 - hiddenAt(s.covers, b.host, b.tx, b.ty)); b.aw *= b.shade; }
    for (const p of stand) if ('m' in p.of) { p.of.tx = p.x; p.of.ty = p.y; } else {
      p.of.x = p.x; p.of.y = p.y;
      for (const b of p.of.of) { b.tx = p.x; b.ty = p.y; }
    }
    for (const b of list) b.clear = first ? b.rim : near(s, b.clear, b.rim, Math.min(s.dt, 0.1), 0.5);
  }
  function stands(s: Stage, n: Node): Vis | null {
    const q = seen(s, n) && s.view.quad(surfaceOf(n), heightOf(n, s.frame));
    return q && ground(q, s.area, !n.kids.length);
  }
  /** node: the box with room for a token; tile: the one it works in, which may be too small for that */
  function join(groups: Map<string, Group>, s: Stage, node: Node, tile: Node, b: Body, tok: number) {
    let key = node.key;
    const vis = stands(s, tile);
    if (!vis || (tile !== node && !seen(s, node))) { const p = middle(s, tile); b.as = 'out'; b.tx = p.x; b.ty = p.y; return; }
    const mid = { x: (vis.l + vis.r) / 2, y: (vis.t + vis.b) / 2 };
    // on small tiles only those are put together that would stand on each other
    if (tile !== node) {
      for (const g of groups.values()) if (g.node === node && g.tile !== node && Math.abs(g.mid.x - mid.x) < tok * 1.1 && Math.abs(g.mid.y - mid.y) < tok * 1.1) { g.of.push(b); return; }
      key += '\0' + tile.key;
    }
    const g = groups.get(key);
    if (g) g.of.push(b); else groups.set(key, { node, tile, vis, mid, of: [b] });
  }
  /** Atlas rests in the head of its machine, between its name and what is said about it. Further in, it waits at the edge
   *  of the view on the side where that is, as long as somebody it sent is in sight: their line has to lead to somebody. */
  function atlas(s: Stage, b: Body, tok: number, now: number) {
    const n = b.m.parent ? s.world.nodeOf(b.m.parent) : s.world.machines[0] ?? null;
    b.rw = tok * 0.46; b.host = n; b.dock = false;
    if (!n) { b.as = 'none'; b.aw = 0; return; }
    const r = n.live, p = s.view.at(r.x + r.w * 0.47, r.y + n.head * 0.5, heightOf(n, s.frame));
    // further in it would only lie in the way
    const inn = r.w * p.s < (s.area.r - s.area.l) * 1.05 && p.x > s.area.l && p.x < s.area.r && p.y > s.area.t && p.y < s.area.b;
    b.as = inn ? 'seat' : 'out'; b.aw = inn ? 1 : 0; b.tx = p.x; b.ty = inn ? Math.max(p.y, s.area.t + b.rw + 3) : p.y; b.room = 200;
    if (inn || !s.layers.links || !list.some((o) => sent.has(o.id) && waited(s, o, now))) return;
    // by the map as it is laid out: how deep the machine lies below what is gone into must not turn the direction
    const { cam, cx, cy } = s.view, flat = { x: cx + (r.x + r.w * 0.47 - cam.x) * cam.zoom, y: cy + (r.y + n.head * 0.5 - cam.y) * cam.zoom };
    const at = docked(s.area, flat, b.rw + 8);
    b.as = 'seat'; b.aw = 1; b.dock = true; b.tx = at.x; b.ty = at.y;
  }
  /** it is in sight, and at work or looked at: Atlas stays for it, and a moment longer to hear how it went */
  function waited(s: Stage, o: Body, now: number): boolean {
    return o.left === null && (o.as === 'seat' || o.as === 'pack') && o.tx > s.area.l && o.tx < s.area.r && o.ty > s.area.t && o.ty < s.area.b
      && (o.m.mode !== 'done' || now - o.m.since < REST || o.id === s.selected || o.id === s.hover);
  }

  // ── 2 getting there ──
  /** it goes on to another file: if that lies in another box, it flies */
  function takeOff(s: Stage, b: Body) {
    if (!b.put || s.reduced || b.as === 'none') return;
    const at = whereabouts(s, b.m, b.aim), old = b.host;
    const host = at?.drawn ? roomy(at.drawn, b.rw * 2.7, b.rw * 1.9) : at?.fine ?? null;
    if (!host || host === old || (b.as === 'out' && !at?.drawn)) return;
    launch(s, b, b.x, b.y, middle(s, host));
  }
  /** a subagent has nothing to do at its file any more: it flies back to its agent */
  function turnBack(s: Stage, b: Body) {
    const p = bodies.get(b.m.parent ?? '');
    if (!b.put || s.reduced || !p?.put || p.as === 'none' || (b.as !== 'seat' && b.as !== 'pack' && !(b.as === 'out' && p.as === 'seat'))) return;
    launch(s, b, b.x, b.y, p);
  }
  function launch(s: Stage, b: Body, x: number, y: number, to: Pt) {
    // from far outside it comes in over the edge
    const a = s.area, fx = clamp(x, a.l - 60, a.r + 60), fy = clamp(y, a.t - 60, a.b + 60);
    const d = Math.hypot(clamp(to.x, a.l, a.r) - fx, clamp(to.y, a.t, a.b) - fy);
    if (d < 40) return;
    const g = s.view.ground(fx, fy);
    b.fly = { x: g.x, y: g.y, t0: s.t, dur: clamp(0.5 + d / 1500, 0.55, 1.25), bend: clamp(d * 0.2, 14, 110) };
  }
  /** where a flying body is at p (0..1) of its way */
  function onWay(s: Stage, b: Body, p: number, out: Pt): Pt {
    const f = b.fly!, from = s.view.at(f.x, f.y), e = ease(clamp(p, 0, 1));
    const a = s.area, tx = clamp(b.tx, a.l - 40, a.r + 40), ty = clamp(b.ty, a.t - 40, a.b + 40);
    out.x = lerp(from.x, tx, e); out.y = lerp(from.y, ty, e) - f.bend * 4 * e * (1 - e);
    return out;
  }
  const pt: Pt = { x: 0, y: 0 };

  function move(s: Stage) {
    const dt = Math.min(s.dt, 0.1);
    for (const kind of ['agent', 'sub'] as const) for (const b of list) {
      if ((b.m.kind === 'sub') !== (kind === 'sub')) continue;
      if (b.left !== null) {
        if (b.put) { const p = s.view.at(b.gx, b.gy, b.gu); b.x = p.x; b.y = p.y; }
        b.a = s.reduced ? 0 : Math.max(0, b.a - dt / 0.45);
        if (b.a > 0 && s.t - b.left < 1.2) { b.r *= 1 - dt * 1.2; s.busy(); } else { bodies.delete(b.id); crewRev = -1; }
        continue;
      }
      if (b.as === 'none') { b.put = false; b.a = 0; continue; }
      const p = b.as === 'kin' || b.as === 'orbit' || b.as === 'home' ? bodies.get(b.m.parent!)! : null;
      if (p) {
        b.tx = p.x + (b.as === 'home' ? 0 : b.ox); b.ty = p.y + (b.as === 'home' ? 0 : b.oy);
        if (b.as === 'home') {
          if (!b.put) { b.a = 0; continue; }
          if (b.was !== 'home' && !s.reduced) launch(s, b, b.x, b.y, p);
          b.aw = b.fly || Math.hypot(b.x - p.x, b.y - p.y) > p.r ? 1 : 0;
          if (b.aw) s.busy();
        }
      }
      if (!b.put) {
        b.put = true; b.x = b.tx; b.y = b.ty; b.vx = b.vy = 0;
        // somebody new comes from whoever sent it
        const by = first || s.reduced ? null : bodies.get(b.m.from ?? (b.m.kind === 'sub' ? b.m.parent ?? '' : ''));
        if (by?.put && by.as !== 'none' && b.host && !p) { launch(s, b, by.x, by.y, { x: b.tx, y: b.ty }); if (b.fly) { b.a = 0.6; b.r = b.rw * 0.5; } }
        else if (by?.put && p) { b.x = by.x; b.y = by.y; }
        if (first || s.reduced) { b.a = b.aw; b.r = b.rw; }
      } else if (!b.dock) {
        // a box that moves (new neighbours, a new order) takes its agents along
        const h = b.host;
        if (h && h.key === b.on) { b.gx += h.live.x - b.hx; b.gy += h.live.y + h.live.h - b.hy; b.gu = heightOf(h, s.frame); }
        const q = s.view.at(b.gx, b.gy, b.gu);
        b.x = q.x; b.y = q.y;
        // it goes along with the ring: only what else moves it is caught up with, so a turning ring asks for no more frames
        if (b.as === 'orbit') { b.x += b.dx; b.y += b.dy; }
      }
      b.on = b.host?.key ?? null;
      if (b.host) { b.hx = b.host.live.x; b.hy = b.host.live.y + b.host.live.h; }
      // what was out of sight has no place it could glide from
      if (b.was === 'out' && b.as !== 'out' && !b.fly) { b.x = b.tx; b.y = b.ty; b.vx = b.vy = 0; if (b.as === 'seat') b.a = Math.min(b.a, 0.3); }
      b.was = b.as;
      if (b.fly) {
        const k = (s.t - b.fly.t0) / b.fly.dur;
        if (k >= 1 || s.reduced) { b.fly = null; b.aimed = s.t; b.vx = b.vy = 0; b.x = b.tx; b.y = b.ty; }
        else { onWay(s, b, k, pt); b.x = pt.x; b.y = pt.y; }
        s.busy();
      } else if (s.reduced || b.as === 'out') { b.x = b.tx; b.y = b.ty; b.vx = b.vy = 0; }
      else if (dt > 0) {
        // critically damped, exact for any step
        const w = 4.6 / (p ? 0.28 : 0.34), k = Math.exp(-w * dt), dx = b.x - b.tx, dy = b.y - b.ty;
        const cx = (b.vx + w * dx) * dt, cy = (b.vy + w * dy) * dt;
        b.x = b.tx + (dx + cx) * k; b.y = b.ty + (dy + cy) * k;
        b.vx = (b.vx - w * cx) * k; b.vy = (b.vy - w * cy) * k;
        if (Math.abs(b.x - b.tx) + Math.abs(b.y - b.ty) < 0.4 && Math.abs(b.vx) + Math.abs(b.vy) < 4) { b.x = b.tx; b.y = b.ty; b.vx = b.vy = 0; }
        else s.busy();
      }
      b.gu = heightOf(b.host, s.frame);
      const g = s.view.ground(b.x, b.y, b.gu);
      b.gx = g.x; b.gy = g.y;
      b.r = near(s, b.r, b.rw, dt, 0.05);
      b.a = near(s, b.a, b.aw, dt, 0.01);
    }
    for (const p of packs) {
      const calls = p.of.filter((b) => b.m.mode === 'waiting').length;
      p.tag = calls ? (calls === 1 ? '1 needs you' : `${calls} need you`) : '';
    }
  }
  function near(s: Stage, v: number, to: number, dt: number, eps: number) {
    if (s.reduced || Math.abs(to - v) < eps) return to;
    s.busy();
    return v + (to - v) * (1 - Math.exp(-dt * 11));
  }

  // ── 3 what they say ──
  /** room for a token or a pill; chips at the edge give way to it */
  function take(s: Stage, b: Box): boolean {
    const ok = s.claim(b);
    if (ok) taken.push(b);
    return ok;
  }
  function speak(s: Stage) {
    // the tokens themselves come first, then the pills by urgency; a ring takes all of its room, wherever its tokens are
    for (const b of list) if (b.rim && b.left === null) { const k = { x: b.tx - b.rim, y: b.ty - b.rim, w: b.rim * 2, h: b.rim * 2 }; s.claim(k); taken.push(k); }
    for (const b of list) if (b.as === 'seat' && b.left === null) { const k = { x: b.tx - b.rw - 2, y: b.ty - b.rw - 2, w: b.rw * 2 + 4, h: b.rw * 2 + 4 }; s.claim(k); taken.push(k); }
    for (const p of list) if (p.as === 'seat' && p.kids.length && (p.way === 'tree' || p.way === 'fan')) {
      const r = p.kids[0].rw;
      for (const o of beside(p.way, places(p), r, stemOf(p, p.way))) { const k = { x: p.tx + o.x - r - 2, y: p.ty + o.y - r - 2, w: r * 2 + 4, h: r * 2 + 4 }; s.claim(k); taken.push(k); }
    }
    for (const p of packs) {
      const k = { x: p.x - p.r - 3, y: p.y - p.r - 3, w: p.r * 2 + 6, h: p.r * 2 + 6 };
      s.claim(k); taken.push(k);
      p.tw = p.tag ? D.tagW(s.ctx, p.tag) : 0;
      if (p.tag && !take(s, { x: p.x + p.r + 5, y: p.y - 9, w: p.tw, h: 18 })) p.tw = 0;
    }
    for (let turn = 0; turn < 2; turn++) for (const b of list) {
      const hot = looked(s, b);
      if (hot !== (turn === 0) || b.as === 'kin' || b.as === 'orbit') continue;
      let level: 0 | 1 | 2 = 0, max = 0;
      if (b.as === 'seat' && b.left === null) {
        const small = b.m.kind === 'sub', idle = b.m.mode === 'idle', full = !idle && (b.m.kind === 'agent' || b.m.mode !== 'done');
        // beyond the edge of its box it would seem to belong to the neighbour
        const ring = b.rim ? b.rim - b.rw : 0, wide = (s.phone ? clamp(b.room - 2, 116, 200) : clamp(b.room + 60, 150, small ? 220 : 250)) + ring, narrow = clamp(b.room - 4, 104, wide);
        // on the phone the line of subagents stays in the box too: then the name has to do
        const tail = s.phone && b.way === 'tail' && b.kids.length ? b.room - tailW(places(b), b.kids[0].rw) : 0;
        if (hot) { level = 2; max = 300 + ring; say(s, b, 2, max, true); }
        else if (tail > 70 && !b.folded && say(s, b, tail > 116 ? 2 : 1, tail, false, 1)) { level = tail > 116 ? 2 : 1; max = tail; }
        else if (b.aw > 0.9 && b.room > 0) {
          if (full && say(s, b, 2, wide, false, 1)) { level = 2; max = wide; }
          else if (full && narrow < wide - 12 && say(s, b, 2, narrow, false, 1)) { level = 2; max = narrow; }
          else if (full && say(s, b, 2, wide, false)) { level = 2; max = wide; }
          else if (!idle && say(s, b, 1, 170 + ring, false)) { level = 1; max = 170 + ring; }
          else if (say(s, b, 1, narrow, false)) { level = 1; max = narrow; }
        }
      }
      show(s, b, level, max, hot);
      if (b.way === 'tail' && b.kids.length) {
        // the subagents stand behind the pill, if there is room; their agent counts them otherwise
        const r = b.kids[0].rw, n = places(b), from = level && b.pill ? D.pill(s.ctx, b.m, b.line, level, inner(b), max, b.stream).w : inner(b) + 2, w = tailW(n, r);
        const x = b.side > 0 ? b.tx + from + 2 : b.tx - from - w - 2;
        if (x < s.area.l || x + w > s.area.r || (s.phone && !hot && from + w > b.room + 8) || !take(s, { x, y: b.ty - r - 3, w, h: r * 2 + 6 })) b.way = 'fold';
        else b.tailFrom = from;
      }
      b.folded = b.way === 'fold' && b.kids.length > 0 && !hot;
    }
  }
  /** where what stands beside an agent begins: at its token, or beyond the ring around it */
  const inner = (b: Body) => Math.max(b.rw, b.clear);
  const stemOf = (b: Body, way: Kin) => Math.max(b.rw, b.rim, way === 'tree' ? 15 : 0);
  /** what stands beside an agent: subagents, and a count of the rest */
  const places = (b: Body) => b.few + (b.few < b.kids.length ? 1 : 0);
  /** what the pill says; whoever hides subagents says how many */
  const says = (b: Body) => {
    if (!b.folded || !b.kids.length || /subagents?\b/.test(b.line)) return b.line;
    const n = b.kids.length, bad = b.kids.filter((k) => k.m.mode === 'failed').length;
    return `${bad ? `${bad} of ` : ''}${n} subagent${n > 1 ? 's' : ''}${bad ? ' failed' : ''} · ${b.line.replace(/ [+−]\d+( −\d+)?$/, '')}`;
  };
  const card = (s: Stage, b: Body, level: 1 | 2, max: number) => (b.m.kind === 'sub' ? D.slim : D.pill)(s.ctx, b.m, says(b), level, inner(b), max, b.stream);
  /** it closes at once when room is taken, and opens only when there was room for a moment */
  function show(s: Stage, b: Body, level: 0 | 1 | 2, max: number, hot: boolean) {
    const dt = Math.min(s.dt, 0.1);
    if (level > b.level) { b.free += dt; if (hot || first || s.reduced || b.free > 0.18) { b.level = level; b.free = 0; } else s.busy(); } else { b.level = level; b.free = 0; }
    if (b.level) { b.pill = card(s, b, b.level, max); b.wide = first ? b.pill.w : near(s, b.wide, b.pill.w, dt, 0.6); }
    else b.wide = first ? 0 : near(s, b.wide, 0, dt, 0.6);
  }
  /** it, its agent or one of its subagents is selected or under the pointer, or was a moment ago */
  function looked(s: Stage, b: Body): boolean {
    if (b.m.kind === 'sub') { const p = bodies.get(b.m.parent ?? ''); return p ? looked(s, p) : false; }
    const mine = (id: string | null) => id !== null && (id === b.id || crew.mates.get(id)?.parent === b.id && crew.mates.get(id)?.kind === 'sub');
    if (mine(s.selected) || mine(s.hover)) { b.hotAt = s.t; return true; }
    // the pointer may need a moment from one to the next
    if (s.t - b.hotAt < 0.45) { s.busy(); return true; }
    return false;
  }

  /** where the subagents stand beside their agents */
  function family(s: Stage) {
    for (const p of list) {
      p.plus.length = 0;
      if (!p.kids.length) continue;
      const hot = looked(s, p), way: Kin = p.as !== 'seat' ? 'fold' : hot ? 'tree' : p.way, most = hot ? shownOf(p.kids.length, ALL) : p.few;
      const few = way === 'fold' ? [] : p.kids.slice(0, most), more = way === 'fold' ? 0 : p.kids.length - few.length;
      const r = p.kids[0].rw, n = few.length + (more ? 1 : 0), down = way === 'tree' && p.ty - Math.max(p.rw, p.rim) - highOf('tree', n, r) < s.area.t;
      const at = beside(way, n, r, stemOf(p, way), p.tailFrom, p.side, down);
      p.kids.forEach((b, i) => {
        const o = i < few.length ? at[i] : null;
        b.ox = o?.x ?? 0; b.oy = o?.y ?? 0;
        if (!o) b.aw = 0;
        let level: 0 | 1 | 2 = 0, max = 0;
        if (o && way === 'tree' && !p.fly) {
          b.tx = p.tx + o.x; b.ty = p.ty + o.y; b.side = 1;
          const box = { x: b.tx - r - 2, y: b.ty - r - 2, w: r * 2 + 4, h: r * 2 + 4 };
          s.claim(box); taken.push(box);
          max = hot ? 300 : clamp(p.room - o.x - 4, 80, 240);
          const c = D.slim(s.ctx, b.m, b.line, 2, b.rw, max, b.stream);
          if (hot && b.tx + c.w > s.area.r) b.side = -1;
          if (take(s, { x: b.side > 0 ? b.tx + r + 3 : b.tx - c.w, y: b.ty - c.h / 2, w: c.w - r - 3, h: c.h }) || hot) level = 2;
        }
        show(s, b, level, max, hot);
      });
      if (more) p.plus.push({ x: at[n - 1].x, y: at[n - 1].y, r, of: p.kids.slice(few.length) });
    }
  }
  /** Where the subagents without a place are on the rings around their agents. A ring turns slowly, and stands still while
   *  somebody of the family is pointed at: then it says who they are. */
  function circle(s: Stage) {
    const dt = Math.min(s.dt, 0.1);
    for (const p of list) {
      if (!p.crowd.length || p.left !== null) continue;
      const on = p.as === 'seat', held = on && (p.id === s.hover || p.crowd.some((b) => b.id === s.hover));
      if (on && !held && !s.reduced) p.turn = (p.turn + (dt / TURN) * Math.PI * 2) % (Math.PI * 2);
      const places = p.rings.reduce((n, k) => n + k.n, 0), few = p.crowd.length > places ? places - 1 : places;
      let from = 0;
      p.rings.forEach((ring, k) => {
        const l = p.crowd.slice(from, Math.min(few, from + ring.n)), rode = (b: Body) => b.rode === s.frame - 1;
        from += ring.n;
        const who = `${ring.n}\n${l.map((b) => b.id).join('\n')}`;
        if (who !== p.who[k]) {
          p.who[k] = who;
          const there = l.map((b, i) => ({ ang: b.ang, i, b })).filter((x) => rode(x.b));
          p.base[k] = there.length ? settled(there, ring.n) : p.base[k] ?? 0;
        }
        l.forEach((b, i) => {
          const to = angleOf(i, ring.n, p.base[k]), was = rode(b), by = turnTo(b.ang, to), x = b.ox, y = b.oy;
          if (!was || s.reduced || (Math.abs(by) * ring.rad < 0.3 && Math.abs(ring.rad - b.rad) < 0.3)) { b.ang = to; b.rad = ring.rad; }
          else { const e = 1 - Math.exp(-dt * 4); b.ang += by * e; b.rad += (ring.rad - b.rad) * e; s.busy(); }
          ride(s, p, b, b.ang, b.rad, on);
          b.dx = was && on ? b.ox - x : 0; b.dy = was && on ? b.oy - y : 0;
          if (on) b.rode = s.frame;
        });
      });
      const rest = p.crowd.slice(few), end = p.rings.length - 1;
      if (rest.length) {
        for (const b of rest) { ride(s, p, b, angleOf(p.rings[end].n - 1, p.rings[end].n, p.base[end]), p.rings[end].rad, on); b.aw = b.dx = b.dy = 0; }
        if (on) p.plus.push({ x: rest[0].ox, y: rest[0].oy, r: rest[0].rw, of: rest });
      }
      p.crowd.forEach((b, i) => {
        const side = b.ox < -1 ? -1 : 1;
        let level: 0 | 1 | 2 = 0;
        // its name begins beyond the ring; nobody else of the ring may stand in it
        if (held && i < few && !b.fly && !p.crowd.some((o) => o !== b && Math.abs(o.oy - b.oy) < b.rw + 9 && side * (o.ox - b.ox) > 0)) {
          const c = D.slim(s.ctx, b.m, b.line, 2, b.rw, 300, b.stream), l = side > 0 ? Math.max(b.tx + b.rw + 3, p.tx + p.rim + 1) : b.tx - c.w, r = side > 0 ? b.tx + c.w : Math.min(b.tx - b.rw - 3, p.tx - p.rim - 1);
          if (r > l && l > s.area.l && r < s.area.r && take(s, { x: l, y: b.ty - c.h / 2, w: r - l, h: c.h })) { level = 2; b.side = side; }
        }
        show(s, b, level, 300, held);
      });
    }
  }
  /** The file an agent reads or edits stands beside its token, on the side its pill leaves free, while there is room:
   *  names and other agents come first. */
  function badges(s: Stage) {
    for (const b of list) {
      b.tag = false;
      if (b.m.kind !== 'agent' || b.as !== 'seat' || b.left !== null || b.fly || (b.verb !== 'read' && b.verb !== 'edit') || b.m.file === null || b.rw < 9) continue;
      const left = AT_FILE - crew.age(b.m.fileAt);
      if (left <= 0) continue;
      s.later(left + 40);
      const w = D.badgeW(s.ctx, b.ext), R = Math.max(b.rw, b.rim) + 5, x = b.side > 0 ? b.tx - R - w : b.tx + R;
      b.tag = x > s.area.l && x + w < s.area.r && take(s, { x: x - 2, y: b.ty - 9, w: w + 4, h: 18 });
    }
  }
  function ride(s: Stage, p: Body, b: Body, ang: number, rad: number, on: boolean) {
    b.ox = on ? Math.cos(ang + p.turn) * rad : 0; b.oy = on ? Math.sin(ang + p.turn) * rad : 0;
    b.tx = p.tx + b.ox; b.ty = p.ty + b.oy;
    // an agent that is merged with others or out of sight has nothing to circle
    b.aw = on ? p.shade : 0;
  }
  /** asks for the room of a pill: to the right of the token, else to the left; it does not change sides at every chance */
  function say(s: Stage, b: Body, level: 1 | 2, max: number, force: boolean, only?: 1): boolean {
    const p = card(s, b, level, max), y = b.ty - p.h / 2, from = b.rim ? b.rim + 1 : b.rw + 3;
    const ask = (side: 1 | -1) => {
      if (side > 0 ? b.tx + p.w > s.area.r + 2 : b.tx - p.w < s.area.l - 2) return false;
      return take(s, { x: side > 0 ? b.tx + from : b.tx - p.w, y, w: Math.max(1, p.w - from), h: p.h });
    };
    if (b.side < 0 && s.t - b.turned < 1.5) { if (only) return false; if (ask(-1)) return true; }
    for (const side of [1, -1] as const) if (!(only && side < 0) && ask(side)) { if (side !== b.side) { b.side = side; b.turned = s.t; } return true; }
    if (force) b.side = b.tx + p.w > s.area.r + 2 ? -1 : 1;
    return force;
  }

  // ── 4 those out of sight ──
  function point(s: Stage) {
    chips = [];
    // the shell's row of agents names them all; the map only points to the selected one
    const out = list.filter((b) => b.as === 'out' && b.m.kind === 'agent' && !b.fly && b.left === null && b.id === s.selected);
    const a = { l: s.area.l + 8, t: s.area.t + 8, r: s.area.r - 8, b: s.area.b - 8 };
    if (!out.length || a.r - a.l < 120 || a.b - a.t < 90) { slides.clear(); return; }
    // the last place goes to all that have none
    const most = s.phone ? 4 : 12, show = out.length > most ? out.slice(0, most - 1) : out, rest = out.slice(show.length);
    const names = show.map((b) => D.chipSize(s.ctx, b.m.name, s.phone, show.length));
    const at = edge(a, show.map((b) => ({ x: b.tx, y: b.ty })), names.map((n) => ({ w: D.chipW(s.ctx, n.name), h: n.h })), s.phone);
    const plus = (low: boolean): Chip => { const w = D.chipW(s.ctx, `+${rest.length}`) - 8, h = names[0].h; return { x: a.r - w / 2, y: low ? a.b - h / 2 : a.t + h / 2, w, h, dir: 0 }; };
    let end: Chip | null = null;
    if (rest.length) { end = plus(rest[0].ty > (a.t + a.b) / 2); settle(s, a, end, '+'); }
    at.forEach((c, i) => { if (settle(s, a, c, show[i].id)) chips.push({ ...c, b: show[i], name: names[i].name, more: [] }); else rest.push(show[i]); });
    if (rest.length) {
      if (!end) { end = plus(rest[0].ty > (a.t + a.b) / 2); settle(s, a, end, '+'); }
      chips.push({ ...end, b: null, name: `+${rest.length}`, more: rest });
    }
    for (const id of slides.keys()) if (!chips.some((c) => (c.b?.id ?? '+') === id)) slides.delete(id);
    // they glide to where there is room
    const dt = Math.min(s.dt, 0.1);
    for (const c of chips) {
      const k = slides.get(c.b?.id ?? '+')!;
      k.x = k.fresh ? c.x : near(s, k.x, c.x, dt, 0.5); k.y = k.fresh ? c.y : near(s, k.y, c.y, dt, 0.5); k.fresh = false;
      c.x = k.x; c.y = k.y;
    }
  }
  /** Moves a chip along its edge to where it covers no agent, best where it covers no name either. false: no room */
  function settle(s: Stage, a: { l: number; t: number; r: number; b: number }, c: Chip, id: string): boolean {
    const level = c.y - c.h / 2 <= a.t + 1 || c.y + c.h / 2 >= a.b - 1, lo = level ? a.l + c.w / 2 : a.t + c.h / 2, hi = level ? a.r - c.w / 2 : a.b - c.h / 2, from = level ? c.x : c.y;
    let k = slides.get(id);
    if (!k) slides.set(id, (k = { x: 0, y: 0, by: 0, at: -9, fresh: true }));
    const hits = (b: Box, l: Box[]) => l.some((t) => t.x < b.x + b.w && t.x + t.w > b.x && t.y < b.y + b.h && t.y + t.h > b.y);
    const put = (by: number, strict: boolean) => {
      const v = from + by;
      if (v < lo - 0.5 || v > hi + 0.5) return false;
      const x = level ? v : c.x, y = level ? c.y : v, b = { x: x - c.w / 2 - 2, y: y - c.h / 2 - 2, w: c.w + 4, h: c.h + 4 };
      if (hits(b, taken) || (!s.claim(b) && strict)) return false;
      taken.push(b);
      c.x = x; c.y = y;
      if (by !== k.by) { k.by = by; k.at = s.t; }
      return true;
    };
    // where it went last is good for a while: it must not hop about
    if (s.t - k.at < 1.2 && put(k.by, true)) return true;
    for (const strict of [true, false]) for (let d = 0; d <= (strict ? 160 : hi - lo); d += 10) if (put(d, strict) || (d > 0 && put(-d, strict))) return true;
    return false;
  }

  // ── 5 what they touched ──
  function warm(s: Stage, now: number) {
    // boxes change with every frame of a zoom; the heat may follow a little later
    if (heatRev !== heat.rev || heatFrame !== s.world || s.t - heatAt > 0.12 || s.dt === 0) {
      heatRev = heat.rev; heatFrame = s.world; heatAt = s.t;
      const spots = heat.gather((p) => s.at(p), now, (id) => crew.hand(id));
      for (const g of glows.values()) g.want = 0;
      for (const [key, spot] of spots) {
        if (spot.node.kind === 'world' || spot.node.kind === 'machine') continue;
        const m = spot.who ? crew.mates.get(spot.who) : null, rgb = m ? m.rgb : RGB.text2;
        const g = glows.get(key);
        if (g) { g.want = spot.a; g.rgb = rgb; g.quiet = !m; g.spot = spot; } else glows.set(key, { a: first ? spot.a : 0, want: spot.a, rgb, quiet: !m, spot });
      }
    }
    const dt = Math.min(s.dt, 0.1);
    for (const [key, g] of glows) {
      g.a = near(s, g.a, g.want, dt, 0.012);
      if (g.a < 0.01 && g.want < 0.01 && !g.spot.clash) glows.delete(key);
    }
  }
  /** says how much was edited in a box; that two are at the same file is said before anybody speaks */
  function label(s: Stage, clash: boolean) {
    for (const g of glows.values()) {
      const n = g.spot.node, { edits, exact, add, del } = g.spot;
      if (g.spot.clash > 1 !== clash || n.frame !== s.frame || (!clash && (g.quiet || g.want < 0.01 || edits < (exact ? 2 : 1)))) continue;
      const q = s.view.quad(surfaceOf(n), n.up), v = q && visible(q, s.area);
      if (v && hiddenAt(s.covers, n, v.r - 20, v.b - 12) > 0.2) continue;
      if (!v || v.r - v.l < 84 || v.b - v.t < 40) continue;
      const text = clash ? `${g.spot.clash} agents` : `${edits} edit${edits === 1 ? '' : 's'}${exact && (add || del) ? ` +${add} −${del}` : ''}`;
      const w = D.tagW(s.ctx, text), x = v.r - w - 5;
      for (const y of clash ? [v.b - 21, v.t + 4] : [v.b - 21]) if (s.claim({ x: x - 2, y: y - 1, w: w + 4, h: 19 })) { tags.push({ x, y, w, s: text, rgb: clash ? RGB.warn : g.rgb, full: clash, node: n }); break; }
    }
  }

  // ── 6 how often to draw ──
  function pace(s: Stage) {
    for (let i = fx.length - 1; i >= 0; i--) {
      const f = fx[i], b = bodies.get(f.who);
      if (f.t0 === null) {
        // it waits until the agent has arrived
        if (!b) { fx.splice(i, 1); continue; }
        if ((!b.fly && (f.path === null || b.aim === f.path || f.kind === 'search')) || s.t > f.until) f.t0 = f.kind !== 'spark' || bodies.get(f.to ?? '')?.put || s.t > f.until ? s.t : null;
      } else if (s.t - f.t0 > f.dur) { fx.splice(i, 1); continue; }
      s.busy();
    }
    // the file beside its token comes and goes softly
    const dt = Math.min(s.dt, 0.1);
    for (const b of list) b.badge = first ? (b.tag ? 1 : 0) : near(s, b.badge, b.tag ? 1 : 0, dt, 0.02);
    // nothing tells when a subagent has been at its file for long enough
    for (const b of list) if (b.m.kind === 'sub' && b.left === null) { const ms = leaves(b.m, crew.age(b.m.fileAt)); if (ms !== null) s.later(ms); }
    if (s.reduced) return;
    for (const b of list) if (b.a > 0.05 && b.as !== 'none' && (b.m.mode === 'working' || b.m.mode === 'waiting')) { s.ambient(); return; }
  }

  // ── drawing ──
  function draw(s: Stage) {
    if (!on) return;
    const { ctx } = s;
    ctx.save();
    warmth(s);
    for (const p of list) if (p.rim && p.left === null && p.put) for (const k of p.rings) D.orbit(ctx, p.x, p.y, k.rad, p.m.rgb, p.a * Math.min(1, p.clear / p.rim));
    threads(s, false);
    effects(s);
    for (const b of list) if (b.fly) {
      const p = (s.t - b.fly.t0) / b.fly.dur;
      for (let i = 0; i < 16; i++) { onWay(s, b, p - (i * 0.018) / b.fly.dur * 0.9, pt); tail[i * 2] = pt.x; tail[i * 2 + 1] = pt.y; }
      D.comet(ctx, tail, 16, b.r, b.m.rgb, b.a);
    }
    for (const b of list) {
      const k = b.look, m = b.m;
      k.provider = m.provider; k.rgb = m.rgb; k.mode = m.mode; k.verb = b.verb; k.a = b.a; k.hot = b.id === s.selected || b.id === s.hover; k.phase = b.phase;
    }
    for (const p of packs) {
      const show = 1 - Math.min(1, Math.max(...p.of.map((b) => b.a)));
      if (p.tw) D.tag(ctx, p.x + p.r + 5, p.y - 8.5, p.tw, p.tag, RGB.warn, show, true);
      D.cluster(ctx, p.x, p.y, p.r, p.of.map((b) => b.m), show, s.t, s.reduced);
    }
    // the most urgent on top, and over all others the family that is looked at
    const lit = list.filter((b) => shown(b) && looked(s, b));
    for (const part of [list, lit]) {
      for (let i = part.length - 1; i >= 0; i--) { const b = part[i]; if (b.pill && b.wide > b.r + 6 && shown(b)) D.drawPill(ctx, b.x, b.y, Math.max(b.r, b.clear), b.side, b.pill, b.wide, b.look, s.t, s.reduced); }
      for (let i = part.length - 1; i >= 0; i--) {
        const b = part[i];
        if (!shown(b)) continue;
        if (b.m.kind === 'core') { D.orb(ctx, b.x, b.y, b.r, b.look, s.t, s.reduced); continue; }
        D.token(ctx, b.x, b.y, b.r, b.look, s.t, s.reduced);
        if (b.badge > 0.02) D.badge(ctx, b.x - b.side * (Math.max(b.r, b.clear) + 5), b.y, b.ext, b.m.rgb, b.a * b.badge, -b.side as 1 | -1);
        for (const q of b.plus) D.count(ctx, b.x + q.x, b.y + q.y, q.r, `+${q.of.length}`, b.m.rgb, b.a);
        if (b.kids.length && b.way === 'fold' && b.level < 2 && b.as === 'seat') D.count(ctx, b.x + b.r * 0.85, b.y - b.r * 0.85, 7.5, String(b.kids.length), b.m.rgb, b.a);
      }
      if (part === list && lit.length) threads(s, true);
    }
    for (const g of tags) { const a = glows.get(g.node.key)?.a ?? 0; D.tag(ctx, g.x, g.y, g.w, g.s, g.rgb, g.full ? 1 : clamp(0.6 + a, 0, 1), g.full); }
    for (const c of chips) D.chip(ctx, c.x, c.y, c.w, c.h, c.b ? c.dir : null, c.name, c.b ? c.b.look : MORE, s.t, s.reduced);
    ctx.restore();
  }
  const MORE: D.Look = { provider: 'local', rgb: RGB.text2, mode: 'idle', verb: null, a: 1, hot: false, phase: 0 };
  /** out of sight: only while it flies there */
  const shown = (b: Body) => b.a > 0.02 && (b.as !== 'out' || b.fly !== null);

  function warmth(s: Stage) {
    const { ctx, view } = s;
    for (const g of glows.values()) {
      const n = g.spot.node;
      if (n.frame !== s.frame || n.shown < 0.05) continue;
      const q = view.quad(surfaceOf(n), n.up);
      if (!q) continue;
      // a box that fills the view does not glow: one is in it
      const big = 1 - smooth(clamp((Math.max(q.x1 - q.x0, q.y1 - q.y0) / Math.max(1, s.area.r - s.area.l) - 0.75) / 0.5, 0, 1));
      const own = g.spot.exact || !n.kids.length, a = g.a * n.shown * big * (own ? 1 : 0.6) * (0.3 + 0.7 * n.lit), clash = g.spot.clash > 1;
      if (a < 0.01 && !clash) continue;
      const cut = clipBelow(ctx, s.covers, n, view.w, view.h);
      flame(s, g, q, a, big, own, clash);
      if (cut) ctx.restore();
    }
  }
  function flame(s: Stage, g: Glow, q: Quad, a: number, big: number, own: boolean, clash: boolean) {
    const { ctx, view } = s, w = q.x1 - q.x0, h = q.y1 - q.y0;
    if (g.quiet && !clash) {
      if (w > 20) { view.trace(ctx, q, 0); ctx.lineWidth = 1; ctx.strokeStyle = rgba(g.rgb, 0.22 * a); ctx.stroke(); }
      return;
    }
    if (own) { view.trace(ctx, q, 0); ctx.fillStyle = rgba(g.rgb, lerp(0.2, 0.06, clamp((Math.min(w, h) - 60) / 180, 0, 1)) * a); ctx.fill(); }
    else glow(ctx, g.rgb, (q.x2 + q.x3) / 2, q.y1, Math.min(w, h) * 0.5, a * 0.22);
    if (w < 6) return;
    view.trace(ctx, q, 0);
    ctx.lineWidth = 5; ctx.strokeStyle = rgba(clash ? RGB.warn : g.rgb, 0.15 * (clash ? big : a)); ctx.stroke();
    ctx.lineWidth = clash ? 2 : 1.5; ctx.strokeStyle = rgba(clash ? RGB.warn : g.rgb, clash ? 0.9 * big : 0.85 * a); ctx.stroke();
  }

  /** the two ends of the thread of a subagent; null: nothing to join */
  function ends(b: Body): Body | null {
    const p = b.m.kind === 'sub' && b.left === null && b.put && b.a > 0.02 && b.as !== 'none' ? bodies.get(b.m.parent ?? '') : null;
    return p?.put && p.as !== 'none' && !(p.as === 'out' && b.as !== 'seat') ? p : null;
  }
  /** on the ring, or gliding to its place there: the ring itself shows whose it is */
  const circles = (b: Body) => b.as === 'orbit' && !b.fly;
  function threads(s: Stage, lit: boolean) {
    for (const b of list) {
      const p = ends(b);
      if (!p || looked(s, p) !== lit || (circles(b) && Math.hypot(b.x - p.x, b.y - p.y) < b.rad + 6)) continue;
      const glint = s.reduced || b.m.mode !== 'working' ? -1 : (s.t * 0.42 + b.phase) % 1;
      D.thread(s.ctx, p.x, p.y, b.x, b.y, b.as === 'kin' && !b.fly, b.m.mode === 'failed' ? RGB.bad : b.m.rgb, b.a, lit, glint);
    }
  }

  function effects(s: Stage) {
    const { ctx, view } = s;
    for (const f of fx) {
      if (f.t0 === null) continue;
      const p = clamp((s.t - f.t0) / f.dur, 0, 1), b = bodies.get(f.who);
      if (!b || b.as === 'none' || (b.as === 'out' && f.kind !== 'search')) continue;
      const rgb = b.m.rgb, pack = b.as === 'pack';
      if (f.kind === 'web') { if (!pack) D.outwards(ctx, b.x, b.y, b.r, rgb, p); continue; }
      if (f.kind === 'spark') {
        const to = bodies.get(f.to ?? '');
        if (!to || pack) continue;
        // along the thread, whichever way
        const back = b.m.kind === 'sub', q = back ? to : b, c = back ? b : to, e = ease(p);
        const { x, y } = along(q.x, q.y, c.x, c.y, c.as === 'kin', back ? 1 - e : e, pt);
        glow(ctx, rgb, x, y, 15, 1);
        ctx.beginPath(); ctx.arc(x, y, 2.8, 0, Math.PI * 2); ctx.fillStyle = rgba(RGB.text, 1 - p * p); ctx.fill();
        continue;
      }
      const at = f.path ? s.world.around(f.path)[0] : undefined, node = (at && pick(s, at).drawn) || b.host, q: Quad | null = node && !vague(node) && hiddenAt(s.covers, node, b.x, b.y) < 0.3 ? view.quad(surfaceOf(node), heightOf(node, s.frame)) : null;
      if (node && q) {
        const w = q.x1 - q.x0, h = q.y1 - q.y0, wide = w > (s.area.r - s.area.l) * 0.9, exact = node.path === f.path;
        if (f.kind === 'read' && exact && w > 14) D.scan(ctx, view, q, rgb, p);
        else if (f.kind === 'edit' && !wide) D.pulse(ctx, view, q, rgb, exact ? clamp(p * 1.5, 0, 1) : clamp(0.35 + p * 1.5, 0, 1));
        else if (f.kind === 'search' && w > 24) D.radar(ctx, view, q, (q.x2 + q.x3 + q.x0 + q.x1) / 4, (q.y0 + q.y1) / 2, Math.min(170, Math.max(w, h) * 0.5), rgb, p);
      }
      // the pill says it already, unless it is closed or the box itself is in view
      if (f.kind === 'edit' && (f.add || f.del) && b.as !== 'out' && (b.level < 2 || (node?.kind === 'file' && node.path === f.path))) D.rising(ctx, b.x, b.y - b.r - 8, f.add, f.del, rgb, p);
    }
  }

  // ── the card of the one that is pointed at or chosen ──
  const shownCard = { id: '', a: 0, key: '', said: [] as string[] };
  let cardOpen = true;
  /** where the chosen one's card lies in this frame */
  let cardBox: (Box & { id: string }) | null = null;
  const PROVIDER: Record<Mate['provider'], string> = { claude: 'Claude', codex: 'Codex', local: 'Local model' };
  /** What it does, where, what it says and what it did before, beside the agent under the pointer; the chosen one keeps
   *  it open, with more of its history, until the owner folds it. It never lies on its own family. */
  function over(s: Stage) {
    cardBox = null;
    if (!on) return;
    const able = (id: string | null) => {
      const b = id ? bodies.get(id) : undefined;
      return b && b.m.kind !== 'core' && b.left === null && shown(b) && b.a > 0.3 && b.as !== 'pack' && b.as !== 'out' && !b.fly ? b : null;
    };
    const hover = able(s.hover), b = hover ?? able(s.selected);
    if (!b) { shownCard.id = ''; shownCard.a = 0; return; }
    if (shownCard.id !== b.id) { shownCard.id = b.id; shownCard.a = s.reduced ? 1 : 0; shownCard.key = ''; }
    if (shownCard.a < 1) { shownCard.a = Math.min(1, shownCard.a + Math.min(s.dt, 0.1) * 6); s.busy(); }
    const m = b.m, now = crew.now(), v = speaks(m), pinned = !hover || b.id === s.selected;
    if (pinned && !cardOpen) {
      const w = D.foldedW(s.ctx), at = beneath(s, b, w, D.FOLDED_H);
      D.folded(s.ctx, at.x, at.y, w, m.mode, m.rgb, shownCard.a);
      cardBox = { id: b.id, ...at, w, h: D.FOLDED_H };
      return;
    }
    const w = Math.min(D.CARD_W, s.area.r - s.area.l - 12);
    if (w < 180) return;
    // what it says, broken anew only when it has said more
    const text = v ? (b.stream ? b.shownText : v.text) : '', key = `${w}\n${v?.phase}\n${text}`;
    if (key !== shownCard.key) { shownCard.key = key; shownCard.said = text.trim() ? wrapEnd(s.ctx, text, D.cardRoom(w), v!.phase === 'think' ? D.C_THINK : D.C_SAID, v!.phase === 'think' ? 2 : 3) : []; }
    const rows: D.CardRow[] = [], most = pinned ? (s.phone ? 5 : 8) : 4, feed = crew.feed.of(m.id);
    for (let i = feed.length - 1; i >= 0 && rows.length < most; i--) {
      const e = feed[i];
      // what it does now stands above already
      if ((e.open && v) || (i === feed.length - 1 && !v && m.mode === 'working' && e.ts === m.act.ts)) continue;
      rows.push({ what: e.what, text: told(e), nums: `${e.add ? ` +${e.add}` : ''}${e.del ? ` −${e.del}` : ''}`, ago: ago(now - e.ts) });
    }
    const started = num(m.thing.attrs.startedAt), boss = m.kind === 'sub' ? crew.mates.get(m.parent ?? '') : undefined;
    const file = m.file && m.mode === 'working' && crew.age(m.fileAt) < 120e3 ? m.file : null;
    const c: D.Card = {
      name: m.name, rgb: m.rgb, mode: m.mode, what: b.verb, line: b.stream ? 'writing' : b.line,
      about: boss ? `for ${boss.name}` : `${PROVIDER[m.provider]}${started ? ` · ${ago(now - started)}` : ''}`,
      path: file ? (m.cwd && file.startsWith(m.cwd + '/') ? file.slice(m.cwd.length + 1) : file) : '',
      said: shownCard.said, thinks: v?.phase === 'think', rows,
      hint: s.phone ? '' : pinned ? '' : 'Click: keep this open', folds: pinned,
    };
    const h = D.cardH(c), { x, y } = beneath(s, b, w, h);
    D.card(s.ctx, x, y, w, c, shownCard.a, s.t, s.reduced);
    if (pinned) cardBox = { id: b.id, x, y, w, h };
    // the times in it go on
    s.later(1000);
  }
  /** the place of a card: below the family of its agent, or above it where there is no room */
  function beneath(s: Stage, b: Body, w: number, h: number): Pt {
    const m = b.m;
    const root = (m.kind === 'sub' ? bodies.get(m.parent ?? '') : null) ?? b, R = Math.max(root.r, root.clear, 17);
    let top = Math.min(root.y - R, b.y - b.r - 4), low = Math.max(root.y + R, b.y + b.r + 4);
    for (const k of list) if (k.m.parent === root.id && k.m.kind === 'sub' && shown(k) && k.a > 0.05) { top = Math.min(top, k.y - k.r - 10); low = Math.max(low, k.y + k.r + 10); }
    const x = clamp(b.x - 30, s.area.l + 6, Math.max(s.area.l + 6, s.area.r - w - 6));
    // of the two places the one that hides fewer of the others
    const hides = (y: number) => list.reduce((n, o) => n + (o !== b && o.m.parent !== root.id && o !== root && shown(o) && o.a > 0.2 && o.x > x - 8 && o.x < x + w + 8 && o.y > y - 8 && o.y < y + h + 8 ? 1 : 0), 0);
    const below = low + 10 + h <= s.area.b - 6 ? low + 10 : null, above = top - 10 - h >= s.area.t + 6 ? top - 10 - h : null;
    const y = below !== null && above !== null ? (hides(above) < hides(below) ? above : below) : below ?? above ?? clamp(low + 10, s.area.t + 6, Math.max(s.area.t + 6, s.area.b - h - 6));
    return { x, y };
  }
  function setCard(open: boolean) {
    if (open === cardOpen) return;
    cardOpen = open;
    // it comes up anew in its other form
    shownCard.id = '';
  }
  function cardAt(x: number, y: number, touch: boolean): string | null {
    const c = on ? cardBox : null;
    if (!c) return null;
    // the button is lower than a finger is wide
    const pad = touch && !cardOpen ? 8 : 0;
    return x >= c.x - pad && x <= c.x + c.w + pad && y >= c.y - pad && y <= c.y + c.h + pad ? c.id : null;
  }

  function voice(v: Voice) {
    // what was said while nobody looked is not news
    if (crew.now() - v.ts > LIVE) return;
    crew.voice(v);
  }

  // ── from outside ──
  function data(things: Map<string, Thing>, relations: Relation[], w: World) {
    world = w;
    crew.data(things, relations);
    sent.clear();
    for (const r of relations) if (r.status !== 'dismissed') {
      if (things.get(r.from)?.kind === 'core') sent.add(r.to);
      if (things.get(r.to)?.kind === 'core') sent.add(r.from);
    }
  }

  function event(e: AtlasEvent) {
    if (e.type === 'file.changed') {
      const paths = e.data?.paths;
      // a checkout or a build touches many at once: nobody works there
      if ((num(e.data?.count) ?? 0) > BULK) return;
      if (Array.isArray(paths)) for (const p of paths) if (typeof p === 'string') heat.touch(norm(p), null, 'change', e.ts);
      return;
    }
    const told = crew.event(e);
    if (!told) {
      // an agent that is gone, or a subagent the map does not know yet, still left its traces
      if (e.type === 'agent.tool' && e.thing && Array.isArray(e.data?.files)) trace(e.thing, String(e.data?.verb ?? ''), e.data.files.filter((f): f is string => typeof f === 'string').map(norm), e.ts, num(e.data?.add) ?? 0, num(e.data?.del) ?? 0);
      return;
    }
    const { mate, act, files, sub } = told, who = mate.kind === 'sub' ? mate.parent ?? mate.id : mate.id;
    trace(who, act.verb, files, e.ts, act.add, act.del);
    if (first || still || crew.now() - e.ts > LIVE) return;
    if (sub) { spark(mate.id, sub); return; }
    const kind = act.verb === 'read' || act.verb === 'edit' || act.verb === 'search' || act.verb === 'web' ? act.verb : null;
    if (!kind) return;
    const path = files[files.length - 1] ?? (kind === 'search' ? mate.cwd : mate.file);
    fx.push({ kind, who: mate.id, path, t0: null, until: clock() + 2.2, dur: DUR[kind], add: act.add, del: act.del });
    if (fx.length > MOST_FX) fx.shift();
  }
  function trace(who: string, verb: string, files: string[], ts: number, add: number, del: number) {
    if ((verb !== 'edit' && verb !== 'read') || crew.now() - ts > COOL * 1.5) return;
    files.forEach((f, i) => heat.touch(f, who, verb, ts, i ? 0 : add, i ? 0 : del));
  }
  let stageT = 0, still = false;
  const clock = () => stageT;

  function anchor(id: string) {
    const b = bodies.get(id);
    if (!on || !b?.put || b.as === 'none' || b.left !== null) return null;
    // Atlas has gone from the view: where it would be, there is nothing a line could lead to
    if (b.m.kind === 'core' && b.as === 'out' && b.a < 0.05) return null;
    if (b.as === 'pack') { const p = packs.find((x) => x.of.includes(b)); if (p) return { x: p.x, y: p.y, r: p.r + 3 }; }
    // lines go around the ring as a whole: they would swing along with one that circles
    const p = circles(b) ? bodies.get(b.m.parent ?? '') : null;
    if (p?.rim) return { x: p.x, y: p.y, r: p.rim };
    return { x: b.x, y: b.y, r: b.r + 3 };
  }

  function atlasNow() {
    const b = on ? list.find((x) => x.m.kind === 'core') : null;
    return b && b.put && shown(b) ? { x: b.x, y: b.y, r: b.r, a: b.a, working: b.m.mode === 'working' } : null;
  }

  function home(id: string): Node | null {
    const m = crew.mates.get(id);
    if (!m || !world) return null;
    const file = standsAt(m) ?? (m.kind === 'sub' ? crew.mates.get(m.parent ?? '')?.file ?? null : null);
    const at = file ? world.around(file)[0] : null;
    if (at && !vague(at)) return at;
    const up = m.kind === 'sub' ? crew.mates.get(m.parent ?? '')?.parent : m.parent;
    const n = up ? world.nodeOf(up) : null;
    if (n && !vague(n)) return n;
    return (m.cwd ? world.around(m.cwd)[0] : null) ?? at ?? n;
  }

  function helpers(id: string): { id: string; at: Node | null }[] {
    const out: { id: string; at: Node | null }[] = [];
    for (const m of crew.mates.values()) {
      if (m.kind !== 'sub' || m.parent !== id || (m.mode !== 'working' && m.mode !== 'waiting')) continue;
      const file = standsAt(m), at = file ? world?.around(file)[0] : null;
      out.push({ id: m.id, at: at && !vague(at) ? at : null });
    }
    return out;
  }

  function hit(x: number, y: number, touch: boolean): Hit | null {
    if (!on) return null;
    const pad = touch ? 12 : 4;
    for (const c of chips) if (Math.abs(x - c.x) <= c.w / 2 + pad / 2 && Math.abs(y - c.y) <= c.h / 2 + pad / 2) {
      return c.b ? { id: c.b.id, tip: tip(c.b) } : { id: c.more[0].id, tip: c.more.map((b) => b.m.name).join(', ') };
    }
    let best: Body | null = null, near = Infinity;
    for (const b of list) {
      if (!shown(b) || b.a < 0.2 || b.left !== null || b.as === 'pack') continue;
      const d = Math.hypot(x - b.x, y - b.y) - b.r;
      if (d < Math.max(pad, touch ? 22 - b.r : 0) && d < near) { near = d; best = b; }
    }
    // with a mouse its card says more than a line at the pointer could
    if (best) return { id: best.id, tip: touch || best.m.kind === 'core' ? tip(best) : undefined };
    for (const p of list) if (p.as === 'seat') for (const q of p.plus) if (Math.hypot(x - p.x - q.x, y - p.y - q.y) < 9 + pad) return { id: p.id, tip: q.of.map((b) => `${b.m.name}: ${b.line}`).join('\n') };
    for (const p of packs) if (Math.hypot(x - p.x, y - p.y) < p.r + pad) return { id: p.node.id ?? p.of[0].id, tip: p.of.map((b) => `${b.m.name}: ${b.line}`).join('\n') };
    for (const b of list) if (b.pill && b.wide > b.r + 10 && shown(b) && b.left === null) {
      const l = b.side > 0 ? b.x : b.x - b.wide;
      if (x >= l && x <= l + b.wide && Math.abs(y - b.y) <= b.pill.h / 2 + pad / 2) return { id: b.id, tip: touch ? tip(b) : undefined };
    }
    for (const b of list) {
      const p = ends(b);
      if (!p || !shown(b) || circles(b) || Math.hypot(b.x - p.x, b.y - p.y) < 60) continue;
      for (let k = 0.04; k < 1; k += 0.04) { along(p.x, p.y, b.x, b.y, b.as === 'kin', k, pt); if (Math.hypot(pt.x - x, pt.y - y) < (touch ? 13 : 7)) return { id: b.id, tip: tip(b) }; }
    }
    return null;
  }
  function tip(b: Body): string {
    const at = b.m.file ? `\n${base(b.m.file)}` : '';
    return `${b.m.name}: ${b.line}${at}`;
  }

  return { data, event, voice, setCard, cardAt, step(s) { stageT = s.t; still = s.reduced; step(s); }, draw, over, hit, anchor, atlas: atlasNow, home, helpers };
}
