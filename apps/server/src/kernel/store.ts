// The one model: things, relations, events, sessions, attention, limits, stats.
// Modules write into it; the browser, the panels and Core read it. Every change is broadcast.
import { randomUUID } from 'node:crypto';
import type {
  AtlasEvent, AttentionItem, Item, Json, LimitGauge, MachineStats, Relation, ServerMessage, Session, Thing, UiCommand, CoreMessage,
} from '@atlas/protocol';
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
  private db: Db;
  private out: Broadcast = () => {};
  private listeners: { prefix: string; fn: EventListener }[] = [];
  private waiting = new Map<string, (resolution: string) => void>();
  private itemListeners: ((item: Item) => void)[] = [];
  private watchListeners: ((session: string) => void)[] = [];

  constructor(db: Db) {
    this.db = db;
    db.migrate('kernel', [
      `CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, type TEXT NOT NULL, thing TEXT, "to" TEXT, text TEXT, data TEXT);
       CREATE INDEX events_thing ON events (thing, id);
       CREATE TABLE sessions (id TEXT PRIMARY KEY, updated INTEGER NOT NULL, json TEXT NOT NULL);
       CREATE TABLE items (id TEXT PRIMARY KEY, session TEXT NOT NULL, ts INTEGER NOT NULL, json TEXT NOT NULL);
       CREATE INDEX items_session ON items (session, ts);
       CREATE TABLE attention (id TEXT PRIMARY KEY, state TEXT NOT NULL, created INTEGER NOT NULL, json TEXT NOT NULL);`,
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

  recentEvents(limit = 200, thing?: string): AtlasEvent[] {
    const rows = thing
      ? this.db.all('SELECT * FROM events WHERE thing = ? OR "to" = ? ORDER BY id DESC LIMIT ?', thing, thing, limit)
      : this.db.all('SELECT * FROM events ORDER BY id DESC LIMIT ?', limit);
    return rows.reverse().map((r) => ({
      id: r.id as number, ts: r.ts as number, type: r.type as string,
      thing: (r.thing as string) ?? undefined, to: (r.to as string) ?? undefined, text: (r.text as string) ?? undefined,
      data: r.data ? JSON.parse(r.data as string) : undefined,
    }));
  }

  // ── sessions & items ──

  saveSession(session: Session) {
    session.updatedAt = Date.now();
    this.sessions.set(session.id, session);
    this.db.run('INSERT INTO sessions (id, updated, json) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET updated = excluded.updated, json = excluded.json',
      session.id, session.updatedAt, JSON.stringify(session));
    this.out({ t: 'session', session });
  }

  /** Insert or update one step of a run (a tool item is saved again when its result arrives). */
  saveItem(item: Item) {
    this.db.run('INSERT INTO items (id, session, ts, json) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET json = excluded.json',
      item.id, item.session, item.ts, JSON.stringify(item));
    this.out({ t: 'item', item });
    for (const l of this.itemListeners) { try { l(item); } catch (err) { console.error('[store] item listener failed', err); } }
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

  items(session: string, limit = 2000): Item[] {
    return this.db.all<{ json: string }>('SELECT json FROM items WHERE session = ? ORDER BY ts, rowid LIMIT ?', session, limit).map((r) => JSON.parse(r.json));
  }

  // ── attention ──

  /** Put something in front of the owner. Resolves with the chosen option id. */
  ask(item: Omit<AttentionItem, 'id' | 'state' | 'createdAt'> & { id?: string }): { item: AttentionItem; answer: Promise<string> } {
    const full: AttentionItem = { ...item, id: item.id ?? newId('att'), state: 'open', createdAt: Date.now() };
    this.attention.set(full.id, full);
    this.persistAttention(full);
    this.out({ t: 'attention', item: full });
    this.emit('attention.added', { thing: full.thing, text: full.title, data: { id: full.id, kind: full.kind } });
    const answer = new Promise<string>((res) => this.waiting.set(full.id, res));
    return { item: full, answer };
  }

  /** A notice needs no answer; it is just shown until dismissed. */
  notice(title: string, detail?: string, thing?: string) {
    return this.ask({ kind: 'notice', title, detail, thing, options: [{ id: 'ok', label: 'OK' }] }).item;
  }

  resolveAttention(id: string, resolution: string, data?: Record<string, Json>) {
    const item = this.attention.get(id);
    if (!item || item.state !== 'open') return false;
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

  core(message: CoreMessage) {
    this.out({ t: 'core', message });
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
    };
  }
}
