// Runs AtlasOS from the start of the computer until the owner signs in (Windows, scheduled task from boot-start.ps1).
// The keeper does the work (keeper.ts). At the sign-in it steps aside, once no agent is at work (see index.ts), and
// signin.ts starts AtlasOS on the desktop; it takes over again when nobody is in charge any more, e.g. after a sign-out.
import { execFile } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '../../../../..');
const DATA = process.env.ATLAS_DATA ?? join(ROOT, 'data');
const say = (text: string) => { try { appendFileSync(join(DATA, 'server.log'), `[boot] ${new Date().toISOString()} ${text}\n`); } catch { /* another program holds the log */ } };
mkdirSync(DATA, { recursive: true });
say('started with the computer');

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

let keeper: typeof import('../../keeper.ts');
try {
  keeper = await import('../../keeper.ts');
} catch (e) {
  say(`the keeper itself is broken, the one of the last good version is used: ${(e as Error).message}`);
  keeper = await import(pathToFileURL(join(ROOT, '.scratch', 'last-good', 'apps', 'server', 'src', 'keeper.ts')).href);
}
process.exit(await keeper.keepThis(true));
