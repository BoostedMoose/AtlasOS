import type { Caller } from '../../kernel/actions.ts';
// Files and places: drives and places on the map, the file index, and the file actions.
// Everything except fs.browse works only inside registered places.
import { spawn } from 'node:child_process';
import { cp, lstat, mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, parse, resolve, sep } from 'node:path';
import type { Json } from '@atlas/protocol';
import { defineModule } from '../../kernel/module.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { ActionError } from '../../kernel/actions.ts';
import type { Handler } from '../../kernel/actions.ts';
import { DATA_DIR, ROOT } from '../../kernel/config.ts';
import type { PlaceConfig } from '../../kernel/config.ts';
import { sendFile } from './content.ts';
import { FileEngine, MIGRATIONS } from './engine.ts';
import { GuardError, PlaceGuard, isInside, onRequestMessage, opensOnRequest } from './guard.ts';
import { grep } from './grep.ts';
import { peek, PEEK_CHARS, PEEK_MAX } from './peek.ts';

/** Who a file action counts as for "on request" places: an owner action handed to Atlas stays Atlas there. */
const who = (caller: Caller): string => caller.via ?? caller.kind;

const LIST_LIMIT = 5000;
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const same = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

/** Guard failures are answers for the person, not crashes. */
const guarded = (fn: Handler): Handler => async (params, caller) => {
  try {
    return await fn(params, caller);
  } catch (e) {
    if (e instanceof GuardError) throw new ActionError(e.message);
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new ActionError('That file or folder does not exist.');
    if ((e as NodeJS.ErrnoException).code === 'EACCES' || (e as NodeJS.ErrnoException).code === 'EPERM') throw new ActionError('The operating system does not allow that.');
    throw e;
  }
};

async function runDetached(command: string, args: string[], shell: boolean): Promise<void> {
  await new Promise<void>((done, fail) => {
    const child = spawn(command, args, { shell, detached: true, stdio: 'ignore', windowsHide: true });
    const timer = setTimeout(() => { child.unref(); done(); }, 1500);
    child.on('error', (e) => { clearTimeout(timer); fail(e); });
    child.on('exit', (code) => { clearTimeout(timer); child.unref(); code && shell ? fail(new Error(`exit code ${code}`)) : done(); });
  });
}

/** `{path}` of the editor command, made safe for the shell it runs in. */
export function editorCommand(template: string, path: string): string {
  const safe = process.platform === 'win32' ? path.replace(/"/g, '') : path.replace(/(["\\$`])/g, '\\$1');
  return template.replace(/\{path\}/g, safe);
}

async function moveAcross(from: string, to: string) {
  try {
    await rename(from, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
    await cp(from, to, { recursive: true, errorOnExist: true, force: false });
    await rm(from, { recursive: true, force: true });
  }
}

let current: FileEngine | undefined;

export default defineModule({
  id: 'files',
  name: 'Files and places',
  description: 'Drives and places on the map, the file index, search, preview and file actions.',
  order: 20,
  setup(ctx: ModuleContext) {
    ctx.db.migrate('files', MIGRATIONS);
    const engine = (current = new FileEngine(ctx));
    const guard = new PlaceGuard<PlaceConfig>(() => ctx.config.value.places, () => [resolve(DATA_DIR)], (real) => ctx.use('policy')?.zoneOf(real));

    /** Zone of a folder without touching the disk: the policy's (which knows deeper zones), else the deepest place. */
    function zoneOfDir(dir: string): string {
      const z = ctx.use('policy')?.zoneOf(dir);
      if (z && z !== 'outside') return z;
      let best: PlaceConfig | undefined;
      for (const p of ctx.config.value.places) {
        if (isInside(resolve(p.path), dir) && (!best || resolve(p.path).length > resolve(best.path).length)) best = p;
      }
      return best?.zone ?? 'outside';
    }
    /** For a caller other than the owner: whether a file lies in an "on request" place (cached per folder). */
    function closedFor(caller: string): ((file: string) => boolean) | undefined {
      if (opensOnRequest(caller)) return undefined;
      const seen = new Map<string, boolean>();
      return (file) => {
        const dir = dirname(file);
        let closed = seen.get(dir);
        if (closed === undefined) { closed = zoneOfDir(dir) === 'request' || (caller === 'service' && isInside(ROOT, dir)); seen.set(dir, closed); }
        return closed;
      };
    }

    /** AtlasOS's own folder holds the rules, the settings and its memory: connected services never look in there. */
    function refuseOwn(caller: Caller, real: string) {
      if (caller.kind === 'service' && isInside(ROOT, real)) throw new GuardError('That folder belongs to AtlasOS itself and is not open to connected services.');
    }

    ctx.onStop(() => engine.stop());
    ctx.config.onChange((c, changed) => {
      if (changed.includes('places') || changed.includes('machine')) void engine.sync(c.places).catch((e) => ctx.log.error('places could not be applied', e));
    });

    // ── folder picker for Settings ──

    ctx.action({
      name: 'fs.browse',
      description: 'List the sub-folders of any folder on this machine (folder picker for Settings). Without a path: the drive roots.',
      audience: 'owner',
      params: { type: 'object', properties: { path: { type: 'string', description: 'folder to list; empty for the drive roots' } } },
      handler: guarded(async (p) => {
        const roots = engine.roots().map((m) => ({ name: m, path: process.platform === 'win32' && /^[A-Za-z]:$/.test(m) ? m + sep : m }));
        if (process.platform !== 'win32' && !roots.some((r) => r.path === '/')) roots.unshift({ name: '/', path: '/' });
        const home = homedir();
        if (!roots.some((r) => same(r.path, home))) roots.push({ name: 'Home', path: home });
        let raw = str(p.path).trim();
        if (!raw) return { path: '', parent: null, entries: roots.map((r) => ({ name: r.name, path: r.path, dir: true })), roots };
        if (/^[A-Za-z]:$/.test(raw)) raw += sep;
        const path = resolve(raw);
        let list;
        try { list = await readdir(path, { withFileTypes: true }); } catch (e) {
          const code = (e as NodeJS.ErrnoException).code;
          throw new ActionError(code === 'ENOENT' ? `The folder ${path} does not exist.` : code === 'ENOTDIR' ? `${path} is a file, not a folder.` : `The folder ${path} cannot be opened (${code ?? 'error'}).`);
        }
        const entries: { name: string; path: string; dir: boolean }[] = [];
        for (const d of list) {
          let dir = d.isDirectory();
          if (!dir && d.isSymbolicLink()) dir = await stat(join(path, d.name)).then((s) => s.isDirectory(), () => false);
          if (dir) entries.push({ name: d.name, path: join(path, d.name), dir: true });
        }
        entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
        const up = dirname(path);
        const parent = up === path || parse(path).root === path ? '' : up;
        return { path, parent, entries, roots } as unknown as Json;
      }),
    });

    // ── reading ──

    ctx.action({
      name: 'file.list',
      description: 'List a folder inside a registered place: name, path, folder or file, size, modified. Places that are "on request" are open only to the owner.',
      params: { type: 'object', properties: { path: { type: 'string', description: 'absolute path of the folder' } }, required: ['path'] },
      handler: guarded(async (p, caller) => {
        const { real, path } = await guard.resolve(p.path, { caller: who(caller) });
        refuseOwn(caller, real);
        const list = await readdir(real, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
          if (e.code === 'ENOTDIR') throw new ActionError('That is a file, not a folder. Use file.open to open it.');
          throw e;
        });
        const entries: { name: string; path: string; dir: boolean; size: number; modified: number }[] = [];
        for (let i = 0; i < Math.min(list.length, LIST_LIMIT); i += 32) {
          const chunk = list.slice(i, i + 32);
          const stats = await Promise.all(chunk.map((d) => stat(join(real, d.name)).catch(() => lstat(join(real, d.name)).catch(() => null))));
          chunk.forEach((d, k) => {
            const st = stats[k];
            if (st) entries.push({ name: d.name, path: join(path, d.name), dir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, modified: Math.round(st.mtimeMs) });
          });
        }
        entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
        return { path, entries, truncated: list.length > LIST_LIMIT } as unknown as Json;
      }),
    });

    ctx.action({
      name: 'file.search',
      description: 'Find files and folders by name in the index of all places (every word must appear in the name). Places that are "on request" are searched only for the owner.',
      params: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'words of the file name' },
          place: { type: 'string', description: 'limit to one place (id or name)' },
          limit: { type: 'number', description: 'most results, default 50' },
        },
        required: ['query'],
      },
      handler: (p, caller) => {
        let place: string | undefined;
        if (str(p.place)) {
          place = engine.placeId(str(p.place));
          if (!place) throw new ActionError(`There is no place "${str(p.place)}".`);
        }
        const limit = Number(p.limit) || 50;
        const closed = closedFor(who(caller));
        if (!closed) return engine.search(str(p.query), { place, limit }) as unknown as Json;
        // Atlas and agents: places that are "on request" (and deeper zones of that kind) are left out
        const places = ctx.config.value.places;
        const wanted = place ? places.find((x) => x.id === place) : undefined;
        if (wanted && zoneOfDir(resolve(wanted.path)) === 'request') throw new ActionError(onRequestMessage(wanted.path, wanted.name));
        const skipPlaces = places.filter((x) => x.zone === 'request').map((x) => x.id);
        const hits = engine.search(str(p.query), { place, limit: Math.min(limit * 2, 500), skipPlaces });
        return hits.filter((h) => !closed(h.path)).slice(0, limit) as unknown as Json;
      },
    });

    ctx.action({
      name: 'file.grep',
      description: 'Search inside file contents under a folder of a registered place (ripgrep). Text is matched literally unless regex is true. Places that are "on request" are searched only for the owner.',
      params: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          path: { type: 'string', description: 'folder or file to search' },
          regex: { type: 'boolean', description: 'treat the query as a regular expression' },
          limit: { type: 'number', description: 'most results, default 100' },
        },
        required: ['query', 'path'],
      },
      handler: guarded(async (p, caller) => {
        const { real } = await guard.resolve(p.path, { caller: who(caller) });
        refuseOwn(caller, real);
        try {
          const r = await grep({ query: str(p.query), path: real, limit: Number(p.limit) || 100, regex: p.regex === true, skip: closedFor(who(caller)) });
          return r.hits as unknown as Json;
        } catch (e) {
          throw new ActionError((e as Error).message);
        }
      }),
    });

    ctx.action({
      name: 'file.peek',
      description: 'The start of a file inside a registered place as text: PDF, Word (docx), OpenDocument (odt) and text files. Places that are "on request" are open only to the owner.',
      params: {
        type: 'object',
        properties: { path: { type: 'string', description: 'absolute path of the file' }, chars: { type: 'number', description: `most characters, default ${PEEK_CHARS}, at most ${PEEK_MAX}` } },
        required: ['path'],
      },
      handler: guarded(async (p, caller) => {
        const { real, path } = await guard.resolve(p.path, { caller: who(caller) });
        refuseOwn(caller, real);
        const st = await stat(real);
        if (!st.isFile()) throw new ActionError('That is a folder, not a file. Use file.list for a folder.');
        const chars = Math.min(Math.max(Math.floor(Number(p.chars)) || PEEK_CHARS, 1), PEEK_MAX);
        const r = await peek(real, st.size, chars);
        return { path, name: basename(path), size: st.size, modified: Math.round(st.mtimeMs), ...r };
      }),
    });

    // ── opening ──

    ctx.action({
      name: 'file.open',
      description: 'Open a file or folder of a registered place in the configured editor (Settings → Folders).',
      params: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      handler: guarded(async (p, caller) => {
        const { real } = await guard.resolve(p.path, { caller: who(caller) });
        const template = ctx.config.value.editor;
        if (!template.includes('{path}')) throw new ActionError('The editor command in Settings → Folders must contain {path}, for example: code "{path}".');
        try {
          await runDetached(editorCommand(template, real), [], true);
        } catch {
          throw new ActionError(`The editor command did not start: ${template}. Check it in Settings → Folders.`);
        }
        return { opened: real };
      }),
    });

    ctx.action({
      name: 'file.reveal',
      description: 'Show a file or folder of a registered place in the system file manager.',
      params: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      handler: guarded(async (p, caller) => {
        const { real } = await guard.resolve(p.path, { caller: who(caller) });
        const isDir = (await stat(real)).isDirectory();
        try {
          if (process.platform === 'win32') await runDetached('explorer.exe', [isDir ? real : `/select,${real}`], false);
          else if (process.platform === 'darwin') await runDetached('open', isDir ? [real] : ['-R', real], false);
          else await runDetached('xdg-open', [isDir ? real : dirname(real)], false);
        } catch {
          throw new ActionError('The file manager could not be started on this machine.');
        }
        return { revealed: real };
      }),
    });

    // ── changing: owner only, never in a read zone, delete goes to the trash ──

    ctx.action({
      name: 'file.rename',
      description: 'Rename a file or folder inside a place (new name only, same folder). Refused in read-only places.',
      audience: 'owner',
      params: { type: 'object', properties: { path: { type: 'string' }, name: { type: 'string', description: 'new name without folder' } }, required: ['path', 'name'] },
      handler: guarded(async (p, caller) => {
        const name = str(p.name).trim();
        if (!name || name === '.' || name === '..' || /[\\/:*?"<>|\0]/.test(name)) throw new ActionError('The new name must be a plain file name without folders or special characters.');
        const src = await guard.resolve(p.path, { follow: false, write: true, caller: who(caller) });
        const target = join(dirname(src.path), name);
        await guard.resolve(target, { follow: false, write: true, caller: who(caller) });
        if (!same(target, src.path) && (await lstat(target).then(() => true, () => false))) throw new ActionError(`"${name}" already exists in that folder.`);
        const wasDir = (await lstat(src.path)).isDirectory();
        await rename(src.path, target);
        engine.forget(src.path, src.place.id);
        if (wasDir) await engine.addTree(target, src.place.id); else await engine.touch(target, src.place.id);
        return { path: target };
      }),
    });

    ctx.action({
      name: 'file.move',
      description: 'Move a file or folder to another folder of a place (or to a new full path). Nothing is overwritten.',
      audience: 'owner',
      params: { type: 'object', properties: { path: { type: 'string' }, to: { type: 'string', description: 'destination folder, or the new full path' } }, required: ['path', 'to'] },
      handler: guarded(async (p, caller) => {
        const src = await guard.resolve(p.path, { follow: false, write: true, caller: who(caller) });
        const dest = await guard.resolve(p.to, { follow: true, write: true, caller: who(caller) }).catch(async (e) => {
          if (e instanceof GuardError && /itself/.test(e.message)) return guard.resolve(p.to, { follow: true });
          throw e;
        });
        if (dest.place.zone === 'read') throw new GuardError(`Place "${dest.place.name}" is read-only. Change its zone in Settings → Folders to allow changes.`);
        const intoFolder = await stat(dest.real).then((s) => s.isDirectory(), () => false);
        const target = intoFolder ? join(dest.path, basename(src.path)) : dest.path;
        const placed = await guard.resolve(target, { follow: false, write: true, caller: who(caller) });
        if (isInside(src.real, placed.real)) throw new ActionError('A folder cannot be moved into itself.');
        if (await lstat(placed.path).then(() => true, () => false)) throw new ActionError(`${placed.path} already exists. Nothing was overwritten.`);
        const wasDir = (await lstat(src.path)).isDirectory();
        await moveAcross(src.path, placed.path);
        engine.forget(src.path, src.place.id);
        if (wasDir) await engine.addTree(placed.path, placed.place.id); else await engine.touch(placed.path, placed.place.id);
        return { path: placed.path };
      }),
    });

    ctx.action({
      name: 'file.delete',
      description: 'Delete a file or folder of a place: it is moved to AtlasOS\'s trash folder, which the answer names.',
      audience: 'owner',
      params: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      handler: guarded(async (p, caller) => {
        const src = await guard.resolve(p.path, { follow: false, write: true, caller: who(caller) });
        await lstat(src.path);
        const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
        const folder = join(ctx.dataDir(), 'trash', `${stamp}-${Math.random().toString(36).slice(2, 6)}`);
        await mkdir(folder, { recursive: true });
        const trashed = join(folder, basename(src.path));
        await moveAcross(src.path, trashed);
        await writeFile(join(folder, 'origin.json'), JSON.stringify({ path: src.path, place: src.place.id, deletedAt: new Date().toISOString() }, null, 2));
        engine.forget(src.path, src.place.id);
        return { trashed, original: src.path, note: `Moved to ${folder}. Move it back to restore it.` };
      }),
    });

    // ── preview ──

    ctx.http.route('GET', '/api/files/content', async (req, reply) => {
      const { path } = req.query as { path?: string };
      try {
        const { real } = await guard.resolve(path);
        return await sendFile(req, reply, real);
      } catch (e) {
        if (e instanceof GuardError) return reply.code(403).send({ ok: false, error: e.message });
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return reply.code(404).send({ ok: false, error: 'That file does not exist.' });
        throw e;
      }
    });
  },

  async ready(ctx: ModuleContext) {
    await current?.start().then(() => ctx.store.clear('files:start')).catch((e) => {
      ctx.log.error('could not start', e);
      ctx.store.notice('Files could not be indexed', (e as Error).message, undefined, { level: 2, key: 'files:start' });
    });
  },
});
