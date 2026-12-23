// Resources: the large files AtlasOS works with, models and offline archives. They lie in its own resources folder, and
// in more folders of the same kind on other drives. This module shows what is there and downloads more.
import { mkdirSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Json, ParamSchema } from '@atlas/protocol';
import { ActionError } from '../../kernel/actions.ts';
import { RESOURCES_DIR, resourceFolders } from '../../kernel/config.ts';
import { defineModule } from '../../kernel/module.ts';
import { slug } from '../../kernel/store.ts';
import { titleFromName } from '../knowledge/detect.ts';
import { findModels } from '../local/managed.ts';
import { createJobs, freeBytes } from './jobs.ts';
import type { Job, Kind } from './jobs.ts';
import { archivePart, familyOf, modelVariants, REPO, searchArchives, searchModels, STANDARD } from './sources.ts';
import type { Part } from './sources.ts';

type Jobs = ReturnType<typeof createJobs>;
let jobs: Jobs | undefined;

interface Wanted { kind: Kind; title: string; sub: string; parts: Part[] }

const gb = (n: number) => `${(n / 1e9).toFixed(1)} GB`;
const same = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
const asOwner = async <T>(p: Promise<T>): Promise<T> => p.catch((e: Error) => { throw new ActionError(e.message); });

async function archivesIn(dir: string) {
  const names = (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter((e) => !e.isDirectory() && /\.zim$/i.test(e.name));
  return Promise.all(names.map(async (e) => {
    const path = join(dir, e.name);
    return { path, name: titleFromName(path), bytes: await stat(path).then((s) => s.size, () => 0) };
  }));
}

export default defineModule({
  id: 'resources',
  name: 'Resources',
  description: 'Models and offline archives: where they lie, and downloading more.',
  order: 110,
  setup(ctx) {
    const cfg = () => ctx.config.value;
    const folders = () => resourceFolders(cfg());

    /** A finished download is put to use where nothing is in use yet; otherwise the owner chooses. */
    function use(j: Job): string {
      const path = join(j.dir, j.parts.find((p) => !/^mmproj/i.test(p.name))!.name);
      if (j.kind === 'model') {
        const local = cfg().providers.local;
        if (!local.enabled || local.file || ctx.use('localModel')?.available()) return 'Choose it in Settings → Models.';
        const file = (ctx.config.file.providers ?? {}) as Record<string, Json>;
        ctx.config.set('providers', { ...file, local: { ...(file.local as Record<string, Json> | undefined), file: path } });
        return 'AtlasOS loads it now; Atlas runs on it from then on.';
      }
      const own = (ctx.config.file.knowledge ?? {}) as Record<string, Json>;
      const sources = cfg().knowledge.sources ?? [];
      const old = sources.find((s) => familyOf(s.path) === familyOf(path));
      if (old && same(old.path, path)) return 'Atlas can look things up in it.';
      const ids = sources.map((s) => s.id);
      let id = slug(familyOf(path));
      for (let n = 2; ids.includes(id); n++) id = `${slug(familyOf(path))}-${n}`;
      const next = old ? sources.map((s) => (s === old ? { ...s, path, enabled: true } : s)) : [...sources, { id, name: j.title, path, enabled: true }];
      ctx.config.set('knowledge', { ...own, sources: next as unknown as Json });
      return old ? `It takes the place of the earlier edition, which is still on the disk: ${old.path}` : 'Atlas can look things up in it.';
    }

    const mine = jobs = createJobs({
      file: join(ctx.dataDir(), 'downloads.json'),
      done(j) {
        let next = '';
        try { next = use(j); } catch (e) { next = `It could not be put to use: ${(e as Error).message}`; }
        ctx.store.clear(`resources:${j.id}`);
        ctx.store.notice(`${j.title} is downloaded`, next, undefined, { level: 3 });
      },
      failed(j) {
        ctx.log.warn(`download of ${j.title} stopped: ${j.reason}`);
        ctx.store.notice(`The download of ${j.title} stopped`, `${j.reason} Settings → Resources goes on with it.`, undefined, { level: 2, key: `resources:${j.id}` });
      },
    });
    ctx.onStop(() => mine.stop());

    async function wanted(p: Record<string, Json>): Promise<Wanted> {
      if (p.kind === 'knowledge') {
        if (!p.file) throw new ActionError('Say which archive: "file" as resources.search gives it.');
        const part = await asOwner(archivePart(String(p.file)));
        return { kind: 'knowledge', title: titleFromName(part.name), sub: 'knowledge', parts: [part] };
      }
      if (p.kind !== 'model') throw new ActionError('"kind" must be model or knowledge.');
      const repo = p.repo ? String(p.repo) : STANDARD.repo;
      if (!REPO.test(repo)) throw new ActionError('Name the model as Hugging Face does: maker/model.');
      const sub = join('models', ...repo.split('/'));
      if (repo === STANDARD.repo && (!p.variant || p.variant === STANDARD.variant)) return { kind: 'model', title: STANDARD.title, sub, parts: STANDARD.parts };
      const list = await asOwner(modelVariants(repo));
      const v = list.find((x) => x.id === p.variant);
      if (!v) throw new ActionError(`Say which size of ${repo}: ${list.map((x) => `${x.id} (${gb(x.bytes)})`).join(', ')}.`);
      return { kind: 'model', title: v.id, sub, parts: v.parts };
    }

    /** The folder the owner named, or the first with room. */
    async function placeFor(w: Wanted, folder?: string): Promise<string> {
      const all = folders();
      if (folder) {
        const hit = all.find((f) => same(f, folder));
        if (!hit) throw new ActionError(`${folder} is no resources folder. There are: ${all.join(', ')}.`);
        return hit;
      }
      const bytes = w.parts.reduce((n, p) => n + p.size, 0);
      for (const f of all) if (!(await mine.short(f, bytes))) return f;
      return all[0];
    }

    ctx.action({
      name: 'resources.list',
      description: 'The models and offline archives in AtlasOS\'s resources folders, which are in use, the free space there, and the downloads going on. `standard` is the model AtlasOS recommends.',
      handler: async () => {
        const c = cfg();
        const places = await Promise.all(folders().map(async (path, i) => {
          const [free, models, archives] = await Promise.all([freeBytes(path), findModels([join(path, 'models')]), archivesIn(join(path, 'knowledge'))]);
          return {
            path, own: i === 0, freeBytes: free ?? null,
            models: models.map((m) => ({ ...m, used: same(m.path, c.providers.local.file ?? '') })),
            archives: archives.map((a) => ({ ...a, used: (c.knowledge.sources ?? []).some((s) => s.enabled !== false && same(s.path, a.path)) })),
          };
        }));
        const part = STANDARD.parts[1].name;
        return {
          folders: places, downloads: mine.list(),
          standard: {
            repo: STANDARD.repo, variant: STANDARD.variant, title: STANDARD.title, about: STANDARD.about, bytes: STANDARD.parts.reduce((n, p) => n + p.size, 0),
            there: (c.providers.local.file ?? '').endsWith(part) || places.some((f) => f.models.some((m) => m.path.endsWith(part))),
          },
        } as unknown as Json;
      },
    });

    ctx.action({
      name: 'resources.search',
      description: 'Look for something to download. kind "knowledge": offline archives of the Kiwix library (without a query: the Wikipedias of the language). kind "model": .gguf models at Hugging Face; with `repo` the sizes of that one.',
      params: {
        type: 'object',
        properties: {
          kind: { type: 'string', description: 'model or knowledge', enum: ['model', 'knowledge'] },
          query: { type: 'string', description: 'words to look for' },
          language: { type: 'string', description: 'knowledge: three letters, e.g. deu, eng, fra' },
          repo: { type: 'string', description: 'model: maker/model, to see its sizes' },
        },
        required: ['kind'],
      },
      handler: async (p) => {
        const query = String(p.query ?? '').trim().slice(0, 100);
        if (p.kind === 'knowledge') return (await asOwner(searchArchives(query, String(p.language ?? '')))) as unknown as Json;
        if (p.kind !== 'model') throw new ActionError('"kind" must be model or knowledge.');
        if (p.repo) return (await asOwner(modelVariants(String(p.repo)))).map((v) => ({ id: v.id, bytes: v.bytes, vision: v.vision }));
        if (!query) throw new ActionError('Say what to look for.');
        return (await asOwner(searchModels(query))) as unknown as Json;
      },
    });

    ctx.action({
      name: 'resources.download',
      asks: true,
      description: 'Download a model or an offline archive into the resources folder. It goes on in the background, also after a restart. Without `repo`: the model AtlasOS recommends. Take repo, variant and file from resources.search.',
      params: {
        type: 'object',
        properties: {
          kind: { type: 'string', description: 'model or knowledge', enum: ['model', 'knowledge'] },
          repo: { type: 'string', description: 'model: maker/model at Hugging Face' },
          variant: { type: 'string', description: 'model: which size' },
          file: { type: 'string', description: 'knowledge: category/name.zim' },
          folder: { type: 'string', description: 'which resources folder; left out: the first with enough space' },
        },
        required: ['kind'],
      },
      preview: async (p) => {
        const w = await wanted(p);
        return `${w.title}, ${gb(w.parts.reduce((n, x) => n + x.size, 0))}\nFrom: ${new URL(w.parts[0].url).host}${p.repo ? `, ${String(p.repo)}` : ''}\nInto: ${join(await placeFor(w, p.folder ? String(p.folder) : undefined), w.sub)}`;
      },
      handler: async (p) => {
        const w = await wanted(p);
        const folder = await placeFor(w, p.folder ? String(p.folder) : undefined);
        const j = await mine.start({ kind: w.kind, title: w.title, parts: w.parts, folder, dir: join(folder, w.sub) });
        return { id: j.id, title: j.title, into: j.dir, bytes: j.parts.reduce((n, x) => n + x.size, 0) };
      },
    });

    const id: ParamSchema = { type: 'object', properties: { id: { type: 'string', description: 'id of the download' } }, required: ['id'] };
    ctx.action({ name: 'resources.pause', audience: 'owner', description: 'Pause a download; what is there stays.', params: id, handler: (p) => mine.pause(String(p.id)) });
    ctx.action({ name: 'resources.resume', audience: 'owner', description: 'Go on with a paused or failed download.', params: id, handler: (p) => mine.resume(String(p.id)) });
    ctx.action({ name: 'resources.cancel', audience: 'owner', description: 'End a download and remove what it has fetched; a finished one only leaves the list.', params: id, handler: (p) => mine.cancel(String(p.id)) });
  },
  ready(ctx) {
    for (const d of ['models', 'knowledge']) {
      try { mkdirSync(join(RESOURCES_DIR, d), { recursive: true }); } catch (e) { ctx.log.warn(`the resources folder could not be made: ${(e as Error).message}`); }
    }
    jobs?.begin();
  },
});
