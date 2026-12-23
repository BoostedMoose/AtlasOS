// Runs at the sign-in, before AtlasOS starts on the desktop (start-signin.cmd): if it runs since the start of the
// computer, that one is asked to step aside, and this waits until it has. Exit code 3: do not start.
import { BEAT_MS, BOOT_FILE, RUNS_ALREADY, SIGNIN_FILE, answers, at, bootInCharge, port, sleep, write } from './turns.ts';

write(SIGNIN_FILE, { at: Date.now() });
if (bootInCharge(at(BOOT_FILE))) {
  console.log('[signin] AtlasOS runs since the computer started; waiting until it steps aside');
  while (bootInCharge(at(BOOT_FILE))) await sleep(BEAT_MS / 2);
}
if (await answers(port())) {
  console.log('[signin] AtlasOS runs already');
  process.exit(RUNS_ALREADY);
}
