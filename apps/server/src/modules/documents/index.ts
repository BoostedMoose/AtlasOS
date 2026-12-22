// Documents: opt-in full-text search over the documents of a place (`contentSearch` on the place in the settings).
import { extname, join } from 'node:path';
import type { Json } from '@atlas/protocol';
import { defineModule } from '../../kernel/module.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { ActionError } from '../../kernel/actions.ts';
import { ROOT } from '../../kernel/config.ts';
import { isInside } from '../files/guard.ts';
import { DocumentsEngine } from './engine.ts';
import { extract } from './extract.ts';
import { ContentIndex } from './store.ts';
import { parseQuery, snippet } from './text.ts';

const SNIPPET_CACHE = 24;

export default defineModule({
  id: 'documents',
  name: 'Documents',
  description: 'Opt-in full-text search over the documents of a place: plain text, Markdown, source files, PDF and Word.',
  order: 60,
  setup(ctx: ModuleContext) {
    const file = join(ctx.dataDir(), 'content.db');
    let index: ContentIndex;
    try {
      index = new ContentIndex(file);
    } catch (e) {
      ctx.log.warn('content index was unreadable and is rebuilt', e);
      index = new ContentIndex(file);
      index.reset();
    }
    const engine = new DocumentsEngine(ctx, index);
    ctx.onStop(() => engine.stop());
    engine.sync(ctx.config.value.places);
    ctx.config.onChange((c, changed) => {
      if (changed.includes('places')) engine.sync(c.places);
    });

    const texts = new Map<string, string>();
    const textOf = async (id: number, path: string, size: number, modified: number): Promise<string> => {
      const key = `${path}|${size}|${modified}`;
      const hit = texts.get(key);
      if (hit !== undefined) { texts.delete(key); texts.set(key, hit); return hit; }
      const stored = index.storedText(id);
      if (stored !== undefined) return stored;
      const r = await extract(path, extname(path).slice(1).toLowerCase(), size);
      const text = 'text' in r ? r.text : '';
      texts.set(key, text);
      if (texts.size > SNIPPET_CACHE) texts.delete(texts.keys().next().value!);
      return text;
    };

    ctx.action({
      name: 'documents.status',
      description: 'Progress of the document index per place: files indexed, waiting, skipped (with reasons), last run, and whether it waits for an agent or Atlas.',
      handler: () => {
        const places = ctx.config.value.places.filter((p) => p.kind === 'files' || p.contentSearch === true).map((p) => {
          const rt = engine.rts.get(p.id);
          const base = { place: p.id, name: p.name, enabled: p.contentSearch === true };
          if (p.machine) return { ...base, enabled: false, state: 'remote', note: 'Places on another machine are not indexed.' };
          if (!rt) return { ...base, state: 'off', indexed: 0, waiting: 0, skipped: 0, reasons: {}, lastRun: null, lastRunMs: null };
          const c = index.counts(p.id);
          return {
            ...base, state: rt.state, indexed: c.indexed, waiting: rt.queue.length, skipped: c.skipped, reasons: c.reasons,
            lastRun: rt.lastRun ?? null, lastRunMs: rt.lastRunMs ?? null,
          };
        });
        return { paused: engine.busy.why() ?? null, indexBytes: index.bytes(), places } as unknown as Json;
      },
    });

    ctx.action({
      name: 'documents.search',
      description: 'Full-text search in the documents of places that have content search switched on. German and English words; umlauts and ß are folded ("strasse" finds "Straße"). Returns path, name, place, a snippet around the hit, score and modified time.',
      params: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'words to find; all must occur' },
          place: { type: 'string', description: 'id or name of one place; default all places with content search on' },
          limit: { type: 'number', description: 'how many results, default 10, at most 50' },
        },
        required: ['query'],
      },
      handler: async (p, caller) => {
        const q = parseQuery(String(p.query ?? ''));
        if (!q) throw new ActionError('Give at least one word to search for.');
        const limit = Math.min(Math.max(Math.floor(Number(p.limit) || 10), 1), 50);
        const owner = caller.kind === 'owner' || caller.kind === 'system';
        // a request-zone place is touched only when the owner names it; Atlas and agents do not search it
        let usable = ctx.config.value.places.filter((x) => x.contentSearch === true && !x.machine && engine.rts.has(x.id) && (owner || x.zone !== 'request'));
        const want = String(p.place ?? '').trim().toLowerCase();
        if (want) {
          usable = usable.filter((x) => x.id.toLowerCase() === want || x.name.toLowerCase() === want);
          if (!usable.length) throw new ActionError(`Place "${p.place}" has no content search. Switch "Search inside documents" on for it in Settings → Folders first.`);
        }
        if (!usable.length) throw new ActionError('No place has content search switched on. Switch it on for a folder in Settings → Folders.');
        const ids = usable.map((x) => x.id);
        let hits = index.search(q.all, ids, limit * 2);
        if (!hits.length && q.terms.length > 1) hits = index.search(q.any, ids, limit * 2);
        const out: Json[] = [];
        for (const h of hits) {
          if (out.length >= limit) break;
          let real: string;
          try { real = (await engine.guard.resolve(h.path)).real; } catch { continue; }
          const rt = engine.rts.get(h.place);
          if (!rt?.realRoot || !isInside(rt.realRoot, real)) continue;
          // AtlasOS's own folder holds the rules and its memory: connected services never look in there
          if (caller.kind === 'service' && isInside(ROOT, real)) continue;
          const row = index.one(h.path);
          const text = row ? await textOf(row.id, h.path, row.size, row.modified) : '';
          out.push({ path: h.path, name: h.name, place: h.place, snippet: snippet(text, q.terms), score: Math.round(h.score * 1000) / 1000, modified: h.modified });
        }
        return out;
      },
    });

    ctx.action({
      name: 'documents.reindex',
      description: 'Forget the index of one place and read all its documents again.',
      audience: 'owner',
      params: { type: 'object', properties: { place: { type: 'string', description: 'id of the place' } }, required: ['place'] },
      handler: (p) => {
        const id = String(p.place);
        if (!engine.reindex(id)) throw new ActionError(`Place "${id}" has no content search. Switch it on in Settings → Folders first.`);
        return { ok: true };
      },
    });
  },
});
