// What every agent is doing, for the map: one line and one event per tool call, the last file, the number of edits, and
// its subagents as things of their own. The runtime and the observers of sessions started elsewhere both report here,
// so that both look the same.
import type { Item, Json, Thing } from '@atlas/protocol';
import type { Store } from '../../kernel/store.ts';
import { actOf } from './act.ts';
import type { Act, Call } from './act.ts';

/** things on the map change at most this often per agent; its state shows at once */
export const SHOW_MS = 500;
/** how long a subagent stays on the map after its end; tests shorten it */
export const linger = { subMs: 60_000 };
const MAX_SEEN = 5000;

/** Does something for a key now, and then at most every `ms`; what is wished for in between is done once, at the end. */
export class Calm {
  private last = new Map<string, number>();
  private timers = new Map<string, NodeJS.Timeout>();
  private ms: number;
  private fn: (key: string) => void;

  constructor(ms: number, fn: (key: string) => void) {
    this.ms = ms;
    this.fn = fn;
  }

  ask(key: string, now = false) {
    if (!now && this.timers.has(key)) return;
    const wait = now ? 0 : this.ms - (Date.now() - (this.last.get(key) ?? -Infinity));
    clearTimeout(this.timers.get(key));
    this.timers.delete(key);
    if (wait <= 0) return this.go(key);
    // a clock set back must not hold it up
    this.timers.set(key, setTimeout(() => { this.timers.delete(key); this.go(key); }, Math.min(wait, this.ms)).unref());
  }

  private go(key: string) {
    this.last.set(key, Date.now());
    this.fn(key);
  }

  drop(key: string) {
    clearTimeout(this.timers.get(key));
    this.timers.delete(key);
    this.last.delete(key);
  }

  stop() {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }
}

type SubState = 'running' | 'done' | 'failed';
interface Sub {
  session: string;
  /** the step that started it */
  item: string;
  name: string;
  cwd?: string;
  state: SubState;
  doing: string | undefined;
  file?: string;
  startedAt: number;
  /** the call that started it has returned, and it works on */
  background?: boolean;
  gone?: NodeJS.Timeout;
  /** off the map; it comes back with its name when it goes on */
  hidden?: boolean;
}
interface Run { seen: Set<string>; edits: Set<string>; file?: string; subs: Map<string, Sub> }

/** Claude Code answers the call at once when the subagent works in the background */
const LAUNCHED = /^(Async|Remote) agent launched/i;
export const SPAWN = /^(Agent|Task)$/;
const THING: Record<SubState, Thing['state']> = { running: 'running', done: 'ok', failed: 'bad' };

export const launched = (output: string | undefined) => LAUNCHED.test(output ?? '');
export const atWork = (n: number) => `${n} subagent${n === 1 ? '' : 's'} at work`;
export const subagentId = (session: string, item: string) => `subagent:${session}/${item}`;
const short = (s: unknown) => { const l = typeof s === 'string' ? s.split('\n').map((x) => x.trim()).find(Boolean) ?? '' : ''; return l.length > 60 ? `${l.slice(0, 59)}…` : l; };

export class Activity {
  /** something the agent's own thing shows has changed; set by the runtime, which owns that thing */
  changed: (session: string) => void = () => {};
  private store: Store;
  private runs = new Map<string, Run>();
  private calm: Calm;
  private n = 0;

  constructor(store: Store) {
    this.store = store;
    this.calm = new Calm(SHOW_MS, (id) => {
      const [session, item] = JSON.parse(id) as [string, string];
      const sub = this.runs.get(session)?.subs.get(item);
      if (sub) this.publish(sub);
    });
  }

  private run(session: string): Run {
    let r = this.runs.get(session);
    if (!r) {
      this.runs.set(session, r = { seen: new Set(), edits: new Set(), subs: new Map() });
      // nobody told how these ended: AtlasOS was not there
      for (const i of this.store.items(session)) if (i.subagent?.state === 'running') this.store.saveItem({ ...i, subagent: { state: 'stopped' } });
    }
    return r;
  }

  has(session: string) { return this.runs.has(session); }

  /**
   * A tool call, told once: a second report of the same id is ignored. `parentItem`: a subagent did it.
   * `past`: it happened before AtlasOS looked; it counts, but is not news.
   */
  call(session: string, c: Call & { id?: string; parentItem?: string; past?: boolean }): Act | undefined {
    const run = this.run(session);
    if (c.id) {
      if (run.seen.has(c.id)) return undefined;
      run.seen.add(c.id);
      if (run.seen.size > MAX_SEEN) run.seen.delete(run.seen.values().next().value!);
    }
    const act = actOf(c);
    if (act.verb === 'edit') run.edits.add(c.id ?? `#${++this.n}`);
    const file = act.verb === 'edit' || act.verb === 'read' ? act.files.at(-1) : undefined;
    if (c.past) {
      const by = c.parentItem ? run.subs.get(c.parentItem) : run;
      if (by && file) by.file = file;
      if (by && 'doing' in by) { by.doing = act.text; this.show(by); }
      return act;
    }
    let sub: Sub | undefined;
    if (c.parentItem) {
      sub = this.start(session, c.parentItem, { cwd: c.cwd });
      sub.doing = act.text;
      if (file) sub.file = file;
      this.show(sub);
    } else if (file) run.file = file;
    const input = (c.input && typeof c.input === 'object' ? c.input : {}) as Record<string, unknown>;
    if (c.id && SPAWN.test(c.name)) sub = this.start(session, c.id, { name: short(input.description) || short(input.subagent_type), cwd: c.cwd });
    this.store.emit('agent.tool', {
      thing: `agent:${session}`, to: this.store.sessions.get(session)?.project, text: act.text,
      data: {
        session, tool: c.name, files: act.files, verb: act.verb,
        ...(act.add !== undefined ? { add: act.add } : {}), ...(act.del !== undefined ? { del: act.del } : {}),
        ...(sub ? { sub: subagentId(session, sub.item) } : {}),
      },
    });
    this.changed(session);
    return act;
  }

  /** How a call ended. An edit that was refused or failed is none; a subagent's call ends the subagent, unless it works on in the background. */
  result(session: string, item: string, status: NonNullable<Item['tool']>['status'], output?: string) {
    const run = this.runs.get(session);
    if (!run || status === 'running') return;
    if (status !== 'ok' && run.edits.delete(item)) this.changed(session);
    const sub = run.subs.get(item);
    if (!sub) return;
    if (status === 'ok' && (sub.background || launched(output))) { sub.background = true; return; }
    this.end(session, item, status === 'ok');
  }

  /** A subagent works (again). */
  start(session: string, item: string, about: { name?: string; cwd?: string; background?: boolean } = {}): Sub {
    const run = this.run(session);
    let sub = run.subs.get(item);
    const fresh = !sub || sub.state !== 'running';
    if (!sub) run.subs.set(item, sub = { session, item, name: 'Subagent', state: 'running', doing: undefined, startedAt: Date.now() });
    if (about.name) sub.name = about.name;
    if (about.cwd) sub.cwd = about.cwd;
    if (about.background) sub.background = true;
    if (!fresh) return sub;
    clearTimeout(sub.gone);
    sub.hidden = false;
    sub.state = 'running';
    this.note(sub);
    this.show(sub, true);
    this.changed(session);
    return sub;
  }

  /** `cut`: it did not come to its end by itself; on the map that is an end like any other. */
  end(session: string, item: string, ok: boolean, cut = false) {
    const sub = this.runs.get(session)?.subs.get(item);
    if (sub?.state !== 'running') return;
    sub.state = ok ? 'done' : 'failed';
    this.note(sub, cut);
    sub.gone = setTimeout(() => this.forget(sub), linger.subMs).unref();
    this.show(sub, true);
    this.changed(session);
  }

  /** Writes how far a subagent is to the step that started it, if that step is recorded: the conversation shows it. */
  private note(sub: Sub, cut = false) {
    const item = this.store.item(sub.item);
    if (item?.tool) this.store.saveItem({ ...item, subagent: sub.state === 'running' ? { state: 'running' } : { state: cut ? 'stopped' : sub.state, endedAt: Date.now() } });
  }

  /** The steps of a session were recorded only now: say on them which subagents are at work. */
  recorded(session: string) {
    for (const s of this.runs.get(session)?.subs.values() ?? []) if (s.state === 'running') this.note(s);
  }

  /** subagents at work */
  working(session: string): number {
    let n = 0;
    for (const s of this.runs.get(session)?.subs.values() ?? []) if (s.state === 'running') n++;
    return n;
  }

  attrs(session: string): Record<string, Json> {
    const run = this.runs.get(session);
    return { edits: run?.edits.size ?? 0, ...(run?.file ? { file: run.file } : {}) };
  }

  /** The agent has come to the map: so do subagents that were there before it. */
  arrived(session: string) {
    for (const s of this.runs.get(session)?.subs.values() ?? []) this.show(s, true);
  }

  /** The session has ended, and whatever worked for it. */
  close(session: string, ok = true) {
    for (const s of this.runs.get(session)?.subs.values() ?? []) this.end(session, s.item, ok, true);
  }

  /** The agent has left the map. */
  drop(session: string) {
    const run = this.runs.get(session);
    if (!run) return;
    for (const s of run.subs.values()) this.forget(s);
    this.runs.delete(session);
  }

  stop() {
    this.calm.stop();
    for (const r of this.runs.values()) for (const s of r.subs.values()) clearTimeout(s.gone);
  }

  private key(sub: Sub) { return JSON.stringify([sub.session, sub.item]); }
  private show(sub: Sub, now = false) { this.calm.ask(this.key(sub), now); }

  private forget(sub: Sub) {
    clearTimeout(sub.gone);
    this.calm.drop(this.key(sub));
    sub.hidden = true;
    this.store.remove(subagentId(sub.session, sub.item));
  }

  private publish(sub: Sub) {
    const parent = `agent:${sub.session}`;
    if (sub.hidden || !this.store.things.has(parent)) return;
    this.store.upsert({
      id: subagentId(sub.session, sub.item), kind: 'subagent', name: sub.name, parent, source: 'agents', state: THING[sub.state],
      summary: sub.state === 'running' ? sub.doing ?? 'starting' : sub.state,
      attrs: { session: sub.session, state: sub.state, startedAt: sub.startedAt, ...(sub.cwd ? { cwd: sub.cwd } : {}), ...(sub.file ? { file: sub.file } : {}) },
    });
  }
}

const all = new WeakMap<Store, Activity>();
/** the one of a server: adapters and observers live in modules of their own */
export function activityOf(store: Store): Activity {
  let a = all.get(store);
  if (!a) all.set(store, a = new Activity(store));
  return a;
}
