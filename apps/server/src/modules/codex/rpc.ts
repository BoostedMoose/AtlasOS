// The `codex app-server` child process: JSON-RPC over stdio, one JSON object per line.
// Started on demand, started again on the next request after it died.
import { spawn, execFile } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { withNode } from '../../kernel/nodepath.ts';

export type RpcId = number | string;
export interface RpcMessage {
  id?: RpcId;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

const TRIPLES: Record<string, string> = {
  'linux-x64': 'x86_64-unknown-linux-musl',
  'linux-arm64': 'aarch64-unknown-linux-musl',
  'darwin-x64': 'x86_64-apple-darwin',
  'darwin-arm64': 'aarch64-apple-darwin',
  'win32-x64': 'x86_64-pc-windows-msvc',
  'win32-arm64': 'aarch64-pc-windows-msvc',
};

/**
 * How to start the configured Codex: the npm launcher (node_modules/.bin/codex, codex.cmd, bin/codex.js)
 * is resolved to the native binary it would start, so no shell and no `node` on PATH are needed.
 */
export function resolveCodex(path: string): { file: string; args: string[]; shell: boolean } {
  const win = process.platform === 'win32';
  const exe = win ? 'codex.exe' : 'codex';
  const triple = TRIPLES[`${process.platform}-${process.arch}`];
  const name = basename(path).toLowerCase();
  const looksLikeLauncher = /^codex(\.cmd|\.ps1|\.js)?$/.test(name) && extname(name) !== '.exe';
  if (triple && looksLikeLauncher) {
    const dir = dirname(path);
    const roots = name === 'codex.js'
      ? [join(dir, '..', '..'), join(dir, '..', '..', '..')] // node_modules/@openai/codex/bin → node_modules/@openai
      : [join(dir, '..', '@openai')]; // node_modules/.bin → node_modules/@openai
    for (const root of roots) {
      for (const pkg of [`codex-${process.platform}-${process.arch}`, 'codex']) {
        const native = join(root, pkg, 'vendor', triple, 'bin', exe);
        if (existsSync(native)) return { file: native, args: [], shell: false };
      }
    }
  }
  if (name.endsWith('.js')) return { file: process.execPath, args: [path], shell: false };
  if (win && /\.(cmd|bat)$/.test(name)) return { file: path, args: [], shell: true };
  return { file: path, args: [], shell: false };
}

/** Environment for the child: no API keys, so Codex stays on the ChatGPT login. */
export function childEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) {
    if (/^(OPENAI_|AZURE_OPENAI_)/i.test(k)) continue;
    if (/^(CODEX_API_KEY|CODEX_ACCESS_TOKEN|ANTHROPIC_API_KEY)$/i.test(k)) continue;
    env[k] = v;
  }
  env.CODEX_MANAGED_BY_NPM = '1';
  return withNode(env);
}

const quote = (s: string) => (/[\s"&|<>^]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

export function spawnCodex(path: string, args: string[], opts: { cwd?: string } = {}): ChildProcess {
  const r = resolveCodex(path);
  const all = [...r.args, ...args];
  if (r.shell) {
    return spawn(`${quote(r.file)} ${all.map(quote).join(' ')}`, { shell: true, windowsHide: true, env: childEnv(), cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  }
  return spawn(r.file, all, { windowsHide: true, env: childEnv(), cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] });
}

/** Run a short Codex command (e.g. --version) and collect its output. */
export function runCodex(path: string, args: string[], timeoutMs = 15_000): Promise<{ code: number | null; out: string; err: string }> {
  const r = resolveCodex(path);
  return new Promise((res) => {
    const cb = (e: (Error & { code?: unknown }) | null, out: string, err: string) =>
      res({ code: e ? (typeof e.code === 'number' ? e.code : null) : 0, out: String(out ?? ''), err: String(err ?? '') || (e && !out ? e.message : '') });
    if (r.shell) execFile(`${quote(r.file)} ${[...r.args, ...args].map(quote).join(' ')}`, { shell: true, windowsHide: true, env: childEnv(), timeout: timeoutMs }, cb);
    else execFile(r.file, [...r.args, ...args], { windowsHide: true, env: childEnv(), timeout: timeoutMs }, cb);
  });
}

function killTree(child: ChildProcess) {
  if (child.exitCode !== null || !child.pid) return;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
  } else {
    child.kill('SIGTERM');
    setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL'); }, 3000).unref();
  }
}

export class RpcError extends Error {
  code?: number;
  constructor(message: string, code?: number) {
    super(message);
    this.code = code;
  }
}

export interface AppServerEvents {
  /** a notification (no id) */
  notification(method: string, params: any): void;
  /** a request from the server; return the result or throw */
  request(method: string, params: any, id: RpcId): Promise<unknown>;
  /** the process ended; `expected` is false when it died on its own */
  exit(info: { code: number | null; signal: string | null; expected: boolean; stderr: string }): void;
}

export interface InitInfo {
  userAgent?: string;
  codexHome?: string;
  platformOs?: string;
}

/** One app-server process at a time. `generation` grows with every start, so threads know when they must be resumed. */
export class AppServer {
  generation = 0;
  info: InitInfo = {};
  private child?: ChildProcess;
  private starting?: Promise<void>;
  private pending = new Map<RpcId, { resolve: (v: any) => void; reject: (e: Error) => void; timer?: NodeJS.Timeout; method: string }>();
  private nextId = 1;
  private stderrTail = '';
  private stopping = false;
  private getPath: () => string;
  private events: AppServerEvents;
  private clientVersion: string;
  private log: (...a: unknown[]) => void;
  private experimental: boolean;
  private cwd?: () => string;

  /** experimental: opt into the app-server's experimental fields (tool-less threads need them); cwd: working folder of the process */
  constructor(opts: { path: () => string; events: AppServerEvents; version: string; log: (...a: unknown[]) => void; experimental?: boolean; cwd?: () => string }) {
    this.getPath = opts.path;
    this.events = opts.events;
    this.clientVersion = opts.version;
    this.log = opts.log;
    this.experimental = !!opts.experimental;
    this.cwd = opts.cwd;
  }

  get running() {
    return !!this.child && this.child.exitCode === null && !this.starting;
  }

  /** Start the process if it is not running and complete the handshake. */
  ensure(): Promise<void> {
    if (this.child && this.child.exitCode === null && !this.starting) return Promise.resolve();
    return (this.starting ??= this.start().finally(() => { this.starting = undefined; }));
  }

  private async start() {
    this.stopping = false;
    this.stderrTail = '';
    const path = this.getPath();
    const child = spawnCodex(path, ['app-server'], { cwd: this.cwd?.() });
    this.child = child;
    this.generation += 1;
    const gen = this.generation;
    let buf = '';
    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (chunk: string) => {
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) this.onLine(line);
      }
    });
    child.stderr!.setEncoding('utf8');
    child.stderr!.on('data', (chunk: string) => { this.stderrTail = (this.stderrTail + chunk).slice(-4000); });
    child.stdin!.on('error', () => {});
    const exited = new Promise<never>((_, reject) => {
      child.once('error', (e) => reject(new RpcError(`Codex could not be started from "${path}": ${e.message}`)));
      child.once('exit', (code, signal) => reject(new RpcError(`Codex app-server ended during start (exit ${code ?? signal}). ${this.stderrTail.trim().split('\n').slice(-3).join(' ')}`)));
    });
    exited.catch(() => {});
    child.once('exit', (code, signal) => {
      if (this.child === child) this.child = undefined;
      const err = new RpcError(`Codex app-server stopped (exit ${code ?? signal}).`);
      for (const [id, p] of this.pending) { clearTimeout(p.timer); p.reject(err); this.pending.delete(id); }
      if (gen === this.generation) this.events.exit({ code, signal: signal ?? null, expected: this.stopping, stderr: this.stderrTail });
    });
    child.once('error', (e) => this.log('app-server error:', e.message));
    try {
      const info = await Promise.race([
        this.send<InitInfo>('initialize', {
          clientInfo: { name: 'atlasos', title: 'AtlasOS', version: this.clientVersion },
          capabilities: { experimentalApi: this.experimental, requestAttestation: false },
        }, 30_000),
        exited,
      ]);
      this.info = info ?? {};
      this.write({ method: 'initialized' });
    } catch (e) {
      killTree(child);
      throw e;
    }
  }

  private write(msg: RpcMessage) {
    const child = this.child;
    if (!child || child.exitCode !== null || !child.stdin!.writable) throw new RpcError('Codex app-server is not running.');
    child.stdin!.write(JSON.stringify(msg) + '\n');
  }

  private send<T>(method: string, params: unknown, timeoutMs: number): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = timeoutMs > 0 ? setTimeout(() => {
        this.pending.delete(id);
        reject(new RpcError(`Codex did not answer "${method}" within ${Math.round(timeoutMs / 1000)} s.`));
      }, timeoutMs) : undefined;
      this.pending.set(id, { resolve, reject, timer, method });
      try { this.write({ id, method, params }); } catch (e) { clearTimeout(timer); this.pending.delete(id); reject(e as Error); }
    });
  }

  /** Send a request, starting the process first if needed. */
  async request<T = any>(method: string, params: unknown = {}, timeoutMs = 60_000): Promise<T> {
    await this.ensure();
    return this.send<T>(method, params, timeoutMs);
  }

  private onLine(line: string) {
    let msg: RpcMessage;
    try { msg = JSON.parse(line); } catch { this.log('unreadable line from app-server:', line.slice(0, 200)); return; }
    if (msg.method && msg.id !== undefined) {
      const id = msg.id;
      this.events.request(msg.method, msg.params, id).then(
        (result) => { try { this.write({ id, result: result ?? {} }); } catch { /* process gone */ } },
        (e: Error) => { try { this.write({ id, error: { code: -32000, message: e.message } }); } catch { /* process gone */ } },
      );
    } else if (msg.method) {
      try { this.events.notification(msg.method, msg.params ?? {}); } catch (e) { this.log(`handling ${msg.method} failed:`, e); }
    } else if (msg.id !== undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new RpcError(msg.error.message ?? `${p.method} failed`, msg.error.code));
      else p.resolve(msg.result);
    }
  }

  /** End the process; resolves when it is gone. */
  async stop() {
    const child = this.child;
    if (!child || child.exitCode !== null) return;
    this.stopping = true;
    const gone = new Promise<void>((res) => child.once('exit', () => res()));
    try { child.stdin!.end(); } catch { /* already closed */ }
    const t = setTimeout(() => killTree(child), 1500);
    await Promise.race([gone, new Promise((r) => setTimeout(r, 5000))]);
    clearTimeout(t);
  }
}
