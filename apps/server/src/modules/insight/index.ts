// Insight: the relations nobody declared and no file states. Observed ones come from the event stream and the
// agent runs (sessions that touch two projects, handoffs, apps a project uses, shared memory, files that change
// together); suggested ones come from the local model in the background (summaries, area splits, likely relations)
// and wait for the owner. Found and declared relations belong to the projects module.
import type { Json } from '@atlas/protocol';
import { defineModule } from '../../kernel/module.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { ActionError } from '../../kernel/actions.ts';
import { Observed } from './observed.ts';
import { Suggester, TICK_MS } from './suggested.ts';
import { MIGRATIONS } from './schema.ts';

/** The first background look waits for the first project scan and the model's warm-up. */
const START_DELAY_MS = 2 * 60_000;
/** Observed relations are recomputed at most this often. */
const RECOMPUTE_MS = 60_000;
/** Atlas memory is read again this often (and whenever a memory event arrives). */
const MEMORY_MS = 10 * 60_000;

const parts = new WeakMap<ModuleContext, { observed: Observed; suggester: Suggester }>();

export default defineModule({
  id: 'insight',
  name: 'Insight',
  description: 'Observed relations from sessions, edits and memory; summaries, areas and relations suggested by the local model.',
  order: 60,
  setup(ctx) {
    ctx.db.migrate('insight', MIGRATIONS);
    const observed = new Observed(ctx);
    const suggester = new Suggester(ctx);
    parts.set(ctx, { observed, suggester });
    const { store } = ctx;
    let memoryDue = true;

    // listeners are registered in setup, before the observers start delivering in their ready()
    store.onItem((item) => observed.item(item));
    store.on('agent.tool', (e) => {
      const session = typeof e.data?.session === 'string' ? e.data.session : '';
      const files = Array.isArray(e.data?.files) ? e.data.files.filter((f): f is string => typeof f === 'string') : [];
      if (session && files.length) observed.call(session, e.ts, { name: String(e.data?.tool ?? 'tool'), files });
    });
    store.on('file.changed', (e) => { if (e.thing) observed.fileChanged(e.thing, e.ts); });
    store.on('memory.', () => { memoryDue = true; });
    store.on('attention.resolved', (e) => { suggester.resolved(e).catch((err) => ctx.log.warn('suggestion decision failed:', (err as Error).message)); });
    store.on('relation.confirmed', (e) => suggester.relationDecided(e, 'accepted'));
    store.on('relation.dismissed', (e) => suggester.relationDecided(e, 'dismissed'));
    // the local model is in use: Atlas acts through it, local agents run on it (Claude and Codex runs do not touch it)
    store.on('core.', (e) => suggester.noteActivity(e.ts));
    store.on('agent.', (e) => {
      const session = typeof e.data?.session === 'string' ? store.sessions.get(e.data.session) : undefined;
      if (session?.provider === 'local') suggester.noteActivity(e.ts);
    });

    ctx.action({
      name: 'insight.status',
      description: 'What Insight has observed and analysed: observed relations with their evidence, which projects the local model analysed when, what is queued, pending suggestions.',
      handler: () => ({ observed: observed.status(), suggestions: suggester.status() }) as unknown as Json,
    });

    ctx.action({
      name: 'insight.run',
      description: 'Have the local model analyse a project now (summary, areas, likely relations) instead of waiting for the background. Waits for the answer.',
      audience: 'owner',
      params: { type: 'object', properties: { project: { type: 'string', description: 'project name or id; omit for the next one in the queue' } } },
      handler: async (p) => (await suggester.runNow(p.project ? String(p.project) : undefined)) as unknown as Json,
    });

    ctx.action({
      name: 'insight.suggestions',
      description: 'Pending suggestions of the local model (summaries, area splits, relations), for one project or all.',
      params: { type: 'object', properties: { project: { type: 'string', description: 'project name or id; omit for all' } } },
      handler: (p) => {
        let id: string | undefined;
        if (p.project) {
          id = ctx.use('projects')?.resolve(String(p.project))?.id;
          if (!id) throw new ActionError(`Project "${p.project}" was not found.`);
        }
        return suggester.pending(id) as unknown as Json;
      },
    });

    ctx.action({
      name: 'insight.decide',
      description: 'Accept or dismiss one suggestion (a summary, an area split or a suggested relation) by its id from insight.suggestions.',
      audience: 'owner',
      params: {
        type: 'object',
        properties: { id: { type: 'string', description: 'suggestion id' }, choice: { type: 'string', enum: ['accept', 'dismiss'], description: 'accept or dismiss' } },
        required: ['id', 'choice'],
      },
      handler: (p) => suggester.decide(String(p.id), String(p.choice) as 'accept' | 'dismiss') as unknown as Json,
    });

    ctx.action({
      name: 'insight.recompute',
      description: 'Recompute the observed relations now (normally every minute when something new was observed).',
      handler: async () => {
        observed.flushRetries();
        await observed.refreshMemory();
        observed.recompute();
        return observed.status() as unknown as Json;
      },
    });

    const timers: NodeJS.Timeout[] = [];
    const every = (ms: number, fn: () => unknown) => {
      const t = setInterval(() => { Promise.resolve().then(fn).catch((e) => ctx.log.warn((e as Error).message)); }, ms);
      t.unref();
      timers.push(t);
    };
    let lastMemory = 0;
    let backfilling = true;
    every(30_000, () => observed.flushRetries());
    every(RECOMPUTE_MS, async () => {
      if (memoryDue || Date.now() - lastMemory > MEMORY_MS) {
        memoryDue = false;
        lastMemory = Date.now();
        await observed.refreshMemory();
      }
      if (observed.dirty) observed.recompute();
    });
    every(Observed.BACKFILL_EVERY_MS, () => {
      if (!backfilling) return;
      if (!ctx.use('projects') || !store.byKind('project').length) return;
      if (!observed.backfillOne()) backfilling = false;
    });
    // new observed sessions appear all the time; look for ones not loaded yet every few minutes
    every(5 * 60_000, () => { backfilling = true; });
    const start = setTimeout(() => {
      every(TICK_MS, () => suggester.tick());
      void suggester.tick().catch((e) => ctx.log.warn((e as Error).message));
    }, START_DELAY_MS);
    start.unref();
    ctx.onStop(() => {
      clearTimeout(start);
      for (const t of timers) clearInterval(t);
    });
  },

  ready(ctx) {
    parts.get(ctx)?.suggester.restore();
    // the observations are in the database: the relations they add up to are on the map from the start
    parts.get(ctx)?.observed.recompute();
  },
});
