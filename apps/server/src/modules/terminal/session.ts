// One terminal: the folder and environment it stands in, the command that runs, and what was printed so far. All of it
// lives in memory only and is gone when the terminal ends.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { TerminalCommand, TerminalInfo, TerminalRead } from '@atlas/protocol';
import { killTree, lateChildren, listProcesses } from '../apps/runner.ts';
import type { ProcInfo } from '../apps/runner.ts';
import { NoteFilter, OutputLog } from './output.ts';
import { baseEnv, changesOf, invocation, MAX_VAR, readNote, statement } from './shells.ts';
import type { EnvChanges, Note, Shell } from './shells.ts';

const WIN = process.platform === 'win32';

/** characters of output a terminal keeps */
export const KEEP_CHARS = 400_000;
/** characters one answer carries */
const READ_CHARS = 200_000;
const KEEP_COMMANDS = 200;
/** longest wait for something new; the browser asks again */
export const MAX_WAIT_MS = 25_000;
/** changes this close together go out as one */
const GATHER_MS = 60;
const MAX_WAITING = 24;
/** the shell has ended but something it started still holds its output */
const LINGER_MS = 500;
const OPEN_MS = 20_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** something a command left running; name and start time tell it from a stranger that gets its pid later */
type Left = Pick<ProcInfo, 'pid' | 'name' | 'started'>;

interface Running { child: ChildProcess; command?: TerminalCommand; device?: string; done: Promise<void> }
interface Waiting { device?: string; go: () => void }

const same = (a: Left, p: ProcInfo) => p.pid === a.pid && p.name === a.name && Math.abs((p.started ?? 0) - (a.started ?? 0)) < 2000;

/** Windows reports negative exit codes as large unsigned numbers. */
const signed = (code: number | null) => (code !== null && code > 0x7fffffff ? code - 0x100000000 : code);

export class Terminal {
  readonly id: string;
  readonly shell: Shell;
  /** the device that opened it */
  readonly device?: string;
  readonly createdAt = Date.now();
  cwd: string;
  usedAt = Date.now();
  closed = false;
  private log = new OutputLog(KEEP_CHARS);
  private commands: TerminalCommand[] = [];
  private nextId = 1;
  private rev = 1;
  private waiting = new Set<Waiting>();
  private gather?: NodeJS.Timeout;
  private now?: Running;
  private base: NodeJS.ProcessEnv;
  /** the environment as the shell shows it before anything was changed */
  private fresh = new Map<string, string>();
  private changes: EnvChanges = new Map();
  private left: Left[] = [];
  /** Linux: process groups whose shell has ended while others in them go on */
  private groups: number[] = [];
  private projectOf: (path: string) => string | undefined;

  constructor(o: { id: string; shell: Shell; cwd: string; device?: string; env?: NodeJS.ProcessEnv; projectOf?: (path: string) => string | undefined }) {
    this.id = o.id;
    this.shell = o.shell;
    this.cwd = o.cwd;
    this.device = o.device;
    this.base = baseEnv(o.env);
    this.projectOf = o.projectOf ?? (() => undefined);
  }

  get busy() { return !!this.now; }
  get background() { return this.left.length + this.groups.length; }
  get runningDevice() { return this.now?.device; }

  info(): TerminalInfo {
    const command = this.now?.command, project = this.projectOf(this.cwd);
    return {
      id: this.id, title: basename(this.cwd) || this.cwd, shell: this.shell.id, cwd: this.cwd, createdAt: this.createdAt, ...(project ? { project } : {}),
      ...(command ? { running: { id: command.id, startedAt: command.startedAt } } : {}), ...(this.background ? { background: this.background } : {}),
    };
  }

  /** Start the shell once with nothing to do: shows that it works, and how its environment looks. */
  async begin(): Promise<void> {
    let said = '', note: Note | undefined;
    const run = this.start('', this.cwd, (t) => { said += t; }, (n) => { note = n; });
    const slow = setTimeout(() => void killTree(run.child.pid ?? 0), OPEN_MS);
    await run.done;
    clearTimeout(slow);
    this.now = undefined;
    if (!note) throw new Error(said.trim().split('\n')[0] || 'it did not answer');
    this.fresh = note.env;
    this.cwd = resolve(note.cwd);
  }

  /** Run a command; its output arrives in the log. */
  run(text: string, device?: string): TerminalCommand {
    if (this.now) throw new Error('A command is still running here.');
    this.usedAt = Date.now();
    // the folder may have been deleted meanwhile
    const cwd = this.cwd;
    while (!existsSync(this.cwd) && dirname(this.cwd) !== this.cwd) this.cwd = dirname(this.cwd);
    if (this.log.text && !this.log.text.endsWith('\n')) this.log.add('\n');
    const command: TerminalCommand = { id: this.nextId++, command: text, cwd: this.cwd, startedAt: Date.now(), at: this.log.end };
    this.commands.push(command);
    if (this.commands.length > KEEP_COMMANDS) this.commands.shift();
    if (cwd !== this.cwd) this.log.add(`[The folder ${cwd} is gone; this runs in ${this.cwd}.]\n`);
    this.now = this.start(text, this.cwd, (t) => { this.log.add(t); this.changed(); }, (note) => this.apply(note), (code) => {
      command.code = code;
      command.endedAt = Date.now();
      command.end = this.log.end;
      this.usedAt = Date.now();
      this.now = undefined;
      this.changed();
    });
    this.now.command = command;
    this.now.device = device;
    this.changed();
    return command;
  }

  private apply(note: Note) {
    this.cwd = resolve(note.cwd);
    const changes = changesOf(this.fresh, note.env);
    if (this.shell.kind === 'posix' && statement(changes).length > MAX_VAR) this.log.add('[The environment variables set here are too long to keep; the next command begins with the ones from before.]\n');
    else this.changes = changes;
  }

  private start(text: string, cwd: string, show: (t: string) => void, noted: (n: Note) => void, ended: (code: number | null) => void = () => {}): Running {
    const mark = `[atlas:${randomBytes(18).toString('hex')}]`;
    const { file, args, env } = invocation(this.shell, text, mark, this.base, this.changes);
    // Linux: a process group of its own, so that Ctrl+C reaches everything in it
    const child = spawn(file, args, { cwd, env, windowsHide: true, detached: !WIN, stdio: ['pipe', 'pipe', 'pipe'] });
    const since = Date.now();
    const filter = new NoteFilter(mark, show);
    const out = new StringDecoder('utf8'), err = new StringDecoder('utf8');
    child.stdout.on('data', (b: Buffer) => filter.push(out.write(b)));
    child.stderr.on('data', (b: Buffer) => { const t = err.write(b); if (t) show(t); });
    child.stdin.on('error', () => { /* it ended before it read this */ });
    const done = new Promise<void>((settled) => {
      let over = false;
      const finish = (code: number | null, held: boolean) => {
        if (over) return;
        over = true;
        clearTimeout(linger);
        filter.push(out.end());
        filter.end();
        const note = filter.note === undefined ? undefined : readNote(filter.note);
        if (note) noted(note);
        child.stdin.destroy();
        ended(signed(code));
        if ((held || note?.jobs.length) && text) void this.look(child.pid!, note?.jobs ?? [], since);
        settled();
      };
      let linger: NodeJS.Timeout | undefined;
      child.on('error', (e) => { show(`${this.shell.name} could not be started: ${e.message}\n`); finish(null, false); });
      child.on('exit', (code) => { linger = setTimeout(() => finish(code, true), LINGER_MS); });
      child.on('close', (code) => finish(code, false));
    });
    return { child, done };
  }

  /** Something goes on after its command has ended: find out what, so that it can be ended with the terminal. */
  private async look(pid: number, jobs: number[], since: number) {
    if (!WIN) {
      try { process.kill(-pid, 0); this.groups.push(pid); } catch { /* the group is empty */ }
    } else {
      const list = await listProcesses();
      const pids = [...jobs, ...lateChildren([pid, ...jobs], since - 1000, list)];
      const found = list.filter((p) => pids.includes(p.pid) && (p.started ?? 0) >= since - 1000);
      this.left.push(...found.map(({ pid, name, started }) => ({ pid, name, started })));
      if (this.closed) await this.endLeft();
    }
    if (this.background) this.changed();
  }

  /** Forget what has ended by itself. */
  async refresh() {
    if (!this.background) return;
    const before = this.background;
    if (this.left.length) { const list = await listProcesses(); this.left = this.left.filter((l) => list.some((p) => same(l, p))); }
    this.groups = this.groups.filter((g) => { try { process.kill(-g, 0); return true; } catch { return false; } });
    if (this.background !== before) this.changed();
  }

  /** What the owner types for the running command. */
  input(text: string, eof = false) {
    if (!this.now) throw new Error('Nothing is running here that could read this.');
    this.usedAt = Date.now();
    const { stdin } = this.now.child;
    if (eof) { stdin!.end(); return; }
    this.log.add(`${text}\n`);
    this.changed();
    stdin!.write(`${text}\n`);
  }

  /** Ctrl+C: end what runs, with everything it started. With nothing running: what earlier commands left behind. */
  async interrupt(): Promise<boolean> {
    this.usedAt = Date.now();
    const run = this.now;
    if (!run) { const any = this.background > 0; await this.endLeft(); return any; }
    if (run.command) run.command.stopped = true;
    await this.kill(run);
    return true;
  }

  private async kill(run: Running) {
    const { child } = run;
    const pid = child.pid;
    if (!pid) return;
    const since = run.command?.startedAt ?? Date.now();
    if (WIN) {
      await killTree(pid);
      // what came up while its parent was being ended
      const late = lateChildren([pid], since - 1000, await listProcesses());
      await Promise.all(late.map((p) => killTree(p)));
    } else await this.endGroup(pid);
    await Promise.race([run.done, sleep(2000)]);
  }

  /** First the signal Ctrl+C sends, then harder ones. */
  private async endGroup(group: number) {
    for (const [signal, ms] of [['SIGINT', 1500], ['SIGTERM', 1500], ['SIGKILL', 500]] as const) {
      try { process.kill(-group, signal); } catch { return; }
      for (const until = Date.now() + ms; Date.now() < until; await sleep(50)) { try { process.kill(-group, 0); } catch { return; } }
    }
  }

  private async endLeft() {
    const { left, groups } = this;
    this.left = [];
    this.groups = [];
    if (left.length) {
      const list = await listProcesses();
      await Promise.all(left.filter((l) => list.some((p) => same(l, p))).map((l) => killTree(l.pid)));
    }
    await Promise.all(groups.map((g) => this.endGroup(g)));
    if (left.length || groups.length) this.changed();
  }

  /** End the terminal and everything that runs in it. */
  async close() {
    if (this.closed) return;
    this.closed = true;
    this.wake();
    await Promise.all([this.now && this.kill(this.now), this.endLeft()]);
  }

  // ── reading ──

  private changed() {
    this.rev++;
    this.gather ??= setTimeout(() => this.wake(), GATHER_MS);
  }

  private wake() {
    clearTimeout(this.gather);
    this.gather = undefined;
    for (const w of [...this.waiting]) w.go();
  }

  /** What happened since a position. With `rev` it waits until there is something new, or `wait` ms are over. */
  async read(o: { from?: number; rev?: number; wait?: number; device?: string } = {}): Promise<TerminalRead> {
    if (o.wait && o.rev === this.rev && !this.closed) {
      if (this.waiting.size >= MAX_WAITING) [...this.waiting][0].go();
      await new Promise<void>((resolve) => {
        const w: Waiting = { device: o.device, go: () => { clearTimeout(timer); this.waiting.delete(w); resolve(); } };
        const timer = setTimeout(w.go, Math.min(o.wait!, MAX_WAIT_MS));
        this.waiting.add(w);
      });
    }
    if (this.closed) return { gone: true, commands: [], from: 0, text: '', next: 0, kept: 0, rev: 0 };
    const { from, text } = this.log.read(o.from, READ_CHARS);
    const next = from + text.length;
    // a reader with more to fetch must not wait for the next change
    return { info: this.info(), commands: this.commands, from, text, next, kept: this.log.kept, rev: next < this.log.end ? 0 : this.rev };
  }

  /** A device is signed out: answer what it waits for now, so that nothing later reaches it. */
  forget(device: string) {
    for (const w of [...this.waiting]) if (w.device === device) w.go();
  }
}
