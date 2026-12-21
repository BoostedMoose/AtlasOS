// Windows helper process. The supervisor starts it without inherited handles, so Windows gives it a hidden
// console of its own: the app it starts shares that console and not the server's (Ctrl+C in the server
// window does not reach the app, and no console window pops up). When the server ends, Windows ends this
// helper and its shell, but not the app itself, so an app with keepRunning outlives the server.
import { spawn } from 'node:child_process';
import { appendFileSync, openSync } from 'node:fs';

const spec = JSON.parse(process.env.ATLAS_LAUNCH ?? '{}') as { command: string; cwd: string; logFile: string };
delete process.env.ATLAS_LAUNCH;

const fd = openSync(spec.logFile, 'a');
const child = spawn(spec.command, {
  cwd: spec.cwd, shell: true, stdio: ['ignore', fd, fd], windowsHide: true, env: process.env,
});
process.send?.({ pid: child.pid ?? null });
child.on('error', (e) => {
  try { appendFileSync(spec.logFile, `AtlasOS could not start the command: ${e.message}\n`); } catch { /* nothing to report to */ }
  process.exit(127);
});
child.on('exit', (code) => process.exit(code ?? 1));
// the server may go away; this helper stays until the app ends or Windows ends it
process.on('disconnect', () => {});
