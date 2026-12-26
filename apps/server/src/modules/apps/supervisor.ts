// The app supervisor: app things on the map, health, start and stop, pid memory across restarts,
// GPU arbitration, machine stats and remote machine reachability.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir, hostname, platform, release } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import type { Json, Thing } from '@atlas/protocol';
import type { ModuleContext } from '../../kernel/module.ts';
import type { AppConfig, Config } from '../../kernel/config.ts';
import { ActionError } from '../../kernel/actions.ts';
import { slug } from '../../kernel/store.ts';
import { launchOf } from '../local/managed.ts';
import { splitCommand } from './cmdline.ts';
import { explain, healthOf, healthTarget, isLoopbackUrl, isThisMachine, machineReachable, portOf, probe } from './health.ts';
import type { Health, Probe } from './health.ts';
import { appendLine, rotateIfBig, tailLines } from './logs.ts';
import { ChildRunner, findListener, killTree, listProcesses } from './runner.ts';
import type { ProcRecord, ProcessRunner } from './runner.ts';
import { MachineSampler } from './stats.ts';
import { OPEN } from './through.ts';
import type { GuestApp } from './through.ts';
import { AppIcons } from './icons.ts';
import { commandIn, iconOnDisk, portEnv } from './procfile.ts';

export const LOCAL_MODEL_ID = 'local-model';
const SOURCE = 'apps';
const TICK_MS = 1000;
const PROBE_MS = 5000;
const PROBE_FAST_MS = 1000;
const PROBE_REMOTE_MS = 10_000;
const STATS_MS = 3000;
const MACHINES_MS = 15_000;
const TREE_MS = 60_000;
/** how long an app may take to answer after being started before it counts as running but down */
const START_TIMEOUT_MS = 10 * 60_000;

type AppState = 'running' | 'stopped' | 'starting' | 'stopping';
type By = 'owner' | 'core' | 'system';

export interface AppDef {
  /** settings id (slug) */
  id: string;
  thing: string;
  name: string;
  url?: string;
  start?: string;
  stop?: string;
  cwd?: string;
  healthPath?: string;
  gpu: boolean;
  keepRunning: boolean;
  machine: string;
  remote: boolean;
  project?: string;
  /** the command comes from the project's Procfile */
  procfile?: boolean;
  builtin?: 'local-model';
  /** AtlasOS runs it as a part of itself: it stays over a restart of the server, and ends when AtlasOS is stopped */
  own?: boolean;
  /** why it cannot be started now, in plain words */
  problem?: string;
  /** removed from the settings while a process AtlasOS started still runs */
  orphan?: boolean;
}

interface Live {
  state: AppState;
  health: Health;
  probe?: Probe;
  probing: boolean;
  nextProbe: number;
  /** before the process exists (start requested) or while a stop runs */
  phase?: 'starting' | 'stopping';
  everUp: boolean;
  exitCode?: number | null;
  /** ended on request; its exit code says nothing */
  stopped?: ProcRecord;
  /** started by this server; its exit code has not arrived yet */
  running?: ProcRecord;
  question?: string;
  questionDone?: Promise<void>;
  /** waits until the local model has made room on the GPU */
  waiting?: Promise<void>;
  busy?: Promise<unknown>;
  /** the local model without a start command appears once it has answered */
  seen: boolean;
  initialized: boolean;
}

export interface StartResult {
  status: 'started' | 'running' | 'asked';
  message: string;
  question?: string;
  /** settles when an asked start has been carried out (or declined) */
  done?: Promise<void>;
}

/** Windows: closed with Ctrl+C or by closing its console window */
const CLOSED_BY_USER = 0xC000013A;
const failed = (code?: number | null) => code !== undefined && code !== null && code !== 0 && code !== CLOSED_BY_USER;
const crashKey = (d: AppDef) => `app-crash:${d.id}`;
const osName = () => (platform() === 'win32' ? `Windows ${release()}` : platform() === 'darwin' ? `macOS ${release()}` : `${platform()} ${release()}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const originOf = (url: string) => { try { const u = new URL(url); return `${u.protocol}//${u.host}`.toLowerCase(); } catch { return url; } };

export class AppSupervisor {
  private ctx: ModuleContext;
  private runner: ProcessRunner = new ChildRunner();
  defs = new Map<string, AppDef>();
  private live = new Map<string, Live>();
  private records = new Map<string, ProcRecord>();
  /** times the local model server was restarted after a crash */
  private crashRestarts: number[] = [];
  private reach = new Map<string, { reachable: boolean; how: string; at: number }>();
  private sampler = new MachineSampler();
  private timers: NodeJS.Timeout[] = [];
  private sampling = false;
  private checkingMachines = false;
  private restarting = false;
  private closing = false;
  private refreshing?: Promise<void>;
  private recordsFile: string;
  readonly icons: AppIcons;
  /** apps whose folder was searched for a symbol */
  private searched = new Set<string>();
  private logDir: string;

  constructor(ctx: ModuleContext) {
    this.ctx = ctx;
    this.recordsFile = join(ctx.dataDir(), 'processes.json');
    this.logDir = join(ctx.dataDir(), 'logs');
    this.icons = new AppIcons(join(ctx.dataDir(), 'icons'));
    mkdirSync(this.logDir, { recursive: true });
    this.loadRecords();
    this.loadDefs();
    this.store.on('server.restarting', () => { this.restarting = true; });
  }

  private get cfg(): Config { return this.ctx.config.value; }
  private get store() { return this.ctx.store; }

  // ── definitions ──

  loadDefs() {
    const c = this.cfg;
    const next = new Map<string, AppDef>();
    for (const a of c.apps ?? []) {
      if (!a || typeof a !== 'object' || (!a.id && !a.name)) continue;
      const id = slug(String(a.id || a.name));
      if (next.has(id)) continue;
      const machine = a.machine && a.machine !== c.machine.id ? a.machine : c.machine.id;
      next.set(id, {
        id, thing: `app:${id}`, name: a.name || id, url: a.url?.trim() || undefined, start: a.start?.trim() || undefined,
        stop: a.stop?.trim() || undefined, cwd: a.cwd || undefined, healthPath: a.health || undefined, gpu: !!a.gpu,
        keepRunning: a.keepRunning !== false, machine, remote: machine !== c.machine.id, project: a.project || undefined, procfile: a.procfile === true,
      });
    }
    const lm = this.localModelDef(c, [...next.values()]);
    if (lm && !next.has(lm.id)) next.set(lm.id, lm);
    // a process AtlasOS started stays supervised even when its entry leaves the settings
    for (const rec of this.records.values()) {
      if (next.has(rec.app)) continue;
      next.set(rec.app, {
        id: rec.app, thing: `app:${rec.app}`, name: this.defs.get(rec.app)?.name ?? rec.app, start: rec.command, cwd: rec.cwd,
        gpu: this.defs.get(rec.app)?.gpu ?? false, keepRunning: rec.keepRunning, machine: c.machine.id, remote: false, orphan: true,
        url: this.defs.get(rec.app)?.url,
      });
    }
    const before = this.defs;
    this.defs = next;
    for (const id of [...this.live.keys()]) if (!next.has(id)) this.live.delete(id);
    for (const d of next.values()) {
      const l = this.liveOf(d);
      const old = before.get(d.id);
      if (old && (old.url !== d.url || old.healthPath !== d.healthPath)) l.probe = undefined;
      if (l.nextProbe > Date.now() + PROBE_FAST_MS) l.nextProbe = Date.now();
    }
    this.syncThings();
  }

  /** The local model server as an app, when it runs on this machine. */
  private localModelDef(c: Config, apps: AppDef[]): AppDef | undefined {
    const lp = c.providers?.local;
    if (!lp?.enabled || !lp.baseUrl || !isThisMachine(lp.baseUrl)) return undefined;
    const url = originOf(lp.baseUrl);
    if (apps.some((a) => a.url && originOf(a.url) === url)) return undefined;
    const own = launchOf(lp);
    return {
      id: LOCAL_MODEL_ID, thing: `app:${LOCAL_MODEL_ID}`, name: 'Local model', url, healthPath: '/health',
      start: own.managed ? own.command : lp.start?.trim() || undefined, own: own.managed, problem: own.problem, gpu: true, keepRunning: true, machine: c.machine.id, remote: false, builtin: 'local-model',
    };
  }

  private liveOf(d: AppDef): Live {
    let l = this.live.get(d.id);
    if (!l) {
      l = { state: 'stopped', health: 'unknown', probing: false, nextProbe: Date.now(), everUp: false, seen: false, initialized: false };
      this.live.set(d.id, l);
    }
    return l;
  }

  private visible(d: AppDef) {
    return !d.builtin || !!d.start || !!d.problem || this.liveOf(d).seen || this.records.has(d.id);
  }

  /** by id, thing id or name */
  resolve(ref: string): AppDef {
    const r = String(ref ?? '').trim();
    const key = r.replace(/^app:/, '');
    const d = this.defs.get(key) ?? this.defs.get(slug(key)) ?? [...this.defs.values()].find((x) => x.name.toLowerCase() === r.toLowerCase());
    if (!d) {
      const known = [...this.defs.values()].filter((x) => this.visible(x)).map((x) => x.name).join(', ');
      throw new ActionError(`There is no app "${r}".${known ? ` Known apps: ${known}.` : ' No apps are set up yet; add them in Settings → Apps (or use Detect).'}`);
    }
    return d;
  }

  machineName(id: string) {
    if (id === this.cfg.machine.id) return this.cfg.machine.name;
    return this.cfg.machines.find((m) => m.id === id)?.name ?? id;
  }

  logFile(id: string) {
    return join(this.logDir, `${slug(id)}.log`);
  }

  // ── pid memory ──

  private loadRecords() {
    try {
      if (!existsSync(this.recordsFile)) return;
      const list = JSON.parse(readFileSync(this.recordsFile, 'utf8')) as ProcRecord[];
      for (const r of list) if (r?.app && r.pid) this.records.set(r.app, r);
    } catch (e) {
      this.ctx.log.warn('process list could not be read:', (e as Error).message);
    }
  }

  private saveRecords() {
    try {
      const tmp = this.recordsFile + '.tmp';
      writeFileSync(tmp, JSON.stringify([...this.records.values()], null, 2));
      renameSync(tmp, this.recordsFile);
    } catch (e) {
      this.ctx.log.warn('process list could not be saved:', (e as Error).message);
    }
  }

  /** After a restart: which remembered processes still run. */
  async recover() {
    if (!this.records.size) return;
    const list = await listProcesses();
    const recs = [...this.records.values()];
    if (list.length) await this.runner.refresh(recs, list);
    for (const rec of recs) {
      if (this.runner.alive(rec)) {
        this.ctx.log.info(`found ${rec.app} again (pid ${rec.tree.map((p) => p.pid).join(', ')})`);
        const l = this.live.get(rec.app);
        if (l) l.everUp = true;
      } else {
        this.records.delete(rec.app);
      }
    }
    this.saveRecords();
    this.loadDefs();
  }

  /** Learn the current process trees, so the pids that outlive the server are known. */
  refreshTrees(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      try {
        const recs = [...this.records.values()];
        if (!recs.length) return;
        await this.runner.refresh(recs);
        this.saveRecords();
      } finally {
        this.refreshing = undefined;
      }
    })();
    return this.refreshing;
  }

  // ── state ──

  private appPid(rec?: ProcRecord): number | null {
    if (!rec) return null;
    if (rec.group) return rec.pid;
    // Windows: skip the launcher, its shell and console host; the next process is the app itself
    const app = rec.tree.find((p) => p.pid !== rec.pid && !/^(cmd|conhost)(\.exe)?$/i.test(p.name));
    return app?.pid ?? null;
  }

  private parentOf(d: AppDef): string {
    if (d.project) {
      const p = this.ctx.use('projects')?.resolve(d.project);
      if (p) return p.id;
      const id = d.project.startsWith('project:') ? d.project : `project:${slug(d.project)}`;
      if (!this.ctx.use('projects')?.missing?.(id)) return id;
    } else if (!d.builtin) {
      // an app and a project of the same name belong together
      const p = this.ctx.use('projects')?.find?.(d.name);
      if (p?.thing && p.tier === 'exact') return p.thing.id;
    }
    return `machine:${slug(d.machine)}`;
  }

  private thingOf(d: AppDef): Omit<Thing, 'updatedAt' | 'kind' | 'source'> {
    const l = this.liveOf(d);
    const rec = this.records.get(d.id);
    const holds = d.gpu && this.gpuHolder() === d.thing;
    const reach = d.remote ? this.reach.get(d.machine) : undefined;
    let summary: string;
    if (l.question || l.waiting) summary = l.question && !d.gpu ? 'waits for your answer' : 'waits for the GPU';
    else if (reach && !reach.reachable && l.state === 'stopped') summary = `${this.machineName(d.machine)} is not reachable`;
    else if (l.state === 'running') summary = [l.health === 'down' ? 'not answering' : 'running', holds ? 'holds the GPU' : '', rec || d.remote || !d.start ? '' : 'started outside AtlasOS'].filter(Boolean).join(' · ');
    else if (l.state === 'starting') summary = 'starting…';
    else if (l.state === 'stopping') summary = 'stopping…';
    else if (d.problem) summary = d.problem;
    else summary = d.start || d.remote ? 'stopped' : d.url ? 'not answering' : 'stopped';
    return {
      id: d.thing, name: d.name, parent: this.parentOf(d), state: l.state, summary,
      attrs: {
        url: d.url ?? null, startable: !!d.start && !d.remote, gpu: d.gpu, health: l.health, pid: this.appPid(rec),
        startedAt: rec?.startedAt ?? null, keepRunning: d.keepRunning, machine: d.machine, managed: !!rec,
        local: !d.remote, holdsGpu: holds, inside: this.isGuest(d), icon: this.icons.version(d.id), ...(d.builtin ? { builtin: d.builtin } : {}),
      },
    };
  }

  private syncThings() {
    this.store.sync(SOURCE, 'app', [...this.defs.values()].filter((d) => this.visible(d)).map((d) => this.thingOf(d)));
  }

  private show(d: AppDef) {
    if (!this.visible(d)) return;
    this.store.upsert({ ...this.thingOf(d), kind: 'app', source: SOURCE });
  }

  /** An app that has not run yet cannot be asked for its symbol; its project may have it. */
  private symbolFromProject(d: AppDef) {
    if (d.builtin || d.remote || this.searched.has(d.id) || this.icons.version(d.id)) return;
    const dir = this.ctx.use('projects')?.pathOf(this.parentOf(d));
    if (!dir) return;
    this.searched.add(d.id);
    try {
      const icon = iconOnDisk(dir);
      if (icon) this.icons.keep(d.id, icon);
    } catch (e) { this.ctx.log.warn(`the symbol of ${d.name} could not be kept:`, (e as Error).message); }
  }

  /** Work out state and health from the process record and the last probe; emit transitions. */
  private evaluate(d: AppDef) {
    const l = this.liveOf(d);
    const rec = this.records.get(d.id);
    let alive = false;
    if (rec) {
      // the exit code arrives a moment after the process is gone; without it a crash looks like a normal stop
      alive = this.runner.alive(rec) || l.running === rec;
      if (!alive) this.dropRecord(d, rec);
    }
    this.symbolFromProject(d);
    const health: Health = d.url ? healthOf(l.probe) : 'unknown';
    const answers = !!d.url && !!l.probe?.answered;
    if (health === 'up') l.everUp = true;
    if (answers) l.seen = true;
    if (health === 'up' && !d.builtin) void this.icons.look(d.id, d.url!).then((fresh) => { if (fresh && this.defs.get(d.id) === d) this.show(d); }).catch((e) => this.ctx.log.warn(`the symbol of ${d.name} could not be kept:`, (e as Error).message));
    let state: AppState;
    if (l.phase === 'stopping') state = 'stopping';
    else if (l.phase === 'starting') state = 'starting';
    else if (alive && rec) state = d.url && health !== 'up' && !l.everUp && Date.now() - rec.startedAt < START_TIMEOUT_MS ? 'starting' : 'running';
    else if (answers) state = health === 'up' ? 'running' : 'starting';
    else state = 'stopped';

    const prev = l.state;
    l.state = state;
    l.health = health;
    if (state === 'running' && prev !== 'running') {
      this.store.clear(crashKey(d));
      if (!rec) l.exitCode = undefined;
    }
    if (l.initialized && prev !== state) {
      if (state === 'running' && prev !== 'running') {
        if (rec && this.appPid(rec) === null) void this.refreshTrees().then(() => this.show(d));
        this.store.emit('app.started', {
          thing: d.thing, text: `${d.name} is running`,
          data: { by: rec ? 'atlas' : 'outside', pid: this.appPid(rec), url: d.url ?? null },
        });
      } else if (state === 'stopped' && prev !== 'stopping' && failed(l.exitCode)) {
        this.crashed(d, l);
      } else if (state === 'stopped') {
        this.store.emit('app.stopped', { thing: d.thing, text: `${d.name} stopped`, data: { exitCode: l.exitCode ?? null } });
      }
    }
    l.initialized = l.initialized || !d.url || !!l.probe || d.remote;
    if (!this.visible(d) && answers) this.syncThings();
    this.show(d);
  }

  /** An app ended by itself with an error. The event is shown at once; the notice stays until it runs again. */
  private crashed(d: AppDef, l: Live) {
    // announced by the restart, or by the notice that it keeps crashing
    if (d.builtin === 'local-model' && d.start && l.everUp) return;
    const atStart = !l.everUp && !!d.url;
    this.store.emit('app.crashed', {
      thing: d.thing, text: `${d.name} ${atStart ? 'stopped right after it was started' : 'crashed'} (exit code ${l.exitCode})`, data: { exitCode: l.exitCode ?? null },
    });
    if (atStart) return;
    this.store.notice(`${d.name} crashed`, `It ended by itself with exit code ${l.exitCode}.${this.lastOutput(this.logFile(d.id))}`, d.thing, { level: 2, key: crashKey(d), quiet: true });
  }

  private lastOutput(file: string) {
    const all = tailLines(file, 80);
    const lines = all.slice(all.findLastIndex((x) => x.startsWith('── ') && x.includes(' AtlasOS starts ')) + 1);
    const tail = lines.filter((x) => !/^\s+at /.test(x) && !x.startsWith('── ')).slice(-12).join('\n');
    return tail ? `\n\nLast output:\n${tail}` : '';
  }

  private dropRecord(d: AppDef, rec: ProcRecord) {
    if (this.records.get(d.id) !== rec) return;
    this.records.delete(d.id);
    this.saveRecords();
    const l = this.liveOf(d);
    if (l.phase !== 'stopping' && !l.everUp && d.url) {
      this.store.notice(
        `${d.name} stopped right after it was started${l.exitCode !== undefined && l.exitCode !== null ? ` (exit code ${l.exitCode})` : ''}`,
        `${d.own ? 'Check the model file, the context size and the further arguments in Settings → Models.' : d.builtin ? 'Check its start command in Settings → Models.' : 'Check its start command and working folder in Settings → Apps.'}${this.lastOutput(rec.logFile)}`,
        d.thing,
        { level: 2, key: crashKey(d), quiet: failed(l.exitCode) },
      );
    }
    if (d.orphan) queueMicrotask(() => this.loadDefs());
  }

  private async probeNow(d: AppDef): Promise<Probe | undefined> {
    if (!d.url) return undefined;
    const l = this.liveOf(d);
    l.probing = true;
    try {
      l.probe = await probe(healthTarget(d.url, d.healthPath), d.remote ? 3000 : 2000);
    } finally {
      l.probing = false;
      const fast = l.state === 'starting' || l.state === 'stopping' || !!l.phase;
      l.nextProbe = Date.now() + (d.remote ? PROBE_REMOTE_MS : fast ? PROBE_FAST_MS : PROBE_MS);
    }
    if (this.defs.get(d.id) === d) this.evaluate(d);
    return l.probe;
  }

  private tick() {
    const now = Date.now();
    for (const d of this.defs.values()) {
      const l = this.liveOf(d);
      if (d.url && !l.probing && now >= l.nextProbe) void this.probeNow(d);
      else if (!d.url || this.records.has(d.id)) this.evaluate(d);
    }
  }

  // ── GPU ──

  /** thing id of the app that holds the GPU now */
  gpuHolder(exceptId?: string): string | undefined {
    return this.holderDef(exceptId)?.thing;
  }

  private holderDef(exceptId?: string): AppDef | undefined {
    const busy = [...this.defs.values()].filter((d) => d.gpu && !d.remote && d.id !== exceptId && this.visible(d) && this.liveOf(d).state !== 'stopped');
    return busy.find((d) => this.records.has(d.id) && this.liveOf(d).state === 'running')
      ?? busy.find((d) => this.liveOf(d).state === 'running')
      ?? busy[0];
  }

  /** "the local model" in a sentence, other apps by name */
  private phrase(d: AppDef) {
    return d.builtin === 'local-model' ? 'the local model' : d.name;
  }

  // ── start and stop ──

  /** `ask` false: an app that needs the GPU while another holds it is refused instead of put to the owner */
  async start(ref: string, by: By, ask = true): Promise<StartResult> {
    const d = this.resolve(ref);
    if (d.remote) throw new ActionError(`${d.name} runs on ${this.machineName(d.machine)}. Starting apps on another machine comes later; for now AtlasOS checks it and opens it by its address.`);
    if (!d.start) {
      throw new ActionError(d.problem ?? (d.builtin
        ? 'AtlasOS does not know how to start the local model server. Set its command line in Settings → Models.'
        : `${d.name} has no start command. Add one in Settings → Apps, or open it by its address.`));
    }
    const l = this.liveOf(d);
    if (l.busy) await l.busy.catch(() => {});
    if (l.question && this.store.attention.has(l.question)) {
      return { status: 'asked', question: l.question, done: l.questionDone, message: `${d.name} is waiting for your answer.` };
    }
    if (l.waiting) return { status: 'started', done: l.waiting, message: `${d.name} starts as soon as the local model sleeps.` };
    if (l.state === 'running' || l.state === 'starting') return { status: 'running', message: `${d.name} is already ${l.state}.` };

    const now = d.procfile ? commandIn(this.defaultCwd(d)) : undefined;
    if (now && now !== d.start) {
      if (!ask) throw new ActionError(`The start command of ${d.name} has changed in its Procfile. The owner has to confirm it first.`);
      return this.askForCommand(d, now, by);
    }

    const holder = d.gpu ? this.holderDef(d.id) : undefined;
    if (holder && !ask) throw new ActionError(`${d.name} needs the GPU and ${holder.name} holds it, so it was not started.`);
    if (holder?.own && this.ctx.use('localModel')?.yields?.()) return this.takeTurns(d, holder, by);
    if (holder) return this.askForGpu(d, holder, by);
    await this.launch(d, by);
    return { status: 'started', message: `${d.name} is starting.` };
  }

  /** End what holds the GPU. The local model only sleeps: it comes back once the app has ended. */
  private async clearGpu(holder: AppDef, d: AppDef, by: By) {
    const lm = this.ctx.use('localModel');
    if (holder.own && lm?.makeRoom) await lm.makeRoom({ id: d.thing, name: d.name });
    else await this.stop(holder.id, by);
  }

  /** The local model finishes what it is doing (Atlas may be the one who asked) and makes room without a question. */
  private takeTurns(d: AppDef, holder: AppDef, by: By): StartResult {
    const l = this.liveOf(d);
    const done = this.clearGpu(holder, d, by).then(() => this.launch(d, by)).finally(() => { l.waiting = undefined; this.show(d); });
    l.waiting = done;
    this.show(d);
    this.reportFailure(d, done);
    return { status: 'started', done, message: `${d.name} starts as soon as the local model has finished and gone to sleep. The model wakes up by itself once ${d.name} is stopped.` };
  }

  private reportFailure(d: AppDef, done: Promise<void>) {
    done.catch((e) => {
      if (!/was not started\.$/.test((e as Error).message)) this.store.notice(`${d.name} could not be started`, (e as Error).message, d.thing, { level: 2, key: crashKey(d) });
    });
  }

  private askForGpu(d: AppDef, holder: AppDef, by: By): StartResult {
    const l = this.liveOf(d);
    const who = this.phrase(holder);
    const title = `${d.name} needs the GPU; ${who} holds it. Stop ${who}?`;
    const managed = this.records.has(holder.id);
    const { item, answer } = this.store.ask({
      kind: 'question', title, thing: d.thing,
      detail: `Both use the GPU exclusively; running them together would run out of video memory.${managed ? '' : ` ${holder.name} was not started by AtlasOS${holder.stop ? '; its stop command will be used' : '; AtlasOS will end the process that serves its address'}.`}${holder.builtin === 'local-model' ? ` Stopping the local model ends its server: Atlas and the local agent then stop working, or run on the Claude fallback if one is set, until the model runs again.${holder.own ? ` It comes back by itself once ${d.name} is stopped.` : ''} Loading it again takes a few minutes.` : ''}`,
      options: [
        { id: 'stop', label: `Stop ${who}, start ${d.name}`, style: 'primary' },
        { id: 'anyway', label: 'Start anyway', style: 'danger' },
        { id: 'cancel', label: 'Cancel', style: 'plain' },
      ],
      data: { app: d.thing, holder: holder.thing },
    });
    l.question = item.id;
    this.show(d);
    const done = answer.then(async (choice) => {
      l.question = undefined;
      this.show(d);
      if (choice === 'stop') {
        await this.clearGpu(holder, d, by);
        await this.launch(d, by);
      } else if (choice === 'anyway') {
        await this.launch(d, by);
      } else {
        throw new ActionError(`${d.name} was not started.`);
      }
    });
    l.questionDone = done;
    this.reportFailure(d, done);
    return { status: 'asked', question: item.id, done, message: `${title} The question is waiting for the owner.` };
  }

  /** The Procfile says something else than the owner confirmed. An agent can write that file, so it is asked. */
  private askForCommand(d: AppDef, now: string, by: By): StartResult {
    const l = this.liveOf(d);
    const title = `${d.name} has a new start command. Use it?`;
    const { item, answer } = this.store.ask({
      kind: 'question', title, thing: d.thing,
      detail: `Its Procfile was changed since you confirmed the command.\n\nSo far: ${d.start}\nNow: ${now}\nFolder: ${this.defaultCwd(d)}`,
      options: [
        { id: 'use', label: `Use it, start ${d.name}`, style: 'primary' },
        { id: 'cancel', label: 'Do not start', style: 'plain' },
      ],
      data: { app: d.thing },
    });
    l.question = item.id;
    this.show(d);
    const done = answer.then(async (choice) => {
      l.question = undefined;
      this.show(d);
      if (choice !== 'use') throw new ActionError(`${d.name} was not started.`);
      const apps = (Array.isArray(this.ctx.config.file.apps) ? this.ctx.config.file.apps : []) as unknown as AppConfig[];
      this.ctx.config.set('apps', apps.map((a) => (slug(String(a.id || a.name)) === d.id ? { ...a, start: now } : a)) as unknown as Json);
      await (await this.start(d.id, by)).done;
    });
    l.questionDone = done;
    this.reportFailure(d, done);
    return { status: 'asked', question: item.id, done, message: `${title} The question is waiting for the owner.` };
  }

  private defaultCwd(d: AppDef): string {
    if (d.cwd) return resolve(d.cwd.replace(/^~(?=$|[\\/])/, homedir()));
    if (d.project) {
      const p = this.ctx.use('projects');
      const thing = p?.resolve(d.project);
      const path = thing ? p!.pathOf(thing.id) : undefined;
      if (path) return path;
    }
    const exe = d.start ? splitCommand(d.start)?.[0] : undefined;
    if (exe && isAbsolute(exe) && existsSync(exe)) return dirname(exe);
    return homedir();
  }

  private async launch(d: AppDef, by: By) {
    const l = this.liveOf(d);
    const cwd = this.defaultCwd(d);
    if (!existsSync(cwd)) throw new ActionError(`The folder "${cwd}" for ${d.name} does not exist. Correct the working folder in Settings → Apps.`);
    const log = this.logFile(d.id);
    rotateIfBig(log);
    appendLine(log, `\n── ${new Date().toISOString()} AtlasOS starts ${d.name} (asked by ${by}): ${d.start}  [in ${cwd}]`);
    l.phase = 'starting';
    l.initialized = true;
    l.everUp = false;
    l.exitCode = undefined;
    this.evaluate(d);
    let started;
    try {
      started = await this.runner.start({ app: d.id, command: d.start!, cwd, logFile: log, keepRunning: d.keepRunning, ...(d.procfile ? { env: portEnv(d.url) } : {}) });
    } catch (e) {
      l.phase = undefined;
      this.evaluate(d);
      throw new ActionError(`${d.name} could not be started: ${(e as Error).message}`);
    }
    const rec = started.record;
    l.running = rec;
    this.records.set(d.id, rec);
    this.saveRecords();
    l.phase = undefined;
    l.nextProbe = Date.now() + 300;
    started.exit.then((code) => {
      if (l.running === rec) l.running = undefined;
      if (this.closing) return;
      const asked = l.phase === 'stopping' || l.stopped === rec;
      l.exitCode = asked ? undefined : code;
      appendLine(log, `── ${new Date().toISOString()} ${d.name} ended${code !== null ? ` with exit code ${code}` : ''}`);
      const cur = this.defs.get(d.id);
      const crashed = !asked && l.everUp && failed(code);
      if (cur && this.records.get(d.id) === rec) this.evaluate(cur);
      // the local model server is what Atlas runs on: bring it back after a crash, a few times an hour at most
      if (cur && crashed && cur.builtin === 'local-model' && cur.start) {
        const hourAgo = Date.now() - 3_600_000;
        this.crashRestarts = this.crashRestarts.filter((t) => t > hourAgo);
        if (this.crashRestarts.length >= 3) {
          this.store.notice('The local model keeps crashing', `It ended ${this.crashRestarts.length + 1} times within an hour (last exit code ${code}); AtlasOS stopped restarting it. Its output is in ${log}.`, cur.thing, { level: 1, key: crashKey(cur) });
        } else {
          this.crashRestarts.push(Date.now());
          this.store.emit('app.restarting', { thing: cur.thing, text: `The local model crashed (exit code ${code}); starting it again`, data: { exitCode: code } });
          setTimeout(() => {
            const now = this.defs.get(d.id);
            if (!now?.start) return;
            if (this.records.get(d.id) === rec) this.dropRecord(now, rec);
            if (this.records.has(d.id) || this.liveOf(now).phase) return;
            this.launch(now, 'system').catch((e) => this.store.notice('The local model could not be restarted', (e as Error).message, now.thing, { level: 1, key: crashKey(now) }));
          }, 3000);
        }
      }
    });
    this.evaluate(d);
    setTimeout(() => void this.refreshTrees(), 4000).unref();
    setTimeout(() => void this.refreshTrees(), 30_000).unref();
  }

  async stop(ref: string, by: By = 'system'): Promise<{ status: 'stopped'; message: string }> {
    const d = this.resolve(ref);
    if (d.remote) throw new ActionError(`${d.name} runs on ${this.machineName(d.machine)}. Stopping apps on another machine comes later.`);
    const l = this.liveOf(d);
    if (l.busy) await l.busy.catch(() => {});
    if (l.question) this.store.withdrawAttention(l.question);
    const rec = this.records.get(d.id);
    const alive = !!rec && this.runner.alive(rec);
    const p = await this.probeNow(d);
    const answers = !!p?.answered;
    if (!alive && !answers) {
      if (rec) this.dropRecord(d, rec);
      return { status: 'stopped', message: `${d.name} is not running.` };
    }
    const local = !!d.url && isThisMachine(d.url);
    if (!alive && !d.stop && !local) {
      throw new ActionError(`AtlasOS did not start ${d.name} and has no stop command for it. Stop it where it was started, or add a stop command in Settings → Apps.`);
    }
    const log = this.logFile(d.id);
    const job = (async () => {
      l.phase = 'stopping';
      l.stopped = rec;
      this.evaluate(d);
      appendLine(log, `── ${new Date().toISOString()} AtlasOS stops ${d.name} (asked by ${by})`);
      const gone = () => !(rec && this.runner.alive(rec)) && !(d.url && l.probe?.answered);
      if (d.stop) {
        const code = await this.runner.run(d.stop, this.defaultCwd(d), log, 60_000);
        if (code !== 0) appendLine(log, `── the stop command ended with ${code === null ? 'a timeout' : `exit code ${code}`}`);
        for (let i = 0; i < 15 && !gone(); i++) { await sleep(1000); await this.probeNow(d); }
      }
      if (rec && this.runner.alive(rec)) await this.runner.stop(rec);
      if (d.url) await this.probeNow(d);
      // a large process answers for a moment longer while it ends; only what still does then is another one
      for (let i = 0; i < 10 && rec && d.url && l.probe?.answered; i++) { await sleep(500); await this.probeNow(d); }
      if (d.url && l.probe?.answered && local) {
        const port = portOf(d.url);
        const pid = port ? await findListener(port) : undefined;
        if (!pid || pid === process.pid || pid === process.ppid) {
          throw new ActionError(`${d.name} still answers at ${d.url}, and AtlasOS could not find the process behind it. Stop it where it was started, or add a stop command in Settings → Apps.`);
        }
        appendLine(log, `── ending process ${pid}, which serves ${d.url}`);
        await killTree(pid);
      }
      for (let i = 0; i < 10 && d.url; i++) {
        await this.probeNow(d);
        if (!l.probe?.answered) break;
        await sleep(1000);
      }
      if (d.url && l.probe?.answered) throw new ActionError(`${d.name} still answers at ${d.url} after being stopped. It may have been restarted by something else.`);
    })();
    l.busy = job;
    try {
      await job;
    } catch (e) {
      appendLine(log, `── stop failed: ${(e as Error).message}`);
      throw e instanceof ActionError ? e : new ActionError(`${d.name} could not be stopped: ${(e as Error).message}`);
    } finally {
      l.busy = undefined;
      l.phase = undefined;
      l.exitCode = undefined;
      const r = this.records.get(d.id);
      if (r && !this.runner.alive(r)) this.dropRecord(d, r);
      this.evaluate(d);
    }
    return { status: 'stopped', message: `${d.name} stopped.` };
  }

  // ── actions' helpers ──

  look(ref: string) {
    const d = this.defs.get(ref);
    return d && { state: this.liveOf(d).state, command: this.records.get(d.id)?.command };
  }

  /** One check of every app on this machine, so it is known what runs already. */
  async checkAll() {
    await Promise.all([...this.defs.values()].filter((d) => d.url && !d.remote).map((d) => this.probeNow(d).catch(() => undefined)));
  }

  list() {
    return [...this.defs.values()].filter((d) => this.visible(d)).map((d) => {
      const l = this.liveOf(d);
      return {
        id: d.thing, name: d.name, state: l.state, url: d.url ?? null, health: l.health, gpu: d.gpu, machine: d.machine,
        startable: !!d.start && !d.remote, managed: this.records.has(d.id), holdsGpu: d.gpu && this.gpuHolder() === d.thing,
        keepRunning: d.keepRunning, project: d.project ?? null, local: !d.remote,
      };
    });
  }

  /** `tell`: the open browsers are asked to show it. Not when the owner opens it: the browser that asks does so itself. */
  open(ref: string, tell = true) {
    const d = this.resolve(ref);
    if (!d.url) throw new ActionError(`${d.name} has no address. Add its URL in Settings → Apps.`);
    // from another device an app that listens on this machine only is reached through AtlasOS
    const through = this.isGuest(d) ? { path: OPEN + d.id, ...this.ctx.http.ports() } : undefined;
    if (tell) this.store.ui({ c: 'open', url: d.url, ...(through && { through }) });
    return { url: d.url, local: !d.remote && isLoopbackUrl(d.url), ...(through && { through }) };
  }

  /** The apps other devices reach through AtlasOS: those with an address on this machine only. */
  guests(): GuestApp[] {
    return [...this.defs.values()].filter((d) => this.isGuest(d))
      .map((d) => ({ id: d.id, name: d.name, url: d.url!, running: this.liveOf(d).state === 'running' }));
  }

  private isGuest(d: AppDef): boolean {
    const { port, httpsPort } = this.ctx.http.ports();
    return !!d.url && !d.remote && isLoopbackUrl(d.url) && ![port, httpsPort].includes(portOf(d.url) ?? 0);
  }

  logs(ref: string, lines = 200) {
    const d = this.resolve(ref);
    const file = this.records.get(d.id)?.logFile ?? this.logFile(d.id);
    const n = Math.max(1, Math.min(5000, Math.floor(lines) || 200));
    const out = existsSync(file) ? tailLines(file, n) : [];
    return { app: d.thing, file, lines: out, note: out.length ? null : d.start ? `${d.name} has not been started by AtlasOS yet, so there is no output.` : `${d.name} is not started by AtlasOS, so its output is not captured.` };
  }

  async test(input: { app?: string; url?: string; health?: string }) {
    const d = input.app ? this.resolve(input.app) : undefined;
    const name = d?.name ?? 'The app';
    const url = input.url || d?.url;
    if (!url) return { ok: false, health: 'unknown', status: null, ms: null, target: null, message: `${name} has no address, so it cannot be checked. Add its URL in Settings → Apps.` };
    const p = await probe(healthTarget(url, input.health ?? d?.healthPath), 4000);
    if (d && !input.url) { const l = this.liveOf(d); l.probe = p; this.evaluate(d); }
    let message = explain(name, p);
    if (d?.remote && !p.answered) {
      const m = this.cfg.machines.find((x) => x.id === d.machine);
      if (m?.host) {
        const r = await machineReachable(m.host);
        message += r.reachable ? ` ${this.machineName(d.machine)} itself is reachable, so the app is not running or uses another port.` : ` ${this.machineName(d.machine)} itself does not answer either.`;
      }
    }
    return { ok: healthOf(p) === 'up', health: healthOf(p), status: p.status ?? null, ms: p.ms, target: p.target, message };
  }

  // ── machines ──

  private ensureMachines() {
    const c = this.cfg;
    const want = new Map<string, Omit<Thing, 'updatedAt'>>();
    want.set(`machine:${slug(c.machine.id)}`, {
      id: `machine:${slug(c.machine.id)}`, kind: 'machine', name: c.machine.name, source: SOURCE, state: 'ok',
      attrs: { host: hostname(), local: true, os: osName() },
    });
    for (const m of c.machines ?? []) {
      if (!m?.id || m.id === c.machine.id) continue;
      const r = this.reach.get(m.id);
      want.set(`machine:${slug(m.id)}`, {
        id: `machine:${slug(m.id)}`, kind: 'machine', name: m.name || m.id, source: SOURCE, state: !m.host ? undefined : r ? (r.reachable ? 'ok' : 'offline') : undefined,
        attrs: { host: m.host ?? null, local: false, os: null, reachable: r?.reachable ?? null },
      });
    }
    for (const t of this.store.byKind('machine')) if (t.source === SOURCE && !want.has(t.id)) this.store.remove(t.id);
    for (const [id, t] of want) {
      const cur = this.store.things.get(id);
      if (!cur || cur.source === SOURCE) this.store.upsert(t);
    }
  }

  private async checkMachines() {
    if (this.checkingMachines) return;
    this.checkingMachines = true;
    try {
      const c = this.cfg;
      await Promise.all((c.machines ?? []).filter((m) => m?.id && m.host && m.id !== c.machine.id).map(async (m) => {
        const r = await machineReachable(m.host!);
        const before = this.reach.get(m.id);
        this.reach.set(m.id, { ...r, at: Date.now() });
        const id = `machine:${slug(m.id)}`;
        const cur = this.store.things.get(id);
        if (cur && cur.source !== SOURCE && (before?.reachable !== r.reachable || cur.attrs.reachable !== r.reachable)) {
          this.store.patch(id, { state: r.reachable ? 'ok' : 'offline', attrs: { reachable: r.reachable } });
        }
        if (before && before.reachable !== r.reachable) {
          this.store.emit(r.reachable ? 'machine.online' : 'machine.offline', { thing: id, text: `${m.name || m.id} is ${r.reachable ? 'reachable' : 'not reachable'}` });
        }
      }));
      this.ensureMachines();
    } finally {
      this.checkingMachines = false;
    }
  }

  machineStatus(ref?: string) {
    const c = this.cfg;
    const id = String(ref ?? '').replace(/^machine:/, '') || c.machine.id;
    if (id === c.machine.id || id === slug(c.machine.name)) {
      return this.store.stats.get(c.machine.id) ?? { machine: c.machine.id, cpuPct: 0, ramUsedGb: 0, ramTotalGb: 0, ts: 0, note: 'The first measurement is still running.' };
    }
    const m = c.machines.find((x) => x.id === id || x.name.toLowerCase() === id.toLowerCase());
    if (!m) throw new ActionError(`There is no machine "${id}". Known: ${[c.machine.id, ...c.machines.map((x) => x.id)].join(', ')}.`);
    const r = this.reach.get(m.id);
    return {
      machine: m.id, name: m.name, host: m.host ?? null, reachable: r?.reachable ?? null, how: r?.how ?? null, checkedAt: r?.at ?? null,
      note: !m.host ? 'No address is set for this machine; add its host in Settings → Machines to check it.' : null,
    };
  }

  private async sampleStats() {
    if (this.sampling) return;
    this.sampling = true;
    try {
      const cpuPct = this.sampler.cpuPct();
      const ram = this.sampler.ram();
      const gpu = await this.sampler.gpu();
      const holder = this.gpuHolder();
      this.store.setStats({
        machine: this.cfg.machine.id, cpuPct, ramUsedGb: ram.usedGb, ramTotalGb: ram.totalGb,
        ...(gpu ? { gpu: { ...gpu, ...(holder ? { holder } : {}) } } : {}),
        ts: Date.now(),
      });
    } catch (e) {
      this.ctx.log.warn('machine stats failed:', (e as Error).message);
    } finally {
      this.sampling = false;
    }
  }

  // ── life cycle ──

  run() {
    this.ensureMachines();
    this.timers.push(setInterval(() => this.tick(), TICK_MS));
    this.timers.push(setInterval(() => void this.sampleStats(), STATS_MS));
    this.timers.push(setInterval(() => void this.checkMachines(), MACHINES_MS));
    this.timers.push(setInterval(() => { if (this.records.size) void this.refreshTrees(); }, TREE_MS));
    this.timers.push(setInterval(() => { for (const r of this.records.values()) rotateIfBig(r.logFile); }, 60_000));
    for (const t of this.timers) t.unref();
    this.tick();
    void this.sampleStats();
    void this.checkMachines();
  }

  onConfig(changed: string[]) {
    if (changed.some((k) => k === 'apps' || k === 'providers' || k === 'machine' || k === 'machines')) {
      this.loadDefs();
      this.ensureMachines();
      if (changed.includes('machines')) void this.checkMachines();
    }
  }

  /** Server stops: apps with keepRunning stay (their pids are remembered), the others are ended. What AtlasOS runs as
   *  a part of itself stays only over a restart. */
  async shutdown() {
    this.closing = true;
    for (const t of this.timers) clearInterval(t);
    if (!this.records.size) return;
    await this.refreshTrees().catch(() => {});
    await Promise.all([...this.records.values()].map(async (rec) => {
      const d = this.defs.get(rec.app);
      const keep = d?.own ? this.restarting : d?.keepRunning ?? rec.keepRunning;
      if (keep) return;
      appendLine(rec.logFile, `── ${new Date().toISOString()} AtlasOS stops with the server`);
      await this.runner.stop(rec, 3000).catch(() => {});
      this.records.delete(rec.app);
    }));
    this.saveRecords();
  }
}
