// Runs AtlasOS from the start of the computer until the owner signs in (Windows, scheduled task from boot-start.ps1).
// Nobody watches a server without a sign-in, so it is started again after a crash. At the sign-in it steps aside, once
// no agent is at work (see index.ts), and signin.ts starts AtlasOS on the desktop.
import { execFile, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { closeSync, openSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { BEAT_MS, BOOT_FILE, BOOT_LOG, ROOT, SIGNIN_FILE, STEP_ASIDE, answers, at, justSignedIn, port, sleep, write } from './turns.ts';

/** the server asks for a new start with this exit code (index.ts of the server) */
const RESTART = 75;
const SETTLED_MS = 10 * 60_000;
const MAX_WAIT_MS = 5 * 60_000;

const started = Date.now();
if (justSignedIn(at(SIGNIN_FILE)) || await answers(port())) process.exit(0);
const beat = () => { try { write(BOOT_FILE, { at: Date.now() }); } catch { /* the next beat */ } };
beat();

const log = openSync(BOOT_LOG, 'w');
const say = (text: string) => writeSync(log, `[boot] ${new Date().toISOString()} ${text}\n`);
say('started with the computer');

let child: ChildProcess | undefined;
let aside = false;
setInterval(() => {
  beat();
  if (!aside && at(SIGNIN_FILE) >= started) {
    aside = true;
    say('the owner signed in: AtlasOS moves to the desktop as soon as no agent is at work');
  }
  // every time: a server that is still starting does not listen yet
  if (aside && child?.connected) child.send(STEP_ASIDE, () => {});
}, BEAT_MS);

// Network drives with a letter belong to a sign-in, so here they are missing. The same ones are connected, with the
// access Windows has stored. Not waited for: the network may take a while, and AtlasOS notices a place that appears.
const DRIVES = `
foreach ($try in 1..10) {
  $open = 0
  foreach ($k in Get-ChildItem HKCU:\\Network -ErrorAction SilentlyContinue) {
    $letter = $k.PSChildName + ':'
    if (Test-Path "$letter\\") { continue }
    try { (New-Object -ComObject WScript.Network).MapNetworkDrive($letter, $k.GetValue('RemotePath'), $false); "$letter connected" }
    catch { $open++; $why = "$letter $($_.Exception.Message)" }
  }
  if (!$open) { exit 0 }
  Start-Sleep 15
}
$why; exit 1`;
if (process.platform === 'win32' && !process.env.ATLAS_DATA) {
  execFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', DRIVES], { windowsHide: true, timeout: 5 * 60_000 }, (_e, out) => {
    if (out.trim()) say(`network drives: ${out.trim().replace(/\s*\r?\n\s*/g, '; ')}`);
  });
}

const run = () => new Promise<number>((done) => {
  child = spawn(process.execPath, [join(ROOT, 'apps', 'server', 'src', 'index.ts')], { cwd: ROOT, windowsHide: true, stdio: ['ignore', log, log, 'ipc'] });
  child.on('error', (e) => { say(`could not start: ${e.message}`); done(1); });
  child.on('exit', (code) => done(code ?? 1));
});

let wait = 10_000;
while (!aside) {
  if (await answers(port())) { say('another server answers already'); break; }
  const from = Date.now();
  const code = await run();
  child = undefined;
  if (code === 0) break; // stopped on purpose
  if (code === RESTART || aside) continue;
  if (Date.now() - from > SETTLED_MS) wait = 10_000;
  say(`the server ended (${code}), next start in ${wait / 1000} s`);
  await sleep(wait);
  wait = Math.min(wait * 2, MAX_WAIT_MS);
}
say('done');
closeSync(log);
rmSync(BOOT_FILE, { force: true });
process.exit(0);
