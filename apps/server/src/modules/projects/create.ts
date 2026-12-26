// A new project: an empty folder directly in one of the owner's project places. Atlas has it only through the owner's yes
// for that one time (actions.offersOnce), and the question names the full path.
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Json } from '@atlas/protocol';
import { ActionError } from '../../kernel/actions.ts';
import type { ActionDef, Caller, Params } from '../../kernel/actions.ts';
import { DATA_DIR } from '../../kernel/config.ts';
import type { PlaceConfig } from '../../kernel/config.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { GuardError, onRequestMessage, opensOnRequest, PlaceGuard } from '../files/guard.ts';
import type { Engine } from './engine.ts';
import { plain } from './util.ts';
import { skipDir } from './walk.ts';

const NAME_MAX = 80;
/** names Windows keeps for devices, also with an ending; refused everywhere, a project may move to another computer */
const DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i;

/** The folder name as it will be, or why it cannot be one. Invisible characters are refused: the owner must see what they allow. */
export function folderName(input: Json | undefined): string {
  const name = typeof input === 'string' ? input.trim() : '';
  if (!name) throw new ActionError('The new project needs a name.');
  if (name.length > NAME_MAX) throw new ActionError(`The name is too long; at most ${NAME_MAX} characters.`);
  if (/[\\/:*?"<>|]|\p{C}|\p{Zl}|\p{Zp}/u.test(name)) throw new ActionError('The name must be a plain folder name, without a path or special characters.');
  if (name.startsWith('.') || name.endsWith('.')) throw new ActionError('The name must not begin or end with a dot.');
  if (DEVICE.test(name)) throw new ActionError(`"${name}" is a name Windows keeps for itself. Choose another one.`);
  if (skipDir(name)) throw new ActionError(`AtlasOS does not take a folder called "${name}" for a project. Choose another name.`);
  return name;
}

export function createProject(ctx: ModuleContext, engine: Engine): ActionDef {
  const guard = new PlaceGuard<PlaceConfig>(() => ctx.config.value.places, () => [DATA_DIR], (real) => ctx.use('policy')?.zoneOf(real));

  function placeFor(ref: Json | undefined): PlaceConfig {
    const all = ctx.config.value.places.filter((p) => p.kind === 'projects');
    const names = (list: PlaceConfig[]) => list.map((p) => p.name).join(', ');
    const want = typeof ref === 'string' ? ref.trim().toLowerCase() : '';
    if (want) {
      const hit = all.find((p) => p.id.toLowerCase() === want) ?? all.find((p) => p.name.toLowerCase() === want);
      if (!hit) throw new ActionError(`There is no place for projects called "${ref}". There are: ${names(all) || 'none'}.`);
      if (hit.machine) throw new ActionError(`"${hit.name}" is on another machine. New project folders are made on this computer only.`);
      return hit;
    }
    const open = all.filter((p) => !p.machine && p.zone === 'work');
    if (open.length === 1) return open[0];
    throw new ActionError(open.length ? `Say in which place: ${names(open)}.` : 'No place on this computer is open for new projects. The owner can add one in Settings → Folders.');
  }

  /** Everything is checked twice: before the owner is asked, and again after their yes. */
  async function plan(params: Params, caller: Caller): Promise<{ name: string; place: PlaceConfig; path: string }> {
    const name = folderName(params.name);
    const place = placeFor(params.place);
    const who = caller.via ?? caller.kind;
    try {
      const at = await guard.resolve(join(place.path, name), { follow: false, write: true, caller: who });
      // the policy can know a stricter zone than the place's own
      const { zone } = await guard.zoneAt(at.real);
      if (zone === 'read') throw new ActionError(`"${place.name}" is read-only.`);
      if (zone === 'request' && !opensOnRequest(who)) throw new ActionError(onRequestMessage(at.path, place.name));
      const there = (await readdir(place.path)).find((n) => n.toLowerCase() === name.toLowerCase());
      if (there) throw new ActionError(`"${there}" already exists in ${place.name}. Nothing was made.`);
      return { name, place, path: at.path };
    } catch (e) {
      if (e instanceof ActionError) throw e;
      if (e instanceof GuardError) throw new ActionError(e.message);
      throw new ActionError(`The place "${place.name}" cannot be read: ${plain(e)}.`);
    }
  }

  return {
    name: 'project.create',
    description: 'Create an empty folder for a new project. It lies directly in one of the owner\'s places for projects and is a project of its own right away; the result has its id and path.',
    audience: 'owner',
    params: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'name of the folder, not a path' },
        place: { type: 'string', description: 'name or id of the place; omit when there is only one' },
      },
      required: ['name'],
    },
    preview: async (params, caller) => {
      const { path, place } = await plan(params, caller);
      return `${path}\n\nA new, empty folder in "${place.name}". Nothing else is changed.`;
    },
    handler: async (params, caller) => {
      const { name, place, path } = await plan(params, caller);
      try {
        // not recursive: a place that is gone is not made anew, and nothing that exists is taken over
        await mkdir(path);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new ActionError(`"${name}" already exists in ${place.name}. Nothing was made.`);
        throw new ActionError(`The folder could not be made: ${plain(e)}.`);
      }
      const found = () => [...engine.projects.values()].find((p) => p.place.id === place.id && p.folder === name);
      // a scan that was already running may have listed the place before the folder was there; the next one has it
      for (let i = 0; i < 2 && !found(); i++) await engine.scanPlace(place, 'light').catch((e) => ctx.log.warn(`scan of ${place.path} failed:`, plain(e)));
      const p = found();
      return { path, place: place.id, ...(p ? { id: p.id, project: p.key } : { note: 'The folder is there; it shows up as a project in a moment.' }) };
    },
  };
}
