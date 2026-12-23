// The setting "Start AtlasOS with this computer". The system's own startup entry is the only place it is kept, so
// the switch shows what will really happen, also after a change in Task Manager or with systemctl.
import { execFile } from 'node:child_process';
import { homedir, userInfo } from 'node:os';
import type { Json } from '@atlas/protocol';
import { ActionError } from '../../kernel/actions.ts';
import { ROOT } from '../../kernel/config.ts';
import { defineModule } from '../../kernel/module.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { linux, none, windows } from './autostart.ts';
import type { Autostart, Exec } from './autostart.ts';
import { STEP_ASIDE } from './turns.ts';

const exec: Exec = (file, args) => new Promise((resolve) => {
  execFile(file, args, { timeout: 10_000, windowsHide: true }, (e, out, err) => {
    resolve({ code: e ? (typeof e.code === 'number' ? e.code : -1) : 0, out: String(out), err: String(err || (e?.message ?? '')) });
  });
});

function pick(): Autostart {
  // the entry runs the start script, which knows nothing of these: it would start a different installation than this one
  if (process.env.ATLAS_DATA || process.env.ATLAS_CONFIG || process.env.ATLAS_PORT) return none('This server runs with its own ATLAS_… variables (a test server), so it cannot be started with the computer.');
  if (process.platform === 'win32') return windows(ROOT, exec);
  if (process.platform === 'linux') return linux(ROOT, exec, homedir(), userInfo().username);
  return none('Starting with the computer is only built for Windows and Linux.');
}

/** Started with the computer by boot.ts, this server ends when the owner signs in, so that AtlasOS can start on the
 *  desktop. An agent at work, or one that waits for an answer, is not cut off: it ends its turn first. */
function stepAside(ctx: ModuleContext) {
  if (!process.send) return;
  let timer: NodeJS.Timeout | undefined;
  const busy = () => [...ctx.store.sessions.values()].some((s) => s.controllable && (s.state === 'starting' || s.state === 'running' || s.state === 'waiting'));
  const look = () => {
    if (busy()) return;
    clearInterval(timer);
    void ctx.call('server.stop').catch((e) => ctx.log.warn(e));
  };
  process.on('message', (m) => {
    if (m !== STEP_ASIDE || timer) return;
    ctx.log.info(`the owner signed in${busy() ? '; waiting for the agents to finish' : ''}`);
    timer = setInterval(look, 2000);
  });
  // boot.ts is gone, e.g. the task was ended: without it nobody would start this server again or let it step aside
  process.on('disconnect', () => void ctx.call('server.stop').catch(() => {}));
  ctx.onStop(() => clearInterval(timer));
}

export default defineModule({
  id: 'autostart',
  name: 'Autostart',
  description: 'Starts AtlasOS with the computer, when switched on in the settings.',
  setup(ctx) {
    const auto = pick();
    stepAside(ctx);
    ctx.action({
      name: 'autostart.status',
      description: 'Whether AtlasOS starts with the computer.',
      audience: 'owner',
      handler: async () => (await auto.status()) as unknown as Json,
    });
    ctx.action({
      name: 'autostart.set',
      description: 'Start AtlasOS with the computer, or no longer.',
      audience: 'owner',
      handover: false,
      params: { type: 'object', properties: { on: { type: 'boolean', description: 'start with the computer' } }, required: ['on'] },
      handler: async (p) => {
        try { return (await auto.set(p.on === true)) as unknown as Json; } catch (e) { throw new ActionError((e as Error).message); }
      },
    });
  },
});
