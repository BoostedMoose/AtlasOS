// Who is on the map: agents, subagents and Atlas, read from things and events. No canvas, no positions.
import type { AtlasEvent, Relation, Thing, Verb, Voice } from '@atlas/protocol';
import { verbOf } from '@atlas/protocol';
import { Feed, lastLine, type Doing } from './agents-feed.ts';
import { norm } from './paths.ts';
import { agentIds, num, palette, RGB, str } from './theme.ts';

export type Mode = 'working' | 'waiting' | 'failed' | 'idle' | 'done';

/** what an agent did last */
export interface Act { verb: Verb; text: string; add: number; del: number; /** ms; 0: only known from its summary */ ts: number }

/** what an agent thinks or writes just now */
export interface Says { phase: 'think' | 'write'; /** the end of the text */ text: string; /** how long the whole text is */ n: number; /** ms of the server's clock */ ts: number; /** when it was heard, ms of the clock here */ at: number }
/** without a new word for this long it is no longer thinking or writing, as far as anybody can tell */
export const QUIET = 8000;

export interface Mate {
  id: string;
  kind: 'agent' | 'sub' | 'core';
  name: string;
  provider: 'claude' | 'codex' | 'local';
  rgb: string;
  mode: Mode;
  /** when the mode began, ms */
  since: number;
  /** thing it belongs to: the project of an agent, the agent of a subagent, the machine of Atlas */
  parent: string | null;
  cwd: string | null;
  /** the file or folder it is at, normalised */
  file: string | null;
  /** when it touched it, ms of the server's clock */
  fileAt: number;
  act: Act;
  /** null: it neither thinks nor writes; see speaks() */
  voice: Says | null;
  /** who sent it: Atlas or another agent, or the one it goes on from */
  from: string | null;
  thing: Thing;
  /** oldest first */
  order: number;
  /** what the thing said last, to notice when it says something new */
  said: string;
  at: string | null;
}

export function modeOf(t: Thing): Mode {
  const own = str(t.attrs.state) ?? '', now = t.state ?? own;
  if (now === 'waiting') return 'waiting';
  if (now === 'running' || now === 'starting' || now === 'stopping') return 'working';
  if (now === 'bad' || now === 'failed' || own === 'failed') return 'failed';
  if (now === 'finished' || now === 'done' || now === 'ok' || own === 'finished' || /^(done|finished)\b/i.test(t.summary ?? '')) return 'done';
  return 'idle';
}

export function providerOf(t: Thing): Mate['provider'] {
  const p = str(t.attrs.provider) ?? '';
  return /claude/i.test(p) ? 'claude' : /codex|openai/i.test(p) ? 'codex' : 'local';
}

/** what a waiting agent waits for, without the server's introduction */
export const wantOf = (summary: string) => summary.replace(/^(wants|waits for|waiting (on|for)( you)?)\b\s*:?\s*/i, '').replace(/^(approval\b\s*:?|waiting$)\s*/i, '').trim();

/** a tool's bare name says little */
const PLAIN: Record<Verb, string> = { read: 'reading', edit: 'editing', run: 'running a command', search: 'searching', web: 'on the web', delegate: 'handing work on', other: '' };

/** what it thinks or writes, while it does; a tool call or a silence ends it */
export const speaks = (m: Mate, now = Date.now()): Says | null => (m.voice && m.mode === 'working' && m.voice.ts >= m.act.ts && now - m.voice.at < QUIET ? m.voice : null);

/** what it is doing, for its sign; null: nothing that has one */
export function doingOf(m: Mate, now = Date.now()): Doing | null {
  if (m.mode !== 'working') return null;
  return speaks(m, now)?.phase ?? (m.act.verb !== 'other' ? m.act.verb : null);
}

/** what it does right now, one short line */
export function lineOf(m: Mate, now = Date.now()): string {
  if (m.mode === 'waiting') { const w = wantOf(m.thing.summary ?? ''); return w ? `needs you · ${w}` : 'needs you'; }
  if (m.mode === 'failed') { const s = m.thing.summary ?? ''; return s && !/^failed$/i.test(s) ? `failed · ${s}` : 'failed'; }
  if (m.mode === 'done') return 'done';
  if (m.mode === 'idle') return 'idle';
  const v = speaks(m, now);
  if (v) return v.phase === 'think' ? 'thinking' : v.text.replace(/\s+/g, ' ').trim() || 'writing';
  const { add, del, verb } = m.act, text = /^\w*$/.test(m.act.text) ? PLAIN[verb] || m.act.text : m.act.text;
  return `${text || (m.kind === 'core' ? 'answering' : 'working')}${add ? ` +${add}` : ''}${del ? ` −${del}` : ''}`;
}

/** what a summary is about, from its first word */
const verbIn = (s: string): Verb => (/^\d+ subagents?\b/i.test(s) ? 'delegate' : verbOf(/^[\w-]+/.exec(s)?.[0]));
const RANK: Record<string, number> = { waiting: 0, failed: 1, working: 2, done: 3, idle: 4 };
/** who may speak first when room is short */
export const rank = (m: Mate) => RANK[m.mode] + (m.kind === 'agent' ? 0 : 0.5);

export interface Told { mate: Mate; act: Act; /** normalised */ files: string[]; /** the subagent a spark goes to */ sub?: string }

export class Crew {
  mates = new Map<string, Mate>();
  /** what each one did lately */
  feed = new Feed();
  /** counts up when somebody came, went or changed */
  rev = 0;
  private family = new Map<string, string>();
  private ahead = 0;
  /** the server's news are at least this old when they are heard, by the clock here: how far that one goes ahead */
  private late = Infinity;

  /** the server's time, as far as it can be told: a phone's clock may be behind it */
  now() { return Date.now() + this.ahead; }
  heard(ts: number) { const d = ts - Date.now(); if (d > this.ahead && d < 86400e3) this.ahead = d; if (d < 86400e3) this.late = Math.min(this.late, -d); }
  /** ms since the server wrote this time, whichever clock goes ahead */
  age(ts: number) { return Math.max(0, Date.now() - ts - (this.late < Infinity ? this.late : 0)); }

  /** agents that go on from one another are one hand: they do not get into each other's way */
  hand(id: string): string {
    for (let i = 0; i < 20; i++) { const f = this.family.get(id); if (!f || f === id) return id; id = f; }
    return id;
  }

  data(things: Map<string, Thing>, relations: Relation[]) {
    const ids = agentIds(things.values());
    palette.assign(ids);
    const order = new Map(ids.map((id, i) => [id, i]));
    const from = new Map<string, string>();
    this.family.clear();
    for (const r of relations) {
      if (r.kind === 'continues') { this.family.set(r.from, r.to); from.set(r.from, r.to); }
      else if (r.kind === 'dispatched' && !from.has(r.to)) from.set(r.to, r.from);
    }
    const seen = new Set<string>();
    for (const t of things.values()) {
      const kind = t.kind === 'agent' ? 'agent' : t.kind === 'subagent' ? 'sub' : t.kind === 'core' ? 'core' : null;
      if (!kind || (kind === 'sub' && !things.has(t.parent ?? ''))) continue;
      seen.add(t.id);
      this.heard(t.updatedAt);
      const said = t.summary ?? '', at = str(t.attrs.file) ?? null, mode = modeOf(t);
      let m = this.mates.get(t.id);
      if (!m) {
        m = {
          id: t.id, kind, name: t.name, provider: providerOf(t), rgb: RGB.text, mode, since: t.updatedAt, parent: null, cwd: null, file: null, fileAt: 0,
          act: { verb: kind === 'core' ? 'other' : verbIn(said), text: said, add: 0, del: 0, ts: 0 }, voice: null, from: null, thing: t, order: 0, said, at: null,
        };
        this.mates.set(t.id, m);
      }
      if (m.mode !== mode) { m.mode = mode; m.since = this.now(); }
      // an event is there before the thing says the same, so only something new in the thing counts
      if (said !== m.said) { m.said = said; if (said !== m.act.text) m.act = { verb: verbIn(said), text: said, add: 0, del: 0, ts: 0 }; }
      if (at !== m.at) { m.at = at; const f = at ? norm(at) : m.file; if (f !== m.file) { m.file = f; m.fileAt = t.updatedAt; } }
      m.name = t.name;
      m.thing = t;
      m.parent = t.parent ?? null;
      m.cwd = str(t.attrs.cwd) ? norm(t.attrs.cwd as string) : null;
      m.from = from.get(t.id) ?? null;
      m.order = order.get(kind === 'sub' ? t.parent! : t.id) ?? 0;
      m.provider = providerOf(kind === 'sub' ? things.get(t.parent!)! : t);
      m.rgb = kind === 'core' ? RGB.text : palette.rgb(kind === 'sub' ? t.parent! : t.id);
    }
    for (const id of [...this.mates.keys()]) if (!seen.has(id)) this.mates.delete(id);
    this.feed.keep(seen);
    this.rev++;
  }

  /** what an event says about somebody on the map; null: nothing */
  event(e: AtlasEvent): Told | null {
    this.heard(e.ts);
    if (!e.thing) return null;
    if (e.type === 'agent.finished') {
      const m = this.mates.get(e.thing);
      const failed = str(e.data?.state) === 'failed';
      if (m) this.feed.add(m.id, { ts: e.ts, what: failed ? 'fail' : 'done', text: '', add: 0, del: 0 });
      if (m && m.mode === 'working') { m.mode = failed ? 'failed' : 'done'; m.since = e.ts; this.rev++; }
      return null;
    }
    if (e.type !== 'agent.tool') return null;
    const d = e.data ?? {}, tool = str(d.tool), sub = str(d.sub);
    const verb = (str(d.verb) as Verb | undefined) ?? verbOf(tool);
    // a tool call in a subagent is the subagent's; one that starts a subagent is still the agent's own
    const m = this.mates.get(sub && verb !== 'delegate' ? sub : e.thing);
    if (!m) return null;
    const files = Array.isArray(d.files) ? d.files.filter((f): f is string => typeof f === 'string' && f !== '').map(norm) : [];
    const act: Act = { verb, text: e.text ?? tool ?? '', add: num(d.add) ?? 0, del: num(d.del) ?? 0, ts: e.ts };
    this.feed.add(m.id, { ts: e.ts, what: verb, text: act.text, add: act.add, del: act.del });
    if (e.ts >= m.act.ts) {
      m.act = act;
      if (m.voice && m.voice.ts <= e.ts) m.voice = null;
      if (files.length) { m.file = files[files.length - 1]; m.fileAt = e.ts; }
      this.rev++;
    }
    return { mate: m, act, files, sub: verb === 'delegate' ? sub : undefined };
  }

  /** Somebody thinks or writes. true: it began to, or went from the one to the other. */
  voice(v: Voice): boolean {
    this.heard(v.ts);
    const m = this.mates.get(v.thing);
    if (!m || m.kind === 'core' || v.ts < m.act.ts) return false;
    const was = speaks(m)?.phase;
    m.voice = { phase: v.phase, text: v.text, n: v.n, ts: v.ts, at: Date.now() };
    this.feed.say(m.id, v.phase, lastLine(v.text), v.ts);
    if (was === v.phase) return false;
    this.rev++;
    return true;
  }

  /** It has said nothing for a while: it does what it did before, as far as the map knows. */
  hush(m: Mate) {
    if (!m.voice) return;
    m.voice = null;
    this.rev++;
  }
}
