// The keeper: runs the server as a child and starts it again whenever it ends, unless it was switched off on purpose.
// Every start script starts this file. Changed code has to pass a start check first (index.ts --check); when the
// current code does not start, the last version that ran well is started instead, from its own folder and with the same
// data, so that the owner still gets in from outside and can have it repaired.
// It imports nothing of AtlasOS, only Node's own modules: code that is broken must not break this too.
import { execFile, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync, closeSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync,
  realpathSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync,
} from 'node:fs';
import { connect } from 'node:net';
import { uptime } from 'node:os';
import { dirname, join, resolve } from 'node:path';

// ── what the keeper and the server agree on ──

/** exit code of the server: start me again at once */
export const RESTART = 75;
/** exit code of the server: the database is damaged; older code would find the same file */
export const DAMAGED = 77;
/** exit code of the keeper: AtlasOS runs already */
export const RUNS_ALREADY = 3;
/** message to the server: the owner signed in, end as soon as no agent is at work (modules/autostart) */
export const STEP_ASIDE = 'step-aside';

export const BEAT_MS = 2000;
/** a beat older than this comes from a keeper that is gone, e.g. after a power cut */
export const STALE_MS = 20_000;
/** a sign-in this short before the start with the computer has its own server on the way */
const SIGNIN_MS = 120_000;

/** the copy of the last good version, below the installation, so that Node finds the installed packages there too */
const COPY = join('.scratch', 'last-good');
/** The installation a folder with this code belongs to: the folder itself, or the one the copy lies in. */
export function homeOf(code: string): string {
  const up = resolve(code, '..', '..');
  return join(up, COPY) === resolve(code) ? up : resolve(code);
}
export const ROOT = homeOf(resolve(import.meta.dirname, '../../..'));

export function filesIn(data: string) {
  return {
    /** which keeper is in charge, written again and again */
    keeper: join(data, 'keeper.json'),
    /** written again and again while the start with the computer is in charge (signin.ts waits for its end) */
    boot: join(data, 'boot.json'),
    /** written when the owner signs in: the start with the computer is to step aside */
    signin: join(data, 'signin.json'),
    /** written when AtlasOS was switched off on purpose */
    stopped: join(data, 'stopped.json'),
    log: join(data, 'server.log'),
    /** what the keeper remembers between two starts */
    state: join(data, 'keeper', 'state.json'),
    /** what the owner has to know; the server shows it (modules/keeper) */
    notices: join(data, 'keeper', 'notices.json'),
    db: join(data, 'atlas.db'),
  };
}

export function readJson<T>(file: string): T | undefined {
  try { return JSON.parse(readFileSync(file, 'utf8')) as T; } catch { return undefined; }
}
export function write(file: string, value: object) {
  mkdirSync(dirname(file), { recursive: true });
  // in one go: the other side never reads half a file
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, file);
}
export const at = (file: string): number => Number(readJson<{ at?: number }>(file)?.at) || 0;
export const fresh = (beat: number, now = Date.now()) => beat > 0 && now - beat < STALE_MS;
/** A sign-in since the computer started, and just now. One from before a quick restart does not count. */
export const justSignedIn = (signin: number, now = Date.now(), up = uptime() * 1000) => signin > now - up && now - signin < SIGNIN_MS;

function settings(root: string): { server?: { port?: number; host?: string }; git?: string } {
  const file = process.env.ATLAS_CONFIG ?? join(root, 'atlas.config.json');
  for (const f of [file, `${file}.bak`]) {
    try { return JSON.parse(readFileSync(f, 'utf8').replace(/^\uFEFF/, '')) ?? {}; } catch { /* the one before the last change */ }
  }
  return {};
}
export const port = (root = ROOT): number => Number(process.env.ATLAS_PORT) || Number(settings(root).server?.port) || 4780;

/** where the server can be reached from here: it may listen on one address only */
export function hostFrom(host: unknown): string {
  return typeof host === 'string' && host && host !== '0.0.0.0' && host !== '::' ? host : '127.0.0.1';
}
/** whether a server answers here already */
export const answers = (p: number, host = hostFrom(settings(ROOT).server?.host)) => new Promise<boolean>((done) => {
  const s = connect({ host, port: p });
  const end = (yes: boolean) => { s.destroy(); done(yes); };
  s.setTimeout(2000, () => end(false));
  s.on('connect', () => end(true));
  s.on('error', () => end(false));
});
export const sleep = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });

// ── the log ──

const LOG_BYTES = 5 * 1024 * 1024;
const LOGS_KEPT = 4;
/** server.log → server.1.log → … once it is large. It is copied and emptied, not renamed: the server keeps it open. */
export function rotate(file: string, max = LOG_BYTES, keep = LOGS_KEPT) {
  try {
    if (statSync(file).size <= max) return;
    const nth = (n: number) => file.replace(/(\.\w+)?$/, `.${n}$1`);
    rmSync(nth(keep), { force: true });
    for (let n = keep - 1; n > 0; n--) if (existsSync(nth(n))) renameSync(nth(n), nth(n + 1));
    copyFileSync(file, nth(1));
    truncateSync(file);
  } catch { /* next time */ }
}

/** The end of what was written to a log since a position: the reason why something ended. */
function tail(file: string, from: number, chars = 1500): string {
  try {
    const size = statSync(file).size;
    const start = Math.max(size < from ? 0 : from, size - 16_384);
    const buf = Buffer.alloc(size - start);
    const f = openSync(file, 'r');
    try { readSync(f, buf, 0, buf.length, start); } finally { closeSync(f); }
    return shorten(buf.toString('utf8').split('\n').filter((l) => !l.startsWith('[keeper]')).join('\n'), chars);
  } catch { return ''; }
}
/** without the call stacks: the sentence with the reason stands before them */
const shorten = (text: string, chars = 1500) => {
  const t = text.replace(/\r/g, '').split('\n').filter((l) => l.trim() && !/^\s+at .*[:)]/.test(l)).join('\n').trim();
  return t.length > chars ? `…${t.slice(-chars)}` : t;
};

// ── which code, and whether an older version fits the data ──

/** What the server is made of. Not harness/: the owner's rules lie there, and every version uses the installation's. */
const PARTS = ['apps/server', 'packages', 'modules', 'package.json', 'package-lock.json'];

export interface Code {
  /** the same as long as no file of the server changed */
  id: string;
  commit: string;
  /** exactly what the commit says, nothing added or changed */
  clean: boolean;
}

type Git = (dir: string, ...args: string[]) => Promise<string>;
export function gitWith(program: string, data: string): Git {
  return (dir, ...args) => new Promise((done, fail) => {
    // no hooks, no waiting for locks; and never look above the folder: a broken copy must not lead to the installation
    execFile(program, ['--no-optional-locks', '-c', `core.hooksPath=${join(data, 'keeper', 'no-hooks')}`, '-C', dir, ...args], {
      windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 120_000,
      env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(resolve(dir)), GIT_TERMINAL_PROMPT: '0' },
    }, (e, out, err) => (e ? fail(new Error(String(err).trim() || e.message)) : done(String(out))));
  });
}

/** undefined: this folder is no git repository, or git does not answer */
export async function codeOf(git: Git, root: string): Promise<Code | undefined> {
  try {
    const commit = (await git(root, 'rev-parse', '--verify', 'HEAD')).trim();
    const hash = createHash('sha1').update(await git(root, 'ls-tree', 'HEAD', '--', ...PARTS));
    const changed = (await git(root, 'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', '--', ...PARTS)).split('\0').filter(Boolean);
    for (const line of changed) {
      const file = line.slice(3);
      hash.update(line);
      try { hash.update(readFileSync(join(root, file))); } catch { /* deleted: the line says so */ }
    }
    return { id: hash.digest('hex'), commit, clean: !changed.length };
  } catch { return undefined; }
}

/** The changes to the tables a database has been through, as "module:step"; undefined: it cannot be read. */
export async function stepsOf(db: string): Promise<string[] | undefined> {
  if (!existsSync(db)) return [];
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const d = new DatabaseSync(db, { readOnly: true });
    try {
      d.exec('PRAGMA busy_timeout = 3000');
      return d.prepare('SELECT module, step FROM _migrations').all().map((r) => `${r.module}:${r.step}`).sort();
    } finally { d.close(); }
  } catch { return undefined; }
}

/** Changes to tables the older version works with but does not know. A module it does not have brings tables of its own;
 *  those are no danger, because it never opens them. */
export function foreignSteps(known: string[], now: string[]): string[] {
  const have = new Set(known);
  const moduleOf = (s: string) => s.slice(0, s.lastIndexOf(':'));
  const modules = new Set(known.map(moduleOf));
  return now.filter((s) => !have.has(s) && modules.has(moduleOf(s)));
}

export interface Good { id: string; commit: string; at: number; steps: string[] }
interface State {
  /** the code that passed the start check last */
  checked?: string;
  /** the code that ran well for some minutes last, committed or not */
  proven?: string;
  good?: Good;
}
export interface KeeperNotice { key: string; level: 1 | 2; title: string; text: string }

/** Bring the copy to a commit, exactly: whatever was changed there is undone. */
export async function prepareCopy(git: Git, root: string, commit: string): Promise<string> {
  const dir = join(root, COPY);
  const real = (p: string) => { try { return realpathSync.native(p).toLowerCase(); } catch { return ''; } };
  const own = await git(dir, 'rev-parse', '--show-toplevel').then((top) => !!real(dir) && real(top.trim()) === real(dir), () => false);
  if (!own) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    mkdirSync(dirname(dir), { recursive: true });
    await git(root, 'worktree', 'prune');
    await git(root, 'worktree', 'add', '--force', '--detach', dir, commit);
  } else {
    await git(dir, 'checkout', '--quiet', '--force', '--detach', commit);
    await git(dir, 'clean', '-ffdq');
  }
  const is = (await git(dir, 'rev-parse', 'HEAD')).trim();
  const left = (await git(dir, 'status', '--porcelain')).trim();
  if (is !== commit || left) throw new Error(`the copy of the last good version is not what it should be (${left || is})`);
  // the other packages are found in the installation's node_modules, a folder further up; this one is code of its own version
  const link = join(dir, 'node_modules', '@atlas', 'protocol');
  if (real(link) !== real(join(dir, 'packages', 'protocol'))) {
    mkdirSync(dirname(link), { recursive: true });
    if (lstatSync(link, { throwIfNoEntry: false })) rmSync(link, { recursive: true, force: true });
    symlinkSync(join(dir, 'packages', 'protocol'), link, 'junction');
  }
  return dir;
}

/** The built web app is not in git, so the one that belongs to the good version is kept next to it. */
function keepWeb(root: string, dir: string) {
  const from = join(root, 'apps', 'web', 'dist');
  const to = join(dir, 'apps', 'web', 'dist');
  if (!existsSync(join(from, 'index.html'))) return;
  rmSync(to, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  cpSync(from, to, { recursive: true, filter: (f) => f !== join(from, 'index.html') });
  // last: only a whole copy has it
  copyFileSync(join(from, 'index.html'), join(to, 'index.html'));
}

/** A web app built ahead (apps/web/dist-next) becomes the live one; the one before stays as dist-old. Only while no server runs. */
export function takeWeb(root: string): boolean {
  const [live, next, old] = ['dist', 'dist-next', 'dist-old'].map((d) => join(root, 'apps', 'web', d)) as [string, string, string];
  if (!existsSync(join(next, 'index.html'))) return false;
  if (existsSync(live)) {
    rmSync(old, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    renameSync(live, old);
  }
  try { renameSync(next, live); } catch (e) {
    if (existsSync(old) && !existsSync(live)) renameSync(old, live);
    throw e;
  }
  return true;
}

// ── keeping it running ──

/** Measures time while the computer is awake: asked often, a long gap means it slept, and counts as a moment. */
function awake(): () => number {
  let sum = 0;
  let last = Date.now();
  return () => { const now = Date.now(); sum += Math.min(Math.max(now - last, 0), 10_000); last = now; return sum; };
}

export const TIMES = {
  beat: BEAT_MS,
  /** pauses before a new start, one after the other */
  waits: [1000, 5000, 30_000, 120_000, 300_000],
  /** a server that ends within this time did not really start */
  early: 60_000,
  /** a server that does not answer within this time hangs */
  answer: 180_000,
  /** after this long the version counts as good */
  healthy: 5 * 60_000,
  /** after this long the pauses begin anew */
  settled: 10 * 60_000,
  /** the start check itself hangs */
  check: 120_000,
  /** how long the server may take to end */
  stop: 30_000,
  /** nobody has been in charge for this long after the sign-in: the start with the computer takes over again */
  orphaned: 90_000,
};

export interface KeeperOptions {
  root: string;
  data: string;
  port: () => number;
  /** the address it listens on, when that is not all of them */
  host?: () => string;
  /** started with the computer, before anyone signed in */
  boot?: boolean;
  /** the start script starts the keeper again when it ends with 75, so a changed keeper can take over */
  looped?: boolean;
  times?: Partial<typeof TIMES>;
  /** arguments for Node, given the folder with the code */
  server?: (code: string) => string[];
  check?: (code: string) => string[];
  /** also print the log here */
  print?: boolean;
  /** switches everything off, like Ctrl+C */
  signal?: AbortSignal;
}

interface End { code: number; ms: number; hung: boolean; healthy: boolean; said: string }

const entry = (code: string) => join(code, 'apps', 'server', 'src', 'index.ts');
const ownHash = () => { try { return createHash('sha1').update(readFileSync(import.meta.filename)).digest('hex'); } catch { return ''; } };

/** Runs until AtlasOS is switched off; returns the exit code for the start script. */
export async function keep(o: KeeperOptions): Promise<number> {
  const { root, data, boot = false } = o;
  const T = { ...TIMES, ...o.times };
  const F = filesIn(data);
  const git = gitWith(settings(root).git || 'git', data);
  const server = o.server ?? ((code) => [entry(code)]);
  const checkArgs = o.check ?? ((code) => [entry(code), '--check']);
  const loadedAs = ownHash();
  const up = () => answers(o.port(), o.host?.() ?? '127.0.0.1');
  mkdirSync(join(data, 'keeper'), { recursive: true });

  // ── the log: appended to, never begun anew, so that the reason for a crash stays ──
  rotate(F.log);
  let log = 1;
  try { log = openSync(F.log, 'a'); } catch { /* another program holds it (a start script from before the keeper): what it prints lands there */ }
  let shown = log === 1 ? 0 : statSync(F.log).size;
  const show = () => {
    if (!o.print || log === 1) return;
    try {
      const size = statSync(F.log).size;
      if (size < shown) shown = 0;
      if (size === shown) return;
      const buf = Buffer.alloc(size - shown);
      const f = openSync(F.log, 'r');
      try { readSync(f, buf, 0, buf.length, shown); } finally { closeSync(f); }
      shown = size;
      process.stdout.write(buf);
    } catch { /* the next look */ }
  };
  const say = (text: string) => { try { appendFileSync(log, `[keeper] ${new Date().toISOString()} ${boot ? '(with the computer) ' : ''}${text}\n`); } catch { /* the disk is full */ } };

  const state: State = readJson<State>(F.state) ?? {};
  const remember = (change: Partial<State>) => { Object.assign(state, change); try { write(F.state, state); } catch (e) { say(`could not write ${F.state}: ${(e as Error).message}`); } };

  const notices = new Map<string, KeeperNotice>();
  const tell = (key: string, n?: Omit<KeeperNotice, 'key'>) => {
    if (n) { notices.set(key, { key, ...n }); say(`${n.title}: ${n.text.replace(/\n+/g, ' | ')}`); } else notices.delete(key);
    try { write(F.notices, [...notices.values()]); } catch { /* the log has it */ }
  };

  // ── who is in charge ──
  let inCharge = false;
  /** a sign-in from then on asks the start with the computer to step aside */
  let since = Date.now();
  let aside = false;
  let ending = false;
  /** ended by Ctrl+C or the system's stop, not by a closed window or a sign-out */
  let meant = false;
  let child: ChildProcess | undefined;
  const wakers = new Set<() => void>();
  /** a pause that ends early when AtlasOS is to be switched off */
  const pause = (ms: number) => new Promise<void>((done) => {
    if (ending) { done(); return; }
    const end = () => { clearTimeout(t); wakers.delete(end); done(); };
    const t = setTimeout(end, ms);
    wakers.add(end);
  });

  const beatNow = () => {
    try { write(F.keeper, { at: Date.now(), pid: process.pid, boot }); } catch { /* the next beat */ }
    if (boot) { try { write(F.boot, { at: Date.now() }); } catch { /* the next beat */ } }
  };
  const other = () => {
    const k = readJson<{ at: number; pid: number }>(F.keeper);
    if (!k || k.pid === process.pid || !fresh(k.at)) return undefined;
    // one that ended without a word is gone at once, not after its last beat has grown old
    try { process.kill(k.pid, 0); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ESRCH') return undefined; }
    return k.pid;
  };
  async function takeCharge(): Promise<boolean> {
    if (other()) return false;
    beatNow();
    // two started in the same moment: the file names the one that wrote last, the other one leaves
    await sleep(300 + Math.random() * 200);
    if (other()) return false;
    inCharge = true;
    aside = false;
    beatNow();
    return true;
  }
  function release() {
    if (!inCharge) return;
    inCharge = false;
    if (readJson<{ pid: number }>(F.keeper)?.pid === process.pid) rmSync(F.keeper, { force: true });
    if (boot) rmSync(F.boot, { force: true });
  }

  let looked = Date.now();
  const beats = setInterval(() => {
    show();
    if (Date.now() - looked > 60_000) { looked = Date.now(); if (log !== 1) rotate(F.log); }
    if (!inCharge) return;
    beatNow();
    if (!boot) return;
    if (!aside && at(F.signin) >= since) {
      aside = true;
      say('the owner signed in: AtlasOS moves to the desktop as soon as no agent is at work');
      for (const w of [...wakers]) w();
    }
    // every time: a server that is still starting does not listen yet
    if (aside && child?.connected) child.send(STEP_ASIDE, () => {});
  }, T.beat);

  const finish = (code: number) => {
    clearInterval(beats);
    release();
    show();
    if (log !== 1) closeSync(log);
    return code;
  };
  const endAll = (onPurpose: boolean) => {
    if (ending) return;
    ending = true;
    meant = onPurpose;
    for (const w of [...wakers]) w();
    const c = child;
    if (!c) return;
    // the server ends in good order when its keeper lets go of it (index.ts)
    if (c.connected) c.disconnect();
    setTimeout(() => c.kill('SIGKILL'), T.stop).unref();
  };
  o.signal?.addEventListener('abort', () => endAll(true));
  if (!o.signal) {
    for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => endAll(true));
    process.on('SIGHUP', () => endAll(false));
    if (process.platform === 'win32') process.on('SIGBREAK', () => endAll(true));
  }

  // ── one run of the server ──
  async function run(dir: string, env: Record<string, string>, onAnswer: () => void, onHealthy: () => void): Promise<End> {
    const from = Date.now();
    const position = log === 1 ? 0 : statSync(F.log).size;
    let hung = false;
    let healthy = false;
    const c = child = spawn(process.execPath, server(dir), {
      cwd: root, windowsHide: boot, stdio: ['ignore', log, log, 'ipc'], env: { ...process.env, ATLAS_LOOP: undefined, ATLAS_KEEPER: '1', ...env },
    });
    c.on('error', (e) => say(`the server could not be started: ${e.message}`));
    const ended = new Promise<number>((done) => {
      c.on('exit', (code) => done(code ?? 1));
      c.on('error', () => { if (c.pid === undefined) done(1); });
    });
    let over = false;
    void ended.then(() => { over = true; });
    void (async () => {
      const waited = awake();
      while (!over && !(await up())) {
        if (waited() > T.answer) { hung = true; say(`the server has not answered for ${Math.round(T.answer / 1000)} s and is ended`); c.kill('SIGKILL'); return; }
        await sleep(Math.min(500, T.beat));
      }
      if (!over) onAnswer();
      while (!over && Date.now() - from < T.healthy) await sleep(Math.min(1000, T.beat));
      if (!over) { healthy = true; onHealthy(); }
    })();
    const code = await ended;
    child = undefined;
    return { code, ms: Date.now() - from, hung, healthy, said: log === 1 ? '' : tail(F.log, position) };
  }

  /** What is wrong with the code of a folder; undefined: it starts. */
  const check = (dir: string) => new Promise<string | undefined>((done) => {
    execFile(process.execPath, checkArgs(dir), { cwd: root, windowsHide: true, timeout: T.check, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024 }, (e, out, err) => {
      if (!e) done(undefined);
      else if (e.killed) done(`The start check did not end within ${Math.round(T.check / 1000)} s.`);
      else done(shorten(String(err)) || shorten(String(out)) || e.message);
    });
  });

  /** The version just ran well: keep it as the one to fall back to, if git has exactly this. */
  async function keepAsGood(code: Code | undefined) {
    if (!code) { say('without git there is no last good version to keep'); return; }
    remember({ proven: code.id });
    if (!code.clean) { say('it runs well, but with changes that are not committed: the last good version stays the one before'); return; }
    try {
      const steps = await stepsOf(F.db);
      if (!steps) throw new Error('the database does not answer');
      if (state.good?.id !== code.id || !existsSync(entry(join(root, COPY)))) {
        // for the time of the change there is none: half a copy must not be started
        const dir = await prepareCopy(git, root, code.commit);
        keepWeb(root, dir);
      }
      remember({ good: { id: code.id, commit: code.commit, at: Date.now(), steps } });
      say(`version ${code.commit.slice(0, 10)} runs well and is kept as the last good one`);
    } catch (e) { say(`the last good version could not be kept: ${(e as Error).message}`); }
  }

  /** Why the last good version cannot be used; undefined: it can. */
  async function noWayBack(code: Code | undefined): Promise<string | undefined> {
    const { good } = state;
    if (!good) return 'There is no earlier version that is known to run well yet.';
    if (code?.id === good.id) return 'It is the last good version already, so the reason lies elsewhere.';
    const steps = await stepsOf(F.db);
    if (!steps) return 'The database cannot be read, so it is not certain that the last good version fits it.';
    const foreign = foreignSteps(good.steps, steps);
    if (foreign.length) return `The last good version was not started: newer code has changed the database since (${foreign.join(', ')}), and the older version could damage it.`;
    return undefined;
  }

  /** From the start until AtlasOS is switched off, or handed to the desktop. */
  async function serve(): Promise<'off' | 'handed over' | 'reload'> {
    /** the folder of the last good version, while that one runs */
    let copy: string | undefined;
    /** the code that failed when the last good version took over */
    let failed: string | undefined;
    let strikes = 0;
    let quick = 0;
    let step = 0;
    /** the way back failed: rather a server without some parts than none */
    let stuck = false;
    notices.clear();
    tell('keeper:start');
    const rest = async () => {
      const ms = T.waits[Math.min(step++, T.waits.length - 1)]!;
      say(`next start in ${ms / 1000} s`);
      await pause(ms);
    };
    const goBack = async (code: Code | undefined, what: string, why: string): Promise<boolean> => {
      let not = await noWayBack(code);
      if (!not) {
        try { copy = await prepareCopy(git, root, state.good!.commit); } catch (e) { not = `The last good version could not be put in place: ${(e as Error).message}`; }
      }
      const said = why ? `\n\n${why}` : '';
      if (not) {
        stuck = true;
        tell('keeper:start', { level: 1, title: what, text: `${not} AtlasOS goes on trying the current version.${said}` });
        return false;
      }
      failed = code?.id;
      strikes = quick = step = 0;
      tell('keeper:start', {
        level: 1, title: 'AtlasOS runs an older version',
        text: `${what}. Version ${state.good!.commit.slice(0, 10)}, the last one that ran well (${new Date(state.good!.at).toLocaleString()}), runs in its place with the same data. Have an agent repair the code in the AtlasOS folder, then restart AtlasOS: it tries the current version again.${said}`,
      });
      return true;
    };

    for (;;) {
      if (ending) return 'off';
      if (aside) return 'handed over';
      if (await up()) {
        say('another server answers on this port; waiting until it has ended');
        while (!ending && !aside && await up()) await pause(T.beat);
        continue;
      }
      const code = await codeOf(git, root);
      // someone repaired it without a restart from AtlasOS
      if (copy && code?.id !== failed) copy = undefined;
      if (!copy && (!code || code.id !== state.checked)) {
        say('the code changed since the last start: checking whether it starts');
        const wrong = await check(root);
        if (ending || aside) continue;
        if (wrong === undefined) { if (code) remember({ checked: code.id }); say('it starts'); }
        // without a way back it is tried all the same: the check may be wrong
        else await goBack(code, 'The current version of AtlasOS does not start', wrong);
      }

      const env: Record<string, string> = {};
      if (copy) {
        // each time: an agent could have changed something there since
        try { copy = await prepareCopy(git, root, state.good!.commit); } catch (e) { say(`the copy could not be checked: ${(e as Error).message}`); copy = undefined; stuck = true; await rest(); continue; }
        Object.assign(env, { ATLAS_ROOT: root, ATLAS_FALLBACK: state.good!.commit });
        const web = join(copy, 'apps', 'web', 'dist');
        if (existsSync(join(web, 'index.html'))) env.ATLAS_WEB = web;
      } else if (!stuck && !(await noWayBack(code))) env.ATLAS_STRICT = '1';
      // with the current version only: the last good one has a web app of its own
      if (!copy) try { if (takeWeb(root)) say('the web app built ahead is live now'); } catch (e) { say(`the web app built ahead could not go live: ${(e as Error).message}`); }
      say(copy ? `starting the last good version, ${state.good!.commit.slice(0, 10)}` : 'starting');
      const old = !!copy;
      /** the files were the same before and after they were loaded, so `code` is what runs */
      let same: Promise<boolean> = Promise.resolve(false);
      const end = await run(copy ?? root, env, () => {
        if (!old) same = codeOf(git, root).then((now) => now?.id === code?.id);
      }, () => {
        strikes = quick = 0;
        if (old) return;
        void same.then((yes) => (yes ? keepAsGood(code) : say('it runs well, but its files were changed while it started: the last good version stays the one before')));
      });

      if (ending) return 'off';
      if (end.code === 0) return aside ? 'handed over' : 'off';
      if (aside) return 'handed over';
      if (end.code === RESTART) {
        say('restart');
        if (o.looped && ownHash() !== loadedAs) { say('the keeper itself has changed: the start script starts the new one'); return 'reload'; }
        copy = undefined;
        stuck = false;
        strikes = quick = step = 0;
        notices.clear();
        tell('keeper:start');
        continue;
      }
      say(`the server ended by itself (exit code ${end.code}) after ${Math.round(end.ms / 1000)} s`);
      if (end.ms > T.settled) step = 0;
      if (end.code === DAMAGED) {
        tell('keeper:start', { level: 1, title: 'The database of AtlasOS is damaged', text: end.said || 'The file data/atlas.db cannot be read.' });
        await rest();
        continue;
      }
      strikes++;
      if (end.ms < T.early) quick++;
      if (!end.hung && (end.healthy || end.ms >= T.early)) {
        tell('keeper:crash', { level: 2, title: 'AtlasOS ended unexpectedly and was started again', text: `It had run for ${Math.max(1, Math.round(end.ms / 60_000))} min. The whole log is data/server.log.${end.said ? `\n\n${end.said}` : ''}` });
      }
      // code that has run well before is not the first thing to suspect
      const proven = !!code && code.id === state.proven;
      if (!copy && (end.hung || (quick >= 2 && !proven) || strikes >= 4)) {
        const what = end.hung ? 'The current version of AtlasOS started but did not answer' : `The current version of AtlasOS ended by itself ${strikes} times`;
        if (await goBack(code, what, end.said)) continue;
      }
      await rest();
    }
  }

  /** After the sign-in the desktop is in charge. When that one is gone without having been switched off (the owner signed
   *  out, its window was closed), nobody else would bring AtlasOS back. */
  async function standBy(): Promise<'off' | 'take over'> {
    const from = Date.now();
    let alone = awake();
    for (;;) {
      await pause(T.beat);
      if (ending || at(F.stopped) >= from) return 'off';
      if (other() || await up()) alone = awake();
      else if (alone() > T.orphaned) return 'take over';
    }
  }

  const running = async () => !!other() || await up();
  if (boot ? justSignedIn(at(F.signin)) || await running() : await running()) {
    say('AtlasOS runs already');
    if (!boot) { if (o.print) console.log('AtlasOS runs already.'); return finish(RUNS_ALREADY); }
    if (await standBy() === 'off') return finish(0);
  }
  for (;;) {
    if (!(await takeCharge())) {
      if (!boot) { say('another keeper is in charge already'); return finish(RUNS_ALREADY); }
    } else {
      say(`in charge (process ${process.pid})`);
      const how = await serve();
      if (how === 'reload') return finish(RESTART);
      if (how === 'off') {
        if (!ending || meant) { try { write(F.stopped, { at: Date.now() }); } catch { /* only the stand-by reads it */ } }
        say('AtlasOS is off');
        return finish(0);
      }
      release();
      say('handed over to the desktop; standing by');
    }
    if (await standBy() === 'off') return finish(0);
    since = Date.now();
    say('nobody is in charge any more: AtlasOS starts here again');
  }
}

/** Started by a start script or by the scheduled task (modules/autostart/boot.ts). */
export const keepThis = (boot = false) => keep({
  root: ROOT, data: process.env.ATLAS_DATA ?? join(ROOT, 'data'), port: () => port(ROOT), host: () => hostFrom(settings(ROOT).server?.host), boot, looped: process.env.ATLAS_LOOP === '1',
  // on Linux systemd keeps what is printed
  print: !boot && (process.stdout.isTTY || process.platform !== 'win32'),
});

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(import.meta.filename)) process.exit(await keepThis());
