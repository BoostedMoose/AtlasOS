// Background indexing per place: walk, compare with what is known by size and modified time, read what changed
// in small ticks, and wait while an agent run or an Atlas answer needs the machine.
import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { ModuleContext } from '../../kernel/module.ts';
import { DATA_DIR } from '../../kernel/config.ts';
import type { PlaceConfig } from '../../kernel/config.ts';
import { IgnoreMatcher } from '../files/ignore.ts';
import { isInside, PlaceGuard } from '../files/guard.ts';
import { walk } from '../files/walker.ts';
import type { Entry } from '../files/walker.ts';
import { extract, SUPPORTED } from './extract.ts';
import { ContentIndex } from './store.ts';

/** work per tick before the loop is given back, and the pause after it */
export const TICK_MS = 60;
export const TICK_FILES = 25;
export const GAP_MS = 25;
const BUSY_RECHECK_MS = 4000;
const RESCAN_MS = 10 * 60_000;
const CHANGE_DELAY_MS = 60_000;
const STALE_RUN_MS = 3 * 3_600_000;

export type RunState = 'starting' | 'scanning' | 'indexing' | 'paused' | 'idle';

export interface Runtime {
  cfg: PlaceConfig;
  realRoot?: string;
  state: RunState;
  queue: Entry[];
  cancel: boolean;
  running: boolean;
  matcher: IgnoreMatcher;
  timer?: NodeJS.Timeout;
  lastRun?: number;
  lastRunMs?: number;
  /** files read in the current or last run */
  processed: number;
  /** files found in the current scan */
  seen: number;
}

/** What is already indexed against what a scan found: new and changed files are to be read, vanished ones are to be removed. */
export function plan<K extends { size: number; modified: number }>(known: Map<string, K & { id: number }>, found: { path: string; size: number; modified: number }[]) {
  const todo: string[] = [];
  const present = new Set<string>();
  for (const f of found) {
    present.add(f.path);
    const k = known.get(f.path);
    if (!k || k.size !== f.size || k.modified !== f.modified) todo.push(f.path);
  }
  const gone: number[] = [];
  for (const [path, k] of known) if (!present.has(path)) gone.push(k.id);
  return { todo, gone };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class Busy {
  private agents = new Map<string, number>();
  private coreUntil = 0;
  private lastPoll = 0;
  private polled = false;
  private ctx: ModuleContext;
  constructor(ctx: ModuleContext) {
    this.ctx = ctx;
    ctx.store.on('agent.', (e) => {
      const session = String((e.data as { session?: string } | undefined)?.session ?? e.thing ?? '');
      if (e.type === 'agent.started') this.agents.set(session, Date.now());
      else if (e.type === 'agent.finished') this.agents.delete(session);
      else if (this.agents.has(session)) this.agents.set(session, Date.now());
    });
    ctx.store.on('core.', () => { this.coreUntil = Date.now() + 20_000; });
  }

  /** Why indexing waits, or undefined. */
  why(): string | undefined {
    const now = Date.now();
    for (const [s, at] of this.agents) if (now - at > STALE_RUN_MS) this.agents.delete(s);
    if (this.agents.size) return 'an agent is working';
    if (now < this.coreUntil) return 'Atlas is answering';
    if (now - this.lastPoll > 2000) {
      this.lastPoll = now;
      this.polled = false;
      void Promise.resolve(this.ctx.call('core.history', { limit: 1 })).then((h) => {
        const last = Array.isArray(h) ? (h[h.length - 1] as { done?: boolean; role?: string } | undefined) : undefined;
        this.polled = !!last && last.done === false && last.role === 'core';
      }).catch(() => { this.polled = false; });
    }
    return this.polled ? 'Atlas is answering' : undefined;
  }
}

export class DocumentsEngine {
  readonly ctx: ModuleContext;
  readonly index: ContentIndex;
  readonly guard: PlaceGuard<PlaceConfig>;
  readonly busy: Busy;
  readonly rts = new Map<string, Runtime>();
  private stopped = false;

  constructor(ctx: ModuleContext, index: ContentIndex) {
    this.ctx = ctx;
    this.index = index;
    this.guard = new PlaceGuard<PlaceConfig>(() => ctx.config.value.places, () => [resolve(DATA_DIR)]);
    this.busy = new Busy(ctx);
    ctx.store.on('file.changed', (e) => {
      const place = (e.data as { place?: string } | undefined)?.place;
      const rt = place ? this.rts.get(place) : undefined;
      if (rt && !rt.running) this.schedule(rt, CHANGE_DELAY_MS);
    });
  }

  stop() {
    this.stopped = true;
    for (const rt of this.rts.values()) this.halt(rt);
    this.index.checkpoint();
    this.index.close();
  }

  /** Places that are indexed: switched on, on this machine. */
  wanted(places: PlaceConfig[]): PlaceConfig[] {
    return places.filter((p) => p.contentSearch === true && !p.machine);
  }

  /** Bring the running indexers in line with the settings. */
  sync(places: PlaceConfig[]) {
    const want = new Map(this.wanted(places).map((p) => [p.id, p]));
    for (const [id, rt] of [...this.rts]) {
      const next = want.get(id);
      if (!next || resolve(next.path) !== resolve(rt.cfg.path)) {
        this.halt(rt);
        this.rts.delete(id);
        this.index.dropPlace(id);
        this.ctx.log.info(`${id}: content search off, index removed`);
      } else rt.cfg = next;
    }
    for (const id of this.index.places()) if (!want.has(id)) this.index.dropPlace(id);
    for (const cfg of want.values()) if (!this.rts.has(cfg.id)) this.start(cfg);
  }

  private start(cfg: PlaceConfig) {
    const rt: Runtime = {
      cfg, state: 'starting', queue: [], cancel: false, running: false, processed: 0, seen: 0,
      matcher: new IgnoreMatcher(resolve(cfg.path), undefined, [DATA_DIR]),
    };
    const last = this.index.getMeta(`run:${cfg.id}`);
    if (last) { const [at, ms] = last.split(','); rt.lastRun = Number(at); rt.lastRunMs = Number(ms); }
    this.rts.set(cfg.id, rt);
    this.schedule(rt, 500);
  }

  private halt(rt: Runtime) {
    rt.cancel = true;
    clearTimeout(rt.timer);
  }

  private schedule(rt: Runtime, ms: number) {
    clearTimeout(rt.timer);
    if (this.stopped || rt.cancel) return;
    rt.timer = setTimeout(() => { void this.run(rt); }, ms);
    rt.timer.unref();
  }

  /** Forget everything of a place and read it again. */
  reindex(id: string): boolean {
    const rt = this.rts.get(id);
    if (!rt) return false;
    this.halt(rt);
    const cfg = rt.cfg;
    const wait = async () => { while (rt.running) await sleep(50); };
    void wait().then(() => {
      if (this.stopped) return;
      this.index.dropPlace(id);
      this.rts.delete(id);
      this.start(cfg);
    });
    return true;
  }

  private async run(rt: Runtime) {
    if (rt.running || rt.cancel || this.stopped) return;
    rt.running = true;
    const started = Date.now();
    try {
      try { rt.realRoot = await realpath(resolve(rt.cfg.path)); } catch {
        rt.state = 'idle';
        this.schedule(rt, RESCAN_MS);
        return;
      }
      await this.scan(rt);
      if (rt.cancel) return;
      const total = rt.queue.length;
      await this.work(rt);
      if (rt.cancel) return;
      rt.lastRun = Date.now();
      rt.lastRunMs = rt.lastRun - started;
      this.index.setMeta(`run:${rt.cfg.id}`, `${rt.lastRun},${rt.lastRunMs}`);
      this.index.checkpoint();
      this.ctx.store.clear(`documents-index:${rt.cfg.id}`);
      if (total) {
        const c = this.index.counts(rt.cfg.id);
        this.ctx.log.info(`${rt.cfg.id}: ${total} files read in ${((rt.lastRunMs) / 1000).toFixed(1)} s; ${c.indexed} indexed, ${c.skipped} skipped`);
        this.ctx.store.emit('documents.indexed', { thing: `place:${rt.cfg.id}`, text: `${rt.cfg.name}: ${total} document${total === 1 ? '' : 's'} indexed`, data: { place: rt.cfg.id, files: total } });
      }
    } catch (e) {
      this.ctx.log.error(`${rt.cfg.id}: indexing stopped`, e);
      this.ctx.store.notice(`Content search in "${rt.cfg.name}" stopped`, `${(e as Error).message}. It tries again in a few minutes.`, `place:${rt.cfg.id}`, { level: 3, key: `documents-index:${rt.cfg.id}` });
    } finally {
      rt.running = false;
      if (!rt.cancel) { rt.state = 'idle'; this.schedule(rt, RESCAN_MS); }
    }
  }

  private async scan(rt: Runtime) {
    rt.state = 'scanning';
    rt.seen = 0;
    const found: Entry[] = [];
    await walk({
      root: resolve(rt.cfg.path), matcher: rt.matcher, dirs: 4, stats: 16, cancelled: () => rt.cancel,
      onBatch: (batch) => { for (const e of batch) if (!e.dir && SUPPORTED.has(e.ext)) { found.push(e); rt.seen++; } },
    });
    if (rt.cancel) return;
    const known = this.index.known(rt.cfg.id);
    const { todo, gone } = plan(known, found);
    const want = new Set(todo);
    rt.queue = found.filter((f) => want.has(f.path));
    for (let i = 0; i < gone.length; i += 500) {
      this.index.removeIds(gone.slice(i, i + 500));
      await sleep(0);
    }
  }

  private async work(rt: Runtime) {
    rt.processed = 0;
    const id = rt.cfg.id;
    while (rt.queue.length && !rt.cancel && !this.stopped) {
      const why = this.busy.why();
      if (why) { rt.state = 'paused'; await sleep(BUSY_RECHECK_MS); continue; }
      rt.state = 'indexing';
      const t0 = Date.now();
      const results: (() => void)[] = [];
      for (let n = 0; n < TICK_FILES && rt.queue.length && Date.now() - t0 < TICK_MS && !rt.cancel; n++) {
        const e = rt.queue.shift()!;
        results.push(await this.read(rt, e));
        rt.processed++;
      }
      this.index.tx(() => { for (const r of results) r(); });
      await sleep(GAP_MS);
    }
  }

  /** Read one file; returns the write that records the outcome. */
  private async read(rt: Runtime, e: Entry): Promise<() => void> {
    const id = rt.cfg.id;
    const skip = (reason: string) => () => this.index.putSkipped(id, e.path, e.name, e.size, e.modified, reason);
    try {
      const g = await this.guard.resolve(e.path);
      if (!rt.realRoot || !isInside(rt.realRoot, g.real)) return skip('outside places');
    } catch {
      return skip('outside places');
    }
    const r = await extract(e.path, e.ext, e.size);
    if ('reason' in r) return skip(r.reason);
    const keep = e.ext === 'pdf' || e.ext === 'docx' || e.ext === 'odt';
    return () => this.index.putText(id, e.path, e.name, e.size, e.modified, r.text, keep);
  }
}
