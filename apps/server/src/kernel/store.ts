// The one model: things, relations, events, sessions, attention, limits, stats.
// Modules write into it; the browser, the panels and Atlas read it. Every change is broadcast.
import { randomUUID } from 'node:crypto';
import type {
  AtlasEvent, AttentionItem, Chat, ChatEntry, Item, Json, LimitGauge, MachineStats, ModelJob, Relation, ServerMessage, Session, Thing, UiCommand, CoreMessage, CoreState, Voice,
} from '@atlas/protocol';
import { DETAIL_EVENTS, effectOf, levelOf } from '@atlas/protocol';
import type { Db } from './db.ts';

type Broadcast = (msg: ServerMessage) => void;
type EventListener = (event: AtlasEvent) => void;

export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'x';
export const newId = (prefix: string) => `${prefix}-${randomUUID().slice(0, 8)}`;

export class Store {
  things = new Map<string, Thing>();
  relations = new Map<string, Relation>();
  sessions = new Map<string, Session>();
  attention = new Map<string, AttentionItem>();
  limits: LimitGauge[] = [];
  stats = new Map<string, MachineStats>();
  /** whether Atlas is answering; in the snapshot, so a browser that connects mid-answer knows */
  coreState: CoreState = { busy: false, queued: 0 };
  private db: Db;
  private out: Broadcast = () => {};
  private listeners: { prefix: string; fn: EventListener }[] = [];
  private waiting = new Map<string, (resolution: string) => void>();
  private itemListeners: ((item: Item) => void)[] = [];
  private watchListeners: ((session: string) => void)[] = [];
  private goneListeners: ((session: string) => void)[] = [];

  constructor(db: Db) {
    this.db = db;
    db.migrate('kernel', [
      `CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, type TEXT NOT NULL, thing TEXT, "to" TEXT, text TEXT, data TEXT);
       CREATE INDEX events_thing ON events (thing, id);
       CREATE TABLE sessions (id TEXT PRIMARY KEY, updated INTEGER NOT NULL, json TEXT NOT NULL);
       CREATE TABLE items (id TEXT PRIMARY KEY, session TEXT NOT NULL, ts INTEGER NOT NULL, json TEXT NOT NULL);
       CREATE INDEX items_session ON items (session, ts);
       CREATE TABLE attention (id TEXT PRIMARY KEY, state TEXT NOT NULL, created INTEGER NOT NULL, json TEXT NOT NULL);`,
      // so that an observer does not bring back what the owner deleted; key: session id or the provider's own id
      'CREATE TABLE sessions_removed (key TEXT PRIMARY KEY, at INTEGER NOT NULL)',
    ]);
    for (const r of db.all<{ json: string }>('SELECT json FROM sessions ORDER BY updated DESC LIMIT 500')) {
      const s = JSON.parse(r.json) as Session;
      // a session that was live when the server stopped is not live now
      if (s.state === 'running' || s.state === 'starting' || s.state === 'waiting') s.state = s.controllable ? 'stopped' : 'idle';
      this.sessions.set(s.id, s);
    }
    for (const r of db.all<{ json: string }>("SELECT json FROM attention WHERE state = 'open'")) {
      const a = JSON.parse(r.json) as AttentionItem;
      this.attention.set(a.id, a);
      this.armSnooze(a, 15_000);
    }
  }

  setBroadcast(fn: Broadcast) {
    this.out = fn;
  }

  // ── things & relations ──

  /** Insert or update. `source` should be the module id. Only real changes are broadcast. */
  upsert(thing: Omit<Thing, 'updatedAt'> & { updatedAt?: number }) {
    const old = this.things.get(thing.id);
    const next: Thing = { ...thing, updatedAt: thing.updatedAt ?? Date.now() };
    if (old && JSON.stringify({ ...old, updatedAt: 0 }) === JSON.stringify({ ...next, updatedAt: 0 })) return old;
    this.things.set(next.id, next);
    this.out({ t: 'things', upsert: [next] });
    return next;
  }

  /** Change some fields of an existing thing. */
  patch(id: string, fields: Partial<Thing>) {
    const old = this.things.get(id);
    if (!old) return;
    return this.upsert({ ...old, ...fields, attrs: { ...old.attrs, ...(fields.attrs ?? {}) }, updatedAt: Date.now() });
  }

  remove(id: string) {
    if (!this.things.delete(id)) return;
    const gone = [...this.relations.values()].filter((r) => r.from === id || r.to === id).map((r) => r.id);
    for (const r of gone) this.relations.delete(r);
    this.out({ t: 'things', remove: [id] });
    if (gone.length) this.out({ t: 'relations', remove: gone });
  }

  /** Replace everything one module delivers for one kind (after a rescan): upserts the given, removes the rest. */
  sync(source: string, kind: string, things: (Omit<Thing, 'updatedAt' | 'source' | 'kind'>)[]) {
    const keep = new Set(things.map((t) => t.id));
    for (const t of [...this.things.values()]) if (t.source === source && t.kind === kind && !keep.has(t.id)) this.remove(t.id);
    for (const t of things) this.upsert({ ...t, kind, source });
  }

  relate(rel: Omit<Relation, 'id'> & { id?: string }) {
    const id = rel.id ?? `${rel.kind}:${rel.from}>${rel.to}:${rel.origin}`;
    const next: Relation = { status: rel.origin === 'suggested' ? 'pending' : 'active', ...rel, id };
    const old = this.relations.get(id);
    if (old && JSON.stringify(old) === JSON.stringify(next)) return old;
    this.relations.set(id, next);
    this.out({ t: 'relations', upsert: [next] });
    return next;
  }

  unrelate(id: string) {
    if (this.relations.delete(id)) this.out({ t: 'relations', remove: [id] });
  }

  /** Replace all relations of one module and origin. */
  syncRelations(source: string, origin: Relation['origin'], rels: (Omit<Relation, 'id' | 'source' | 'origin'>)[]) {
    const ids = new Set<string>();
    for (const r of rels) ids.add(this.relate({ ...r, source, origin }).id);
    for (const r of [...this.relations.values()]) if (r.source === source && r.origin === origin && !ids.has(r.id)) this.unrelate(r.id);
  }

  children(id: string) {
    return [...this.things.values()].filter((t) => t.parent === id);
  }
  byKind(kind: string) {
    return [...this.things.values()].filter((t) => t.kind === kind);
  }

  // ── events ──

  emit(type: string, e: Omit<AtlasEvent, 'id' | 'ts' | 'type'> = {}): AtlasEvent {
    const ts = Date.now();
    const res = this.db.run('INSERT INTO events (ts, type, thing, "to", text, data) VALUES (?, ?, ?, ?, ?, ?)',
      ts, type, e.thing ?? null, e.to ?? null, e.text ?? null, e.data ? JSON.stringify(e.data) : null);
    const event: AtlasEvent = { id: Number(res.lastInsertRowid), ts, type, ...e };
    this.out({ t: 'event', event });
    for (const l of this.listeners) if (type.startsWith(l.prefix)) { try { l.fn(event); } catch (err) { console.error('[store] event listener failed', err); } }
    return event;
  }

  /** Listen to events whose type starts with the prefix ('' for all). */
  on(prefix: string, fn: EventListener) {
    this.listeners.push({ prefix, fn });
  }

  /** The last events, oldest first. `quiet` leaves out the ones that say little by themselves (DETAIL_EVENTS). */
  recentEvents(limit = 200, thing?: string, quiet = false): AtlasEvent[] {
    const where = [thing ? '(thing = ? OR "to" = ?)' : '', quiet ? `type NOT IN (${DETAIL_EVENTS.map(() => '?').join(', ')})` : ''].filter(Boolean).join(' AND ');
    const rows = this.db.all(`SELECT * FROM events ${where ? `WHERE ${where} ` : ''}ORDER BY id DESC LIMIT ?`, ...(thing ? [thing, thing] : []), ...(quiet ? DETAIL_EVENTS : []), limit);
    return rows.reverse().map((r) => ({
      id: r.id as number, ts: r.ts as number, type: r.type as string,
      thing: (r.thing as string) ?? undefined, to: (r.to as string) ?? undefined, text: (r.text as string) ?? undefined,
      data: r.data ? JSON.parse(r.data as string) : undefined,
    }));
  }

  /** Forget the single tool calls and file changes of long ago; everything else stays. */
  pruneEvents(olderThanMs = 14 * 86_400_000) {
    this.db.run(`DELETE FROM events WHERE type IN (${DETAIL_EVENTS.map(() => '?').join(', ')}) AND ts < ?`, ...DETAIL_EVENTS, Date.now() - olderThanMs);
  }

  // ── sessions & items ──

  /** `at`: when it last did something, for sessions seen only from outside */
  saveSession(session: Session, at = Date.now()) {
    session.updatedAt = at;
    this.sessions.set(session.id, session);
    this.db.run('INSERT INTO sessions (id, updated, json) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET updated = excluded.updated, json = excluded.json',
      session.id, session.updatedAt, JSON.stringify(session));
    this.out({ t: 'session', session });
  }

  /** The steps of a session are gone, or the whole session: whoever keeps something for it lets go of it. */
  onSessionGone(fn: (session: string) => void) {
    this.goneListeners.push(fn);
  }

  private gone(session: string) {
    for (const l of this.goneListeners) { try { l(session); } catch (err) { console.error('[store] session listener failed', err); } }
  }

  /** Remove a session with its steps. One that goes on elsewhere afterwards appears again (see `removedSince`). */
  removeSession(id: string): boolean {
    const row = this.db.get<{ json: string }>('SELECT json FROM sessions WHERE id = ?', id);
    if (!row) return false;
    const { nativeId } = JSON.parse(row.json) as Session;
    this.db.tx(() => {
      this.db.run('DELETE FROM items WHERE session = ?', id);
      this.db.run('DELETE FROM sessions WHERE id = ?', id);
      for (const key of [id, nativeId]) if (key) this.db.run('INSERT OR REPLACE INTO sessions_removed (key, at) VALUES (?, ?)', key, Date.now());
    });
    this.sessions.delete(id);
    for (const a of [...this.attention.values()]) if (a.session === id) this.withdrawAttention(a.id);
    this.gone(id);
    this.out({ t: 'session.removed', id });
    return true;
  }

  /** The owner deleted this session, and it has done nothing since (what it wrote while it ended does not count). */
  removedSince(keys: (string | undefined)[], updatedAt: number): boolean {
    return keys.some((k) => k && (this.db.get<{ at: number }>('SELECT at FROM sessions_removed WHERE key = ?', k)?.at ?? -Infinity) + 10_000 >= updatedAt);
  }

  /** Sessions that have done nothing since `before` lose their steps; the entry in the list stays. */
  forgetSteps(before: number, controllable: boolean): number {
    const rows = this.db.all<{ json: string }>(
      `SELECT json FROM sessions WHERE updated < ? AND json_extract(json, '$.controllable') = ?
       AND (json_extract(json, '$.forgotten') IS NULL OR id IN (SELECT DISTINCT session FROM items))`, before, controllable ? 1 : 0);
    let n = 0;
    for (const r of rows) {
      const old = JSON.parse(r.json) as Session;
      const s = this.sessions.get(old.id) ?? old;
      if (s.updatedAt >= before || s.state === 'running' || s.state === 'starting' || s.state === 'waiting') continue;
      this.db.run('DELETE FROM items WHERE session = ?', s.id);
      s.forgotten = Date.now();
      this.db.run('UPDATE sessions SET json = ? WHERE id = ?', JSON.stringify(s), s.id);
      this.gone(s.id);
      if (this.sessions.has(s.id)) this.out({ t: 'session', session: s });
      n++;
    }
    return n;
  }

  /** Forget settled attention items and the marks of deleted sessions from before a time. */
  pruneSettled(before: number): number {
    this.db.run('DELETE FROM sessions_removed WHERE at < ?', before);
    return Number(this.db.run("DELETE FROM attention WHERE state <> 'open' AND created < ?", before).changes);
  }

  /** Insert or update one step of a run (a tool item is saved again when its result arrives). How far its subagent is comes
   *  from elsewhere (agents/activity.ts): saved without it, the step keeps what is known. */
  saveItem(item: Item) {
    const subagent = item.tool && !item.subagent ? this.item(item.id)?.subagent : undefined;
    if (subagent) item = { ...item, subagent };
    this.db.run('INSERT INTO items (id, session, ts, json) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET json = excluded.json',
      item.id, item.session, item.ts, JSON.stringify(item));
    this.out({ t: 'item', item });
    for (const l of this.itemListeners) { try { l(item); } catch (err) { console.error('[store] item listener failed', err); } }
  }

  item(id: string): Item | undefined {
    const row = this.db.get<{ json: string }>('SELECT json FROM items WHERE id = ?', id);
    return row && (JSON.parse(row.json) as Item);
  }

  onItem(fn: (item: Item) => void) {
    this.itemListeners.push(fn);
  }

  /** A browser started watching a session's items (observers load the items of foreign sessions on demand). */
  watched(session: string) {
    for (const l of this.watchListeners) { try { l(session); } catch (err) { console.error('[store] watch listener failed', err); } }
  }

  onWatch(fn: (session: string) => void) {
    this.watchListeners.push(fn);
  }

  items(session: string, limit = 10_000): Item[] {
    return this.db.all<{ json: string }>('SELECT json FROM items WHERE session = ? ORDER BY ts, rowid LIMIT ?', session, limit).map((r) => JSON.parse(r.json));
  }

  // ── attention ──

  /** Put something in front of the owner. Resolves with the chosen option id. The same id or key again updates the open
   *  item: its age stays, and it is announced again only when it became more urgent. */
  ask(item: Omit<AttentionItem, 'id' | 'state' | 'createdAt'> & { id?: string }): { item: AttentionItem; answer: Promise<string> } {
    const old = this.sameMatter(item);
    if (old) {
      const before = JSON.stringify(old);
      const level = levelOf(old);
      Object.assign(old, item, { id: old.id });
      if (JSON.stringify(old) !== before) {
        this.persistAttention(old);
        this.out({ t: 'attention', item: old });
        if (levelOf(old) < level) this.announce(old);
      }
      return { item: old, answer: new Promise<string>((res) => this.waiting.set(old.id, res)) };
    }
    const full: AttentionItem = { ...item, id: item.id ?? newId('att'), state: 'open', createdAt: Date.now() };
    this.attention.set(full.id, full);
    this.persistAttention(full);
    this.out({ t: 'attention', item: full });
    this.announce(full);
    const answer = new Promise<string>((res) => this.waiting.set(full.id, res));
    return { item: full, answer };
  }

  private announce(a: AttentionItem) {
    this.emit('attention.added', { thing: a.thing, text: a.title, data: { id: a.id, kind: a.kind, level: levelOf(a) } });
  }

  /** The open item about the same matter: same id, same key, or (notices without keys) the same title and thing. */
  private sameMatter(x: Partial<AttentionItem>): AttentionItem | undefined {
    if (x.id) return this.attention.get(x.id);
    for (const a of this.attention.values()) {
      if (x.key && a.key === x.key) return a;
      if (x.kind === 'notice' && a.kind === 'notice' && !(x.key && a.key) && a.title === x.title && a.thing === x.thing) return a;
    }
    return undefined;
  }

  /** A notice needs no answer; it is shown until dismissed, or until `clear(key)` says the matter is settled.
   *  Level 1: something is failing or being lost now; 2 (default): the owner should look soon; 3: good to know. */
  notice(title: string, detail?: string, thing?: string, opts: { level?: 1 | 2 | 3; key?: string; quiet?: boolean } = {}) {
    return this.ask({
      kind: 'notice', title, detail, thing, options: [{ id: 'ok', label: 'OK' }],
      ...(opts.level ? { level: opts.level } : {}), ...(opts.key ? { key: opts.key } : {}), ...(opts.quiet ? { data: { quiet: true } } : {}),
    }).item;
  }

  /** The matter behind a key is settled: withdraw its item, if one is open. */
  clear(key: string) {
    for (const a of [...this.attention.values()]) if (a.key === key) this.withdrawAttention(a.id);
  }

  /** Put an item off; it is announced again when the time is up. */
  snooze(id: string, ms: number) {
    const a = this.attention.get(id);
    if (!a) return false;
    a.snoozedUntil = Date.now() + ms;
    this.persistAttention(a);
    this.out({ t: 'attention', item: a });
    this.emit('attention.snoozed', { thing: a.thing, text: a.title, data: { id, kind: a.kind, until: a.snoozedUntil } });
    this.armSnooze(a);
    return true;
  }

  private armSnooze(a: AttentionItem, atLeastMs = 0) {
    const until = a.snoozedUntil;
    if (until === undefined) return;
    setTimeout(() => {
      if (this.attention.get(a.id) !== a || a.snoozedUntil !== until) return;
      if (until > Date.now()) { this.armSnooze(a); return; }
      delete a.snoozedUntil;
      this.persistAttention(a);
      this.out({ t: 'attention', item: a });
      this.announce(a);
    }, Math.min(2 ** 31 - 1, Math.max(atLeastMs, until - Date.now()))).unref();
  }

  resolveAttention(id: string, resolution: string, data?: Record<string, Json>) {
    const item = this.attention.get(id);
    if (!item || item.state !== 'open') return false;
    const effect = effectOf(item, resolution);
    if (effect === 'keep') {
      this.emit('attention.opened', { thing: item.thing, text: item.title, data: { id, kind: item.kind, option: resolution } });
      return true;
    }
    if (effect !== 'close') return this.snooze(id, effect.snoozeMs);
    item.state = 'resolved';
    item.resolution = resolution;
    if (data) item.data = { ...(item.data ?? {}), ...data };
    this.persistAttention(item);
    this.attention.delete(id);
    this.out({ t: 'attention', item });
    this.emit('attention.resolved', { thing: item.thing, text: `${item.title}: ${resolution}`, data: { id, kind: item.kind, resolution } });
    this.waiting.get(id)?.(resolution);
    this.waiting.delete(id);
    return true;
  }

  /** Withdraw an open item without an owner decision (e.g. the session ended). */
  withdrawAttention(id: string) {
    return this.resolveAttention(id, 'withdrawn');
  }

  private persistAttention(a: AttentionItem) {
    this.db.run('INSERT INTO attention (id, state, created, json) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET state = excluded.state, json = excluded.json',
      a.id, a.state, a.createdAt, JSON.stringify(a));
  }

  // ── limits, stats, ui, core ──

  setLimits(provider: string, gauges: LimitGauge[]) {
    this.limits = [...this.limits.filter((l) => l.provider !== provider), ...gauges];
    this.out({ t: 'limits', limits: this.limits });
  }

  setStats(stats: MachineStats) {
    this.stats.set(stats.machine, stats);
    this.out({ t: 'stats', stats });
  }

  /** Ask every open browser to do something (focus the map, open a page, show a toast). */
  ui(command: UiCommand) {
    this.out({ t: 'ui', command });
  }

  /** What an agent thinks or writes just now, for the map. Nothing of it is kept. */
  voice(voice: Voice) {
    this.out({ t: 'voice', voice });
  }

  core(message: CoreMessage) {
    this.out({ t: 'core', message });
  }

  /** Atlas started or ended a turn, or its queue changed; sent only on a change */
  setCoreState(state: CoreState) {
    if (state.busy === this.coreState.busy && state.queued === this.coreState.queued) return;
    this.coreState = { ...state };
    this.out({ t: 'core.state', ...state });
  }

  chat(chat: Chat) {
    this.out({ t: 'chat', chat });
  }

  chatRemoved(id: string) {
    this.out({ t: 'chat.removed', id });
  }

  chatEntry(entry: ChatEntry) {
    this.out({ t: 'chat.entry', entry });
  }

  job(job: ModelJob) {
    this.out({ t: 'job', job });
  }

  /** what a connected service asked and got, for the owner to watch (kept by the gateway module) */
  service(m: Extract<ServerMessage, { t: 'service.talk' | 'service.removed' | 'service.entry' }>) {
    this.out(m);
  }

  snapshot(): ServerMessage {
    return {
      t: 'snapshot',
      things: [...this.things.values()],
      relations: [...this.relations.values()],
      sessions: [...this.sessions.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 200),
      attention: [...this.attention.values()],
      limits: this.limits,
      stats: [...this.stats.values()],
      core: this.coreState,
    };
  }
}
