// Observed relations from the event stream and the agent runs: tool calls (with the files they touch),
// session titles and prompts, file.changed events and Atlas memory. Everything observed is written to SQLite
// at once; relations are recomputed from there every minute.
import { basename, isAbsolute, relative, resolve } from 'node:path';
import type { Item, Json, Relation } from '@atlas/protocol';
import type { ModuleContext } from '../../kernel/module.ts';
import { slug } from '../../kernel/store.ts';
import {
  cochangePairs, evidence, isActive, LABEL, linkPairs, MAX_PROJECTS_PER_SESSION, MINUTE, nameMatcher, needlesFor, orderPair,
  RETAIN_MS, sessionPairs, signalsOf, SYMMETRIC, WINDOW_MS,
} from './observe.ts';
import type { AppTarget, EditRow, LinkRow, PairStat, Resolver, ToolCall, TouchRow } from './observe.ts';

const SOURCE = 'insight';
/** Calls whose files lie in a place but in no known project yet are tried again for this long (the first scan may still run). */
const RETRY_MS = 10 * MINUTE;
const RETRY_MAX = 5000;
/** One observed Claude session's history is loaded every few seconds, so the transcript reader never hogs the server. */
const BACKFILL_EVERY_MS = 4000;
/** Which relation wins when one pair has several kinds of evidence; the others are listed with it. */
const PRIORITY = ['handoff', 'uses', 'memory', 'session', 'cochange'];
/**
 * Right after a start other modules are still reading (projects on shares, found relations, native memories):
 * memory rows are only added, not removed, and nothing is announced as new, because nothing is new after a restart.
 */
const STARTUP_GRACE_MS = 10 * MINUTE;
/** A relation that faded and came back is announced again only after this long. */
const REANNOUNCE_MS = 7 * 24 * 60 * MINUTE;
/** User text longer than this is a pasted document, not the task. */
const TEXT_MAX = 2000;

const isInside = (parent: string, child: string) => {
  const rel = relative(parent, child);
  return !!rel && !rel.startsWith('..') && !isAbsolute(rel);
};

export interface ObservedStatus {
  relations: { id: string; kind: string; from: string; to: string; evidence: string }[];
  pairs: { kind: string; from: string; to: string; count: number; last: number; active: boolean }[];
  sessions: { seen: number; loaded: number };
  rows: { touches: number; links: number; editMinutes: number };
  recomputedAt: number | null;
}

export class Observed {
  private ctx: ModuleContext;
  private started: number;
  private retry: { until: number; run: (final: boolean) => boolean }[] = [];
  private resolverCache?: { at: number; r: Resolver };
  private watchedThisRun = new Set<string>();
  private seenItems = new Map<string, string>();
  private dirtyFlag = true;
  recomputedAt: number | null = null;

  constructor(ctx: ModuleContext, started = Date.now()) {
    this.ctx = ctx;
    this.started = started;
  }

  get dirty() {
    return this.dirtyFlag;
  }

  // ── resolving paths, names and apps ──

  private projectPlaces() {
    return this.ctx.config.value.places.filter((p) => p.kind === 'projects').map((p) => resolve(p.path));
  }

  private resolver(): Resolver {
    const now = Date.now();
    if (this.resolverCache && now - this.resolverCache.at < 30_000) return this.resolverCache.r;
    const { store } = this.ctx;
    const projects = this.ctx.use('projects');
    const list = store.byKind('project');
    const mentioned = nameMatcher(list.map((p) => ({
      id: p.id, names: [p.name, String(p.attrs.slug ?? ''), typeof p.attrs.path === 'string' ? basename(p.attrs.path) : ''],
    })));
    const apps: AppTarget[] = [];
    for (const t of [...store.byKind('app'), ...store.byKind('model')]) {
      const url = typeof t.attrs.url === 'string' ? t.attrs.url : typeof t.attrs.baseUrl === 'string' ? t.attrs.baseUrl : '';
      const needles = url ? needlesFor(url) : [];
      // the model server is often an app as well: one target per address, the app first
      if (!needles.length || apps.some((a) => a.needles.some((n) => needles.includes(n)))) continue;
      apps.push({ id: t.id, needles, project: t.parent?.startsWith('project:') ? t.parent : undefined });
    }
    const r: Resolver = {
      project: (path) => {
        const t = projects?.forPath(path);
        return t?.kind === 'project' ? t.id : undefined;
      },
      named: (ref) => projects?.resolve(ref)?.id,
      mentioned,
      apps,
    };
    this.resolverCache = { at: now, r };
    return r;
  }

  /** A path inside a place of projects that no project claims yet: the scan may still be running. */
  private unresolved(paths: string[]): boolean {
    if (Date.now() - this.started > RETRY_MS && this.ctx.store.byKind('project').length) return false;
    const places = this.projectPlaces();
    const r = this.resolver();
    return paths.some((p) => places.some((pl) => isInside(pl, p)) && !r.project(p));
  }

  private sessionInfo(id: string): { home?: string; cwd?: string; title?: string } | undefined {
    const s = this.ctx.store.sessions.get(id);
    if (!s) return undefined;
    const home = s.project ?? (s.cwd ? this.resolver().project(s.cwd) : undefined);
    return { home, cwd: s.cwd || undefined, title: s.title };
  }

  private later(run: (final: boolean) => boolean) {
    if (this.retry.length >= RETRY_MAX) this.retry.shift();
    this.retry.push({ until: Math.max(Date.now(), this.started) + RETRY_MS, run });
  }

  /** Try deferred observations again; the last try takes what can be resolved. */
  flushRetries() {
    const now = Date.now();
    const list = this.retry;
    this.retry = [];
    this.resolverCache = undefined;
    for (const r of list) if (!r.run(now >= r.until)) this.retry.push(r);
  }

  // ── input ──

  /** A tool step of a run (AtlasOS run, or an observed Claude or Codex session). */
  item(item: Item) {
    if (item.type === 'user' && item.text) return this.text(item.session, item.ts, item.text);
    if (item.type !== 'tool' || !item.tool) return;
    const key = `${item.tool.files?.length ?? 0}|${item.tool.status === 'running' ? 0 : 1}`;
    if (this.seenItems.get(item.id) === key) return;
    this.seenItems.set(item.id, key);
    if (this.seenItems.size > 20_000) this.seenItems.delete(this.seenItems.keys().next().value!);
    this.call(item.session, item.ts, { name: item.tool.name, input: item.tool.input, files: item.tool.files });
  }

  /** A tool call: which projects and apps the session touches, and work it hands to another project. */
  call(session: string, ts: number, call: ToolCall, final = false): boolean {
    const info = this.sessionInfo(session);
    const paths = [...(call.files ?? []), ...(info?.cwd ? [info.cwd] : [])];
    if (!final && (!info || (!info.home && info.cwd && this.unresolved([info.cwd])) || this.unresolved(paths))) {
      this.later((last) => this.call(session, ts, call, last));
      return false;
    }
    if (!info) return true;
    const sig = signalsOf(call, info.home, info.cwd, this.resolver());
    const db = this.ctx.db;
    const touches = [...sig.touches];
    if (info.home && !touches.some((t) => t.project === info.home)) touches.push({ project: info.home, edit: false });
    db.tx(() => {
      for (const t of touches) {
        db.run(`INSERT INTO insight_touch (session, project, first, last, edited) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT (session, project) DO UPDATE SET first = MIN(first, excluded.first), last = MAX(last, excluded.last), edited = MAX(edited, excluded.edited)`,
          session, t.project, ts, ts, t.edit ? 1 : 0);
        if (t.edit) this.editRow(t.project, ts);
      }
      if (info.home) {
        for (const h of sig.handoffs) this.link('handoff', info.home, h.to, session, ts, h.strong, h.how);
        for (const u of sig.uses) this.link('uses', info.home, u.app, session, ts, u.strong, u.how);
      }
    });
    this.dirtyFlag = true;
    return true;
  }

  /** The owner's words in a session (its first prompt, its title): naming another project there is a weak handoff. */
  text(session: string, ts: number, text: string, final = false): boolean {
    const clean = text.replace(/<([a-z_-]+)[^>]*>[\s\S]*?<\/\1>/gi, ' ').trim();
    if (!clean || clean.length > TEXT_MAX || /^#\s*AGENTS\.md|<environment_context>/i.test(text)) return true;
    const info = this.sessionInfo(session);
    if (!final && (!info || (!info.home && info.cwd && this.unresolved([info.cwd])))) {
      this.later((last) => this.text(session, ts, text, last));
      return false;
    }
    if (!info?.home) return true;
    const named = this.resolver().mentioned(clean).filter((p) => p !== info.home);
    if (!named.length || named.length > MAX_PROJECTS_PER_SESSION) return true;
    this.ctx.db.tx(() => { for (const p of named) this.link('handoff', info.home!, p, session, ts, false, 'named it in the task'); });
    this.dirtyFlag = true;
    return true;
  }

  /** file.changed: files of a project changed on disk (by anyone). */
  fileChanged(project: string, ts: number) {
    if (this.ctx.store.things.get(project)?.kind !== 'project') return;
    this.editRow(project, ts);
    this.dirtyFlag = true;
  }

  private editRow(project: string, ts: number) {
    this.ctx.db.run('INSERT INTO insight_edit (project, minute, n) VALUES (?, ?, 1) ON CONFLICT (project, minute) DO UPDATE SET n = n + 1',
      project, Math.floor(ts / MINUTE));
  }

  private link(kind: string, a: string, b: string, key: string, ts: number, strong: boolean, note: string) {
    if (a === b) return;
    const [x, y] = orderPair(kind, a, b);
    this.ctx.db.run(`INSERT INTO insight_link (kind, a, b, key, ts, strong, note) VALUES (?, ?, ?, ?, ?, ?, ?)
                     ON CONFLICT (kind, a, b, key) DO UPDATE SET ts = MAX(ts, excluded.ts),
                       note = CASE WHEN excluded.strong > strong THEN excluded.note ELSE note END, strong = MAX(strong, excluded.strong)`,
      kind, x, y, key, ts, strong ? 1 : 0, note);
  }

  /** Atlas memory entries (and native memories) that concern more than one project. */
  async refreshMemory() {
    if (!this.ctx.actions.has('memory.list')) return;
    let list: Json;
    try { list = await this.ctx.call('memory.list', {}, { kind: 'system' }); } catch (e) { this.ctx.log.warn('memory.list failed:', (e as Error).message); return; }
    if (!Array.isArray(list)) return;
    const projects = this.ctx.use('projects');
    const r = this.resolver();
    const rows: LinkRow[] = [];
    for (const e of list) {
      if (!e || typeof e !== 'object' || Array.isArray(e)) continue;
      const status = String(e.status ?? '');
      if (e.layer === 'atlas' && status !== 'active' && status !== 'check') continue;
      const text = typeof e.text === 'string' ? e.text : '';
      const set = new Set<string>();
      const own = typeof e.project === 'string' ? (projects?.resolve(e.project)?.id ?? (this.ctx.store.things.has(e.project) ? e.project : undefined)) : undefined;
      if (own) set.add(own);
      const origin = e.origin && typeof e.origin === 'object' && !Array.isArray(e.origin) ? e.origin : {};
      for (const f of Array.isArray(origin.files) ? origin.files : []) {
        if (typeof f !== 'string') continue;
        const abs = isAbsolute(f) ? f : own ? projects?.pathOf(own) && resolve(projects.pathOf(own)!, f) : undefined;
        const p = abs ? r.project(abs) : undefined;
        if (p) set.add(p);
      }
      for (const p of r.mentioned(text)) set.add(p);
      const ids = [...set].sort();
      if (ids.length < 2 || ids.length > MAX_PROJECTS_PER_SESSION) continue;
      const date = typeof origin.date === 'string' ? Date.parse(origin.date) : NaN;
      const note = text.length > 70 ? text.slice(0, 69) + '…' : text;
      for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
        rows.push({ kind: 'memory', a: ids[i], b: ids[j], key: String(e.id), ts: Number.isFinite(date) ? date : Date.now(), strong: 1, note });
      }
    }
    const db = this.ctx.db;
    const before = db.all<{ n: number }>("SELECT COUNT(*) AS n FROM insight_link WHERE kind = 'memory'")[0]?.n ?? 0;
    db.tx(() => {
      if (Date.now() - this.started > STARTUP_GRACE_MS) db.run("DELETE FROM insight_link WHERE kind = 'memory'");
      for (const x of rows) db.run('INSERT OR REPLACE INTO insight_link (kind, a, b, key, ts, strong, note) VALUES (?, ?, ?, ?, ?, ?, ?)', x.kind, x.a, x.b, x.key, x.ts, x.strong, x.note);
    });
    if (rows.length || before) this.dirtyFlag = true;
  }

  // ── history of observed sessions ──

  /**
   * Observed Claude sessions deliver their steps only when someone watches them. Load the history of one
   * session the index has not seen in its current state; the observer then follows it as it grows.
   */
  backfillOne(): string | null {
    const { store, db } = this.ctx;
    const now = Date.now();
    const loaded = new Map(db.all<{ session: string; loaded: number }>('SELECT session, loaded FROM insight_session').map((r) => [r.session, r.loaded]));
    const candidates = [...store.sessions.values()]
      .filter((s) => now - s.updatedAt < WINDOW_MS && !this.watchedThisRun.has(s.id))
      .sort((a, b) => b.updatedAt - a.updatedAt);
    for (const s of candidates) {
      const was = loaded.get(s.id);
      if (was === undefined) {
        if (s.title) this.text(s.id, s.startedAt || s.updatedAt, s.title);
        db.run('INSERT OR IGNORE INTO insight_session (session, seen, loaded) VALUES (?, ?, 0)', s.id, now);
      }
      if (!s.id.startsWith('cc-') || s.controllable) { this.watchedThisRun.add(s.id); continue; }
      if (was !== undefined && was >= s.updatedAt) continue;
      this.watchedThisRun.add(s.id);
      store.watched(s.id);
      db.run('UPDATE insight_session SET loaded = ? WHERE session = ?', now, s.id);
      return s.id;
    }
    return null;
  }

  static BACKFILL_EVERY_MS = BACKFILL_EVERY_MS;

  // ── relations ──

  /** Declared relations override the rest; a found one already draws the link, so only a handoff (a flow of work) adds to it. */
  private relationAllowed(kind: string, from: string, to: string, declaredPairs: Set<string>, foundPairs: Set<string>): boolean {
    const { store } = this.ctx;
    if (!store.things.has(from) || !store.things.has(to)) return false;
    const key = from < to ? `${from}|${to}` : `${to}|${from}`;
    if (declaredPairs.has(key) || (kind !== 'handoff' && foundPairs.has(key))) return false;
    const projects = this.ctx.use('projects');
    return !projects?.relationDecision(from, to, kind) && !(SYMMETRIC.has(kind) && projects?.relationDecision(to, from, kind));
  }

  /** Compute pairs from the rows, keep their counts in SQLite, and put the strong ones on the map. */
  recompute(now = Date.now()): PairStat[] {
    const { db, store } = this.ctx;
    db.run('DELETE FROM insight_touch WHERE last < ?', now - RETAIN_MS);
    db.run("DELETE FROM insight_link WHERE kind <> 'memory' AND ts < ?", now - RETAIN_MS);
    db.run('DELETE FROM insight_edit WHERE minute < ?', Math.floor((now - RETAIN_MS) / MINUTE));
    const touches = db.all<TouchRow>('SELECT session, project, last, edited FROM insight_touch WHERE last >= ?', now - WINDOW_MS);
    const links = db.all<LinkRow>('SELECT kind, a, b, key, ts, strong, note FROM insight_link');
    const edits = db.all<EditRow>('SELECT project, minute FROM insight_edit WHERE minute >= ?', Math.floor((now - WINDOW_MS) / MINUTE));
    const stats = [...sessionPairs(touches, now), ...linkPairs(links, now), ...cochangePairs(edits, now)];

    const name = (id: string) => store.things.get(id)?.name ?? id.replace(/^[a-z]+:/, '');
    const title = (s: string) => {
      const t = store.sessions.get(s)?.title;
      return t ? (t.length > 50 ? t.slice(0, 49) + '…' : t) : undefined;
    };
    const pairsOf = (origin: string) => new Set([...store.relations.values()].filter((r) => r.origin === origin && r.status !== 'dismissed')
      .map((r) => (r.from < r.to ? `${r.from}|${r.to}` : `${r.to}|${r.from}`)));
    const declaredPairs = pairsOf('declared');
    const foundPairs = pairsOf('found');

    const before = new Map(db.all<{ kind: string; a: string; b: string; active: number; announced: number | null }>('SELECT kind, a, b, active, announced FROM insight_pair')
      .map((r) => [`${r.kind}|${r.a}|${r.b}`, r]));
    const winners = new Map<string, { stat: PairStat; text: string; more: string[] }>();
    const rows: { stat: PairStat; active: boolean; text: string }[] = [];
    for (const stat of stats) {
      const active = isActive(stat) && this.relationAllowed(stat.kind, stat.from, stat.to, declaredPairs, foundPairs);
      const text = evidence(stat, now, name, title);
      rows.push({ stat, active, text });
      if (!active) continue;
      const pair = stat.from < stat.to ? `${stat.from}|${stat.to}` : `${stat.to}|${stat.from}`;
      const cur = winners.get(pair);
      const better = !cur || PRIORITY.indexOf(stat.kind) < PRIORITY.indexOf(cur.stat.kind)
        || (stat.kind === cur.stat.kind && stat.count > cur.stat.count);
      if (better) winners.set(pair, { stat, text, more: cur ? [cur.text, ...cur.more] : [] });
      else cur.more.push(text);
    }

    const winnerKeys = new Set([...winners.values()].map((w) => `${w.stat.kind}|${w.stat.from}|${w.stat.to}`));
    const announce: typeof rows = [];
    const settling = now - this.started < STARTUP_GRACE_MS;
    for (const r of settling ? [] : rows) {
      const key = `${r.stat.kind}|${r.stat.from}|${r.stat.to}`;
      const was = before.get(key);
      if (winnerKeys.has(key) && !was?.active && !(was?.announced && now - was.announced < REANNOUNCE_MS)) announce.push(r);
    }
    db.tx(() => {
      db.run('DELETE FROM insight_pair');
      for (const r of rows) {
        const { stat, text } = r;
        const was = before.get(`${stat.kind}|${stat.from}|${stat.to}`);
        // a project on a share may not be loaded yet: its pairs keep their state until it is
        const pending = settling && !!was?.active && (!store.things.has(stat.from) || !store.things.has(stat.to));
        const active = r.active || pending;
        const announced = announce.includes(r) ? now : before.get(`${stat.kind}|${stat.from}|${stat.to}`)?.announced ?? null;
        db.run('INSERT INTO insight_pair (kind, a, b, count, strong, first, last, active, evidence, announced) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          stat.kind, stat.from, stat.to, stat.count, stat.strong, stat.first, stat.last, active ? 1 : 0, text, announced);
      }
    });

    const rels: Omit<Relation, 'id' | 'source' | 'origin'>[] = [];
    for (const { stat, text, more } of winners.values()) {
      rels.push({
        from: stat.from, to: stat.to, kind: stat.kind, evidence: text,
        attrs: {
          label: LABEL[stat.kind], count: stat.count, last: stat.last,
          ...(stat.keys.length && stat.kind !== 'memory' ? { sessions: stat.keys.slice(0, 5) } : {}),
          ...(more.length ? { more } : {}),
        },
      });
    }
    store.syncRelations(SOURCE, 'observed', rels);
    for (const { stat, text } of announce) {
      store.emit('relation.found', {
        thing: stat.from, to: stat.to, text: `${stat.kind}: ${text}`,
        data: { relation: `${stat.kind}:${stat.from}>${stat.to}:observed`, kind: stat.kind, origin: 'observed' },
      });
    }
    // while projects may still be arriving, the pairs are looked at again
    this.dirtyFlag = settling;
    this.recomputedAt = now;
    return stats;
  }

  status(): ObservedStatus {
    const { db, store } = this.ctx;
    const n = (sql: string) => db.get<{ n: number }>(sql)?.n ?? 0;
    return {
      relations: [...store.relations.values()].filter((r) => r.source === SOURCE && r.origin === 'observed')
        .map((r) => ({ id: r.id, kind: r.kind, from: r.from, to: r.to, evidence: r.evidence ?? '' })),
      pairs: db.all<{ kind: string; a: string; b: string; count: number; last: number; active: number }>('SELECT kind, a, b, count, last, active FROM insight_pair ORDER BY active DESC, count DESC LIMIT 100')
        .map((r) => ({ kind: r.kind, from: r.a, to: r.b, count: r.count, last: r.last, active: !!r.active })),
      sessions: { seen: n('SELECT COUNT(*) AS n FROM insight_session'), loaded: n('SELECT COUNT(*) AS n FROM insight_session WHERE loaded > 0') },
      rows: { touches: n('SELECT COUNT(*) AS n FROM insight_touch'), links: n('SELECT COUNT(*) AS n FROM insight_link'), editMinutes: n('SELECT COUNT(*) AS n FROM insight_edit') },
      recomputedAt: this.recomputedAt,
    };
  }
}

/** Ids of the machine's own projects (not those on mounted shares of other machines). */
export function localProjects(ctx: ModuleContext) {
  const local = slug(ctx.config.value.machine.id);
  return ctx.store.byKind('project').filter((p) => p.source === 'projects' && (p.attrs.machine ?? local) === local && p.state !== 'offline');
}
