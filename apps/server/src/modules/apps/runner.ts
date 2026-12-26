// Starting and ending app processes, behind one small interface. The plain child-process runner is used now;
// a runner backed by systemd user units can implement the same interface on Linux later.
import { execFile, spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { basename, join } from 'node:path';
import { withNode } from '../../kernel/nodepath.ts';
import { splitCommand } from './cmdline.ts';

const WIN = process.platform === 'win32';

export interface ProcRecord {
  app: string;
  /** which runner started it */
  runner: string;
  /** root pid. Linux: also the process group id */
  pid: number;
  /** pid is a process group (Linux) */
  group: boolean;
  /** last known processes of the tree, root included, with their image names (guards against reused pids) */
  tree: { pid: number; name: string }[];
  command: string;
  cwd: string;
  startedAt: number;
  keepRunning: boolean;
  logFile: string;
}

export interface StartSpec {
  app: string;
  command: string;
  cwd: string;
  logFile: string;
  keepRunning: boolean;
  /** added to the environment, e.g. PORT */
  env?: Record<string, string>;
}

export interface Started {
  record: ProcRecord;
  /** resolves with the exit code when the started process ends (only while this server runs) */
  exit: Promise<number | null>;
}

export interface ProcessRunner {
  readonly id: string;
  start(spec: StartSpec): Promise<Started>;
  /** any process of the record still alive */
  alive(rec: ProcRecord): boolean;
  /** learn the current process tree (pids that will survive the server) */
  refresh(recs: ProcRecord[], list?: ProcInfo[]): Promise<void>;
  /** end the whole tree; graceful first where the platform allows it */
  stop(rec: ProcRecord, graceMs?: number): Promise<void>;
  /** run a one-off command (a stop command) with output into the log; resolves with the exit code */
  run(command: string, cwd: string, logFile: string, timeoutMs: number): Promise<number | null>;
}

export interface ProcInfo { pid: number; ppid: number; name: string; command?: string; started?: number }

/** stopped this soon after its start, an app may just be coming up behind the process that is being ended */
const YOUNG_MS = 60_000;
/** systeminformation gives the same list again for half a second */
const LIST_AGE_MS = 600;

const cleanEnv = (more?: Record<string, string>) => {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('ATLAS_')) delete env[k];
  // output goes to a file, not a terminal: without this Python apps (ComfyUI) would hold their output back
  env.PYTHONUNBUFFERED ??= '1';
  // `node …` works on a computer that has no Node but AtlasOS's
  return { ...withNode(env), ...more };
};

export function pidAlive(pid: number): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function exec(file: string, args: string[], timeoutMs = 10_000): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      const code = err ? (typeof (err as NodeJS.ErrnoException).code === 'number' ? Number((err as NodeJS.ErrnoException).code) : -1) : 0;
      resolve({ code, out: String(stdout ?? '') });
    });
  });
}

/** Every process on the machine with its parent; empty when it cannot be listed. */
export async function listProcesses(): Promise<ProcInfo[]> {
  try {
    const si = (await import('systeminformation')).default;
    const res = await si.processes();
    return res.list.map((p) => ({ pid: p.pid, ppid: p.parentPid, name: p.name, command: p.command, started: Date.parse(p.started) || undefined }));
  } catch {
    return [];
  }
}

/** The given pids and all their descendants that are in the list. */
export function descendants(roots: number[], list: ProcInfo[]): ProcInfo[] {
  const byParent = new Map<number, ProcInfo[]>();
  for (const p of list) {
    const arr = byParent.get(p.ppid);
    if (arr) arr.push(p); else byParent.set(p.ppid, [p]);
  }
  const out = new Map<number, ProcInfo>();
  const queue = [...roots];
  for (const r of roots) { const self = list.find((p) => p.pid === r); if (self) out.set(r, self); }
  while (queue.length) {
    const pid = queue.shift()!;
    for (const c of byParent.get(pid) ?? []) {
      if (out.has(c.pid) || c.pid === pid) continue;
      out.set(c.pid, c);
      queue.push(c.pid);
    }
  }
  return [...out.values()];
}

/** Processes that came up while their parents were being ended: `taskkill /T` ends the tree it saw a moment before.
 *  Windows keeps the parent's pid on them; the start time tells them from strangers whose parent had the same pid. */
export function lateChildren(ended: number[], since: number, list: ProcInfo[]): number[] {
  return descendants(ended, list.filter((p) => ended.includes(p.pid) || (p.started ?? 0) >= since)).map((p) => p.pid).filter((pid) => !ended.includes(pid));
}

/** End one pid and its descendants (for processes AtlasOS did not start, found by their port). */
export async function killTree(pid: number, graceMs = 4000): Promise<void> {
  if (WIN) {
    await exec('taskkill', ['/PID', String(pid), '/T', '/F']);
  } else {
    const tree = descendants([pid], await listProcesses()).map((p) => p.pid);
    const pids = tree.length ? tree : [pid];
    for (const p of pids) { try { process.kill(p, 'SIGTERM'); } catch { /* gone */ } }
    const until = Date.now() + graceMs;
    while (Date.now() < until && pids.some(pidAlive)) await sleep(200);
    for (const p of pids) if (pidAlive(p)) { try { process.kill(p, 'SIGKILL'); } catch { /* gone */ } }
  }
  const until = Date.now() + 3000;
  while (Date.now() < until && pidAlive(pid)) await sleep(150);
}

// ── who listens on a port ──

/**
 * Parse `netstat -ano` (Windows) for the pid listening on a TCP port. The state column is translated
 * (LISTENING, ABHÖREN, …), so a listening socket is recognised by its empty foreign address (0.0.0.0:0, [::]:0).
 */
export function parseNetstat(text: string, port: number): number | undefined {
  for (const line of text.split(/\r?\n/)) {
    const f = line.trim().split(/\s+/);
    if (f.length < 5 || !/^TCP/i.test(f[0])) continue;
    if (!/^(0\.0\.0\.0|\[::\]|\*):(0|\*)$/.test(f[2])) continue;
    const local = f[1];
    if (Number(local.slice(local.lastIndexOf(':') + 1)) !== port) continue;
    const pid = Number(f[4]);
    if (pid > 0) return pid;
  }
  return undefined;
}

/** Parse `ss -Hltnp` (Linux) for the pid listening on a TCP port. */
export function parseSs(text: string, port: number): number | undefined {
  for (const line of text.split(/\r?\n/)) {
    const f = line.trim().split(/\s+/);
    // State Recv-Q Send-Q Local Peer [Process]; with -H no header, state may be omitted with -l on old versions
    const local = f.find((x, i) => i < 5 && /:(\d+|\*)$/.test(x));
    if (!local || Number(local.slice(local.lastIndexOf(':') + 1)) !== port) continue;
    const m = /pid=(\d+)/.exec(line);
    if (m) return Number(m[1]);
  }
  return undefined;
}

export async function findListener(port: number): Promise<number | undefined> {
  if (WIN) {
    const { out } = await exec('netstat', ['-ano', '-p', 'TCP']);
    return parseNetstat(out, port) ?? parseNetstat((await exec('netstat', ['-ano', '-p', 'TCPv6'])).out, port);
  }
  const ss = await exec('ss', ['-Hltnp']);
  if (ss.code === 0) return parseSs(ss.out, port);
  const lsof = await exec('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']);
  const pid = Number(lsof.out.trim().split(/\s+/)[0]);
  return pid > 0 ? pid : undefined;
}

// ── the plain child-process runner ──

export class ChildRunner implements ProcessRunner {
  readonly id = 'child';

  async start(spec: StartSpec): Promise<Started> {
    return WIN ? this.startWindows(spec) : this.startPosix(spec);
  }

  /** Linux and macOS: own session and process group, output straight into the log file. */
  private async startPosix(spec: StartSpec): Promise<Started> {
    const argv = splitCommand(spec.command) ?? ['/bin/sh', '-c', spec.command];
    const fd = openSync(spec.logFile, 'a');
    try {
      const child = spawn(argv[0], argv.slice(1), {
        cwd: spec.cwd, detached: true, stdio: ['ignore', fd, fd], env: cleanEnv(spec.env), windowsHide: true,
      });
      const exit = new Promise<number | null>((r) => child.on('exit', (code) => r(code)));
      const pid = await new Promise<number>((resolve, reject) => {
        child.once('spawn', () => resolve(child.pid!));
        child.once('error', reject);
      });
      child.unref();
      return { record: this.record(spec, pid, true, [{ pid, name: '' }]), exit };
    } finally {
      closeSync(fd);
    }
  }

  /** Windows: through the launcher, so the app gets a hidden console of its own (see launcher.ts). */
  private async startWindows(spec: StartSpec): Promise<Started> {
    const env: Record<string, string | undefined> = cleanEnv(spec.env);
    env.ATLAS_LAUNCH = JSON.stringify({ command: spec.command, cwd: spec.cwd, logFile: spec.logFile });
    const child = spawn(process.execPath, [join(import.meta.dirname, 'launcher.ts')], {
      cwd: spec.cwd, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true, env,
    });
    const exit = new Promise<number | null>((r) => child.on('exit', (code) => r(code)));
    const launcherPid = await new Promise<number>((resolve, reject) => {
      child.once('spawn', () => resolve(child.pid!));
      child.once('error', reject);
    });
    const shellPid = await Promise.race([
      new Promise<number | null>((r) => child.once('message', (m: { pid?: number | null }) => r(m?.pid ?? null))),
      exit.then(() => null),
      sleep(5000).then(() => null),
    ]);
    if (child.connected) child.disconnect();
    child.unref();
    const tree = [{ pid: launcherPid, name: basename(process.execPath) }];
    if (shellPid) tree.push({ pid: shellPid, name: 'cmd.exe' });
    return { record: this.record(spec, launcherPid, false, tree), exit };
  }

  private record(spec: StartSpec, pid: number, group: boolean, tree: ProcRecord['tree']): ProcRecord {
    return {
      app: spec.app, runner: this.id, pid, group, tree, command: spec.command, cwd: spec.cwd,
      startedAt: Date.now(), keepRunning: spec.keepRunning, logFile: spec.logFile,
    };
  }

  alive(rec: ProcRecord): boolean {
    if (rec.group) {
      try { process.kill(-rec.pid, 0); return true; } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EPERM') return true; }
    }
    return rec.tree.some((p) => pidAlive(p.pid));
  }

  async refresh(recs: ProcRecord[], list?: ProcInfo[]): Promise<void> {
    if (!recs.length) return;
    const all = list ?? (await listProcesses());
    if (!all.length) return;
    for (const rec of recs) {
      const known = new Map(rec.tree.map((p) => [p.pid, p.name]));
      // a recorded pid only counts if it still runs the same program (pids are reused)
      const roots = rec.tree.map((p) => p.pid).filter((pid) => {
        const p = all.find((x) => x.pid === pid);
        const name = known.get(pid);
        return p && (!name || sameImage(name, p.name));
      });
      // the list may be a moment old: what runs but is not in it yet has only just been started
      const fresh = rec.tree.filter((p) => pidAlive(p.pid) && !all.some((x) => x.pid === p.pid));
      rec.tree = [...fresh, ...descendants([...new Set(roots)], all).map((p) => ({ pid: p.pid, name: p.name }))];
    }
  }

  async stop(rec: ProcRecord, graceMs = 5000): Promise<void> {
    if (WIN) {
      const tree = rec.tree.map((p) => p.pid); // a refresh running beside this may replace the list
      const pids = tree.filter(pidAlive);
      if (pids.length) await exec('taskkill', [...pids.flatMap((p) => ['/PID', String(p)]), '/T', '/F']);
      if (Date.now() - rec.startedAt < YOUNG_MS) {
        await sleep(LIST_AGE_MS); // else the list may be from before they were ended
        const late = lateChildren(tree, rec.startedAt - 10_000, await listProcesses());
        if (late.length) await exec('taskkill', [...late.flatMap((p) => ['/PID', String(p)]), '/T', '/F']);
      }
    } else {
      const signal = (sig: NodeJS.Signals) => {
        if (rec.group) { try { process.kill(-rec.pid, sig); } catch { /* group gone */ } }
        for (const p of rec.tree) { try { process.kill(p.pid, sig); } catch { /* gone */ } }
      };
      signal('SIGTERM');
      const until = Date.now() + graceMs;
      while (Date.now() < until && this.alive(rec)) await sleep(200);
      if (this.alive(rec)) signal('SIGKILL');
    }
    const until = Date.now() + 4000;
    while (Date.now() < until && this.alive(rec)) await sleep(150);
  }

  async run(command: string, cwd: string, logFile: string, timeoutMs: number): Promise<number | null> {
    const fd = openSync(logFile, 'a');
    try {
      const child = spawn(command, { cwd, shell: true, stdio: ['ignore', fd, fd], windowsHide: true, env: cleanEnv() });
      return await new Promise<number | null>((resolve) => {
        const timer = setTimeout(() => { child.kill(); resolve(null); }, timeoutMs);
        child.on('error', () => { clearTimeout(timer); resolve(null); });
        child.on('exit', (code) => { clearTimeout(timer); resolve(code); });
      });
    } finally {
      closeSync(fd);
    }
  }
}

/** Image names compare without path, extension and case (Windows reports "node.exe", Linux "node"). */
export function sameImage(a: string, b: string): boolean {
  const norm = (s: string) => s.replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').toLowerCase().slice(0, 15);
  return norm(a) === norm(b);
}
