// Apps and machines: hosted apps on the map, the app supervisor (start, stop, health, logs, GPU arbitration),
// machine stats and remote machine reachability.
import type { Json } from '@atlas/protocol';
import { defineModule } from '../../kernel/module.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { ActionError } from '../../kernel/actions.ts';
import type { Params } from '../../kernel/actions.ts';
import type { Supervisor } from '../../kernel/services.ts';
import { AppSupervisor } from './supervisor.ts';
import { detectApps } from './detect.ts';
import type { Suggestion } from './detect.ts';
import { entryFor, withProcfile } from './procfile.ts';
import { Through } from './through.ts';
import { sendFile } from '../files/content.ts';

const instances = new WeakMap<ModuleContext, { apps: AppSupervisor; settle: () => void }>();

const appParam = { app: { type: 'string' as const, description: 'app id (e.g. comfyui or app:comfyui) or name' } };

export default defineModule({
  id: 'apps',
  name: 'Apps and machines',
  description: 'Starts, stops and health-checks hosted apps, shares the GPU between them, and measures the machines.',
  order: 30,
  setup(ctx) {
    const apps = new AppSupervisor(ctx);
    let settle = () => {};
    const settled = new Promise<void>((r) => { settle = r; });
    instances.set(ctx, { apps, settle });
    const by = (kind: string) => (kind === 'core' ? 'core' : kind === 'owner' ? 'owner' : 'system') as 'owner' | 'core' | 'system';

    const service: Supervisor = {
      async start(app) {
        const r = await apps.start(app, 'system');
        if (r.done) await r.done;
      },
      async stop(app) {
        await apps.stop(app, 'system');
      },
      gpuHolder: (except) => apps.gpuHolder(except),
      settled: () => settled,
      reload: () => apps.loadDefs(),
      look: (app) => apps.look(app),
    };
    ctx.provide('supervisor', service);
    ctx.http.guests = new Through({ access: () => ctx.use('access'), apps: () => apps.guests(), ports: () => ctx.http.ports() });

    ctx.action({
      name: 'app.list',
      description: 'List the hosted apps: id, name, state (running/stopped/starting/stopping), address, health, whether it uses the GPU, machine.',
      handler: () => apps.list() as unknown as Json,
    });
    ctx.action({
      name: 'app.start',
      asks: true,
      description: 'Start a hosted app (e.g. ComfyUI). If another app holds the GPU, the owner is asked first; the local model makes room by itself.',
      params: { type: 'object', properties: appParam, required: ['app'] },
      handler: async (p, caller) => {
        const r = await apps.start(String(p.app), by(caller.kind), caller.kind !== 'service');
        return { status: r.status, message: r.message, question: r.question ?? null };
      },
    });
    ctx.action({
      name: 'app.stop',
      asks: true,
      description: 'Stop a hosted app (with its stop command, or by ending its processes).',
      params: { type: 'object', properties: appParam, required: ['app'] },
      handler: (p, caller) => apps.stop(String(p.app), by(caller.kind)),
    });
    ctx.action({
      name: 'app.open',
      description: 'Open a hosted app in the browser.',
      params: { type: 'object', properties: appParam, required: ['app'] },
      handler: (p, caller) => apps.open(String(p.app), caller.kind !== 'owner'),
    });
    ctx.action({
      name: 'app.logs',
      description: 'The last output lines of an app started by AtlasOS.',
      params: { type: 'object', properties: { ...appParam, lines: { type: 'number', description: 'how many lines (default 200)' } }, required: ['app'] },
      handler: (p) => apps.logs(String(p.app), Number(p.lines ?? 200)) as unknown as Json,
    });
    ctx.action({
      name: 'app.test',
      description: 'Check once whether an app answers at its address and explain the result in plain words. With url (and health) instead of app, tests an address before it is saved (owner only: Atlas tests a configured app by its id).',
      params: {
        type: 'object',
        properties: {
          ...appParam,
          url: { type: 'string', description: 'address to test instead of the saved one (owner only)' },
          health: { type: 'string', description: 'health path to test, e.g. /health (owner only)' },
        },
      },
      handler: async (p, caller) => {
        if (!p.app && !p.url) throw new ActionError('"app.test" needs "app" or "url".');
        // an address of its own choosing would let Atlas make the server send requests anywhere
        if ((p.url || p.health) && caller.kind !== 'owner') {
          throw new ActionError('Only the owner can test an address that is not saved. Test a configured app by its id (app), without url or health.');
        }
        return apps.test({ app: p.app ? String(p.app) : undefined, url: p.url ? String(p.url) : undefined, health: p.health ? String(p.health) : undefined });
      },
    });
    /** projects that could be added; each gets a port of its own */
    const fromProjects = async () => {
      const out: Suggestion[] = [];
      for (const t of withProcfile(ctx.store.things.values())) {
        let port: number | undefined;
        try {
          let app = await entryFor(ctx, t.id);
          const used = out.map((s) => Number(new URL(s.app.url!).port));
          if (used.includes(Number(new URL(app.url!).port))) { port = Math.max(...used) + 1; app = await entryFor(ctx, t.id, { port }); }
          out.push({ app, reason: `Project ${t.name}: ${app.start}`, configured: false, running: false });
        } catch { /* is one already, or cannot be */ }
      }
      return out;
    };
    /** the command the owner was shown, by project: only that one is added on Atlas's word */
    const seen = new Map<string, string>();
    const wish = (p: Params) => ({ port: p.port === undefined || p.port === null ? undefined : Number(p.port), name: typeof p.name === 'string' ? p.name : undefined });
    const plan = (p: Params) => entryFor(ctx, String(p.project ?? ''), wish(p));
    ctx.action({
      name: 'app.plan',
      description: 'What a project would be as an app: name, start command from its Procfile, folder and address. Changes nothing.',
      audience: 'owner',
      handover: false,
      params: { type: 'object', properties: { project: { type: 'string', description: 'project name or id' } }, required: ['project'] },
      handler: async (p) => plan(p) as unknown as Json,
    });
    ctx.action({
      name: 'app.add',
      description: 'Add a project of the owner to the launchpad as an app. Its Procfile (line "web: <command>") says how it starts; it gets a port that stays. It is not started yet.',
      audience: 'owner',
      params: {
        type: 'object',
        properties: {
          project: { type: 'string', description: 'project name or id' },
          port: { type: 'number', description: 'only when the owner names one; else a free one is taken' },
          name: { type: 'string', description: 'name on the launchpad; else that of the project' },
        },
        required: ['project'],
      },
      preview: async (p) => {
        const a = await plan(p);
        seen.set(String(p.project), a.start!);
        return `${a.name}\n\nCommand: ${a.start}\nFolder: ${a.cwd}\nAddress: ${a.url}\n\nAtlasOS runs this command whenever the app is started.`;
      },
      handler: async (p, caller) => {
        const a = await plan(p);
        if (caller.via === 'core' && seen.get(String(p.project)) !== a.start) throw new ActionError(`The Procfile of ${a.name} was changed while the owner was asked. Nothing was added; ask again.`);
        const file = ctx.config.file.apps;
        ctx.config.set('apps', [...(Array.isArray(file) ? file : []), a] as unknown as Json);
        return { id: a.id, name: a.name, url: a.url!, start: a.start! };
      },
    });
    ctx.action({
      name: 'app.detect',
      description: 'Look for apps on this machine (projects with a Procfile, ComfyUI folders, local model servers, Ollama) and suggest entries for the apps section.',
      audience: 'owner',
      handler: async () => {
        const c = ctx.config.value;
        return (await detectApps({ apps: c.apps ?? [], localBaseUrl: c.providers.local.baseUrl, localEnabled: c.providers.local.enabled, projects: fromProjects })) as unknown as Json;
      },
    });
    ctx.action({
      name: 'machine.status',
      description: 'CPU, RAM and GPU of this machine (or whether a remote machine is reachable).',
      params: { type: 'object', properties: { machine: { type: 'string', description: 'machine id; default this machine' } } },
      handler: (p) => apps.machineStatus(p.machine ? String(p.machine) : undefined) as unknown as Json,
    });
    ctx.action({
      name: 'limits.get',
      description: 'Usage limits of the agent providers (Claude, Codex) and the local model.',
      handler: () => ctx.store.limits as unknown as Json,
    });

    ctx.http.route('GET', '/api/apps/icon', async (req, reply) => {
      const { app } = req.query as { app?: string };
      const file = app ? apps.icons.file(app.replace(/^app:/, '')) : undefined;
      if (!file) return reply.code(404).send({ ok: false, error: 'This app has no symbol.' });
      return sendFile(req, reply, file);
    });

    ctx.config.onChange((_c, changed) => apps.onConfig(changed));
    ctx.onStop(() => apps.shutdown());
  },
  ready(ctx) {
    const made = instances.get(ctx);
    if (!made) return;
    const { apps, settle } = made;
    // find apps started before a restart, then begin checking; the server does not wait for it
    void apps.recover()
      .catch((e) => ctx.log.warn('remembered apps could not be checked:', (e as Error).message))
      .then(() => { apps.run(); return apps.checkAll(); })
      .finally(settle);
  },
});
