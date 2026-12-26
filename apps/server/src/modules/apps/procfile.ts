// A project that is an app says so itself: `web: <command>` in its Procfile (docs/APPS.md). Here that line is read, and an
// entry for the settings is made of it. The command the owner has confirmed is what runs, not what the file says later.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve, sep } from 'node:path';
import type { Thing } from '@atlas/protocol';
import { ActionError } from '../../kernel/actions.ts';
import type { AppConfig } from '../../kernel/config.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { slug } from '../../kernel/store.ts';
import { skipDir } from '../projects/walk.ts';
import { portOf } from './health.ts';
import { iconLinks, ICON_MAX, pictureType } from './icons.ts';

/** what every agent in a project is told, so that a new app fits without being asked for */
export const APP_CONVENTION = 'If this project is or becomes an app the owner opens in the browser: a `Procfile` in its top folder has the line `web: <command>`, which starts it from there and stays in the foreground; the app takes its port and address from `PORT` and `HOST` with defaults of its own, answers at `/`, names its icon in the page and puts its own name before what it stores in the browser. It must run without AtlasOS: no path or address of it, and the README says how to start it by hand. A project that is no app needs none of this.';

const FILE = 'Procfile';
const COMMAND_MAX = 500;

/** the command of the `web:` line */
export function webCommand(text: string): string | undefined {
  const cmd = /^web[ \t]*:[ \t]*(\S.*)$/m.exec(text.replace(/\r/g, ''))?.[1].trim();
  // the owner has to see what they allow
  return cmd && cmd.length <= COMMAND_MAX && !/[\p{C}\p{Zl}\p{Zp}]/u.test(cmd) ? cmd : undefined;
}

export function commandIn(dir: string): string | undefined {
  const file = join(dir, FILE);
  try { return statSync(file).size <= 64 * 1024 ? webCommand(readFileSync(file, 'utf8')) : undefined; } catch { return undefined; }
}

/** The first thing `look` finds beside an index.html in the project, near the top first. */
function besidePage<T>(dir: string, look: (at: string, html: string) => T | undefined): T | undefined {
  let level = [dir];
  for (let depth = 0; depth < 3 && level.length; depth++) {
    for (const at of level) {
      let html: string;
      try { html = readFileSync(join(at, 'index.html'), 'utf8'); } catch { continue; }
      const found = look(at, html);
      if (found) return found;
    }
    level = level.flatMap((at) => {
      try { return readdirSync(at, { withFileTypes: true }).filter((e) => e.isDirectory() && !skipDir(e.name)).map((e) => join(at, e.name)); } catch { return []; }
    }).slice(0, 200);
  }
  return undefined;
}

/** The symbol a page in the project's folder names, for an app that has not run yet. */
export function iconOnDisk(dir: string): { type: string; body: Buffer } | undefined {
  return besidePage(dir, (at, html) => {
    for (const link of iconLinks(html, 'http://app/')) {
      try {
        const file = realpathSync(join(at, decodeURIComponent(new URL(link).pathname)));
        if (!file.startsWith(realpathSync(dir) + sep) || statSync(file).size > ICON_MAX) continue;
        const body = readFileSync(file), type = pictureType(body);
        if (type) return { type, body };
      } catch { /* not there */ }
    }
    return undefined;
  });
}

/** What the app calls itself on a home screen (its web manifest). */
export function nameOnDisk(dir: string): string | undefined {
  return besidePage(dir, (at) => {
    for (const file of ['manifest.webmanifest', 'manifest.json']) {
      try {
        const m = JSON.parse(readFileSync(join(at, file), 'utf8')) as { short_name?: unknown; name?: unknown };
        const name = [m.short_name, m.name].find((x): x is string => typeof x === 'string' && !!x.trim());
        if (name && !/\p{C}/u.test(name)) return name.trim().slice(0, 40);
      } catch { /* none, or not readable */ }
    }
    return undefined;
  });
}

const FIRST_PORT = 4800;
const free = (port: number) => new Promise<boolean>((done) => {
  const s = createServer().once('error', () => done(false)).listen(port, '127.0.0.1', () => s.close(() => done(true)));
});

/** The entry a project would get in the settings, or why it cannot have one. */
export async function entryFor(ctx: ModuleContext, ref: string, wanted: { port?: number; name?: string } = {}): Promise<AppConfig> {
  const projects = ctx.use('projects');
  const hit = projects?.find?.(ref);
  if (!hit?.thing || hit.tier !== 'exact') throw new ActionError(`There is no project "${ref}".${hit?.candidates.length ? ` Do you mean ${hit.candidates.slice(0, 5).map((t) => t.name).join(', ')}?` : ''}`);
  const project = hit.thing, c = ctx.config.value, dir = projects!.pathOf(project.id);
  if (!dir || slug(String(project.attrs.machine ?? c.machine.id)) !== slug(c.machine.id)) throw new ActionError(`${project.name} is on another machine. AtlasOS starts apps on this computer only; add its address in Settings → Apps.`);
  const start = commandIn(dir);
  if (!start) throw new ActionError(existsSync(join(dir, FILE)) ? `The Procfile of ${project.name} has no usable line "web: <command>".` : `${project.name} has no Procfile. Its top folder needs one with the line "web: <command>" that starts the app.`);
  const has = c.apps.find((a) => a.start && a.cwd && resolve(a.cwd) === resolve(dir)) ?? c.apps.find((a) => a.start && a.project && projects!.resolve(a.project)?.id === project.id);
  if (has) throw new ActionError(`${project.name} is an app already: ${has.name}.`);

  const { port: own, httpsPort } = ctx.http.ports();
  const taken = new Set([own, httpsPort, ...c.apps.map((a) => (a.url && !a.machine ? portOf(a.url) : undefined))]);
  let port = wanted.port;
  if (port !== undefined) {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new ActionError('The port must be a whole number from 1024 to 65535.');
    if (taken.has(port)) throw new ActionError(`Port ${port} belongs to another app or to AtlasOS.`);
  } else {
    port = FIRST_PORT;
    while (taken.has(port) || !(await free(port))) if (++port > FIRST_PORT + 500) throw new ActionError('No free port was found. Name one.');
  }
  const name = wanted.name?.trim() || nameOnDisk(dir) || project.name;
  const ids = new Set(c.apps.map((a) => slug(a.id)));
  let id = slug(name);
  for (let i = 2; ids.has(id); i++) id = `${slug(name)}-${i}`;
  return { id, name, url: `http://127.0.0.1:${port}`, start, cwd: dir, project: String(project.attrs.slug ?? project.name), procfile: true };
}

/** Projects on this computer with a Procfile, by what the last look at them found. */
export const withProcfile = (things: Iterable<Thing>): Thing[] => [...things].filter((t) => t.kind === 'project' && t.attrs.procfile === true);

/** PORT and HOST as the address in the settings has them. */
export function portEnv(url: string | undefined): Record<string, string> {
  const port = url ? portOf(url) : undefined;
  return port ? { PORT: String(port), HOST: '127.0.0.1' } : {};
}
