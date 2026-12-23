import type { Caller } from '../../kernel/actions.ts';
// Files and places: drives and places on the map, the file index, and the file actions.
// Everything except fs.browse, fs.list and the pins works only inside registered places.
import { spawn } from 'node:child_process';
import { cp, lstat, readdir, rename, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, resolve, sep } from 'node:path';
import { applyEdits } from '@atlas/protocol';
import type { Json, TextEdit } from '@atlas/protocol';
import { defineModule } from '../../kernel/module.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { ActionError } from '../../kernel/actions.ts';
import type { Handler, Params } from '../../kernel/actions.ts';
import { DATA_DIR, ROOT } from '../../kernel/config.ts';
import type { PlaceConfig } from '../../kernel/config.ts';
import { sendFile } from './content.ts';
import { FileEngine, MIGRATIONS } from './engine.ts';
import { FolderError, listFolder } from './folder.ts';
import { PinError, Pins } from './pins.ts';
import { newId } from '../../kernel/store.ts';
import { GuardError, PlaceGuard, isInside, onRequestMessage, opensOnRequest } from './guard.ts';
import { grep } from './grep.ts';
import { peek, PEEK_CHARS, PEEK_MAX } from './peek.ts';
import { SchematicError, Schematics } from './schematic.ts';
import { part, readText, writeText } from './textfile.ts';
import { BIN, deleteForGood, NoBinError, recycle, RecycleError } from './recycle.ts';

/** Who a file action counts as for "on request" places: an owner action handed to Atlas stays Atlas there. */
const who = (caller: Caller): string => caller.via ?? caller.kind;

const LIST_LIMIT = 5000;
/** time for one folder on the map: on a disk, and on a network drive */
const FOLDER_MS = 8000;
const FOLDER_NETWORK_MS = 4000;
/** a Word file to read in the artifact tile */
const OWNER_PEEK = 200_000;
/** what a model gets of a text file at once */
const PART_CHARS = 4000;
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const same = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

/** Guard failures are answers for the person, not crashes. */
const guarded = (fn: Handler): Handler => async (params, caller) => {
  try {
    return await fn(params, caller);
  } catch (e) {
    if (e instanceof GuardError || e instanceof RecycleError || e instanceof FolderError || e instanceof PinError) throw new ActionError(e.message);
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new ActionError('That file or folder does not exist.');
    if (['EACCES', 'EPERM', 'EBUSY'].includes((e as NodeJS.ErrnoException).code ?? '')) throw new ActionError('The operating system does not allow that. Perhaps a program still uses the file or folder: an editor, a terminal or an agent session.');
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

async function moveAcross(from: string, to: string, tries = 4) {
  try {
    await rename(from, to);
  } catch (e) {
    // a git status or a virus scan that is just looking is gone a moment later
    if (tries > 1 && ['EPERM', 'EBUSY', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')) {
      await new Promise((r) => setTimeout(r, 250));
      return moveAcross(from, to, tries - 1);
    }
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
    await cp(from, to, { recursive: true, errorOnExist: true, force: false });
    await rm(from, { recursive: true, force: true });
  }
}

/** A full path as the owner's screen gives it. `C:` is the drive, not the current folder on it. */
function fullPath(input: Json | undefined): string {
  const raw = str(input).trim();
  if (!raw || raw.includes('\0') || /^[\\/]{2}[.?][\\/]/.test(raw)) throw new ActionError('That path is not valid.');
  if (process.platform === 'win32' && /^[A-Za-z]:$/.test(raw)) return raw + sep;
  if (!isAbsolute(raw)) throw new ActionError('Give the full path of the folder.');
  return resolve(raw);
}

let current: FileEngine | undefined;

export default defineModule({
  id: 'files',
  name: 'Files and places',
  description: 'Drives and places on the map, the file index, search, preview and file actions.',
  order: 20,
  setup(ctx: ModuleContext) {
    ctx.db.migrate('files', MIGRATIONS);
    const engine = (current = new FileEngine(ctx, () => closedFor('system') ?? (() => false)));
    const pins = new Pins(ctx, engine);
    engine.onShown = () => pins.publish();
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
    // asked through the engine, so that a dead share gets one question from everybody together
    ctx.config.askWith?.((path) => engine.exists(path));
    ctx.config.onChange((c, changed) => {
      if (changed.includes('places') || changed.includes('machine')) void engine.sync(c.places).catch((e) => ctx.log.error('places could not be applied', e));
      else if (changed.includes('machines') || changed.includes('map')) engine.refresh();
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

    // ── the map: any folder of this machine, and what is pinned ──

    ctx.action({
      name: 'fs.list',
      description: 'List any folder of this machine for the map: names, sizes and dates, no contents.',
      audience: 'owner',
      handover: false, // the whole machine, also outside the places: only for the owner's own screen
      params: {
        type: 'object',
        properties: { path: { type: 'string', description: 'full path of the folder' }, hidden: { type: 'boolean', description: 'also list hidden entries' } },
        required: ['path'],
      },
      handler: guarded(async (p) => {
        const path = fullPath(p.path);
        const network = engine.isNetwork(path);
        if (!(await engine.answers(path))) throw new ActionError(`The drive of ${path} does not answer right now.`);
        try {
          return (await listFolder(path, {
            hidden: p.hidden === true, ms: network ? FOLDER_NETWORK_MS : FOLDER_MS, drive: network ? engine.mountOf(path) : undefined, closed: [resolve(DATA_DIR)], mounts: engine.networkMounts(),
          })) as unknown as Json;
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'ENOTDIR') throw new ActionError(`${path} is a file, not a folder.`);
          if (['EACCES', 'EPERM'].includes((e as NodeJS.ErrnoException).code ?? '')) throw new ActionError(`The operating system does not let AtlasOS look into ${path}.`);
          throw e;
        }
      }),
    });

    ctx.action({
      name: 'map.pin',
      description: 'Pin a folder of this machine, so it is always large on the map. It need not be a place, and pinning opens none of its contents.',
      audience: 'owner',
      params: {
        type: 'object',
        properties: { path: { type: 'string', description: 'full path of the folder' }, name: { type: 'string', description: 'name on the map; default: the name of the place, project or folder' } },
        required: ['path'],
      },
      preview: (p) => `The folder ${fullPath(p.path)} is pinned to the map.`,
      handler: guarded(async (p) => ({ pin: await pins.pin(fullPath(p.path), str(p.name).trim() || undefined) })),
    });

    ctx.action({
      name: 'map.unpin',
      description: 'Take a pinned folder off the map again. The folder itself stays as it is.',
      audience: 'owner',
      params: { type: 'object', properties: { path: { type: 'string', description: 'full path of the pinned folder' } }, required: ['path'] },
      preview: (p) => `The folder ${fullPath(p.path)} is no longer pinned to the map. The folder itself stays as it is.`,
      handler: guarded((p) => ({ unpinned: pins.unpin(fullPath(p.path)) })),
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
        const chars = Math.min(Math.max(Math.floor(Number(p.chars)) || PEEK_CHARS, 1), who(caller) === 'owner' ? OWNER_PEEK : PEEK_MAX);
        const r = await peek(real, st.size, chars);
        return { path, name: basename(path), size: st.size, modified: Math.round(st.mtimeMs), ...r };
      }),
    });

    ctx.action({
      name: 'file.read',
      description: 'Read a text file of a place exactly as it is, in parts of whole lines. Read a file with this before proposing changes with file.propose.',
      params: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'full path of the file' },
          from: { type: 'number', description: 'first line, default 1' },
          version: { type: 'string', description: 'version the caller already has; when it is still the same, no text comes back (owner only)' },
        },
        required: ['path'],
      },
      handler: guarded(async (p, caller) => {
        const { real, path } = await guard.resolve(p.path, { caller: who(caller) });
        refuseOwn(caller, real);
        if (!(await stat(real)).isFile()) throw new ActionError('That is a folder, not a file. Use file.list for a folder.');
        const r = await readText(real);
        const facts = { path, name: basename(path), size: r.size, modified: r.modified };
        if ('reason' in r) return { ...facts, reason: r.reason };
        const locked = r.fixed ?? (await guard.resolve(path, { write: true, caller: who(caller) }).then(() => undefined, (e: Error) => e.message));
        if (who(caller) !== 'owner') return { ...facts, ...part(r.text, Number(p.from) || 1, PART_CHARS), ...(locked ? { readOnly: locked } : {}) };
        if (p.version && p.version === r.version) return { ...facts, version: r.version, same: true };
        return { ...facts, version: r.version, text: r.text, ...(locked ? { readOnly: locked } : {}) };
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

    // ── changing: owner only, never in a read zone, delete goes to the recycle bin ──

    /** Atlas often says "/demo" for a folder right in a place. Where nothing has that path and exactly one place holds that
     *  name, this is meant; the owner sees the full path before saying yes. */
    async function meant(input: Json | undefined, caller: Caller): Promise<Json | undefined> {
      const text = str(input).trim();
      const name = text.replace(/^[\\/]+|[\\/]+$/g, '');
      if (who(caller) !== 'core' || !name || /^\.{1,2}([\\/]|$)|:/.test(name)) return input;
      const there = (p: string) => lstat(p).then(() => true, () => false);
      if (isAbsolute(text) && (await there(text))) return input;
      const found: string[] = [];
      for (const p of ctx.config.value.places) if (!p.machine && (await there(join(resolve(p.path), name)))) found.push(join(resolve(p.path), name));
      if (found.length === 1) return found[0];
      const folders = ctx.config.value.places.filter((p) => !p.machine).map((p) => resolve(p.path)).join(', ');
      if (found.length) throw new ActionError(`"${text}" could be any of: ${found.join(', ')}. Give the full path.`);
      throw new ActionError(`There is no "${text}". Give the full path; the places are: ${folders}.`);
    }
    /** For the owner's yes to Atlas: the full path, what is in the folder, and who still works there. */
    async function describe(path: string, then: string): Promise<string> {
      const dir = (await lstat(path)).isDirectory();
      let files = 0;
      if (dir) {
        const left = [path];
        while (left.length && files < 10_000) {
          const at = left.pop()!;
          for (const e of await readdir(at, { withFileTypes: true }).catch(() => [])) if (e.isDirectory()) left.push(join(at, e.name)); else files++;
        }
      }
      const busy = [...ctx.store.sessions.values()].filter((s) => ['starting', 'running', 'waiting', 'idle'].includes(s.state) && s.cwd && isInside(path, resolve(s.cwd)));
      return [
        `${dir ? 'Folder' : 'File'}: ${path}${dir ? ` (${files >= 10_000 ? 'more than 10,000' : files} file${files === 1 ? '' : 's'}, hidden ones included)` : ''}`, then,
        ...(busy.length ? [`Still open there: ${busy.slice(0, 3).map((s) => `"${s.title}"`).join(', ')}${busy.length > 3 ? ` and ${busy.length - 3} more` : ''}.`] : []),
      ].join('\n');
    }
    /** Take something away from where it is, while AtlasOS itself does not hold it open. */
    const away = <T>(from: string, take: () => Promise<T>): Promise<T> => {
      const projects = ctx.use('projects');
      return projects?.unwatched ? projects.unwatched(from, take) : take();
    };
    const move = (from: string, to: string) => away(from, () => moveAcross(from, to));
    const previewed = (fn: (p: Params, caller: Caller) => Promise<string>) => async (p: Params, caller: Caller) => (await guarded(fn)(p, caller)) as string;

    ctx.action({
      name: 'file.write',
      description: 'Save the text of a file that exists. `version` is the one file.read gave; when the file was changed meanwhile, nothing is saved and the answer says so (saved: false). Refused in read-only places.',
      audience: 'owner',
      handover: false, // Atlas proposes (file.propose), the owner saves
      params: {
        type: 'object',
        properties: { path: { type: 'string', description: 'full path' }, text: { type: 'string', description: 'the whole text' }, version: { type: 'string', description: 'version that was read' } },
        required: ['path', 'text', 'version'],
      },
      handler: guarded(async (p, caller) => {
        const { real, path, place } = await guard.resolve(p.path, { write: true, caller: who(caller) });
        const now = await readText(real);
        if ('reason' in now || now.fixed) throw new ActionError(`${basename(path)} was not saved. ${'reason' in now ? now.reason : now.fixed}`);
        const r = await writeText(real, str(p.text), str(p.version));
        if (r.saved) await engine.touch(path, place.id);
        return { path, ...r };
      }),
    });

    ctx.action({
      name: 'file.propose',
      description: 'Propose changes to a text file: the owner sees old and new side by side in the artifact tile and accepts or discards them. Nothing is saved before that. Read the file with file.read first.',
      params: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'full path of the file' },
          edits: {
            type: 'array', description: 'the pieces to replace',
            items: {
              type: 'object',
              properties: { old: { type: 'string', description: 'piece of the file, copied exactly, whole lines; empty: add at the end' }, new: { type: 'string', description: 'what stands there instead' } },
              required: ['old', 'new'],
            },
          },
          note: { type: 'string', description: 'one short sentence: what changes and why' },
        },
        required: ['path', 'edits'],
      },
      handler: guarded(async (p, caller) => {
        if (caller.kind === 'agent') throw new ActionError('This is how Atlas proposes changes. Edit the file in your project yourself.');
        const { real, path } = await guard.resolve(p.path, { write: true, caller: who(caller) });
        const now = await readText(real);
        if ('reason' in now || now.fixed) throw new ActionError('reason' in now ? now.reason : now.fixed!);
        const edits: TextEdit[] = (Array.isArray(p.edits) ? p.edits : []).map((e) => {
          const x = e && typeof e === 'object' && !Array.isArray(e) ? e : {};
          return { old: str(x.old), new: str(x.new) };
        });
        if (!edits.length) throw new ActionError('"edits" needs at least one { old, new }.');
        const r = applyEdits(now.text, edits);
        if ('problem' in r) throw new ActionError(`${r.problem} Read the file again with file.read and copy the piece exactly.`);
        ctx.store.ui({ c: 'artifact', artifact: { kind: 'file', path, proposal: { id: newId('pr'), edits, ...(str(p.note) ? { note: str(p.note).slice(0, 300) } : {}) } } });
        return { proposed: path, note: 'The owner sees the change now and accepts or discards it. It is not saved yet.' };
      }),
    });

    ctx.action({
      name: 'file.rename',
      description: 'Rename a file or folder inside a place (new name only, same folder). Refused in read-only places.',
      audience: 'owner',
      params: { type: 'object', properties: { path: { type: 'string', description: 'full path' }, name: { type: 'string', description: 'new name without folder' } }, required: ['path', 'name'] },
      preview: previewed(async (p, caller) => describe((await guard.resolve(await meant(p.path, caller), { follow: false, write: true, caller: who(caller) })).path, `New name: ${str(p.name)}`)),
      handler: guarded(async (p, caller) => {
        const name = str(p.name).trim();
        if (!name || name === '.' || name === '..' || /[\\/:*?"<>|\0]/.test(name)) throw new ActionError('The new name must be a plain file name without folders or special characters.');
        const src = await guard.resolve(await meant(p.path, caller), { follow: false, write: true, caller: who(caller) });
        const target = join(dirname(src.path), name);
        await guard.resolve(target, { follow: false, write: true, caller: who(caller) });
        if (!same(target, src.path) && (await lstat(target).then(() => true, () => false))) throw new ActionError(`"${name}" already exists in that folder.`);
        const wasDir = (await lstat(src.path)).isDirectory();
        await move(src.path, target);
        engine.forget(src.path, src.place.id);
        if (wasDir) await engine.addTree(target, src.place.id); else await engine.touch(target, src.place.id);
        return { path: target };
      }),
    });

    ctx.action({
      name: 'file.move',
      description: 'Move a file or folder to another folder of a place (or to a new full path). Nothing is overwritten.',
      audience: 'owner',
      params: { type: 'object', properties: { path: { type: 'string', description: 'full path' }, to: { type: 'string', description: 'destination folder, or the new full path' } }, required: ['path', 'to'] },
      preview: previewed(async (p, caller) => describe((await guard.resolve(await meant(p.path, caller), { follow: false, write: true, caller: who(caller) })).path, `Moves to: ${str(p.to)}`)),
      handler: guarded(async (p, caller) => {
        const src = await guard.resolve(await meant(p.path, caller), { follow: false, write: true, caller: who(caller) });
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
        await move(src.path, placed.path);
        engine.forget(src.path, src.place.id);
        if (wasDir) await engine.addTree(placed.path, placed.place.id); else await engine.touch(placed.path, placed.place.id);
        return { path: placed.path };
      }),
    });

    ctx.action({
      name: 'file.delete',
      description: 'Delete a file or folder of a place: it goes to the recycle bin of the system. Where that is not possible, the owner is asked once more before it is deleted for good.',
      audience: 'owner',
      params: { type: 'object', properties: { path: { type: 'string', description: 'full path' } }, required: ['path'] },
      preview: previewed(async (p, caller) => describe((await guard.resolve(await meant(p.path, caller), { follow: false, write: true, caller: who(caller) })).path, `It goes to ${BIN} and can be restored from there. If that is not possible, you are asked again.`)),
      handler: guarded(async (p, caller) => {
        const src = await guard.resolve(await meant(p.path, caller), { follow: false, write: true, caller: who(caller) });
        await lstat(src.path);
        let kept: string | undefined;
        try {
          kept = await away(src.path, () => recycle(src.path));
        } catch (e) {
          if (!(e instanceof NoBinError)) throw e;
          // whoever asked for it, also the owner in Files: gone for good takes a second yes
          const text = await describe(src.path, `${e.message} It would be deleted for good and could NOT be restored.`);
          await ctx.actions.confirm('file.delete', 'Delete a file or folder for good', { path: src.path, forever: true }, undefined, { preview: text, yes: 'Delete for good', no: 'Keep it' })
            .catch((no: Error) => { throw new ActionError(`Nothing was deleted. ${e.message} ${no.message}`); });
          const again = await guard.resolve(src.path, { follow: false, write: true, caller: who(caller) });
          if (again.real !== src.real) throw new ActionError('Nothing was deleted: something else is at that path now.');
          await away(src.path, () => deleteForGood(src.path));
        }
        engine.forget(src.path, src.place.id);
        return { deleted: src.path, note: kept ? `It is in ${BIN} now and can be restored from there.` : 'Deleted for good, as the owner confirmed. It cannot be restored.' };
      }),
    });

    // ── preview ──

    const schematics = new Schematics(join(DATA_DIR, 'files', 'drawings'), () => engine.roots());
    ctx.http.route('GET', '/api/files/drawing', async (req, reply) => {
      const { path } = req.query as { path?: string };
      try {
        const { real } = await guard.resolve(path);
        if (!/\.kicad_sch$/i.test(real)) return reply.code(400).send({ ok: false, error: 'Only KiCad schematics are drawn.' });
        const svg = await schematics.draw(real);
        const tag = `"${basename(svg, '.svg')}"`;
        reply.header('ETag', tag);
        // the tile asks every few seconds whether the schematic was saved anew
        if (req.headers['if-none-match'] === tag) return reply.header('Cache-Control', 'private, no-cache').code(304).send();
        return await sendFile(req, reply, svg);
      } catch (e) {
        if (e instanceof GuardError) return reply.code(403).send({ ok: false, error: e.message });
        if (e instanceof SchematicError) return reply.code(422).send({ ok: false, error: e.message });
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return reply.code(404).send({ ok: false, error: 'That file does not exist.' });
        throw e;
      }
    });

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
    // a pinned project is known only after the look at its place
    ctx.use('projects')?.onScanned?.(() => current?.onShown?.());
    await current?.start().then(() => ctx.store.clear('files:start')).catch((e) => {
      ctx.log.error('could not start', e);
      ctx.store.notice('Files could not be indexed', (e as Error).message, undefined, { level: 2, key: 'files:start' });
    });
  },
});
