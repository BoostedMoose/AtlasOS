// Claude: the agent provider (Agent SDK with the owner's Claude Code and subscription login), subscription
// limits, and observers for Claude Code sessions started elsewhere (transcripts and HTTP hooks).
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Json } from '@atlas/protocol';
import { defineModule } from '../../kernel/module.ts';
import { ActionError } from '../../kernel/actions.ts';
import { activityOf } from '../agents/activity.ts';
import { createProvider, testClaude } from './provider.ts';
import { Limits } from './limits.ts';
import { Observer } from './observer.ts';
import type { HookInput } from './observer.ts';
import * as hooks from './hooks.ts';

/** Claude Code's own folder; CLAUDE_CONFIG_DIR moves it, as it does for Claude Code itself */
const claudeHome = () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
/** the user settings file the hooks go into; ATLAS_CLAUDE_SETTINGS points elsewhere (tests) */
const settingsFile = () => process.env.ATLAS_CLAUDE_SETTINGS || join(claudeHome(), 'settings.json');

/** made in setup, started in ready (when the agent runtime and the projects service exist) */
let made: { provider: ReturnType<typeof createProvider>; observer: Observer } | undefined;

export default defineModule({
  id: 'claude',
  name: 'Claude',
  description: 'Claude Code sessions through the Agent SDK, subscription limits, and sessions started in VS Code or a terminal.',
  order: 20,
  setup(ctx) {
    const own = new Set<string>();
    const limits = new Limits(join(ctx.dataDir(), 'limits.json'), (g) => ctx.store.setLimits('claude', g));
    const provider = createProvider({
      config: ctx.config, log: ctx.log, limits, own, attachments: () => ctx.use('attachments'),
      used: (model, count) => ctx.use('usage')?.add({ provider: 'claude', model, purpose: 'agent', ...count }),
      subagent: (session, item, state) => {
        if (state === 'running') activityOf(ctx.store).start(session, item);
        else activityOf(ctx.store).end(session, item, state !== 'failed', state === 'stopped');
      },
    });
    const observer = new Observer(ctx, join(claudeHome(), 'projects'), own);
    const hookUrl = () => `http://127.0.0.1:${ctx.config.value.server.port}${hooks.HOOK_PATH}`;
    const backups = () => join(ctx.dataDir(), 'backups');

    ctx.http.route('POST', hooks.HOOK_PATH, async (req, reply) => {
      try {
        observer.hook((req.body ?? {}) as HookInput);
      } catch (e) {
        ctx.log.warn('hook not understood:', (e as Error).message);
      }
      return reply.code(204).send();
    }, { localOnly: true });

    ctx.action({
      name: 'claude.test',
      description: 'Check that Claude Code is installed, starts, and is signed in with a Claude subscription.',
      handler: async () => (await testClaude(ctx.config.value.providers.claude.path)) as unknown as Json,
    });

    ctx.action({
      name: 'hooks.status',
      description: 'Whether the Claude Code hooks that report VS Code and terminal sessions to AtlasOS are installed.',
      handler: (): Json => {
        const file = settingsFile();
        try {
          const s = hooks.status(file, hookUrl());
          return { installed: s.installed, current: s.current, events: s.events, file, url: hookUrl() };
        } catch (e) {
          return { installed: false, current: false, events: [], file, url: hookUrl(), reason: (e as Error).message };
        }
      },
    });

    ctx.action({
      name: 'hooks.install',
      description: 'Add AtlasOS hooks to Claude Code\'s user settings so sessions in VS Code and terminals report their status. The file is backed up first.',
      audience: 'owner',
      handler: () => {
        const file = settingsFile();
        try {
          const r = hooks.install(file, hookUrl(), backups());
          return { installed: true, changed: r.changed, file, backup: r.backup ?? null, url: hookUrl() };
        } catch (e) {
          throw new ActionError(`The hooks could not be installed: ${(e as Error).message}`);
        }
      },
    });

    ctx.action({
      name: 'hooks.remove',
      description: 'Take the AtlasOS hooks out of Claude Code\'s user settings again; everything else in the file stays. The file is backed up first.',
      audience: 'owner',
      handler: () => {
        const file = settingsFile();
        try {
          const r = hooks.remove(file, backups());
          return { installed: false, changed: r.changed, removed: r.removed, file, backup: r.backup ?? null };
        } catch (e) {
          throw new ActionError(`The hooks could not be removed: ${(e as Error).message}`);
        }
      },
    });

    ctx.action({
      name: 'claude.observed',
      description: 'Claude Code sessions found outside AtlasOS (VS Code, terminal) with their state; for diagnostics.',
      handler: () => observer.list() as unknown as Json,
    });

    ctx.onStop(() => observer.stop());
    made = { provider, observer };
  },

  ready(ctx) {
    if (!made) return;
    const { provider, observer } = made;
    const agents = ctx.use('agents');
    if (agents) agents.registerProvider(provider);
    else ctx.log.warn('the agent runtime is not loaded; Claude sessions cannot be started');
    observer.start();
  },
});
