// Provider "local": a coding agent that runs entirely on the workstation's local model, through the
// localModel service. Its own loop, tools and context management; no external CLI, no network needed.
import { join } from 'node:path';
import { defineModule } from '../../kernel/module.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { ROOT } from '../../kernel/config.ts';
import { THINK_ROOM } from '../../kernel/services.ts';
import type { AgentProvider } from '../../kernel/services.ts';
import { LocalSession } from './agent.ts';
import { commandEnv, detectShell, toolPaths } from './shell.ts';

async function findRipgrep(ctx: ModuleContext): Promise<string | undefined> {
  try {
    const mod = (await import('@vscode/ripgrep')) as { rgPath: string };
    return mod.rgPath;
  } catch (e) {
    ctx.log.warn('ripgrep not found; find_files and search will not work:', (e as Error).message);
    return undefined;
  }
}

function provider(ctx: ModuleContext, rg: string | undefined): AgentProvider {
  const dir = join(ctx.dataDir(), 'sessions');
  return {
    id: 'local',
    name: 'Local agent',
    options: { think: true },
    refuseModel(model) {
      if (!model) return undefined;
      const info = ctx.use('localModel')?.info?.();
      if (info?.models?.includes(model) || info?.model === model) return undefined;
      return `The local model server has only ${info?.models?.join(', ') || info?.model || 'no model'} loaded. Load another model there first.`;
    },
    async refuseImages(_images, model) {
      const info = ctx.use('localModel')?.info?.();
      const m = model && info?.models?.includes(model) ? model : info?.model ?? '';
      return info?.imageModels?.includes(m) ? undefined : 'The local model takes no pictures. Choose another provider or remove the picture.';
    },
    async available() {
      // the runtime adds the final period
      const no = (reason: string) => ({ ok: false, reason: reason.replace(/\.+$/, '') });
      if (!ctx.config.value.providers.local.enabled) return no('The local model is switched off (Settings → Models)');
      const model = ctx.use('localModel');
      if (!model) return no('The local model module is not loaded');
      if (!model.available()) return no(model.info?.().reason ?? 'The local model is not available (not running, or another app holds the GPU)');
      if (!rg) return no('ripgrep (@vscode/ripgrep) is missing, so the agent cannot search files. Reinstall the AtlasOS dependencies');
      return { ok: true };
    },
    async start(run) {
      const model = ctx.use('localModel');
      // what the server gives, capped by providers.local.contextTokens when the settings file names one
      const served = model?.info?.().contextTokens || ctx.config.value.providers.local.contextTokens || 32768;
      const set = Number((ctx.config.file.providers as { local?: { contextTokens?: number } } | undefined)?.local?.contextTokens);
      const contextTokens = set > 2048 ? Math.min(served, set) : served;
      const session = new LocalSession(run, {
        model: () => ctx.use('localModel'),
        dir,
        contextTokens,
        shell: detectShell(),
        env: commandEnv(toolPaths(ROOT)),
        rg,
        log: ctx.log,
        ...(run.think ? { maxOutput: 4096 + THINK_ROOM } : {}),
      });
      session.begin();
      return session.handle();
    },
  };
}

export default defineModule({
  id: 'localagent',
  name: 'Local agent',
  description: 'Coding agent on the local model: its own tool loop, works offline and without subscription limits.',
  order: 40,
  async setup() {},
  async ready(ctx) {
    const agents = ctx.use('agents');
    if (!agents) {
      ctx.log.warn('agent runtime not loaded; the local agent is not registered');
      return;
    }
    agents.registerProvider(provider(ctx, await findRipgrep(ctx)));
  },
});
