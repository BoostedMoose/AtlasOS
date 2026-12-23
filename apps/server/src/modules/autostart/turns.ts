// Two starts on Windows take turns: the one with the computer (boot.ts, a scheduled task, before anyone signs in) and
// the one at sign-in (signin.ts, the startup entry). Two servers on the same data must never run at once, and only the
// one at sign-in has a desktop: the icon next to the clock, programs with a window. They talk through two small files
// in data/, because the one cannot rely on being allowed to look at the other's processes.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { uptime } from 'node:os';
import { join, resolve } from 'node:path';

export const ROOT = resolve(import.meta.dirname, '../../../../..');
const DATA = process.env.ATLAS_DATA ?? join(ROOT, 'data');

/** written again and again while the start with the computer is in charge */
export const BOOT_FILE = join(DATA, 'boot.json');
/** written when the owner signs in: the start with the computer is to step aside */
export const SIGNIN_FILE = join(DATA, 'signin.json');
export const BOOT_LOG = join(DATA, 'server-boot.log');

export const BEAT_MS = 2000;
/** a beat older than this comes from a start that is gone, e.g. after a power cut */
export const STALE_MS = 20_000;
/** a sign-in this short before the start with the computer has its own server on the way */
const SIGNIN_MS = 120_000;

/** exit code of signin.ts: AtlasOS runs already, do not start a second one */
export const RUNS_ALREADY = 3;
/** what boot.ts tells its server */
export const STEP_ASIDE = 'step-aside';

export function write(file: string, value: { at: number }) {
  mkdirSync(DATA, { recursive: true });
  // in one go: the other side never reads half a file
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, file);
}

export function at(file: string): number {
  try { return Number((JSON.parse(readFileSync(file, 'utf8')) as { at?: number }).at) || 0; } catch { return 0; }
}

export const bootInCharge = (beat: number, now = Date.now()) => beat > 0 && now - beat < STALE_MS;

/** A sign-in since the computer started, and just now. One from before a quick restart does not count. */
export const justSignedIn = (signin: number, now = Date.now(), up = uptime() * 1000) => signin > now - up && now - signin < SIGNIN_MS;

export function port(): number {
  if (process.env.ATLAS_PORT) return Number(process.env.ATLAS_PORT);
  try {
    const file = process.env.ATLAS_CONFIG ?? join(ROOT, 'atlas.config.json');
    return Number((JSON.parse(readFileSync(file, 'utf8')) as { server?: { port?: number } }).server?.port) || 4780;
  } catch { return 4780; }
}

/** whether a server answers here already */
export const answers = (p: number) => new Promise<boolean>((done) => {
  const s = connect({ host: '127.0.0.1', port: p });
  const end = (yes: boolean) => { s.destroy(); done(yes); };
  s.setTimeout(2000, () => end(false));
  s.on('connect', () => end(true));
  s.on('error', () => end(false));
});

export const sleep = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
