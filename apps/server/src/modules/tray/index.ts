// An icon next to the clock on Windows ("hidden icons" in the taskbar): a click opens AtlasOS in the default browser,
// its menu restarts or stops the server. The icon is a small process of its own, because Node cannot draw one; it
// ends with the server. Linux gets none: AtlasOS runs there as a service, without a desktop.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { ROOT } from '../../kernel/config.ts';
import { defineModule } from '../../kernel/module.ts';

export default defineModule({
  id: 'tray',
  name: 'Taskbar icon',
  description: 'An icon next to the clock (Windows) that opens AtlasOS in the browser.',
  order: 900,
  setup(ctx) {
    // a test server beside the real one would put a second icon there
    if (process.platform !== 'win32' || process.env.ATLAS_DATA || process.env.ATLAS_CONFIG || process.env.ATLAS_PORT) return;
    let child: ChildProcess | undefined;
    // the settings page shows the switch where this exists
    ctx.action({
      name: 'tray.status',
      description: 'Whether the AtlasOS icon next to the clock is there.',
      audience: 'owner',
      handler: () => ({ shown: !!child }),
    });

    function show() {
      if (child) return;
      const url = `http://localhost:${ctx.config.value.server.port}`;
      const c = spawn('powershell.exe', [
        '-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-STA', '-WindowStyle', 'Hidden',
        '-File', join(import.meta.dirname, 'tray.ps1'),
        '-Url', url, '-Icon', join(ROOT, 'apps', 'web', 'public', 'icon-192.png'), '-Server', String(process.pid),
      ], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      child = c;
      let err = '';
      c.stderr.on('data', (d) => { err = (err + d).slice(-1000); });
      c.stdin.on('error', () => {});
      createInterface({ input: c.stdout }).on('line', (line) => {
        const word = line.trim();
        if (word === 'restart') void ctx.call('server.restart').catch((e) => ctx.store.notice('AtlasOS was not restarted', (e as Error).message, undefined, { level: 2, key: 'tray:restart' }));
        // the menu has asked already; whoever clicks there sits at the computer
        if (word === 'stop') void ctx.call('server.stop', { confirm: true }).catch((e) => ctx.log.warn(e));
      });
      c.on('error', (e) => { ctx.log.warn('the taskbar icon could not be started:', e.message); });
      c.on('close', (code) => {
        if (child !== c) return;
        child = undefined;
        ctx.log.warn(`the taskbar icon ended (${code})${err ? `: ${err.trim()}` : ''}`);
      });
    }
    /** closing its input lets it take the icon away; a killed process would leave it standing until the mouse passes */
    function hide() {
      const c = child;
      child = undefined;
      c?.stdin?.end();
    }

    if (ctx.config.value.desktop.trayIcon) show();
    ctx.config.onChange((config, changed) => {
      if (changed.includes('server')) hide(); // the address may be another one
      if (config.desktop.trayIcon) show(); else hide();
    });
    ctx.onStop(hide);
  },
});
