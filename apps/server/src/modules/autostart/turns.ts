// Two starts on Windows take turns: the one with the computer (boot.ts, a scheduled task, before anyone signs in) and
// the one at sign-in (signin.ts, the startup entry). Two servers on the same data must never run at once, and only the
// one at sign-in has a desktop: the icon next to the clock, programs with a window. They talk through small files in
// data/, because the one cannot rely on being allowed to look at the other's processes. Both run the keeper, which
// holds the rules for this; here is what the rest of the module needs of them.
import { join } from 'node:path';
import { ROOT, filesIn, fresh } from '../../keeper.ts';

export { BEAT_MS, ROOT, RUNS_ALREADY, STEP_ASIDE, answers, at, justSignedIn, port, sleep, write } from '../../keeper.ts';

const files = filesIn(process.env.ATLAS_DATA ?? join(ROOT, 'data'));
/** written again and again while the start with the computer is in charge */
export const BOOT_FILE = files.boot;
/** written when the owner signs in: the start with the computer is to step aside */
export const SIGNIN_FILE = files.signin;

export const bootInCharge = fresh;
